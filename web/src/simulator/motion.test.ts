import { expect, it } from "vitest";
import { depthRange, estimatedSeparation, fitSetup, loadPlays, SEASONS } from "./model";
import { simulate } from "./motion";
import { PLAY } from "./testing";
import { COVERAGES, HALF_WIDTH, ROUTES, SIDES, type Coverage, type Frame, type Man, type Play, type Pose, type Role, type Route, type Simulation, type Spot, type ThrowSetup } from "./types";

const STEP = 0.05;
const gap = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
const everyone = (frame: Frame) => [...frame.attackers, ...frame.defenders];
const change = (setup: Partial<ThrowSetup>): ThrowSetup => ({ ...PLAY.setup, ...setup });
/** The same men in another situation, with a setup that is then the real one. */
const play = (changes: Partial<Omit<Play, "setup" | "situation" | "result">> & {
  setup?: Partial<ThrowSetup>; situation?: Partial<Play["situation"]>; result?: Partial<Play["result"]>;
}): Play => ({
  ...PLAY, ...changes, setup: change(changes.setup ?? {}), situation: { ...PLAY.situation, ...changes.situation }, result: { ...PLAY.result, ...changes.result },
});

/** About how deep each route is thrown. */
const DEPTH: Record<Route, number> = {
  SCREEN: -4, SWING: -2, "QUICK OUT": 4, "TEXAS/ANGLE": 4, "SHALLOW CROSS/DRAG": 3, SLANT: 6, "HITCH/CURL": 8, "IN/DIG": 13, "DEEP OUT": 15, WHEEL: 18,
  CORNER: 22, POST: 28, GO: 36,
};
/** Found by trying many: these have the others crowd the target, and a man run along the sideline. */
const HARD = ([["GO", "2_MAN", "left", 3, 2, 6.5], ["WHEEL", "2_MAN", "middle", 3, 1, 2.8], ["CORNER", "COVER_4", "left", 4, 3, 4.5]] as const)
  .map(([route, coverage, side, rushers, timeToThrow, separation]) => {
    const setup = change({ route, coverage, airYards: DEPTH[route], side, rushers, timeToThrow });
    return { name: `hard ${route}`, play: PLAY, setup, separation, picture: simulate(PLAY, setup, separation) };
  });
/** Every route against every coverage, with everything else going round. */
const GRID = [...HARD, ...ROUTES.flatMap((route, i) => COVERAGES.map((coverage, j) => {
  const n = i * COVERAGES.length + j;
  const setup = change({
    route, coverage, airYards: DEPTH[route], side: SIDES[(i + j) % 3]!, rushers: 3 + (n % 5), pressure: n % 3 === 0, timeToThrow: 1.4 + (n % 7) * 0.7,
  });
  const separation = [2.8, 1.2, 0.6, 4.5][n % 4]!;
  const from = play({ formation: (["SHOTGUN", "UNDER CENTER", "PISTOL"] as const)[n % 3]!, situation: { outOfPocket: n % 5 === 0, playAction: n % 4 === 1 } });
  return { name: `${route} ${coverage} ${n}`, play: from, setup, separation, picture: simulate(from, setup, separation) };
}))];

/** The moments drawn, and what everybody did since the one before. */
function* frames(picture: Simulation) {
  let before = picture.at(0);
  for (let time = STEP; time <= picture.end + 1e-9; time += STEP) {
    const frame = picture.at(time);
    yield { time, before, frame };
    before = frame;
  }
}

interface Case { name: string; play: Play; setup: ThrowSetup; separation: number; picture: Simulation }

/** The ball comes down where it should, in about the time it needs, and whoever gets it is there with it. */
function checkBall({ name, play: { target, result }, setup, picture }: Case) {
  const { ball, attackers, defenders } = picture.at(picture.arrival);
  const stolen = picture.real && result.intercepted;
  expect(gap(stolen ? defenders[picture.nearest]! : attackers[target]!, picture.spot), name).toBeLessThan(0.01);
  if (stolen && result.interceptor !== null) expect(picture.nearest, name).toBe(result.interceptor);
  expect(gap(ball, picture.spot), name).toBeLessThan(0.01);
  expect(picture.spot.x, name).toBeCloseTo(setup.airYards);
  // In the third of the field it was thrown to.
  expect(SIDES[Math.floor((picture.spot.y / HALF_WIDTH + 1) * 1.5)], name).toBe(setup.side);
  expect(picture.release, name).toBeCloseTo(setup.timeToThrow);
  const flight = picture.arrival - picture.release;
  expect(flight, name).toBeGreaterThan(0.34);
  expect(flight, name).toBeLessThan(2 * Math.max(0.35, gap(picture.at(picture.release).ball, picture.spot) / 16.5));
}

const LINE: Role[] = ["LT", "LG", "C", "RG", "RT"];
/** From the offense's left. */
const FRONT: Role[] = ["RDE", "RDT", "NT", "LDT", "LDE"];
/** Right in front of the offensive line, and not much wider. */
const inBox = ({ x, y }: Spot) => x < 6.4 && Math.abs(y) < 6.4;
/** How many are deep before the snap, and at least how many when the ball is thrown. */
const SHELL: Record<Coverage, [before: number, deep: number]> = {
  COVER_0: [0, 0], COVER_1: [1, 1], COVER_2: [2, 2], "2_MAN": [2, 2], COVER_3: [1, 3], COVER_4: [2, 4], COVER_6: [2, 3], COVER_9: [2, 3],
};

/** Before the snap everybody stands where he played, and the way the rules and the formation ask. */
function checkLineUp({ name, play: { attackers, defenders, formation, target, result, box, situation }, setup, picture }: Case) {
  const snap = picture.at(0);
  const joined = (men: Man[], poses: Pose[]) => men.map((man, i) => ({ ...man, ...poses[i]!, wide: Math.abs(poses[i]!.y), i }));
  const [ours, theirs] = [joined(attackers, snap.attackers), joined(defenders, snap.defenders)];
  const widest = <T extends { wide: number }>(men: T[]) => men.reduce((a, b) => (b.wide > a.wide ? b : a));

  // The offensive line from left to right, with a man at each end of it.
  const line = LINE.map((role) => ours.find((man) => man.role === role)!);
  expect(line.every((man, i) => !i || man.y - line[i - 1]!.y > 1.5), name).toBe(true);
  expect(ours.filter((man) => man.x > -1.2).length, name).toBe(7);
  for (const { role, x, wide, i, name: who } of ours) {
    const label = `${name} ${who} ${role} ${x} ${wide}`;
    if (role === "QB") expect(x, label).toBeCloseTo({ SHOTGUN: -5, PISTOL: -4, "UNDER CENTER": -1.25 }[formation], 1);
    // Whoever is thrown to splits out if he wouldn't be there in time from the backfield.
    else if (role === "RB") expect(x < -3 || i === target, label).toBe(true);
    else if (!LINE.includes(role)) expect(x > -2 && wide > 5 && wide < 18, label).toBe(true);
  }

  // The defensive line, and behind it as many as were counted. They change sides if one of them made an interception on the other one.
  const front = theirs.filter((man) => FRONT.includes(man.role)).sort((a, b) => a.y - b.y);
  const thief = picture.real && result.interceptor !== null ? defenders[result.interceptor]!.role : null;
  if (!thief || !FRONT.includes(thief)) expect(front.every((man, i) => !i || FRONT.indexOf(man.role) >= FRONT.indexOf(front[i - 1]!.role)), `${name} ${front.map((man) => man.role)}`).toBe(true);
  for (const man of front) expect(man.x, `${name} ${man.name}`).toBeLessThan(2);
  if (box !== null) expect(Math.abs(theirs.filter(inBox).length - Math.max(box, front.length)), `${name} box`).toBeLessThan(2);
  // Linebackers behind it, if they aren't safeties by trade, and the safeties behind those.
  for (const { role, pos, x, wide, name: who } of theirs) if (role === "LB" && !["FS", "SS", "S"].includes(pos)) expect(x > 3 && x < 6 && wide < 13, `${name} ${who} ${x} ${wide}`).toBe(true);
  if (situation.yardsToEndZone > 8) expect(theirs.filter((man) => man.x > 10).length, `${name} deep`).toBe(SHELL[setup.coverage][0]);

  for (const side of [-1, 1]) {
    const split = ours.filter((man) => man.x > -2.5 && man.y * side > 4);
    if (split.some((man) => man.role === "WR")) expect(widest(split).role, name).toBe("WR");
    // A corner is outside of everybody else where a receiver is, unless so many rush and stay deep that nobody is left for him. If one of them made an
    // interception, he may have been on the other side.
    const corner = side > 0 ? "LCB" : "RCB";
    if (!split.some((man) => man.wide > 8.5) || !defenders.some((man) => man.role === corner) || (setup.coverage === "2_MAN" && setup.rushers > 6)) continue;
    const { role } = widest(theirs.filter((man) => man.y * side > 0));
    expect(thief === "LCB" || thief === "RCB" ? role.slice(1) : role, `${name} ${side}`).toBe(thief === "LCB" || thief === "RCB" ? "CB" : corner);
  }
  // Nobody stands on another's feet, but for the passer behind the center.
  for (const men of [ours, theirs]) men.forEach((a, i) => men.slice(i + 1).forEach((b) => {
    if (![a, b].some((man) => man.role === "QB")) expect(gap(a, b), `${name} ${a.name} ${b.name}`).toBeGreaterThan(1.2);
  }));
}

/** The closest defender is exactly as far from the target as asked. */
function checkSeparation({ name, play: { target }, separation, picture }: Case) {
  const { attackers, defenders } = picture.at(picture.arrival);
  const gaps = defenders.map((man) => gap(man, attackers[target]!));
  expect(gaps[picture.nearest], name).toBeCloseTo(separation, 2);
  expect(Math.min(...gaps), name).toBe(gaps[picture.nearest]);
}

/** Above these limits a man or the ball would have jumped, or left the field. A place that isn't a number fails them too. */
function checkMotion({ name, play: { situation }, picture }: Case) {
  let [fastest, widest, deepest, hardest, spin, thrown, highest] = [0, 0, 0, 0, 0, 0, 0];
  for (const { before, frame } of frames(picture)) {
    const was = everyone(before);
    everyone(frame).forEach((man, i) => {
      fastest = Math.max(fastest, gap(man, was[i]!) / STEP);
      widest = Math.max(widest, Math.abs(man.y));
      deepest = Math.max(deepest, man.x);
      hardest = Math.max(hardest, Math.abs(man.speed - was[i]!.speed) / STEP);
      spin = Math.max(spin, Math.abs(man.heading - was[i]!.heading) / STEP);
    });
    thrown = Math.max(thrown, gap(frame.ball, before.ball) / STEP);
    highest = Math.max(highest, frame.ball.height);
  }
  expect(fastest, name).toBeLessThan(10.2);
  expect(hardest, name).toBeLessThan(50);
  expect(spin, name).toBeLessThan(9);
  expect(thrown, name).toBeLessThan(35);
  expect(highest, name).toBeLessThan(15);
  expect(widest, name).toBeLessThan(HALF_WIDTH);
  expect(deepest, name).toBeLessThan(situation.yardsToEndZone + 10);
}

/** The picture ends as the play did, and with nobody in a pile. */
function checkEnding({ name, play: { target, situation, result }, picture }: Case) {
  expect(picture.real, name).toBe(true);
  expect(picture.end, name).toBeGreaterThan(picture.arrival + 1);
  const last = picture.at(picture.end);
  const his = last.attackers[target]!;
  if (result.touchdown) expect(his.x, name).toBeGreaterThan(situation.yardsToEndZone);
  else if (result.complete) expect(his.x, name).toBeCloseTo(result.yards, 1);
  else if (result.returned) expect(last.defenders[picture.nearest]!.x, name).toBeLessThan(situation.yardsToEndZone - 100);
  if (result.complete || result.intercepted) expect(gap(last.ball, result.complete ? his : last.defenders[picture.nearest]!), name).toBeLessThan(0.6);
  else expect(last.ball.height, name).toBeLessThan(0.3);
  // They are drawn larger than life, so any closer than this overlap.
  const men = everyone(last);
  expect(men.flatMap((a, i) => men.slice(i + 1).filter((b) => gap(a, b) < 1.5)).length, name).toBeLessThan(5);
}

it("has the ball and the target in the right place at the same time", () => GRID.forEach(checkBall));

it("leaves the target exactly the asked separation", () => GRID.forEach(checkSeparation));

it("rushes the asked number, and lets them close only with pressure", () => {
  for (const { name, setup, picture } of GRID) {
    expect(new Set(picture.rushing).size, name).toBe(setup.rushers);
    const { attackers, defenders } = picture.at(picture.release);
    const closest = Math.min(...picture.rushing.map((man) => gap(defenders[man]!, attackers[PLAY.passer]!)));
    if (!setup.pressure) expect(closest, name).toBeGreaterThan(2.9);
    else if (setup.timeToThrow > 2) expect(closest, name).toBeLessThan(1.6);
  }
  // Before a very quick throw he can't, and doesn't run faster than people do to try.
  const quick = change({ route: "SLANT", airYards: 4, pressure: true, timeToThrow: 0.8 });
  checkMotion({ name: "quick", play: PLAY, setup: quick, separation: 2, picture: simulate(PLAY, quick, 2) });
  // The line comes first, and drops when fewer come than there are linemen.
  const rushers = (count: number) => simulate(PLAY, change({ rushers: count }), 2).rushing.map((man) => PLAY.defenders[man]!.pos).sort();
  expect(rushers(3)).toEqual(["DT", "NT", "OLB"]);
  expect(rushers(6)).toEqual(["DT", "ILB", "ILB", "NT", "OLB", "OLB"]);
});

it("moves everybody like a person, inside the field", () => GRID.forEach(checkMotion));

it("is smooth between the steps it is made of", () => {
  const picture = simulate(PLAY, PLAY.setup, 2.8);
  for (let time = 0; time < picture.end; time += 0.0137) {
    const [now, next] = [picture.at(time), picture.at(time + 1e-4)];
    everyone(now).forEach((man, i) => expect(gap(man, everyone(next)[i]!)).toBeLessThan(0.002));
    expect(gap(now.ball, next.ball)).toBeLessThan(0.004);
  }
});

it("stays inside when there is little field left on either side", () => {
  for (const yardsToEndZone of [2, 6, 99]) for (const coverage of COVERAGES) {
    const from = play({ situation: { yardsToEndZone } });
    const setup = change({ coverage, route: yardsToEndZone > 50 ? "HITCH/CURL" : "CORNER", airYards: Math.min(8, yardsToEndZone + 4), timeToThrow: 3.2, rushers: 4 });
    const picture = simulate(from, setup, 1.5);
    for (const { frame } of frames(picture)) for (const man of everyone(frame)) {
      expect(man.x).toBeLessThan(yardsToEndZone + 10);
      expect(man.x).toBeGreaterThan(yardsToEndZone - 110);
    }
  }
});

it("lines everybody up where he played", () => GRID.forEach(checkLineUp));

it("shows the coverage: who is deep before the snap, and who is when the ball is thrown", () => {
  for (const coverage of COVERAGES) {
    const picture = simulate(PLAY, change({ coverage, route: "HITCH/CURL", airYards: 6, rushers: 4, pressure: false, timeToThrow: 2.8 }), 2);
    const count = (time: number, yards: number) => picture.at(time).defenders.filter((man) => man.x > yards).length;
    const [before, deep] = SHELL[coverage];
    expect(count(0, 10), coverage).toBe(before);
    expect(count(picture.release, 12), coverage).toBeGreaterThanOrEqual(deep);
  }
});

it("stops when the ball arrives if the setup was changed", () => {
  for (const { name, picture } of GRID) {
    expect(picture.real, name).toBe(false);
    expect(picture.end, name).toBe(picture.arrival);
  }
  const single: Partial<ThrowSetup>[] = [{ route: "POST" }, { airYards: 32 }, { side: "right" }, { coverage: "COVER_2" }, { rushers: 4 }, { pressure: false }, { timeToThrow: 5.5 }];
  for (const one of single) expect(simulate(PLAY, change(one), 2).real, JSON.stringify(one)).toBe(false);
});

/** A play with its own setup, which ends as it did. */
const really = (name: string, from: Play, separation = 2): Case => ({ name, play: from, setup: from.setup, separation, picture: simulate(from, { ...from.setup }, separation) });

it("shows what really happened if it wasn't", () => {
  const MISSED = { complete: false, yards: 0 };
  for (const [name, result] of Object.entries({ caught: { yards: 41 }, touchdown: { yards: 53, touchdown: true }, dropped: MISSED, stolen: { ...MISSED, intercepted: true } })) {
    checkEnding(really(name, play({ result })));
  }
  const dropped = really("dropped", play({ result: MISSED })).picture;
  expect(gap(dropped.at(dropped.end).ball, dropped.spot)).toBeGreaterThan(0.5);
});

it("gives an interception to the man who made it, wherever he plays", () => {
  const deep = PLAY.setup;
  const screen: Partial<ThrowSetup> = { route: "SCREEN", airYards: -3, timeToThrow: 1.8 };
  const curl: Partial<ThrowSetup> = { route: "HITCH/CURL", airYards: 10, timeToThrow: 2.6 };
  // The place of the man in `defenders`, and how deep he lines up. The two linemen are rushing.
  const cases: [man: number, from: number, to: number, setup: Partial<ThrowSetup>][] = [
    [0, 1, 9, deep], [2, 1, 9, curl], [4, 8, 16, deep], [10, 5, 16, curl], [5, 2, 7, curl], [8, 0, 7, screen], [3, 0, 2, screen], [7, 0, 2, { ...screen, side: "middle" }],
  ];
  for (const [man, from, to, setup] of cases) for (const separation of [0.8, 3]) for (const returned of [false, true]) {
    const name = `${PLAY.defenders[man]!.name} ${setup.route} ${separation}`;
    const stolen = really(name, play({ setup, result: { complete: false, yards: 0, intercepted: true, interceptor: man, returned } }), separation);
    [checkBall, checkSeparation, checkMotion, checkEnding].forEach((check) => check(stolen));
    const { picture } = stolen;
    expect(picture.at(0).defenders[man]!.x, name).toBeGreaterThan(from);
    expect(picture.at(0).defenders[man]!.x, name).toBeLessThan(to);
    // From then on he has it, wherever he goes.
    for (const { time, frame } of frames(picture)) if (time >= picture.arrival) expect(gap(frame.ball, frame.defenders[man]!), name).toBeLessThan(0.6);
  }
});

it("throws to a back in the usual time, though the play starts with a fake to him", () => {
  for (const route of ["SCREEN", "SWING", "TEXAS/ANGLE", "WHEEL"] as const) for (const side of SIDES) for (const formation of ["SHOTGUN", "UNDER CENTER", "PISTOL"] as const) for (const timeToThrow of [1.5, 2.2, 3]) {
    const from = play({ formation, target: 4, situation: { playAction: true } });
    const setup = change({ route, side, airYards: DEPTH[route], timeToThrow });
    checkBall({ name: `${route} ${side} ${formation} ${timeToThrow}`, play: from, setup, separation: 2, picture: simulate(from, setup, 2) });
  }
});

/** The setup with one thing changed, as the page would do it. What it is depends on `n`. */
function changed({ setup, situation }: Play, n: number): ThrowSetup {
  const other = <T>(all: readonly T[], now: T) => all.filter((one) => one !== now)[n % (all.length - 1)]!;
  const changes: Partial<ThrowSetup>[] = [
    { route: other(ROUTES, setup.route) }, { side: other(SIDES, setup.side) }, { coverage: other(COVERAGES, setup.coverage) }, { rushers: other([3, 4, 5, 6, 7], setup.rushers) },
    { pressure: !setup.pressure }, { timeToThrow: other([1.5, 2, 3, 4, 5], setup.timeToThrow) }, { airYards: other(depthRange(setup.route), setup.airYards) },
  ];
  return fitSetup({ ...setup, ...changes[n % changes.length] }, situation);
}

it("does all that for the real plays, as they were and with a change", async () => {
  const plays = (await Promise.all(SEASONS.map(loadPlays))).flat();
  for (let i = 0; i < plays.length; i += 4) {
    const from = plays[i]!;
    const setup = i % 8 ? changed(from, (i - 4) / 8) : from.setup;
    const separation = estimatedSeparation(from, setup);
    const one: Case = { name: `${from.id} ${JSON.stringify(setup)}`, play: from, setup, separation, picture: simulate(from, setup, separation) };
    [checkBall, checkSeparation, checkMotion, checkLineUp].forEach((check) => check(one));
    expect(new Set(one.picture.rushing).size, one.name).toBe(setup.rushers);
    if (i % 8 === 0) checkEnding(one);
  }
}, 60_000);

it("is the same every time", () => {
  const [one, two] = [simulate(PLAY, PLAY.setup, 2.8), simulate(PLAY, PLAY.setup, 2.8)];
  expect(one.at(2.345)).toEqual(two.at(2.345));
  // Asking for one moment doesn't change another.
  one.at(5);
  expect(one.at(2.345)).toEqual(two.at(2.345));
});
