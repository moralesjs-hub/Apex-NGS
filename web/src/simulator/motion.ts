import { type BallPose, type Coverage, type Frame, HALF_WIDTH, type Play, type Pose, type Role, type Route, type Simulation, type Spot, type ThrowSetup, type Unit, unitOf } from "./types";

/**
 * Makes a believable play from what is known about a real one: who was on the field, the route, the coverage and the timing.
 *
 * The passer and the receivers run paths that are laid out and timed beforehand, so the target is where the ball comes down when
 * it does. Everyone else is steered step by step with a human's speed and acceleration, towards what his job asks of him. The steps
 * are kept, and `at` only reads between them.
 */

/** Yards per second. The fastest the league has measured is a little over 10. */
const TOP = 9.9;
/** Yards per second each second, when slowing down, and the most when he has to. */
const BRAKE = 8;
const HARD_BRAKE = 12;
/** Yards between the points of a path. */
const GAP = 0.2;
/** Seconds between the steps, give or take what makes the arrival fall on one. */
const STEP = 0.05;
/** Steps past the end, so that everyone is still running there. */
const SPARE = 3;
/** Nobody comes closer to the edge of the field than this. */
const EDGE = HALF_WIDTH - 0.4;
/** Yards per second squared. It decides how high a throw goes to stay in the air as long as it does. */
const GRAVITY = 10.7;
const CATCH_HEIGHT = 1.35;

type Corner = [x: number, y: number, round?: number];
interface Path { points: Spot[]; gap: number; /** The fastest he can take the turn at each point. */ top: number[] }
/** Where a man wants to be, how fast he may run there, and how that place itself is moving. */
interface Aim extends Spot { top: number; vx?: number; vy?: number }
interface Body extends Spot { vx: number; vy: number; track: Spot[] }
type Job =
  | { kind: "rush" }
  | { kind: "man"; man: number }
  | { kind: "deep" | "under"; spot: Spot; reach: number };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const mix = (from: number, to: number, share: number) => from + (to - from) * share;
const ease = (share: number) => { const u = clamp(share, 0, 1); return u * u * (3 - 2 * u); };
const gap = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
const between = (a: Spot, b: Spot, share: number): Spot => ({ x: mix(a.x, b.x, share), y: mix(a.y, b.y, share) });
/** The place this many yards from `a` in the direction of `b`. */
const towards = (a: Spot, b: Spot, yards: number): Spot => {
  const far = gap(a, b);
  return far < 1e-6 ? { x: a.x - yards, y: a.y } : between(a, b, yards / far);
};
const turn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** From 0 to 1, and always the same for the same play, so that a play looks the same each time it is shown. */
function luck(play: Play, salt: number): number {
  let hash = 2166136261 ^ Math.imul(salt + 1, 2654435761);
  for (let i = 0; i < play.id.length; i++) hash = Math.imul(hash ^ play.id.charCodeAt(i), 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  return ((hash ^ (hash >>> 13)) >>> 0) / 2 ** 32;
}

/** The value between `low` and `high` where a rising function reaches `wanted`. */
function solve(rising: (value: number) => number, wanted: number, low: number, high: number, rounds = 26): number {
  for (let i = 0; i < rounds; i++) {
    const middle = (low + high) / 2;
    if (rising(middle) < wanted) low = middle; else high = middle;
  }
  return (low + high) / 2;
}

/** A line through the corners, each rounded by up to so many yards before and after it. */
function trace(corners: Corner[]): Path {
  const spots = corners.map(([x, y]) => ({ x, y }));
  const rough = [spots[0]!];
  for (let i = 1; i < spots.length - 1; i++) {
    const [before, corner, after] = [spots[i - 1]!, spots[i]!, spots[i + 1]!];
    const cut = Math.min(corners[i]![2] ?? 1.2, gap(before, corner) / 2, gap(corner, after) / 2);
    if (cut < 0.05) continue;
    const [into, out] = [towards(corner, before, cut), towards(corner, after, cut)];
    for (let j = 0; j <= 10; j++) rough.push(between(between(into, corner, j / 10), between(corner, out, j / 10), j / 10));
  }
  rough.push(spots.at(-1)!);

  const lengths = [0];
  for (let i = 1; i < rough.length; i++) lengths.push(lengths[i - 1]! + gap(rough[i - 1]!, rough[i]!));
  const whole = lengths.at(-1)!;
  const count = Math.max(2, Math.ceil(whole / GAP));
  const points: Spot[] = [];
  for (let i = 0, j = 1; i <= count; i++) {
    const at = (whole * i) / count;
    while (j < rough.length - 1 && lengths[j]! < at) j++;
    const piece = lengths[j]! - lengths[j - 1]!;
    points.push(piece < 1e-9 ? rough[j]! : between(rough[j - 1]!, rough[j]!, (at - lengths[j - 1]!) / piece));
  }
  const top = points.map((point, i) => {
    const [before, after] = [points[i - 2], points[i + 2]];
    if (!before || !after || whole < 0.5) return TOP;
    const bend = Math.abs(turn(Math.atan2(point.y - before.y, point.x - before.x), Math.atan2(after.y - point.y, after.x - point.x)));
    return clamp(Math.sqrt((10 * 2 * whole) / count / Math.max(bend, 1e-6)), 1, TOP);
  });
  return { points, gap: whole / count, top };
}

interface Pace { cruise: number; /** Speed at the start and the most at the end. */ from?: number; to?: number; /** Yards he only creeps at first. */ creep?: number }

/** When he passes each point of the path. */
function timing(path: Path, { cruise, from = 0, to = Infinity, creep = 0 }: Pace): number[] {
  const speeds = path.top.map((top, i) => Math.min(cruise, top, 1.2 / clamp(creep / Math.max(path.gap, 1e-3) - i + 1, 0.05, 1)));
  const last = speeds.length - 1;
  speeds[last] = Math.min(speeds[last]!, to);
  for (let i = last - 1; i >= 0; i--) speeds[i] = Math.min(speeds[i]!, Math.sqrt(speeds[i + 1]! ** 2 + 2 * BRAKE * path.gap));
  speeds[0] = from;
  const times = [0];
  for (let i = 1; i <= last; i++) {
    const before = speeds[i - 1]!;
    speeds[i] = clamp(speeds[i]!, Math.sqrt(Math.max(0, before ** 2 - 2 * HARD_BRAKE * path.gap)), Math.sqrt(before ** 2 + 2 * push(before) * path.gap));
    times.push(times[i - 1]! + (2 * path.gap) / Math.max(before + speeds[i]!, 0.05));
  }
  return times;
}
/** What a man can add to his speed gets less the faster he already is. */
const push = (speed: number) => 11 * Math.max(0.05, 1 - speed / 11.5);

/** Where he is on the path at each step. He stays at the end once he is there. */
function walk(path: Path, times: number[], step: number, count: number): Spot[] {
  const track: Spot[] = [];
  for (let k = 0, i = 1; k <= count; k++) {
    const time = Math.min(k * step, times.at(-1)!);
    while (i < times.length - 1 && times[i]! < time) i++;
    const piece = times[i]! - times[i - 1]!;
    track.push(between(path.points[i - 1]!, path.points[i]!, piece < 1e-9 ? 1 : clamp((time - times[i - 1]!) / piece, 0, 1)));
  }
  // No man turns on a point.
  for (let round = 0; round < 2; round++) {
    let before = track[0]!;
    for (let k = 1; k < count; k++) {
      const here = track[k]!;
      track[k] = between(here, between(before, track[k + 1]!, 0.5), 0.5);
      before = here;
    }
  }
  return track;
}

/** The offensive line from left to right. */
const LINE: Role[] = ["LT", "LG", "C", "RG", "RT"];
/** Roster positions of men who block, even if one of them is a sixth lineman. */
const BLOCKERS = new Set(["T", "G", "C", "OL", "LS"]);
/** How a man lines up: in the backfield, beside the line, in the slot or outside. */
type Build = "back" | "tight" | "slot" | "wide";
const build = (role: Role): Build => (role === "RB" ? "back" : role === "TE" ? "tight" : role === "WR" ? "wide" : "slot");
/** The least and the most yards from the ball at which a receiver lines up. */
const SPLIT: Record<Exclude<Build, "back">, [least: number, most: number]> = { tight: [5.7, 11], slot: [6.8, 13.5], wide: [9.5, 17.5] };

/** Routes that a back runs straight out of the backfield. For any other he gets around the tackle first, and goes on like a receiver. */
const BACKFIELD: Partial<Record<Route, true>> = { SCREEN: true, SWING: true, "QUICK OUT": true, "TEXAS/ANGLE": true, "SHALLOW CROSS/DRAG": true, "HITCH/CURL": true, WHEEL: true };

/** How far from the middle the ball comes down: for a throw to a side by how the target lines up, and for one to the middle. */
const LANDING: Record<Route, Record<Build | "middle", number>> = {
  "SCREEN": { wide: 12.5, slot: 13.5, tight: 10.8, back: 11.5, middle: 6 },
  "SWING": { wide: 17, slot: 15.5, tight: 14, back: 15, middle: 7 },
  "QUICK OUT": { wide: 20, slot: 16, tight: 13, back: 13.5, middle: 6.8 },
  "TEXAS/ANGLE": { wide: 11, slot: 10.6, tight: 10.2, back: 10.5, middle: 2.8 },
  "SHALLOW CROSS/DRAG": { wide: 12, slot: 11.5, tight: 11.5, back: 11.5, middle: 2.5 },
  "SLANT": { wide: 11.5, slot: 10, tight: 10, back: 11, middle: 4.2 },
  "HITCH/CURL": { wide: 15.2, slot: 10.8, tight: 10, back: 10.8, middle: 4.6 },
  "IN/DIG": { wide: 10.8, slot: 10, tight: 10, back: 11, middle: 3 },
  "DEEP OUT": { wide: 21.5, slot: 18.5, tight: 16, back: 18, middle: 6.6 },
  "WHEEL": { wide: 21, slot: 20, tight: 19, back: 20, middle: 7 },
  "CORNER": { wide: 21, slot: 19.5, tight: 17.5, back: 19, middle: 7 },
  "POST": { wide: 11, slot: 10.2, tight: 10, back: 10.8, middle: 3 },
  "GO": { wide: 20.5, slot: 14, tight: 11, back: 20, middle: 5.2 },
};

/**
 * How far from the middle a receiver lines up to run this route to `spot`, on the side of the result's sign. `width` is how much of the
 * route's usual width there is time for, up to 1.
 */
function lineUpFor(route: Route, spot: Spot, kind: Exclude<Build, "back">, time: number, width: number): number {
  const out = Math.sign(spot.y);
  const wide = Math.abs(spot.y);
  const [least, usual] = SPLIT[kind];
  // For a throw to the middle a tight end stays near the line.
  const most = kind === "tight" && wide < 8 ? 8 : usual;
  const from = (yards: number) => out * clamp(yards, least, most);
  /** Inside of the spot, with room to break out. */
  const inside = (yards: number) => from(wide - Math.max(3.6, yards * width));
  switch (route) {
    case "SCREEN": return from(wide + (kind === "wide" ? 4 : -4.5) * width);
    case "SWING": return inside(8);
    case "QUICK OUT": return inside(7);
    case "TEXAS/ANGLE": return from(wide + 3 * width);
    // With enough time he comes from the other side of the field, else from the outside in.
    case "SHALLOW CROSS/DRAG": {
      const across = (time * width - 1) * 6.3 - wide;
      const near = Math.min(least, 7.8);
      return wide < 8 ? from(clamp((time * width - 0.9) * 5, 6, 17)) : across > near ? -out * clamp(across, near, kind === "wide" ? 12 : 9) : from(wide + 8 * width);
    }
    case "SLANT": return from(wide + clamp((spot.x - 2) * 1.15 + 1.5, 4.5, 11) * width);
    // A tight end leaves on the outside of whoever covers him.
    case "HITCH/CURL": return from(wide + (kind === "tight" ? -3 : 0.9));
    case "IN/DIG": return from(wide + 9.5 * width);
    case "DEEP OUT": return inside(8);
    case "WHEEL": return inside(9.5);
    case "CORNER": return inside(clamp(spot.x * 0.4, 3, 9.5));
    case "POST": return from(wide + clamp(spot.x * 0.4, 3, 10) * width);
    case "GO": return from(wide - 4);
  }
}

/** The shape of the route from where he lines up to `to`. Nobody runs deeper than `far`. A back leaves on the side `out`. With less `width` he cuts corners. */
function shape(route: Route, from: Spot, to: Spot, far: number, width = 1, out = Math.sign(from.y) || Math.sign(to.y) || 1): Corner[] {
  const start: Corner = [from.x, from.y];
  const end: Corner = [to.x, to.y];
  const back = from.x < -3;
  const { x, y } = to;
  // Out-breaking routes to the middle start next to the line, and go inside first.
  const stem = width < 0.6 || out * (y - from.y) > 3.5 ? from.y : y - out * 5.5;
  // A back leaves around the tackle and whoever he blocks.
  const corner: Corner = [Math.max(from.x, -4) + 0.3, out * 7.2, 2.2];
  // Or, when he stays in the middle, between the guard and the tackle.
  const through: Corner[] = [[-2.8, out * 2.6, 1], [0.8, out * 3.1, 1.5]];
  /** To a place behind the line he doesn't go in front of it first. */
  const flat: Corner = [mix(from.x, x, 0.35), out * Math.min(5.5, Math.abs(y) * 0.6), 2];
  switch (route) {
    case "SCREEN":
      if (back) return width < 0.6 ? [start, flat, end] : [start, [from.x + 0.9, out * 2.6, 0.5], [Math.min(x, -3) - 2, out * 6, 2], end];
      return Math.abs(y) > Math.abs(from.y) ? [start, [Math.min(x, -1.5), from.y + out * 1.5, 1], end] : [start, [from.x + 1.4, from.y, 0.5], end];
    case "SWING":
      if (back) return width < 0.6 ? [start, flat, end] : [start, [Math.min(from.x, x) - 0.3, out * 6, 2.5], [mix(from.x, x, 0.5), y - out * 4, 3], end];
      return [start, [Math.min(-2.5, x), from.y + out * 2.5, 2], end];
    case "QUICK OUT":
      if (back) return Math.abs(y) < 9 ? [start, [corner[0], out * 6, 2], end] : [start, [corner[0], out * 6.4, 2], [x, y - out * 4, 2], end];
      return [start, [Math.max(Math.min(x + 0.4, far), from.x + 0.8), stem, mix(2.6, 0.9, width)], end];
    case "TEXAS/ANGLE": {
      const deep = clamp(x * 0.5, 0.6, 3.5);
      if (back) return x < 1 && width < 0.6 ? [start, flat, end] : [start, corner, [deep, out * 9.6, 0.7], end];
      return [start, [deep, from.y + out * 2.5, 0.7], end];
    }
    case "SHALLOW CROSS/DRAG": {
      if (back && x < 1) return [start, flat, end];
      // Behind the line is no way through, so he crosses in front of it first.
      const deep = Math.max(1.8, x * 0.75);
      const crosses = out * y < 0;
      const first: Corner[] = back ? [...through, [Math.max(deep, 2.4), out * 1.6, 1.5]] : [[deep, from.y - out * 1.5, 1.6]];
      return x < 1.5 && crosses ? [start, ...first, [deep, y + out * 5, 1.5], end] : [start, ...first, end];
    }
    case "SLANT": return [start, [clamp(x * 0.4, from.x + 0.8, 3.5), from.y, 0.7], end];
    case "HITCH/CURL": {
      const deep = Math.min(far, Math.max(x + mix(0.8, 2.4, width), from.x + 2.2));
      if (back) return x < 1 ? [start, flat, [Math.min(x + 1.2, deep), y - out * 0.6, 0.5], end] : [start, ...(Math.abs(y) < 9 ? through : [corner]), [Math.max(deep, 1.6), y - out * 0.3, 0.6], end];
      return [start, [deep, y + out * 0.9, 0.5], end];
    }
    case "IN/DIG": return [start, [Math.min(far, Math.max(x + 0.5, from.x + 1.2)), from.y, mix(3, 1.1, width)], end];
    case "DEEP OUT": return [start, [x * 0.5, mix(from.y, stem, 0.4), 3], [Math.min(far, Math.max(x + 1, from.x + 1.2)), stem, mix(2.6, 1, width)], end];
    case "WHEEL": {
      if (x < 2.5) return [start, back ? [corner[0], out * 6.4, 2] : [from.x + 0.6, from.y + out * 2, 1], end];
      return [start, back ? [corner[0], out * 6.4, 2] : [0.4, from.y + out, 1], [1.6, y - out * 1.2, 3], end];
    }
    case "CORNER": return [start, [Math.max(x - 11, x * 0.55, from.x + 1), stem, 1], end];
    case "POST": return [start, [Math.max(x - 13, x * 0.5, from.x + 1), from.y, 1.4], end];
    case "GO": return [start, [x * 0.4, mix(from.y, y, 0.2) + out * 0.3, 6], end];
  }
}

interface Offense {
  starts: Spot[];
  /** Left to right. */
  line: number[];
  /** Everyone who may catch the ball. */
  eligible: number[];
  /** Those in the backfield, without the passer. */
  backfield: number[];
}

/** Where the offense lines up, around a target who starts at `target` or, if that has no place yet, in the backfield on `side`. */
function lineUpOffense(play: Play, target: Spot | null, side: number): Offense {
  const { attackers, formation, passer } = play;
  const starts: Spot[] = attackers.map(() => ({ x: 0, y: 0 }));
  const all = attackers.map((_, i) => i);
  const role = (i: number) => attackers[i]!.role;
  const line = LINE.map((place) => all.find((i) => role(i) === place)!);
  line.forEach((man, i) => { starts[man] = { x: i === 2 ? -0.5 : -1, y: (i - 2) * 1.65 }; });

  const under = formation === "UNDER CENTER";
  starts[passer] = { x: under ? -1.25 : formation === "PISTOL" ? -4 : -5, y: 0 };

  const sides = new Map([[-1, [] as number[]], [1, [] as number[]]]);
  const strong = luck(play, 1) < 0.5 ? -1 : 1;
  const thinner = () => { const extra = sides.get(-1)!.length - sides.get(1)!.length; return extra === 0 ? strong : extra > 0 ? 1 : -1; };
  const outside = (where: number) => sides.get(where)!.some((i) => role(i) === "WR");
  if (target) sides.get(Math.sign(target.y))!.push(play.target);
  // One goes outside on each side, if there are that many. Then the tight ends and the men in the slot fill up the thinner side.
  const receivers = all.filter((i) => ["WR", "TE", "SL"].includes(role(i)) && i !== play.target);
  for (const place of ["WR", "TE", "SL"]) for (const man of receivers) {
    if (role(man) === place) sides.get(place === "WR" && outside(-1) !== outside(1) ? (outside(-1) ? 1 : -1) : thinner())!.push(man);
  }

  for (const [where, men] of sides) {
    const his = target && Math.sign(target.y) === where ? Math.abs(target.y) : 0;
    const split = (i: number) => role(i) === "WR" || role(i) === "SL";
    /** The widest of this side, which is the target unless he lines up closer than one of the others would. */
    const widest = (["WR", "SL"] as const).map((place) => (his > 12.5 && role(play.target) === place ? play.target : men.find((i) => i !== play.target && role(i) === place) ?? men.find((i) => role(i) === place))).find((i) => i !== undefined);
    const usual = (i: number) => {
      if (i === play.target) return his;
      if (i === widest) return Math.max(his + 0.1, 12.6 + luck(play, where < 0 ? 2 : 9) * 3.8);
      if (!split(i)) return BLOCKERS.has(attackers[i]!.pos) ? 5.1 : 5.7;
      const slot = 8.8 + luck(play, 3) * 1.4;
      return !his || role(i) === role(play.target) ? slot : role(i) === "WR" ? Math.max(slot, his + 0.1) : role(play.target) === "WR" ? Math.min(slot, his - 0.1) : slot;
    };
    men.sort((a, b) => usual(a) - usual(b));
    // Nobody stands on another's feet. The target has his place, and the others make room for him.
    const wide = men.map(usual);
    const room = (i: number) => (split(men[i]!) || split(men[i + 1]!) ? 2.7 : 1.7);
    const fixed = Math.max(0, men.indexOf(play.target));
    wide[fixed] = Math.max(wide[fixed] ?? 0, 5.1 + fixed * 1.8);
    for (let i = fixed + 1; i < men.length; i++) wide[i] = Math.max(wide[i]!, wide[i - 1]! + room(i - 1));
    for (let i = fixed - 1; i >= 0; i--) wide[i] = Math.min(wide[i]!, Math.max(5.1 + i * 1.8, wide[i + 1]! - room(i)));
    // The one at the end of the line is beside the tackle, or the widest.
    const end = men.findIndex((i, at) => !split(i) && wide[at]! < 7);
    men.forEach((man, i) => { starts[man] = { x: i === (end < 0 ? men.length - 1 : end) ? -0.9 : -1.9, y: where * wide[i]! }; });
  }

  // Whoever isn't a halfback stands in front of him, if there is one.
  const backs = all.filter((i) => role(i) === "RB" && !(target && i === play.target));
  const leads = backs.filter((i) => !["RB", "HB", "WR"].includes(attackers[i]!.pos)).slice(0, Math.max(0, backs.length - 1));
  const halves = backs.filter((i) => !leads.includes(i)).sort((a, b) => Number(b === play.target) - Number(a === play.target));
  let next = target ? strong : -side;
  const flank = (man: number) => { if (man === play.target) return side; next = -next; return -next; };
  for (const man of leads) {
    const which = flank(man);
    starts[man] = attackers[man]!.pos !== "FB" ? { x: -3.1, y: which * 3.3 } : under ? { x: -4.2, y: which * 0.4 } : { x: formation === "PISTOL" ? -4.2 : -3.7, y: which * 2 };
  }
  let first = 0;
  halves.forEach((man, i) => {
    // Two of them stand on different sides.
    const which = i === 1 ? -first : flank(man);
    first ||= which;
    const pair = halves.length > 1;
    starts[man] = i > 1 ? { x: -6.9, y: which * 2.4 } : formation === "SHOTGUN" ? { x: -5.1, y: which * 1.9 } : { x: (under ? -6.7 : -7) + Number(pair), y: which * (pair ? 1.7 : 0.2) };
  });
  const backfield = [...leads, ...halves];
  return { starts, line, eligible: [...backfield, ...sides.get(-1)!, ...sides.get(1)!].filter((i) => !BLOCKERS.has(attackers[i]!.pos)), backfield };
}

/** The defensive line, from the offense's left to its right. */
const FRONT: Role[] = ["RDE", "RDT", "NT", "LDT", "LDE"];
/** How far from the middle each of them may intercept a ball that was thrown to a side. */
const RANGE: Record<Unit, number> = { corner: Infinity, nickel: 19, safety: 17, backer: 12.5, lineman: 9.6 };

/** Deep zones: middle, half of the width, depth. Those marked are for the safeties, and the others for the corners. */
const DEEP: Record<Coverage, [y: number, reach: number, depth: number, safety: boolean][]> = {
  COVER_0: [],
  COVER_1: [[0, 13, 17, true]],
  COVER_2: [[-12.5, 13, 17, true], [12.5, 13, 17, true]],
  "2_MAN": [[-12.5, 13, 17, true], [12.5, 13, 17, true]],
  COVER_3: [[-17.5, 9, 14.5, false], [0, 9, 17, true], [17.5, 9, 14.5, false]],
  COVER_4: [[-19, 7, 13.5, false], [-6.5, 7, 14, true], [6.5, 7, 14, true], [19, 7, 13.5, false]],
  COVER_6: [[-12.5, 13, 17, true], [6.5, 7, 14, true], [19, 7, 13.5, false]],
  COVER_9: [[-19, 7, 13.5, false], [-6.5, 7, 14, true], [12.5, 13, 17, true]],
};
const MAN: Partial<Record<Coverage, true>> = { COVER_0: true, COVER_1: true, "2_MAN": true };

/** Short zones for so many men, from the outside in. */
function shortZones(coverage: Coverage, men: number): Spot[] {
  const flat = 5.5;
  const zones: Corner[] =
    coverage === "COVER_2" ? [[flat, -19], [flat, 19], [10, -6.5], [10, 6.5], [12, 0], [7, -12], [7, 12], [4, 0]]
    : coverage === "COVER_6" ? [[flat, -19], [8, 13], [10, -6], [10, 3.5], [6, 0], [5, 8]]
    : coverage === "COVER_9" ? [[flat, 19], [8, -13], [10, 6], [10, -3.5], [6, 0], [5, -8]]
    : men === 1 ? [[9, 0]]
    : men === 2 ? [[8, -7], [8, 7]]
    : men === 3 ? [[7.5, -12.5], [7.5, 12.5], [9.5, 0]]
    : [[7, -14], [7, 14], [10, -4.8], [10, 4.8], [5, 0], [5, -9], [5, 9], [4, 2]];
  return zones.slice(0, men).map(([x, y]) => ({ x, y }));
}

/** What there is to cover, by who does it best: how much it goes against the others to have it, in yards that they would rather run. */
const UNFIT: Record<"deep" | "wide" | "slot" | "hook" | "tight" | "back" | "free", Record<Unit, number>> = {
  deep: { safety: 0, nickel: 15, corner: 45, backer: 30, lineman: 200 },
  wide: { corner: 0, nickel: 25, safety: 40, backer: 70, lineman: 200 },
  slot: { nickel: 0, safety: 12, corner: 25, backer: 25, lineman: 150 },
  hook: { backer: 0, nickel: 3, safety: 10, corner: 45, lineman: 45 },
  tight: { safety: 0, backer: 5, nickel: 15, corner: 45, lineman: 80 },
  back: { backer: 0, safety: 12, nickel: 20, corner: 60, lineman: 45 },
  free: { safety: 0, backer: 4, nickel: 25, corner: 70, lineman: 60 },
};
interface Task { job: Job; asks: keyof typeof UNFIT; /** Where it is, across the field. */ y: number }

/** Gives each man one of the tasks, of which there are at least as many, so that together it costs as little as it can. */
function share(men: number[], tasks: Task[], cost: (man: number, task: Task) => number): Task[] {
  const known = new Map<number, [cost: number, tasks: Task[]]>();
  /** For the men from this one on. The bits of `taken` are the tasks that others have. */
  const best = (at: number, taken: number): [cost: number, tasks: Task[]] => {
    if (at === men.length) return [0, []];
    const found = known.get(taken);
    if (found) return found;
    let least: [number, Task[]] = [Infinity, []];
    tasks.forEach((task, i) => {
      if (taken & (1 << i)) return;
      const [rest, others] = best(at + 1, taken | (1 << i));
      const all = rest + cost(men[at]!, task);
      if (all < least[0]) least = [all, [task, ...others]];
    });
    known.set(taken, least);
    return least;
  };
  return best(0, 0)[1];
}

interface Defense { starts: Spot[]; jobs: Job[]; rushing: number[] }

/** Who does what against this offense, and where he lines up for it. `staying` are the eligible men who block, and `scripts` where the others run. */
function lineUpDefense({ play, setup, thief, far, side: throwSide }: Scene, { offense, spot, ball }: Plan, staying: number[], scripts: Tracks): Defense {
  const { defenders, box } = play;
  const all = defenders.map((_, i) => i);
  const role = (i: number) => defenders[i]!.role;
  const unit = (i: number) => unitOf(role(i));
  /** Safeties by trade are safeties, unless they played corner. */
  const kind = (i: number): Unit => (unit(i) !== "corner" && ["FS", "SS", "S"].includes(defenders[i]!.pos) ? "safety" : unit(i));
  const jobs: Job[] = defenders.map(() => ({ kind: "rush" }));
  const starts: Spot[] = defenders.map(() => ({ x: 1.1, y: 0 }));

  // The line rushes first, from the inside out, and corners and the safeties whom the coverage needs last. Who intercepts the ball covers, unless he is a
  // lineman and it comes down behind the line. Of those who are alike, the first is one who does it by trade.
  const order = ["DT", "NT", "DL", "DE", "OLB", "LB", "ILB", "MLB", "SS", "S", "DB", "CB", "FS"];
  const needed = all.filter((i) => unit(i) === "safety").sort((a, b) => order.indexOf(defenders[b]!.pos) - order.indexOf(defenders[a]!.pos)).slice(0, DEEP[setup.coverage].filter(([, , , safety]) => safety).length);
  const willing = (i: number) => {
    const { pos } = defenders[i]!;
    if (i === thief) return unit(i) === "lineman" && spot.x < 1 ? -1 : 1e4;
    const turn = needed.includes(i) ? 6 : { lineman: Number(role(i).endsWith("E")), backer: 2, safety: 3, nickel: 4, corner: 5 }[unit(i)];
    return turn * 100 + (order.indexOf(pos) + order.length) % order.length;
  };
  const rushing = [...all].sort((a, b) => willing(a) - willing(b) || a - b).slice(0, clamp(setup.rushers, 1, 11));
  const covering = all.filter((i) => !rushing.includes(i));

  /** Where they stand who go out for a pass, the widest first. */
  const at = offense.starts;
  const out = offense.eligible.filter((i) => !offense.backfield.includes(i)).sort((a, b) => Math.abs(at[b]!.y) - Math.abs(at[a]!.y));
  const widest = (side: number) => out.find((i) => at[i]!.y * side > 0);
  const nickels = all.filter((i) => unit(i) === "nickel").sort((a, b) => Number(b === thief) - Number(a === thief));
  // Those in the slot go to the receivers there first, and to the side of the throw before the other. Who made an interception was on that side.
  const inner = out.filter((i) => i !== widest(-1) && i !== widest(1));
  const pull = (i: number) => Number(at[i]!.y * throwSide > 0) + (Math.abs(at[i]!.y) > 7 && nickels.every((man) => man !== thief) ? 2 : 0);
  inner.sort((a, b) => pull(b) - pull(a));
  /** A corner stands over the widest man of his side, or outside of a lone tight end. */
  const wing = (side: number) => { const wide = Math.abs(at[widest(side) ?? -1]?.y ?? 0); return side * (wide > 8 ? wide - 0.7 : Math.max(8, wide + 2.3)); };
  /** Those in the slot stand over the men there, or beside a tight end. */
  const slot = (i: number) => { const y = at[inner[nickels.indexOf(i)] ?? -1]?.y ?? 0; return Math.abs(y) > 7 ? y - Math.sign(y) * 0.7 : (Math.sign(y) || throwSide * (nickels.indexOf(i) % 2 ? -1 : 1)) * 7.6; };
  /** Where each of them plays, across the field. */
  const home = all.map((i) => (role(i) === "LCB" ? 15 : role(i) === "RCB" ? -15 : unit(i) === "nickel" ? slot(i) : 0));

  const tasks: Task[] = DEEP[setup.coverage].map(([y, reach, depth, safety]) => ({ job: { kind: "deep", spot: { x: Math.min(depth, far - 1), y }, reach }, asks: safety ? "deep" : "wide", y }));
  const left = Math.max(0, covering.length - tasks.length);
  if (MAN[setup.coverage]) {
    const place = (i: number) => (offense.backfield.includes(i) ? "back" : Math.abs(at[i]!.y) < 7.5 ? "tight" : i === widest(Math.sign(at[i]!.y)) ? "wide" : "slot");
    // If there are too few to cover everybody, it is a back or a tight end who is left alone.
    const worth = (i: number) => (i === play.target ? 4 : staying.includes(i) ? 0 : { wide: 3, slot: 2, tight: 1, back: 1 }[place(i)]);
    const marks = [...offense.eligible].sort((a, b) => worth(b) - worth(a)).slice(0, left);
    tasks.push(...marks.map((man): Task => ({ job: { kind: "man", man }, asks: place(man), y: at[man]!.y })));
    for (const y of [0, -5, 5, -9, 9].slice(0, left - marks.length)) tasks.push({ job: { kind: "under", spot: { x: y ? 5 : 8, y }, reach: 7 }, asks: "free", y });
  } else for (const zone of shortZones(setup.coverage, left)) {
    const wide = Math.abs(zone.y);
    tasks.push({ job: { kind: "under", spot: zone, reach: wide > 11 ? 8 : 6 }, asks: wide > 16 ? "wide" : wide > 11 ? "slot" : wide > 6 ? "hook" : "back", y: zone.y });
  }
  // The free safety stays deep before another one does, then any safety by trade, then a corner.
  const deep = (i: number) => (defenders[i]!.pos === "FS" ? 0 : kind(i) === "safety" ? 2 : defenders[i]!.pos === "CB" ? 20 : 40);
  share(covering, tasks, (i, task) => UNFIT[task.asks][unit(i)] + Math.abs(home[i]! - task.y) + (task.asks === "deep" ? deep(i) : 0)).forEach((task, i) => { jobs[covering[i]!] = task.job; });

  if (covering.includes(thief)) {
    // Of the jobs that men of his kind have, he gets the one that has him closest to the ball. So a corner who made it on the other side played there.
    // Between the corners he also trades with the others, but not for a deep zone, and only if that helps.
    const short = (i: number) => kind(i) !== "corner" && jobs[i]!.kind !== "deep";
    const off = (i: number) => {
      const job = jobs[i]!;
      if (job.kind === "rush") return Infinity;
      const from = job.kind === "man" ? { x: 5, y: at[job.man]!.y } : job.spot;
      const to = job.kind === "man" ? (job.man === play.target ? spot : scripts[job.man]?.at(-1) ?? from) : { x: job.kind === "deep" ? Math.max(from.x, spot.x) : from.x, y: from.y };
      // He has to be able to get there from where that has him line up.
      return gap(to, spot) + Math.max(0, gap(from, spot) - 6 * ball) * 4 + (kind(i) === kind(thief) ? 0 : 4);
    };
    const other = covering.filter((i) => (kind(i) === kind(thief) ? kind(i) !== "corner" || setup.side !== "middle" : short(i) && short(thief))).reduce((best, i) => (off(i) < off(best) ? i : best), thief);
    [jobs[thief], jobs[other]] = [jobs[other]!, jobs[thief]!];
    [home[thief], home[other]] = [home[other]!, home[thief]!];
  }
  const across = (i: number) => { const job = jobs[i]!; return job.kind === "rush" ? 0 : job.kind === "man" ? at[job.man]!.y : job.spot.y; };

  // The line, with those of it who don't rush this time.
  const front = all.filter((i) => unit(i) === "lineman").sort((a, b) => FRONT.indexOf(role(a)) - FRONT.indexOf(role(b)));
  const spread = [0, 0, 2, 4.4, 5.1, 5.7, 6.3, 6.9, 7.5][Math.min(front.length, 8)]!;
  front.forEach((man, i) => {
    const y = front.length > 1 ? mix(-spread, spread, i / (front.length - 1)) : 0;
    starts[man]!.y = front.length === 4 && Math.abs(y) < spread ? Math.sign(y) * 1.6 : y;
    // Inside of a tight end, who has to get past him.
    if (Math.abs(y) > 4.3 && out.some((other) => Math.abs(at[other]!.y - y) < 1.8)) starts[man]!.y = Math.sign(y) * 4.2;
  });
  if (front.includes(thief) && setup.side !== "middle") {
    // He made it on the side it went to.
    const end = role(thief).endsWith("E");
    const other = front.filter((i) => role(i).endsWith("E") === end).reduce((best, i) => (gap(starts[i]!, spot) < gap(starts[best]!, spot) ? i : best), thief);
    [starts[thief], starts[other]] = [starts[other]!, starts[thief]!];
  }

  // As many stand in the box behind them as were counted. Those who cover farthest outside leave it first, and safeties who aren't deep come into it before
  // the men in the slot.
  const outside = (i: number) => jobs[i]!.kind === "man" && Math.abs(across(i)) > 7.5;
  const backers = all.filter((i) => unit(i) === "backer" && jobs[i]!.kind !== "deep").sort((a, b) => Number(jobs[a]!.kind !== "rush") - Number(jobs[b]!.kind !== "rush") || Math.abs(across(a)) - Math.abs(across(b)));
  const later = (i: number) => Number(unit(i) === "nickel") * 2 + Number(outside(i));
  const spare = all.filter((i) => (unit(i) === "safety" || unit(i) === "nickel") && jobs[i]!.kind !== "deep").sort((a, b) => later(a) - later(b));
  const near = [...backers, ...spare].slice(0, box === null ? backers.length : Math.max(0, box - front.length));
  const [edge, row] = [near.filter((i) => later(i) > 0), near.filter((i) => later(i) === 0).sort((a, b) => across(a) - across(b) || a - b)];
  const depth = (i: number) => (unit(i) === "safety" ? 5.6 : jobs[i]!.kind === "rush" ? 3.6 : 4.6);
  const second = [0, 0, 1.9, 3.7, 4.8, 5.4][Math.min(row.length, 5)]!;
  row.forEach((man, i) => { starts[man] = { x: depth(man), y: row.length > 1 ? mix(-second, second, i / (row.length - 1)) : clamp(across(man) * 0.3, -1.5, 1.5) }; });
  // Whoever has to get out to the slot is at the edge of it.
  for (const man of edge) starts[man] = { x: depth(man), y: (Math.sign(outside(man) ? across(man) : home[man]!) || 1) * 5.9 };

  let blitzers = Number(luck(play, 4) < 0.5);
  for (const man of all) {
    if (front.includes(man) || near.includes(man)) continue;
    const [job, who] = [jobs[man]!, unit(man)];
    const y = across(man);
    const side = Math.sign(home[man]! || y) || (blitzers++ % 2 ? 1 : -1);
    // The deep zones at the sidelines are covered from where a corner stands.
    if (job.kind === "deep") starts[man] = Math.abs(y) > 14 ? { x: 7, y: wing(Math.sign(y)) } : { x: Math.min(12 + luck(play, 20 + man) * 1.5, far - 4), y: clamp(y * 0.85, -7.5, 7.5) };
    else if (job.kind === "man") {
      const tight = Math.abs(y) < 7.5;
      // Over his man, a little inside. Safeties watch tight ends and backs from farther away.
      starts[man] = !tight ? { x: who === "corner" ? (luck(play, 30 + man) < 0.45 ? 2.2 : 5.5) : 4.8, y: y - Math.sign(y) * 0.7 } : who === "corner" ? { x: 5, y: wing(side) } : { x: who === "safety" ? 7.4 : 5, y: side * Math.max(7.2, Math.abs(y) + 1.4) };
    } else if (who === "corner") starts[man] = { x: job.kind === "rush" ? 3 : 5, y: wing(side) };
    else if (who === "safety" && job.kind === "under") {
      // Inside of the corner.
      const most = Math.min(9, Math.abs(wing(Math.sign(y) || side)) - 2.2);
      starts[man] = { x: 7.5, y: clamp(y * 0.9, -most, most) };
    } else starts[man] = { x: job.kind !== "rush" ? 5 : who === "safety" ? 5.5 : 3.3, y: who === "nickel" ? home[man]! || side * 7.6 : side * (job.kind === "rush" ? 7.2 : 7.6) };
  }
  for (const start of starts) start.x = Math.min(start.x, Math.max(far - 1.5, 2));

  // Two jobs can ask for the same place.
  for (let round = 0; round < 12; round++) {
    for (const a of all) for (const b of all) {
      if (a >= b || gap(starts[a]!, starts[b]!) >= 1.7) continue;
      const [first, second] = starts[a]!.y < starts[b]!.y || (starts[a]!.y === starts[b]!.y && a < b) ? [a, b] : [b, a];
      const move = (1.75 - Math.abs(starts[a]!.y - starts[b]!.y)) / 2;
      if (front.includes(first) !== front.includes(second)) { starts[front.includes(first) ? second : first]!.x += 0.6; continue; }
      starts[first]!.y = clamp(starts[first]!.y - move, -EDGE, EDGE);
      starts[second]!.y = clamp(starts[second]!.y + move, -EDGE, EDGE);
    }
  }
  return { starts, jobs, rushing: rushing.sort((a, b) => a - b) };
}

/** Which blocker takes which rusher, both from left to right, so that no two cross. -1 is nobody. */
function matchUp(rushers: Spot[], blockers: Spot[]): number[] {
  const best = (r: number, b: number): [cost: number, match: number[]] => {
    if (r === rushers.length) return [0, []];
    const [without, rest] = best(r + 1, b);
    let found: [number, number[]] = [without + 100, [-1, ...rest]];
    for (let i = b; i < blockers.length; i++) {
      const [cost, match] = best(r + 1, i + 1);
      const total = cost + Math.abs(rushers[r]!.y - blockers[i]!.y) + Math.max(0, -3 - blockers[i]!.x) * 0.5;
      if (total < found[0]) found = [total, [i, ...match]];
    }
    return found;
  };
  return best(0, 0)[1];
}

/** One step towards an aim, within what a man can do. */
function steer(body: Body, aim: Aim, shove: Spot, step: number) {
  const [dx, dy] = [aim.x - body.x, aim.y - body.y];
  const far = Math.hypot(dx, dy);
  const speed = Math.min(aim.top, Math.sqrt(2 * 6 * far), far / 0.22);
  let vx = (far > 1e-6 ? (dx / far) * speed : 0) + (aim.vx ?? 0);
  let vy = (far > 1e-6 ? (dy / far) * speed : 0) + (aim.vy ?? 0);
  const wanted = Math.hypot(vx, vy);
  if (wanted > aim.top) { vx *= aim.top / wanted; vy *= aim.top / wanted; }
  // Not running into somebody comes before getting there.
  const [push, most] = [Math.hypot(shove.x, shove.y), 20];
  const [sx, sy] = push > most ? [(shove.x * most) / push, (shove.y * most) / push] : [shove.x, shove.y];
  let ax = (vx - body.vx) / 0.12;
  let ay = (vy - body.vy) / 0.12;
  const hard = Math.hypot(ax, ay);
  if (hard > 10) { ax *= 10 / hard; ay *= 10 / hard; }
  ax += sx; ay += sy;
  body.vx += ax * step;
  body.vy += ay * step;
  const now = Math.hypot(body.vx, body.vy);
  if (now > aim.top + 0.3) { const slower = Math.max(aim.top + 0.3, now - 12 * step) / now; body.vx *= slower; body.vy *= slower; }
}

interface Meeting { places: Spot[]; /** Speeds he may have when he is there. */ speeds: Spot[]; last: number; top: number; /** Whom he must not run into on the way. */ others: Spot[][] }

/**
 * Leaves the track a man would have run by himself for a smooth curve that has him at one of the places at step `last`.
 * He leaves as late as he can without having to run harder than people do. If even from the snap that is too late, he lines up closer.
 */
function meet(track: Spot[], { places, speeds, last, top, others }: Meeting, step: number): Spot[] {
  /** Null if it costs more than `limit`. */
  const curve = (from: Spot, going: Spot, k: number, place: Spot, speed: Spot, limit = Infinity) => {
    const time = (last - k) * step;
    // Along such a curve the acceleration changes evenly, so the most of it is at one of the ends.
    const [dx, dy] = [place.x - from.x, place.y - from.y];
    const push = Math.max(
      Math.hypot((6 * dx) / time ** 2 - (4 * going.x + 2 * speed.x) / time, (6 * dy) / time ** 2 - (4 * going.y + 2 * speed.y) / time),
      Math.hypot((-6 * dx) / time ** 2 + (2 * going.x + 4 * speed.x) / time, (-6 * dy) / time ** 2 + (2 * going.y + 4 * speed.y) / time),
    );
    const cheapest = Math.max(0, push - 11) * 3 + Math.max(0, push - 7) * 0.15 + time * 0.6;
    if (cheapest >= limit) return null;
    const spots: Spot[] = [];
    let [fastest, close] = [0, 0];
    for (let i = 0; i <= last - k; i++) {
      const u = i / (last - k);
      const [a, b, c, d] = [1 + u * u * (2 * u - 3), time * u * (1 + u * (u - 2)), u * u * (3 - 2 * u), time * u * u * (u - 1)];
      const spot = { x: a * from.x + b * going.x + c * place.x + d * speed.x, y: a * from.y + b * going.y + c * place.y + d * speed.y };
      if (i) fastest = Math.max(fastest, gap(spot, spots[i - 1]!) / step);
      if (i % 2 === 0) for (const other of others) close = Math.max(close, 0.9 - gap(spot, other[k + i] ?? other.at(-1)!));
      spots.push(spot);
    }
    const hard = Math.max(0, fastest - top) * 3 + Math.max(0, push - 11);
    return { hard, spots, cost: cheapest + Math.max(0, fastest - top) * 9 + close * 8 };
  };
  let best: { cost: number; hard: number; spots: Spot[]; k: number } | undefined;
  const least = Math.min(last - 2, Math.round(0.4 / step));
  for (let k = last - least; k >= 0; k -= k > 3 ? 3 : 1) {
    const here = track[k]!;
    const before = track[k - 1] ?? here;
    const going = k ? { x: (track[k + 1]!.x - before.x) / (2 * step), y: (track[k + 1]!.y - before.y) / (2 * step) } : { x: 0, y: 0 };
    places.forEach((place, i) => {
      for (const speed of speeds) {
        const found = curve(here, going, k, place, speed, (best?.cost ?? Infinity) - i * 0.12);
        if (found && (!best || found.cost + i * 0.12 < best.cost)) best = { ...found, cost: found.cost + i * 0.12, k };
      }
    });
  }
  if (best!.hard > 2) {
    const start = track[0]!;
    const { hard, spots } = places.flatMap((place) => speeds.map((speed) => {
      for (let share = 0; ; share += 0.05) {
        const from = { x: Math.max(1.6, mix(start.x, place.x, share)), y: mix(start.y, place.y, share) };
        const found = curve(from, { x: 0, y: 0 }, 0, place, speed)!;
        if (found.hard <= 0 || share >= 1) return { ...found, hard: found.hard + share * 5 };
      }
    })).reduce((a, b) => (b.hard < a.hard ? b : a));
    if (hard < best!.hard + 5) return spots;
  }
  return [...track.slice(0, best!.k), ...best!.spots];
}

/** What is asked for, and what follows from it for everything below. */
interface Scene {
  play: Play;
  setup: ThrowSetup;
  separation: number;
  /** Only the throw as it was made has a result to show. */
  real: boolean;
  caught: boolean;
  stolen: boolean;
  /** Who intercepted it, or -1 for nobody or if that isn't known. */
  thief: number;
  /** Seconds. */
  release: number;
  /** How far upfield and downfield anyone may be. */
  near: number;
  far: number;
  /** Which side the ball goes to. A throw to the middle comes down a little to this side of it. */
  side: number;
  /** How the target lines up. */
  kind: Build;
  inside(spot: Spot): Spot;
}

function readScene(play: Play, setup: ThrowSetup, separation: number): Scene {
  const { situation, result } = play;
  const real = (Object.keys(setup) as (keyof ThrowSetup)[]).every((key) => setup[key] === play.setup[key]);
  const caught = real && result.complete;
  const near = situation.yardsToEndZone - 110 + 0.4;
  const far = situation.yardsToEndZone + 9.6;
  const stolen = real && !caught && result.intercepted;
  return {
    play, setup, separation, real, caught, stolen, near, far,
    thief: stolen ? result.interceptor ?? -1 : -1,
    // The snap has to reach him first.
    release: Math.max(setup.timeToThrow, 0.7),
    side: setup.side === "left" ? -1 : setup.side === "right" ? 1 : luck(play, 5) < 0.5 ? -1 : 1,
    kind: build(play.attackers[play.target]!.role),
    inside: (spot) => ({ x: clamp(spot.x, near, far), y: clamp(spot.y, -EDGE, EDGE) }),
  };
}

/** What can be given up to have the target there when the ball is. */
interface Way {
  /** Whether he takes the play-action fake himself. */
  fakes: boolean;
  /** Whether a back lines up as a receiver. */
  flexed: boolean;
  /** How much of the route's usual width there is time for, up to 1. */
  width: number;
}

/** The offense's part up to the catch. How it lines up and what the others run doesn't depend on how it ends. */
interface Plan {
  way: Way;
  /** Where the ball comes down. */
  spot: Spot;
  /** Where the target is by then. The same, unless somebody else has the ball. */
  place: Spot;
  kind: Build;
  offense: Offense;
  corners: Corner[];
  path: Path;
  /** Which way the target runs when he gets there, and how fast at most. */
  heading: number;
  endSpeed: number;
  /** When a throw at the usual speed gets there, and when the target can. */
  ball: number;
  soonest: number;
  /** For a play-action fake: who gets it, when, and where he passes the passer. */
  fake: { man: number; time: number; pass: Corner } | null;
  passer(step: number, count: number): Spot[];
}

function planThrow(scene: Scene, way: Way): Plan {
  const { fakes, flexed, width } = way;
  const { play, setup, separation, release, stolen, thief, near, far, side, inside } = scene;
  const { situation, formation, passer, target, result } = play;
  const { route } = setup;
  const middle = setup.side === "middle";
  const kind = flexed ? "slot" : scene.kind;
  const back = kind === "back";
  const under = formation === "UNDER CENTER";
  /** The back stands behind the passer, not beside him. */
  const behind = under || formation === "PISTOL";
  /** The side of the passer a back leaves on. A short cross to a side comes from the other one, if there is time. */
  const leaves = route === "SHALLOW CROSS/DRAG" && !middle && setup.airYards >= 1 && release > 2.4 ? -side : side;
  /** To get past the passer for the fake, he starts on the other side, if there is time for the detour. */
  const starting = fakes && release > 2.6 ? -leaves : leaves;

  const x = clamp(setup.airYards, near, far);
  // Routes that break in, and backs, come down nearer to where they start. The others start nearer to where they come down.
  const inward = route === "SLANT" || route === "IN/DIG" || route === "POST";
  // Among the linemen is no place to catch a ball.
  const usual = middle ? (x < 1.5 ? 7 : LANDING[route].middle) : Math.max(10, LANDING[route][kind] + (luck(play, 6) - 0.5) * 2);
  const wide = middle && (inward || back) ? mix(6.8, usual, width) : !middle && back ? mix(10, usual, width) : usual;
  const y = lineUpFor(route, { x, y: side * wide }, back ? "slot" : kind, release + 1, width);
  const offense = lineUpOffense(play, back ? null : { x: -1.9, y }, starting);
  const mate = fakes ? target : offense.backfield.filter((man) => man !== target).at(-1);
  const mateSide = mate === undefined ? 0 : Math.sign(offense.starts[mate]!.y) || 1;
  const fake: Plan["fake"] = situation.playAction && release >= 1.7 && mate !== undefined ? { man: mate, time: behind ? 1 : 0.75, pass: [-4, mateSide * (behind ? 0.85 : 0.1), 0.8] } : null;

  // Linebackers and safeties don't get to the sideline, and linemen not that far.
  const spot: Spot = { x, y: side * Math.min(wide, middle || thief < 0 ? Infinity : RANGE[unitOf(play.defenders[thief]!.role)]) };
  const run = (to: Spot): Corner[] => {
    const start = offense.starts[target]!;
    const corners = back && !BACKFIELD[route] ? [[start.x, start.y], [-3.7, side * 7.2, 2.2], ...shape(route, { x: 0, y }, to, far, width).slice(1)] as Corner[] : shape(route, start, to, far, width, back ? leaves : undefined);
    if (fakes && fake) {
      // From there through the line, or around it.
      if (corners[1]![0] > -3 && Math.abs(corners[1]![1]) < 3) corners.splice(1, 0, fake.pass); else corners.splice(1, route === "SCREEN" ? corners.length - 2 : 1, fake.pass, [-3.4, leaves * 5.6, 2]);
    }
    return corners;
  };
  let place = spot;
  let corners = run(spot);
  if (stolen) {
    const [turnX, turnY] = corners.at(-2)!;
    const turned = { x: turnX, y: turnY };
    const first = thief < 0 ? x >= 15 : ["corner", "nickel", "safety"].includes(unitOf(play.defenders[thief]!.role));
    if (first && route !== "HITCH/CURL" && gap(turned, spot) >= separation + 0.5) {
      // A corner or safety is there first, and the target still on his way.
      place = towards(spot, turned, separation);
      corners[corners.length - 1] = [place.x, place.y];
    } else {
      // Anyone else steps in front of him, as the passer sees it.
      const angle = Math.atan2(spot.y - (situation.outOfPocket ? side * 7 : 0), x + 7);
      const places = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.7, -1.7, 2.3, -2.3].map((by) => ({ x: x + Math.cos(angle + by) * separation, y: spot.y + Math.sin(angle + by) * separation }));
      place = places.find((at) => gap(at, inside(at)) < 1e-9 && (at.x > 1.5 || Math.abs(at.y) > 6.5)) ?? places[0]!;
      corners = run(place);
    }
  }

  const from = offense.starts[passer]!;
  const drop = (under ? clamp(release * 2.9, 0.8, 6.6) : clamp((release - 0.7) * 1.5, 0.3, 2.6)) + (route === "SCREEN" && release > 1.4 ? 1.2 : 0);
  const deepest = Math.max(near + 1, from.x - drop);
  const rollSide = middle ? (luck(play, 7) < 0.5 ? -1 : 1) : side;
  const slide = (luck(play, 8) - 0.5) * 2;
  const aim = (time: number): Aim => {
    if (fake && time < fake.time + 0.1) return behind ? { x: Math.max(near + 1, -4.4), y: -mateSide * 0.65, top: 5 } : { x: from.x - 0.2, y: 0, top: 3 };
    if (situation.outOfPocket && time > Math.min(1, release * 0.45)) return { x: Math.max(near + 1, Math.max(deepest, -7.5) - 0.5), y: rollSide * 11.5, top: 6.3 };
    // With time on his hands he moves around in the pocket.
    const drift = ease((time - 2.2) / 1.2);
    return { x: deepest + drift * 0.8, y: (behind ? -mateSide * 0.9 : 0) * (1 - drift) + slide * drift, top: 5.2 };
  };
  const passerTrack = (step: number, count: number): Spot[] => {
    const body = stand(from);
    for (let k = 1; k <= count; k++) {
      steer(body, aim(k * step), { x: 0, y: 0 }, step);
      body.x += body.vx * step; body.y += body.vy * step;
      body.track.push(inside(body));
    }
    return body.track;
  };

  const before = corners.at(-2)!;
  const heading = Math.atan2(place.y - before[1], place.x - before[0]);
  const [along, across] = [Math.cos(heading), Math.sin(heading)];
  /** The most speed he can still get rid of in this many yards, of which he runs only a share in that direction. */
  const stop = (room: number, share: number, brake = BRAKE) => (share <= 0.05 ? Infinity : Math.sqrt(2 * brake * Math.max(room, 0.05)) / share);
  const gained = result.yards - x;
  const endSpeed = Math.min(
    stop(far - place.x, along), stop(place.x - near, -along), stop(EDGE - Math.sign(across) * place.y, Math.abs(across)),
    // Coming back to the ball he may drift a little before he goes on.
    scene.caught && !result.touchdown ? stop(gained * along < 0 ? 0.7 : Math.abs(gained), Math.abs(along), 11) : Infinity,
    // Not into the man who has the ball.
    stolen ? stop(separation + 1, ((spot.x - place.x) * along + (spot.y - place.y) * across) / Math.max(separation, 0.1), HARD_BRAKE) : Infinity,
  );
  const path = trace(corners);
  const reach = gap(passerTrack(release / 40, 40).at(-1)!, spot);
  return {
    way, spot, place, kind, offense, corners, path, heading, endSpeed, fake,
    ball: release + Math.max(0.35, reach / (16.5 + Math.min(3, reach / 14))),
    soonest: timing(path, { cruise: TOP, to: endSpeed }).at(-1)! + 0.02,
    passer: passerTrack,
  };
}

/** The usual way if the target is there when the ball is. Otherwise as little as possible is given up: some width, then the fake, then a back's place in the backfield. */
function planInTime(scene: Scene): Plan {
  const { play: { situation }, release, kind } = scene;
  const ways = kind !== "back" ? [{ fakes: false, flexed: false }] : [...(situation.playAction && release >= 1.7 ? [{ fakes: true, flexed: false }] : []), { fakes: false, flexed: false }, { fakes: false, flexed: true }];
  /** How many times longer than usual the ball has to stay in the air. */
  const late = ({ ball, soonest }: Plan) => Math.max(1, (soonest - release) / (ball - release));
  let best: Plan | undefined;
  for (const way of ways) {
    for (const width of [1, 0.8, 0.6, 0.4, 0.2]) {
      const plan = planThrow(scene, { ...way, width });
      if (!best || late(plan) < late(best) - 0.02) best = plan;
      if (late(best) < 1.02) return best;
    }
    if (late(best!) < 1.2) break;
  }
  return best!;
}

/** How the target runs his route to be there at `arrival`, and not before. */
function pickPace(scene: Scene, plan: Plan, arrival: number): { path: Path; times: number[] } {
  const { setup: { route }, far, inside } = scene;
  const { path, place, kind, heading, corners } = plan;
  const needed = (pace: Pace, way = path) => timing(way, pace).at(-1)!;
  const slower = (pace: Pace, fastest: number, slowest: number) => -solve((cruise) => needed({ ...pace, cruise: -cruise }), arrival, -fastest, -slowest);
  const deep = route === "GO" || route === "POST" || route === "CORNER" || route === "WHEEL";
  const pace: Pace = { cruise: deep ? 8.2 : 6.8, to: plan.endSpeed };
  const early = arrival - needed(pace);
  if (early < 0) return { path, times: timing(path, { ...pace, cruise: slower(pace, TOP, pace.cruise) }) };

  // Too early, so he leaves later.
  const patience = kind === "tight" ? 0.9 : kind === "slot" ? 0.7 : kind === "wide" ? 0.5 : route === "HITCH/CURL" || route === "SHALLOW CROSS/DRAG" ? 1.2 : 0.3;
  pace.creep = Math.min(early, patience) * 1.2;
  if (needed(pace) > arrival) return { path, times: timing(path, { ...pace, creep: solve((creep) => needed({ ...pace, creep }), arrival, 0, pace.creep) }) };
  // Then he runs slower.
  const slowest = { ...pace, cruise: deep ? 5.5 : kind === "back" ? 3.6 : 4.4 };
  if (needed(slowest) > arrival) return { path, times: timing(path, { ...pace, cruise: slower(pace, pace.cruise, slowest.cruise) }) };
  // What is left he spends beyond the spot and coming back to the ball, or he waits there.
  const beyond = (yards: number): Path => {
    const over = route === "HITCH/CURL" ? { x: place.x + yards * 0.2, y: place.y + Math.sign(place.y) * yards } : { x: place.x + Math.cos(heading) * yards, y: place.y + Math.sin(heading) * yards };
    const kept = inside({ x: Math.min(over.x, far - 0.3), y: clamp(over.y, -24.5, 24.5) });
    return trace([...corners.slice(0, -1), [kept.x, kept.y, 0.8], [place.x, place.y]]);
  };
  const waits = scene.stolen || route === "SCREEN" || route === "SWING" || arrival - needed(slowest) <= 0.5 || needed(slowest, beyond(0.8)) >= arrival;
  const way = waits ? path : beyond(solve((yards) => needed(slowest, beyond(yards)), arrival, 0.8, 7));
  return { path: way, times: timing(way, slowest) };
}

/** What the target does once the ball is there: `leaving` is how he runs then. If it went to somebody else, that depends on him. */
function carryOn(scene: Scene, spot: Spot, leaving: Spot, step: number): { track: Spot[]; finish: Spot; seconds: number } {
  const { play: { result, situation }, real, caught, stolen, near, far, inside } = scene;
  const fast = Math.hypot(leaving.x, leaving.y);
  if (!caught) {
    const seconds = stolen ? 1.6 : real ? 1.3 : 0;
    const track = stolen ? [] : Array.from({ length: Math.max(SPARE, Math.ceil(seconds / step)) }, (_, k) => {
      const rolled = 0.45 * (1 - Math.exp((-(k + 1) * step) / 0.45));
      return inside({ x: spot.x + leaving.x * rolled, y: spot.y + leaving.y * rolled });
    });
    return { track, finish: track.at(-1) ?? spot, seconds };
  }
  // In the end zone he has the room he needs to slow down.
  const x = clamp(result.touchdown ? Math.max(situation.yardsToEndZone + 3, spot.x + (Math.max(0, leaving.x) * fast) / (2 * BRAKE)) : result.yards, near, far - 0.2);
  const run = Math.abs(x - spot.x);
  const [along, across] = [leaving.x / (fast || 1), leaving.y / (fast || 1)];
  // Running across the field, he needs some of it to stop.
  const glide = across * Math.min(4.5, fast ** 2 / (2 * BRAKE));
  const bend = run > 4 ? Math.sign(leaving.y || spot.y) * Math.min(5, run * 0.15) : 0;
  const finish = { x, y: clamp(spot.y + glide + bend, -EDGE + 0.3, EDGE - 0.3) };
  const first = Math.min(fast * 0.35, run * 0.6 + 0.4);
  const swerve: Corner = [clamp(spot.x + along * first, Math.min(spot.x, x, near + 1), Math.max(spot.x, x)), clamp(spot.y + across * first, -EDGE, EDGE), 3];
  const way = trace([[spot.x, spot.y], swerve, [finish.x, finish.y]]);
  const times = timing(way, { cruise: run > 12 ? 8.9 : 6.8, from: fast, to: 0.4 });
  const seconds = Math.max(times.at(-1)!, 0.9) + 0.35;
  return { track: walk(way, times, step, Math.ceil(seconds / step)).slice(1), finish, seconds };
}

/** How a man who went all the way runs home with the ball he intercepted: around the crowd in the middle, and up the field on that side. */
function runBack({ scene: { play: { defenders, situation: { yardsToEndZone } }, inside }, plan: { spot, place }, frames, step }: Stage, thief: number, path: Spot[]): { track: Spot[]; seconds: number } {
  const before = path[frames - 1]!;
  const leaving = { x: (spot.x - before.x) / step, y: (spot.y - before.y) / step };
  const fast = Math.hypot(leaving.x, leaving.y);
  // First he has to stop.
  const turning = inside(towards(spot, { x: spot.x + leaving.x, y: spot.y + leaving.y }, fast < 0.5 ? 0 : fast ** 2 / (2 * HARD_BRAKE) + 0.3));
  const goal = yardsToEndZone - 103;
  const run = turning.x - goal;
  const out = Math.abs(spot.y) > 8 ? Math.sign(spot.y) : Math.sign(spot.y - place.y) || 1;
  const wide = turning.y + out * clamp(17 - out * turning.y, 0, run * 0.6);
  const way = trace([
    [spot.x, spot.y], [turning.x, turning.y, 1.5], [turning.x - Math.min(run * 0.3, 7), mix(turning.y, wide, 0.55), 4], [turning.x - Math.min(run * 0.7, 18), wide, 8], [goal, wide],
  ]);
  const times = timing(way, { cruise: Math.min(8.6, quickness(defenders[thief]!.pos)), from: fast, to: 0.4 });
  const seconds = times.at(-1)! + 0.35;
  return { track: walk(way, times, step, Math.ceil(seconds / step)).slice(1), seconds };
}

type Tracks = (Spot[] | undefined)[];

/** Everything that is settled before the others are steered through the play. */
interface Stage {
  scene: Scene;
  plan: Plan;
  defense: Defense;
  arrival: number;
  /** Seconds, how many of them until the arrival, and in all. */
  step: number;
  frames: number;
  total: number;
  /** Attackers who run a set path, and for how long. The target does to the end. */
  scripts: Tracks;
  /** When each of them breaks. */
  cuts: number[];
  /** Eligible men who block instead. */
  staying: number[];
  /** Where the target ends up. */
  finish: Spot;
}

/** The target's way until the ball arrives, in even steps. */
interface Run { arrival: number; frames: number; step: number; track: Spot[]; /** When he breaks. */ cut: number }

function runTarget(scene: Scene, plan: Plan): Run {
  // If the target is still late, the ball stays up longer.
  const arrival = Math.max(plan.ball, plan.soonest);
  const frames = Math.max(8, Math.round(arrival / STEP));
  const step = arrival / frames;
  const { path, times } = pickPace(scene, plan, arrival);
  // Exactly on time, whatever the search left over. If he is far too early, he waits.
  const late = arrival / times.at(-1)!;
  const track = walk(path, times.map((time) => (late < 1.04 ? time * late : time)), step, frames);
  track[frames] = { ...plan.place };
  return { arrival, frames, step, track, cut: cutTime(path, times) };
}

/** Gives everyone who runs a route besides the target one that keeps away from the others, into `scripts` and `cuts`. `usual` is what the target would run. */
function runRoutes({ scene, plan, frames, step, scripts, cuts, staying }: Omit<Stage, "defense" | "finish" | "total" | "arrival">, usual: Run) {
  const { play: { attackers, target }, far } = scene;
  const { offense: { starts, eligible, backfield }, fake } = plan;
  const deep = (yards: number) => Math.min(yards, far - 1.5);
  const used: Route[] = [scene.setup.route];
  const taken = [usual.track];
  const men = eligible.filter((i) => i !== target && !staying.includes(i)).sort((a, b) => Math.abs(starts[b]!.y) - Math.abs(starts[a]!.y));
  for (const man of men) {
    const { x, y } = starts[man]!;
    const out = Math.sign(y) || 1;
    const home = backfield.includes(man);
    const options: [Route, number, number][] = home ? [["QUICK OUT", 1.5, out * 14], ["HITCH/CURL", deep(4), out * 4.5], ["SWING", -3, out * 15], ["TEXAS/ANGLE", deep(5), out * 3]]
      : Math.abs(y) > 12.5 ? [["GO", deep(45), out * Math.min(23.5, Math.abs(y) + 3)], ["HITCH/CURL", deep(10), y - out], ["IN/DIG", deep(14), out * 3], ["POST", deep(36), out * 7], ["HITCH/CURL", deep(15), y - out], ["SLANT", deep(7), y - out * 8]]
      : [["HITCH/CURL", deep(6), y - out], ["SHALLOW CROSS/DRAG", deep(5), -out * 13], ["GO", deep(38), y + out * 0.5], ["DEEP OUT", deep(12), out * 21], ["CORNER", deep(24), out * 22], ["QUICK OUT", deep(4), y + out * 7], ["IN/DIG", deep(10), -out * 4]];
    const first = Math.floor(luck(scene.play, 40 + man) * options.length);
    let best: { cost: number; track: Spot[]; path: Path; times: number[]; route: Route } | undefined;
    options.forEach(([route, toX, toY], i) => {
      const corners = shape(route, { x, y }, { x: toX, y: toY }, far);
      if (fake?.man === man) corners.splice(1, 0, fake.pass);
      const path = trace(corners);
      const times = timing(path, { cruise: attackers[man]!.pos === "WR" ? 8.3 : 7.4, to: 1, creep: home && fake?.man !== man && route === "HITCH/CURL" ? 0.8 : 0 });
      const track = walk(path, times, usual.step, usual.frames);
      let cost = ((i + first) % options.length) * 4 + (used.includes(route) ? 8 : 0);
      for (const other of taken) {
        // Spread out, so that one defender can't cover two.
        let closest = Infinity;
        for (let k = 6; k <= usual.frames; k += 2) closest = Math.min(closest, gap(track[k]!, other[k]!));
        cost += 3 * Math.max(0, 4 - closest) ** 2 + (closest < 1.3 ? 200 : 0) + Math.max(0, 8 - gap(track.at(-1)!, other[usual.frames]!)) ** 2;
      }
      if (!best || cost < best.cost) best = { cost, track, path, times, route };
    });
    const { track, path, times, route } = best!;
    taken.push(track);
    used.push(route);
    scripts[man] = walk(path, times, step, frames);
    cuts[man] = cutTime(path, times);
  }
}
/** When a route breaks: the first sharp turn past the line. */
const cutTime = (path: Path, times: number[]) => times[Math.max(path.top.findIndex((top, i) => top < 6 && path.points[i]!.x > 0.5), 0)] || Infinity;

interface Rush {
  /** Left to right. */
  rushers: number[];
  blockers: number[];
  /** By blocker, the rusher he takes. */
  blocks: Map<number, number>;
  /** The rusher who gets to the passer, or -1. */
  winner: number;
  /** How near he gets: about a yard, or as near as he can run before a very quick throw. */
  close: number;
  aim(man: number, time: number): Spot;
}

function planRush({ scene, plan, defense, scripts, staying }: Stage): Rush {
  const { play, setup, release, inside } = scene;
  const { line, eligible, starts } = plan.offense;
  const from = defense.starts;
  const passer = scripts[play.passer]!.at(-1)!;
  const rushers = [...defense.rushing].sort((a, b) => from[a]!.y - from[b]!.y);
  const blockers = play.attackers.map((_, i) => i).filter((i) => i !== play.passer && (line.includes(i) || staying.includes(i) || !eligible.includes(i))).sort((a, b) => starts[a]!.y - starts[b]!.y);
  const matched = matchUp(rushers.map((i) => from[i]!), blockers.map((i) => starts[i]!));
  const isFree = (man: number) => matched[rushers.indexOf(man)]! < 0;
  const effort = (man: number) => gap(from[man]!, passer) - luck(play, 50 + man) * 3 - (isFree(man) ? 3 : 0);
  const winner = setup.pressure ? rushers.filter((man) => man !== scene.thief).sort((a, b) => effort(a) - effort(b))[0] ?? -1 : -1;
  // From a standing start he gets this far if he is still running at the end.
  const close = winner < 0 ? 0 : Math.max(1.05, gap(from[winner]!, passer) - (1.8 * release + 1.3) * release);

  // They come from around the passer, from where the line was if he has left the pocket.
  const middle = Math.atan2(-passer.y * 0.75, 7);
  const ways = new Map(rushers.map((man, i) => {
    const start = from[man]!;
    const share = rushers.length > 1 ? (i / (rushers.length - 1)) * 2 - 1 : 0;
    const angle = middle + share * (1.05 + rushers.length * 0.055);
    const short = man === winner ? close : setup.pressure ? 2.7 + luck(play, 60 + man) * 0.9 : 3.9 + luck(play, 60 + man) * 0.5;
    const end = inside({ x: passer.x + Math.cos(angle) * short, y: passer.y + Math.sin(angle) * short });
    // With too little time to get there, he is as far as he can be.
    const most = 5.5 * release - 2;
    const hold = man !== winner && gap(start, end) > most ? towards(start, end, Math.max(0.4, most)) : end;
    return [man, { start, hold, round: { x: Math.min(0, mix(start.x, hold.x, 0.45)), y: mix(start.y, hold.y, 0.25) + share * 0.8 } }];
  }));
  return {
    rushers, blockers, winner, close, blocks: new Map(rushers.flatMap((man, i) => (matched[i]! < 0 ? [] : [[blockers[matched[i]!]!, man] as const]))),
    aim: (man, time) => {
      const { start, hold, round } = ways.get(man)!;
      const u = clamp((time + 0.12) / release, 0, 1);
      // Most are slowed down more and more. The one who wins is held up at first, unless nobody took him.
      const share = man !== winner ? 1 - (1 - u) ** 1.7 : release < 1.9 || isFree(man) ? u : u < 0.5 ? u * 0.75 : mix(0.375, 1, u * 2 - 1);
      return between(between(start, round, share), between(round, hold, share), share);
    },
  };
}

/**
 * How hard each body is pushed off the others, who all want so many yards of `room`. They see each other coming and step aside. Those who
 * are `set` on a path don't, so the other does it for both.
 */
function keepApart(bodies: Body[], set: boolean[], engaged: (a: number, b: number) => boolean, room: number, shoves: Spot[]) {
  for (const shove of shoves) shove.x = shove.y = 0;
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]!;
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j]!;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      if (dx * dx + dy * dy > 25 || (set[i] && set[j])) continue;
      const apart = Math.hypot(dx, dy);
      const fighting = engaged(i, j);
      let x = 0;
      let y = 0;
      if (apart < room) {
        const strength = ((room - apart) * (fighting ? 8 : 16) + Math.max(0, 0.9 - apart) * 120) / Math.max(apart, 0.05);
        x = dx * strength; y = dy * strength;
      }
      const ux = a.vx - b.vx;
      const uy = a.vy - b.vy;
      const closing = ux * ux + uy * uy;
      /** Seconds until they are closest if both go on like this. */
      const soon = closing > 1 && !fighting ? -(dx * ux + dy * uy) / closing : -1;
      if (soon > 0 && soon < 0.7) {
        let mx = dx + ux * soon;
        let my = dy + uy * soon;
        let miss = Math.hypot(mx, my);
        if (miss < 0.1) { mx = -uy * 0.01; my = ux * 0.01; miss = Math.hypot(mx, my); }
        if (miss < 1.1) {
          const strength = (26 * (1 - Math.min(miss, 1) / 1.1) * (1 - soon / 0.7)) / miss;
          x += mx * strength; y += my * strength;
        }
      }
      const mine = set[i] ? 0 : set[j] ? 2 : 1;
      shoves[i]!.x += x * mine; shoves[i]!.y += y * mine;
      shoves[j]!.x -= x * (2 - mine); shoves[j]!.y -= y * (2 - mine);
    }
  }
}

const quickness = (pos: string) => (["CB", "FS", "SS", "S", "DB", "WR"].includes(pos) ? 9.2 : ["DE", "DT", "NT", "DL"].includes(pos) ? 6.6 : BLOCKERS.has(pos) ? 5 : 8.4);
const stand = (start: Spot): Body => ({ x: start.x, y: start.y, vx: 0, vy: 0, track: [{ x: start.x, y: start.y }] });
const coast = (body: Body, top: number): Aim => ({ x: body.x + body.vx * 0.1, y: body.y + body.vy * 0.1, top });

/**
 * Everyone through the first `steps` steps, attackers before defenders. `paths` are for defenders who run a set path, and `closest` is
 * the one the others leave the target to, or -1 to see who that would be.
 */
function runPlay(stage: Stage, rush: Rush, paths: Tracks, closest: number, steps: number): Spot[][] {
  const { scene, plan, defense, arrival, step, frames, total, scripts, cuts, staying, finish } = stage;
  const { play, setup, separation, release, caught, stolen, near, far, inside, side } = scene;
  const { attackers, defenders, passer, target, result, situation: { yardsToEndZone } } = play;
  const { spot, place: catcher, offense, fake } = plan;
  const { rushers, blockers, blocks, winner } = rush;
  const ours = offense.starts.map(stand);
  const theirs = defense.starts.map(stand);
  const everyone = [...ours, ...theirs];
  const quarterback = ours[passer]!;
  const carrier = scripts[target]!;
  const leads = setup.route === "SCREEN" && plan.kind === "back" ? offense.line.slice(1, 4) : [];

  /** The ball is gone, and they look after it. */
  const drift = (body: Body): Aim => ({ ...towards(body, spot, 2), top: 1.8 });

  const block = (man: number, body: Body, time: number): Aim => {
    const start = offense.starts[man]!;
    if (fake?.man === man && time < fake.time) return { x: fake.pass[0], y: fake.pass[1], top: 6 };
    if (leads.includes(man) && time > release - 0.7) {
      const place = leads.indexOf(man) - 1;
      return { x: spot.x + 5 + place * side, y: spot.y + place * 2 - side * 2, top: 6.2 };
    }
    // He lets go of a rusher who goes for the ball.
    if (time > release + 0.25 || (blocks.get(man) === closest && time > arrival - 1.1)) return drift(body);
    /** How far he has set back by now. */
    const set = start.x - 0.4 - Math.min(1.1, time * 0.8);
    const across = blocks.get(man);
    if (across === undefined) {
      const { x, y } = theirs[rushers.reduce((best, i) => (gap(theirs[i]!, body) < gap(theirs[best]!, body) ? i : best))]!;
      return { x: Math.min(set - 0.6, mix(set, x - 1, 0.5)), y: start.y * 0.85 + clamp(y - start.y, -1.2, 1.2) * 0.5, top: 3.5 };
    }
    const rusher = theirs[across]!;
    if (across === winner && time > release * 0.55) {
      // Beaten, he hangs on from behind.
      const outward = Math.atan2(rusher.y - quarterback.y, rusher.x - quarterback.x);
      const by = outward + (turn(outward, Math.atan2(body.y - rusher.y, body.x - rusher.x)) < 0 ? -1 : 1);
      return { x: rusher.x + Math.cos(by) * 1.1, y: rusher.y + Math.sin(by) * 1.1, top: 4.6 };
    }
    // Between him and the passer, but not before he has set back.
    let place = towards(rusher, quarterback, 1);
    if (place.x > set && rusher.x > quarterback.x + 0.5) place = towards(rusher, quarterback, (gap(rusher, quarterback) * (rusher.x - set)) / (rusher.x - quarterback.x));
    return { ...place, top: quickness(attackers[man]!.pos), vx: rusher.vx * 0.5, vy: rusher.vy * 0.5 };
  };

  const rushIn = (man: number, body: Body, time: number): Aim => {
    if (time > release) return time < release + 0.3 ? coast(body, 4) : drift(body);
    const aim = rush.aim(man, time);
    /** How far the blockers keep him from the passer. */
    const kept = Math.min(setup.pressure ? 2 : 3.6, 2 + time * 1.5);
    return { ...(man !== winner && gap(aim, quarterback) < kept ? towards(quarterback, body, kept) : aim), top: 8 };
  };

  const cover = (man: number, body: Body, time: number, k: number): Aim => {
    const job = defense.jobs[man]!;
    const start = defense.starts[man]!;
    const top = quickness(defenders[man]!.pos);
    if (job.kind === "rush") return rushIn(man, body, time);
    /** It takes a moment to see the ball in the air. */
    const seen = release + 0.25;
    if (job.kind === "man") {
      const mark = ours[job.man]!;
      const track = scripts[job.man];
      const { x, y } = track ? track[Math.max(0, Math.min(k, track.length - 1) - 3)]! : mark;
      const inward = -Math.sign(offense.starts[job.man]!.y) || 1;
      // He stays on top until his man breaks, giving up a little of the cushion all the time.
      const running = time > cuts[job.man]! + 0.2;
      const cushion = Math.max(0.9, Math.min(5.5, start.x + 1.5) - time * 1.3);
      const deep = running ? x - 0.2 : Math.max(x + 0.7, Math.min(start.x + (x > 0.5 ? 3.6 * time : 0), x + cushion));
      return { x: time < seen ? Math.max(deep, 0.8) : deep, y: y + inward * (running ? 0.8 : 0.9), top, vx: running || body.x - x < 2 ? mark.vx * 0.85 : 0, vy: mark.vy * 0.7 };
    }
    if (time > seen) return gap(body, spot) < 24 ? { ...towards(spot, body, Math.max(1.5, separation + 1)), top } : { ...towards(body, spot, 4), top: 4 };
    const { reach } = job;
    let { x, y } = job.spot;
    /** The receiver in his zone who matters most to him. */
    const threat = (margin: number, worry: (body: Body) => number) => offense.eligible.map((i) => ours[i]!)
      .filter((other, i) => !staying.includes(offense.eligible[i]!) && Math.abs(other.y - job.spot.y) < reach + margin).reduce<Body | null>((best, other) => (!best || worry(other) > worry(best) ? other : best), null);
    if (job.kind === "deep") {
      // Nobody gets behind him.
      const deepest = threat(1.5, (other) => other.x);
      x = Math.max(mix(start.x, x, ease(time / 1.8)), deepest && deepest.x > 4 ? deepest.x + 3 : 0);
      if (deepest && deepest.x > 6) y += clamp(deepest.y - y, -reach, reach) * 0.55;
      return { x, y, top: x - body.x > 2 ? top : 4.6 };
    }
    const next = threat(0, (other) => (other.x > -1 ? -gap(other, job.spot) : -Infinity));
    if (next && next.x > -1) {
      x += clamp(next.x + 1.5 - x, -2.5, Math.abs(job.spot.y) > 15 ? 8 : 3) * 0.6;
      y += clamp(next.y - y, -reach, reach) * 0.5;
    }
    return { x: Math.max(x, 2), y, top: 6 };
  };

  /** By place among everyone: the few who go for the man with the ball, and where around him each of them ends up. The rest pull up. Known from the arrival on. */
  const chasers = new Map<number, Spot>();
  const gather = () => {
    if (!caught && !stolen) return;
    const [team, first, run, last] = caught ? [theirs, ours.length, carrier.slice(frames), finish] : [ours, 0, result.returned ? paths[closest]!.slice(frames) : [spot], spot];
    /** How close he gets to the run if he goes for it now. */
    const off = (man: number) => Math.min(...run.map((at, k) => gap(at, team[man]!) - 6 * k * step));
    const others = team.map((_, i) => i).filter((i) => i !== (caught ? closest : passer)).sort((a, b) => off(a) - off(b)).slice(0, caught && !result.touchdown ? 4 : 3);
    const taken: Spot[] = [];
    for (const man of caught ? [closest, ...others] : others) {
      let own = Math.atan2(team[man]!.y - last.y, team[man]!.x - last.x);
      // Whoever scores leaves them all behind.
      if (result.touchdown && Math.abs(own) < 1.9) own = own < 0 ? -1.9 : 1.9;
      // Each stops on his own side, or behind whoever is there already.
      const tackles = caught && !result.touchdown && man === closest;
      const places = (tackles ? [1.2] : [2.2, 4.2, 6.2]).flatMap((away) => [0, 0.45, -0.45, 0.9, -0.9, 1.3, -1.3].map((by) => ({ x: Math.cos(own + by) * away, y: Math.sin(own + by) * away })));
      const place = places.find((at) => {
        const there = { x: last.x + at.x, y: last.y + at.y };
        return gap(there, inside(there)) < 1e-9 && (!result.touchdown || at.x < 0) && taken.every((other) => gap(at, other) > 1.9);
      });
      if (!place) continue;
      taken.push(place);
      chasers.set(first + man, place);
    }
  };

  const chase = (man: number, body: Body, k: number): Aim => {
    const top = quickness(defenders[man]!.pos);
    // The picture stops before anyone could react.
    if (!scene.real) return { x: body.x + body.vx * 0.22, y: body.y + body.vy * 0.22, top };
    if (stolen && man === closest) {
      // In the end zone he stays. Elsewhere he starts back around the target, or away from the crowd in the middle.
      if (spot.x >= yardsToEndZone) return coast(body, 3);
      const [dx, dy] = [spot.x - catcher.x, spot.y - catcher.y];
      const aside = dx > 1 && Math.abs(dy) > 0.8 ? Math.sign(dy) : Math.abs(spot.y) < 18 ? Math.sign(spot.y) : 0;
      return { x: Math.max(yardsToEndZone - 98, body.x - 3), y: body.y + aside * 2, top: 5 };
    }
    const beside = chasers.get(ours.length + man);
    if (!beside) return coast(body, 3);
    const chased = result.touchdown || (man === closest && gap(finish, body) < 9) ? carrier[Math.min(total, k + (result.touchdown ? 4 : 0))]! : finish;
    const aim = { x: chased.x + beside.x, y: chased.y + beside.y };
    // Whoever is ahead of the run meets it, and doesn't wait where it ends.
    const left = Math.max(0.3, (total - k) * step - 0.4);
    return { ...aim, top: Math.min(top, result.touchdown ? (man === closest ? 8.4 : 7.6) : man === closest ? top : Math.max(2, (gap(aim, body) / left) * 1.3)) };
  };

  const attack = (man: number, body: Body, time: number, k: number): Aim => {
    if (man === passer) return coast(body, 2);
    if (k <= frames && blockers.includes(man)) return block(man, body, time);
    const beside = chasers.get(man);
    // Nobody catches the one who goes all the way, and those he comes towards are too late.
    if (beside && result.returned) return { x: theirs[closest]!.x + 1.5 + Math.abs(beside.x), y: theirs[closest]!.y + beside.y, top: 7.5 };
    if (beside) return { x: theirs[closest]!.x + beside.x, y: theirs[closest]!.y + beside.y, top: 6 };
    return caught && leads.includes(man) && body.x < finish.x - 5 ? { x: body.x + 3, y: body.y, top: 5.5 } : coast(body, 3);
  };

  const shoves: Spot[] = everyone.map(() => ({ x: 0, y: 0 }));
  const engaged = (a: number, b: number) => blocks.get(a) === b - ours.length;
  const guarded = separation + 0.5;
  for (let k = 1; k <= steps; k++) {
    const time = k * step;
    if (k === frames + 1) gather();
    const set = everyone.map((_, i) => (i < ours.length ? scripts[i] : paths[i - ours.length])?.[k]);
    // They are drawn larger than life, so in the last picture they need more room.
    keepApart(everyone, set.map(Boolean), engaged, 1.3 + 0.5 * ease(time - arrival), shoves);
    everyone.forEach((body, i) => {
      const next = set[i];
      if (next) {
        body.vx = (next.x - body.x) / step; body.vy = (next.y - body.y) / step;
        body.x = next.x; body.y = next.y;
      } else {
        const man = i - ours.length;
        const shove = shoves[i]!;
        let aim = man < 0 ? attack(i, body, time, k) : k > frames ? chase(man, body, k) : cover(man, body, time, k);
        // The others leave the target to the closest.
        if (man >= 0 && closest >= 0 && closest !== man && time > arrival - 1.4 && k <= frames) {
          if (gap(aim, catcher) < guarded) aim = { ...towards(catcher, body, guarded), top: aim.top };
          const away = gap(body, catcher) || 1;
          if (away < guarded) { shove.x += ((body.x - catcher.x) / away) * 8; shove.y += ((body.y - catcher.y) / away) * 8; }
        }
        steer(body, { ...aim, ...inside(aim) }, shove, step);
        // Slowing down in time for the edge of the field.
        const most = (room: number) => Math.sqrt(2 * BRAKE * Math.max(0, room));
        body.vx = clamp(body.vx, -most(body.x - near), most(far - body.x));
        body.vy = clamp(body.vy, -most(body.y + EDGE), most(EDGE - body.y));
        body.x += body.vx * step; body.y += body.vy * step;
        Object.assign(body, inside(body));
      }
      body.track.push({ x: body.x, y: body.y });
    });
  }
  return everyone.map((body) => body.track);
}

/** Puts the closest defender where the separation has him, or the one who intercepts the ball where it comes down, and the rushers where the pressure has them. */
function setPaths(stage: Stage, rush: Rush, alone: Spot[][], nearest: number, leaving: Spot): Tracks {
  const { scene: { play, setup, separation, release, stolen, inside }, plan: { spot, place }, defense, step, frames, scripts } = stage;
  const track = (man: number) => alone[play.attackers.length + man]!;
  /** Places around a man, the first in the direction of `from` and the others more and more to its sides. */
  const around = (center: Spot, from: Spot, yards: number, turns: number[]): Spot[] => {
    const angle = Math.atan2(from.y - center.y, from.x - center.x);
    const places = turns.map((by) => ({ x: center.x + Math.cos(angle + by) * yards, y: center.y + Math.sin(angle + by) * yards }));
    const kept = places.filter((place) => gap(place, inside(place)) < 1e-9);
    return kept.length ? kept : places;
  };
  const others = scripts.filter((other): other is Spot[] => !!other);
  const paths: Tracks = play.defenders.map(() => undefined);
  const running = [0.9, 0.5, 0.1].map((share) => ({ x: leaving.x * share, y: leaving.y * share }));
  /** From where he would be a second before, at some speeds. */
  const from = track(nearest)[Math.max(0, frames - Math.round(1 / step))]!;
  const through = [5, 3, 7, 1].map((speed) => { const { x, y } = towards(spot, from, speed); return { x: spot.x - x, y: spot.y - y }; });
  paths[nearest] = meet(track(nearest), {
    places: stolen ? [spot] : around(place, track(nearest)[frames]!, separation, [0, 0.3, -0.3, 0.6, -0.6, 1, -1, 1.5, -1.5, 2.2, -2.2, Math.PI]),
    speeds: stolen ? [...through, ...running] : running, last: frames, top: 9.3, others,
  }, step);
  const last = Math.floor(release / step);
  const passer = scripts[play.passer]![last]!;
  for (const man of defense.rushing) {
    const wins = man === rush.winner;
    const here = track(man)[last]!;
    if (man === nearest || (!wins && gap(here, passer) >= (setup.pressure ? 1.6 : 3.2))) continue;
    // Before a quick throw he is still running when he gets there.
    const start = track(man)[0]!;
    const [there, near] = [towards(start, passer, 4), { x: 0, y: 0 }];
    const speeds = release < 2.2 ? [near, { x: there.x - start.x, y: there.y - start.y }] : [near];
    paths[man] = meet(track(man), { places: around(passer, here, wins ? rush.close : setup.pressure ? 2 : 3.6, [0, 0.3, -0.3, 0.7, -0.7]), speeds, last, top: 8.2, others }, step);
  }
  return paths.map((path) => path?.map(inside));
}

/** Which way everyone faces at each step: where he runs, or what he watches while he is slow. */
function face({ scene, plan, step, arrival, total }: Stage, { blockers, blocks }: Rush, tracks: Spot[][], nearest: number): number[][] {
  const { play: { attackers, passer, target }, release, stolen } = scene;
  const closest = attackers.length + nearest;
  return tracks.map((track, i) => {
    const mine = i < attackers.length;
    const isBlocker = mine && blockers.includes(i);
    /** Slower than this he looks where he wants. Blockers and the passer nearly always do. */
    const careful = i === passer ? 9 : isBlocker ? 7 : 4.6;
    const watch = (k: number, here: Spot): Spot => {
      const time = k * step;
      const ahead = { x: here.x + 5, y: here.y };
      if (i === passer) return time < release ? { x: here.x + 12, y: mix(here.y, plan.spot.y, 0.5 * ease(time / release)) } : plan.spot;
      if (isBlocker && time < release + 0.3) return tracks[attackers.length + (blocks.get(i) ?? NaN)]?.[k] ?? ahead;
      if (mine && time < 0.3) return ahead;
      // The two who go for the ball look where it comes from.
      if (time < release || (time <= arrival && (i === target || i === closest))) return tracks[passer]![k]!;
      return time <= arrival ? plan.spot : tracks[stolen ? closest : target]![k]!;
    };
    const angles = [mine ? 0 : Math.PI];
    for (let k = 1; k <= total; k++) {
      const here = track[k]!;
      const [before, next] = [track[k - 1]!, track[Math.min(total, k + 1)]!];
      const [vx, vy] = [(next.x - before.x) / (2 * step), (next.y - before.y) / (2 * step)];
      const at = watch(k, here);
      const weight = Math.max(0, careful - Math.hypot(vx, vy)) / Math.max(gap(here, at), 0.3);
      const [x, y] = [vx + (at.x - here.x) * weight, vy + (at.y - here.y) * weight];
      const last = angles[k - 1]!;
      const by = Math.hypot(x, y) < 0.4 ? 0 : turn(last, Math.atan2(y, x)) * 0.25;
      angles.push(last + clamp(by, -8 * step, 8 * step));
    }
    return angles;
  });
}

/** A smooth curve through the steps, and which way and how fast he goes on it. */
function poseAt(track: Spot[], angles: number[], step: number, time: number): Pose {
  const k = clamp(Math.floor(time / step + 1e-9), 0, track.length - 2);
  const u = clamp(time / step - k, 0, 1);
  const [b, c] = [track[k]!, track[k + 1]!];
  const [a, d] = [track[k - 1] ?? b, track[k + 2] ?? c];
  const along = (p: number, q: number, r: number, s: number) => q + 0.5 * u * (r - p + u * (2 * p - 5 * q + 4 * r - s + u * (3 * (q - r) + s - p)));
  const slope = (p: number, q: number, r: number, s: number) => 0.5 * (r - p + 2 * u * (2 * p - 5 * q + 4 * r - s) + 3 * u * u * (3 * (q - r) + s - p));
  return {
    x: along(a.x, b.x, c.x, d.x), y: along(a.y, b.y, c.y, d.y), heading: mix(angles[k]!, angles[k + 1]!, u),
    speed: Math.hypot(slope(a.x, b.x, c.x, d.x), slope(a.y, b.y, c.y, d.y)) / step,
  };
}

/** Where the ball is at any time, from where the men are. */
function followBall({ scene, plan: { spot, fake }, arrival }: Stage, nearest: number, pose: (man: number, time: number) => Pose): (time: number) => BallPose {
  const { play: { attackers, formation, passer, target }, release, real, caught, stolen, inside } = scene;
  /** Who has it in the end. */
  const holder = stolen ? attackers.length + nearest : target;
  const snap = formation === "UNDER CENTER" ? 0.12 : formation === "PISTOL" ? 0.32 : 0.4;
  const blend = (a: BallPose, b: BallPose, share: number): BallPose => ({ ...between(a, b, share), height: mix(a.height, b.height, share) });
  /** Before his chest, unless told otherwise. */
  const held = (man: number, time: number, forward = 0.35, height = 1.25): BallPose => {
    const { x, y, heading } = pose(man, time);
    return { x: x + Math.cos(heading) * forward, y: y + Math.sin(heading) * forward, height };
  };
  /** The passer takes it up beside his helmet to throw. */
  const ready = (time: number) => blend(held(passer, time), held(passer, time, 0.1, 2.1), ease((time - release) / 0.3 + 1));
  const thrown = ready(release);
  const landed: BallPose = { ...spot, height: CATCH_HEIGHT };
  const flight = arrival - release;
  /** How far it goes up. One that has to hang longer than throws do would leave the picture, so it flies flatter than it would. */
  const rise = Math.min(12, (GRAVITY * flight * flight) / 8);
  const reach = gap(thrown, spot);
  const fallen = inside(towards(thrown, spot, reach + Math.min(3.2, 1.2 + (reach / flight) * 0.12)));
  return (time) => {
    if (time < snap) return blend({ x: -0.1, y: 0, height: 0.15 }, held(passer, snap), time / snap);
    if (time < release) {
      const ball = ready(time);
      if (!fake) return ball;
      const { x, y } = pose(fake.man, time);
      const shown = ease(1 - Math.abs(time - fake.time) / 0.3) * Math.min(1, 0.7 / Math.max(0.1, gap(ball, { x, y })));
      return blend(ball, { x, y, height: 1.05 }, shown);
    }
    if (time <= arrival) {
      const u = (time - release) / flight;
      const ball = blend(thrown, landed, u);
      return { ...ball, height: ball.height + rise * 4 * u * (1 - u) };
    }
    const since = time - arrival;
    if (real && !caught && !stolen) {
      const dropped = Math.min(1, since / 0.45);
      const bounce = clamp((since - 0.45) / 0.4, 0, 1);
      return { ...between(spot, fallen, 1 - (1 - Math.min(1, since / 0.9)) ** 2), height: mix(CATCH_HEIGHT, 0.12, dropped * dropped) + 0.35 * Math.sin(bounce * Math.PI) };
    }
    return blend(held(holder, time, 0, CATCH_HEIGHT), held(holder, time, 0.3, 1.15), ease(since / 0.3));
  };
}

export function simulate(play: Play, setup: ThrowSetup, separation: number): Simulation {
  const { attackers, defenders, passer, target } = play;
  const scene = readScene(play, setup, separation);
  const { release, real } = scene;

  // First as if nobody knew how it ends. That decides how the offense lines up and what the others run.
  const unknown: Scene = { ...scene, caught: false, stolen: false, thief: -1 };
  const drawn = planInTime(unknown);
  const plan = scene.caught || scene.stolen ? planThrow(scene, drawn.way) : drawn;
  const usualRun = runTarget(unknown, drawn);
  const { arrival, frames, step, track: route, cut } = plan === drawn ? usualRun : runTarget(scene, plan);
  const { spot, place, offense } = plan;
  const leaving = { x: (place.x - route[frames - 1]!.x) / step, y: (place.y - route[frames - 1]!.y) / step };
  const { track, finish, seconds: usual } = carryOn(scene, place, leaving, step);

  // More rushers keep more men in to block: backs first, then tight ends.
  const { rushers } = setup;
  const others = offense.eligible.filter((i) => i !== target);
  const staying = [...others.filter((i) => offense.backfield.includes(i)), ...others.filter((i) => rushers >= 6 && attackers[i]!.role === "TE")].slice(0, clamp(rushers - 4, 0, 2));
  const scripts: Tracks = attackers.map(() => undefined);
  scripts[target] = [...route, ...track];
  scripts[passer] = plan.passer(step, frames).slice(0, Math.ceil(release / step) + 1);
  const cuts = attackers.map(() => Infinity);
  cuts[target] = cut;
  runRoutes({ scene, plan, frames, step, scripts, cuts, staying }, usualRun);

  const defense = lineUpDefense(scene, plan, staying, scripts);
  const total = frames + Math.max(SPARE, Math.ceil(usual / step));
  const stage: Stage = { scene, plan, defense, arrival, step, frames, total, scripts, cuts, staying, finish };
  const rush = planRush(stage);

  // Once to see who is closest to the ball by himself. Then he and the rushers who matter run set paths, and the others make room.
  const alone = runPlay(stage, rush, [], -1, frames);
  const covering = defenders.map((_, i) => i).filter((i) => !defense.rushing.includes(i));
  const missing = (man: number) => gap(alone[attackers.length + man]![frames]!, spot);
  const nearest = scene.thief >= 0 ? scene.thief : (covering.length ? covering : defense.rushing).reduce((best, i) => (missing(i) < missing(best) ? i : best));
  const paths = setPaths(stage, rush, alone, nearest, leaving);
  paths.forEach((way, i) => { if (way) defense.starts[i] = way[0]!; });
  const back = scene.stolen && play.result.returned ? runBack(stage, nearest, paths[nearest]!) : null;
  if (back) {
    paths[nearest]!.splice(frames + 1, Infinity, ...back.track);
    stage.total = frames + back.track.length;
  }
  const tracks = runPlay(stage, rush, paths, nearest, stage.total);

  // Whoever is still too close is moved a little, spread over the time before and after: unblocked rushers at the release, and everyone
  // but the closest at the arrival.
  const move = (man: number, time: number, from: Spot, yards: number, before: number, after: number) => {
    const track = tracks[attackers.length + man]!;
    const here = track[Math.round(time / step)]!;
    const place = towards(from, here, yards);
    const [dx, dy] = [place.x - here.x, place.y - here.y];
    track.forEach((spot, k) => {
      const share = k * step <= time ? ease(1 - (time - k * step) / before) : 1 - ease((k * step - time) / after);
      spot.x += dx * share; spot.y += dy * share;
    });
  };
  const thrower = scripts[passer]![Math.round(release / step)]!;
  if (!setup.pressure) for (const man of defense.rushing) {
    if (man !== nearest && gap(tracks[attackers.length + man]![Math.round(release / step)]!, thrower) < 3.1) move(man, release, thrower, 3.1, Math.min(1, release), 0.8);
  }
  defenders.forEach((_, man) => {
    const here = gap(tracks[attackers.length + man]![frames]!, place);
    if (man === nearest || here < separation + 0.2) move(man, arrival, place, man === nearest ? separation : separation + 0.2, Math.min(1.2, arrival * 0.6), 0.8);
  });

  const headings = face(stage, rush, tracks, nearest);
  const pose = (man: number, time: number) => poseAt(tracks[man]!, headings[man]!, step, time);
  const ball = followBall(stage, nearest, pose);
  // The last moments of a real play slow down to a still picture. Of any other nobody knows how it goes on, so it stops when the ball is there.
  const slow = real ? 0.8 : 0;
  const end = arrival + (back?.seconds ?? usual) + slow / 2;
  return {
    release, arrival, end, spot, real, nearest, rushing: defense.rushing,
    at(time: number): Frame {
      const shown = clamp(time, 0, end);
      const into = Math.max(0, shown - (end - slow));
      const now = into ? shown - (into * into) / (2 * slow) : shown;
      const men = tracks.map((_, i) => { const man = pose(i, now); if (into) man.speed *= 1 - into / slow; return man; });
      return { attackers: men.slice(0, attackers.length), defenders: men.slice(attackers.length), ball: ball(now) };
    },
  };
}
