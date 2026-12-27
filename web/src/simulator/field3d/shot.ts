import type { Frame, Play, Simulation, Spot, View } from "../types";
import { above, depthOf, frameView, type Margins, type Point, type Pose, reach } from "./camera";
import { clamp, mix, smooth } from "./place";
import type { Track } from "./squad";

/** Seconds between the moments that are looked at beforehand. */
const STEP = 0.05;

/** Whether it ends with an interception, as the real play did. Then the man who made it has the ball, and the space around the target says nothing. */
export const stolen = (play: Play, simulation: Simulation) => simulation.real && play.result.intercepted;

const standing = ({ x, y }: Spot): Point[] => [[y, 0, -x], [y, 2.6, -x]];

/** What has to be in the picture until the ball arrives. */
export function pointsOf(view: View, play: Play, simulation: Simulation, tracks: Track[]): Point[] {
  const { release, arrival, nearest } = simulation;
  const until = (time: number) => ({ spots }: Track) => spots.slice(0, Math.ceil(time / STEP) + 1).filter((_, k, all) => k % 3 === 0 || k === all.length - 1);
  const points = [play.passer, play.target, play.attackers.length + nearest].map((man) => tracks[man]!).flatMap(until(arrival + 0.25)).flatMap(standing);
  // From above one wants to see how both teams line up, and how the defense drops back until the throw.
  if (view === "above") points.push(...tracks.flatMap(until(release)).flatMap(standing));
  for (let i = 0; i <= 8; i++) {
    const { ball } = simulation.at(mix(release, arrival, i / 8));
    points.push([ball.y, ball.height + 0.6, -ball.x]);
  }
  // Enough of the line and the backfield to tell what is going on.
  points.push([-7, 0, 9], [7, 0, 9], [-7, 0, -13], [7, 0, -13]);
  return points;
}

/** What comes after the arrival, as far as the camera has to know. */
export interface Run {
  arrival: number;
  end: number;
  /** Where whoever has the ball gets it, and where he is when the picture ends. */
  start: Spot;
  finish: Spot;
  /** Those around him then. */
  company: Spot[];
  /** Whether he went all the way with an interception. That is no straight run, but around everyone. */
  home: boolean;
  /** Where he is in even steps from the arrival to the end, without the sharp turns. */
  way: Spot[];
  /** How much of its way the camera has gone with him at each of these steps, from 0 to 1. */
  gone: number[];
}

/** Over how many steps the camera gets up to his speed, and how many of those it looks ahead. The ones in the middle count the most. */
const [EVEN, AHEAD] = [12, 3];
const WEIGHTS = Array.from({ length: EVEN }, (_, j) => 1 - Math.cos((2 * Math.PI * (j + 0.5)) / EVEN));

/** Null if the picture ends with the arrival. */
export function runOf(play: Play, simulation: Simulation): Run | null {
  const { arrival, end } = simulation;
  if (end - arrival < STEP) return null;
  const count = Math.ceil((end - arrival) / STEP);
  const frames = Array.from({ length: count + 1 }, (_, k) => simulation.at(mix(arrival, end, k / count)));
  const him = ({ attackers, defenders }: Frame) => (stolen(play, simulation) ? defenders[simulation.nearest]! : attackers[play.target]!);
  const last = frames.at(-1)!;
  const [start, finish] = [him(frames[0]!), him(last)];
  const [dx, dy] = [finish.x - start.x, finish.y - start.y];
  const far = Math.hypot(dx, dy);
  const behind = frames.map((frame, k) => { const { x, y } = him(frame); return far < 3 ? k / count : clamp(((x - start.x) * dx + (y - start.y) * dy) / far ** 2, 0, 1); });
  // The mean of the moments around, because he is at full speed when he catches the ball, and the camera would start with a jolt.
  const mean = behind.map((_, k) => WEIGHTS.reduce((sum, weight, j) => sum + weight * (behind[Math.min(count, k + AHEAD - j)] ?? 0), 0));
  const around = (k: number, axis: "x" | "y") => WEIGHTS.reduce((sum, weight, j) => sum + (weight / EVEN) * him(frames[clamp(k + EVEN / 2 - j, 0, count)]!)[axis], 0);
  return {
    arrival, end, start, finish,
    company: play.result.complete || stolen(play, simulation) ? [...last.attackers, ...last.defenders].filter((man) => Math.hypot(man.x - finish.x, man.y - finish.y) < 6.5) : [],
    home: stolen(play, simulation) && play.result.returned,
    way: frames.map((_, k) => ({ x: around(k, "x"), y: around(k, "y") })),
    gone: mean.map((at) => (at - mean[0]!) / (mean.at(-1)! - mean[0]!)),
  };
}

/** Whoever is inside of this is in the picture. */
const PICTURE: Margins = { top: 0.03, bottom: 0.03, side: 0.03 };
/** The same for him, who would be hidden behind his own name at the very top. */
const EDGE: Margins = { ...PICTURE, top: 0.08 };
/** Yards from the camera. If he runs away further than this he is so small that he might as well be out of the picture. */
const FARTHEST = 100;
/** Where he ends when the camera goes far with him. */
const MIDDLE: Margins = { top: 0.36, bottom: 0.3, side: 0.28 };
/** How much further than he runs the camera goes at most to bring him there. More would be a rush. */
const MOST = 1.25;

/** When the camera goes with the ball: its distance in yards at the end, how high it looks, the least seconds on the way, and those it takes to get used to him. */
const [CLOSE, CHEST, NEARING, MEETING] = [21, 1.3, 1.6, 0.8];
/** All that the camera goes by on the way there, so that it can't tell who gets the ball. */
export type Throw = Pick<Simulation, "release" | "arrival" | "spot">;

/** The camera for a play. */
export interface Shot {
  /** Where it stands until the ball arrives. */
  still: Pose;
  /** Where it is at any time. Nothing but the time decides that, so going back and forth shows the same again. */
  at(time: number): Pose;
}

/**
 * The camera stands still until the ball arrives. Then it goes along with whoever has it, but only if he or those at the finish would leave the picture.
 * With `close` it goes with that throw instead, to where the ball comes down, and then with him. Where the whole play is in the picture everyone is small,
 * on a phone too small to see who has the ball. It also goes with a man on his way home. `floor` is the share of the picture that is covered at the bottom.
 */
export function film(view: View, points: Point[], run: Run | null, aspect: number, orbit = 0, floor = 0, close: Throw | null = null): Shot {
  const still = frameView(view, points, aspect, orbit, floor);
  if (!run) return { still, at: () => still };
  const last = run.way.length - 1;
  /** What a list has for this time, between two of its steps. */
  const read = (time: number, value: (k: number) => number) => {
    const at = clamp((time - run.arrival) / (run.end - run.arrival), 0, 1) * last;
    const k = Math.min(last - 1, Math.floor(at));
    return mix(value(k), value(k + 1), at - k);
  };
  const goes = close ?? (run.home ? { release: run.arrival, arrival: run.arrival, spot: run.start } : null);
  if (goes) {
    const { release, arrival, spot } = goes;
    const near = Math.min(still.distance, CLOSE);
    return {
      still,
      at: (time) => {
        const there = smooth(release, Math.max(arrival, release + NEARING), time);
        const his = smooth(run.arrival, run.arrival + MEETING, time);
        const [x, y] = (["x", "y"] as const).map((axis) => mix(spot[axis], read(time, (k) => run.way[k]![axis]), his));
        return { ...still, x: mix(still.x, y!, there), y: mix(still.y, CHEST, there), z: mix(still.z, -x!, there), distance: mix(still.distance, near, there) };
      },
    };
  }
  const him = standing(run.finish);
  // On a very long throw he may still get a little smaller than he is at the catch.
  const least = reach(him, still, aspect, above(floor, EDGE), Math.max(FARTHEST, 1.2 * depthOf([run.start.y, 0, -run.start.x], still)));
  const most = reach(him, still, aspect, above(floor, MIDDLE));
  const [near, far] = [Math.hypot(...least), Math.hypot(...most)];
  // The further he would be out of the picture, the closer to the middle he ends. So a little too far is only a small move.
  const ran = Math.hypot(run.finish.x - run.start.x, run.finish.y - run.start.y);
  const share = Math.min(smooth(0, 8, near), clamp((MOST * ran - near) / Math.max(far - near, 1e-6), 0, 1));
  let [x, z] = [mix(least[0], most[0], share), mix(least[1], most[1], share)];
  if (run.company.length) {
    const more = reach(run.company.flatMap(standing), { ...still, x: still.x + x, z: still.z + z }, aspect, above(floor, PICTURE));
    [x, z] = [x + more[0], z + more[1]];
  }
  if (!x && !z) return { still, at: () => still };
  return {
    still,
    at: (time) => {
      const gone = read(time, (k) => run.gone[k]!);
      return { ...still, x: still.x + x * gone, z: still.z + z * gone };
    },
  };
}
