import type { Frame, Play, Simulation, Spot, View } from "../types";
import { depthOf, frameView, type Margins, type Point, type Pose, reach } from "./camera";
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
  /** How much of its way the camera has gone with him, from 0 to 1, in even steps from the arrival to the end. */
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
  return {
    arrival, end, start, finish,
    company: play.result.complete || stolen(play, simulation) ? [...last.attackers, ...last.defenders].filter((man) => Math.hypot(man.x - finish.x, man.y - finish.y) < 6.5) : [],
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

/** The camera for a play. */
export interface Shot {
  /** Where it stands until the ball arrives. */
  still: Pose;
  /** Where it is at any time. Nothing but the time decides that, so going back and forth shows the same again. */
  at(time: number): Pose;
}

/** The camera stands still until the ball arrives. Then it goes along with whoever has it, but only if he or those at the finish would leave the picture. */
export function film(view: View, points: Point[], run: Run | null, aspect: number, orbit = 0): Shot {
  const still = frameView(view, points, aspect, orbit);
  if (!run) return { still, at: () => still };
  const him = standing(run.finish);
  // On a very long throw he may still get a little smaller than he is at the catch.
  const least = reach(him, still, aspect, EDGE, Math.max(FARTHEST, 1.2 * depthOf([run.start.y, 0, -run.start.x], still)));
  const most = reach(him, still, aspect, MIDDLE);
  const [near, far] = [Math.hypot(...least), Math.hypot(...most)];
  // The further he would be out of the picture, the closer to the middle he ends. So a little too far is only a small move.
  const ran = Math.hypot(run.finish.x - run.start.x, run.finish.y - run.start.y);
  const share = Math.min(smooth(0, 8, near), clamp((MOST * ran - near) / Math.max(far - near, 1e-6), 0, 1));
  let [x, z] = [mix(least[0], most[0], share), mix(least[1], most[1], share)];
  if (run.company.length) {
    const more = reach(run.company.flatMap(standing), { ...still, x: still.x + x, z: still.z + z }, aspect, PICTURE);
    [x, z] = [x + more[0], z + more[1]];
  }
  if (!x && !z) return { still, at: () => still };
  const last = run.gone.length - 1;
  return {
    still,
    at: (time) => {
      const at = clamp((time - run.arrival) / (run.end - run.arrival), 0, 1) * last;
      const k = Math.min(last - 1, Math.floor(at));
      const gone = mix(run.gone[k]!, run.gone[k + 1]!, at - k);
      return { ...still, x: still.x + x * gone, z: still.z + z * gone };
    },
  };
}
