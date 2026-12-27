import type { View } from "../types";
import { clamp } from "./place";

/** Radians, from the top of the picture to the bottom. */
export const FIELD_OF_VIEW = 0.62;

/** A place in the scene: x to the offense's right, y up, z back towards the offense's own end zone. */
export type Point = [x: number, y: number, z: number];

/** Where the camera looks from. All plain numbers, so one view can turn into another without passing through the ground. */
export interface Pose {
  /** Radians. 0 looks downfield, a quarter turn looks from the offense's right, with downfield to the right of the picture. */
  azimuth: number;
  /** Radians down from the horizon. */
  pitch: number;
  /** What it turns around. */
  x: number; y: number; z: number;
  distance: number;
}

export function axes(azimuth: number, pitch: number) {
  const [sinA, cosA, sinP, cosP] = [Math.sin(azimuth), Math.cos(azimuth), Math.sin(pitch), Math.cos(pitch)];
  return {
    forward: [-sinA * cosP, -sinP, -cosA * cosP] as Point,
    right: [cosA, 0, -sinA] as Point,
    up: [-sinA * sinP, cosP, -cosA * sinP] as Point,
  };
}
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Shares of the picture left free, for the labels and so nobody stands at the very edge. */
export interface Margins { top: number; bottom: number; side: number }

/** The closest the camera can be with every point in the picture. `slack` is how much closer the height alone would let it. */
export function fit(points: Point[], azimuth: number, pitch: number, aspect: number, margins: Margins): Pose & { slack: number } {
  const { forward, right, up } = axes(azimuth, pitch);
  const tall = Math.tan(FIELD_OF_VIEW / 2);
  const [side, above, below] = [tall * aspect * (1 - 2 * margins.side), tall * (1 - 2 * margins.top), tall * (1 - 2 * margins.bottom)];
  // How far each edge of the picture has to be from the origin to have all points inside of it.
  let [rightmost, leftmost, top, bottom, depth] = [-Infinity, -Infinity, -Infinity, -Infinity, 0];
  for (const point of points) {
    const [r, u, f] = [dot(point, right), dot(point, up), dot(point, forward)];
    rightmost = Math.max(rightmost, r - f * side);
    leftmost = Math.max(leftmost, -r - f * side);
    top = Math.max(top, u - f * above);
    bottom = Math.max(bottom, -u - f * below);
    depth += f / points.length;
  }
  const forWidth = -(rightmost + leftmost) / (2 * side);
  const forHeight = -(top + bottom) / (above + below);
  const back = Math.min(forWidth, forHeight);
  const across = (rightmost - leftmost) / 2;
  const high = (top + back * above - bottom - back * below) / 2;
  const distance = depth - back;
  const at = (i: 0 | 1 | 2) => right[i] * across + up[i] * high + forward[i] * depth;
  return { azimuth, pitch, x: at(0), y: at(1), z: at(2), distance, slack: forHeight - forWidth };
}

/** How far away from the camera a point is, along the way it looks. */
export const depthOf = ([x, y, z]: Point, { azimuth, pitch, distance, ...from }: Pose) => dot([x - from.x, y - from.y, z - from.z], axes(azimuth, pitch).forward) + distance;

/**
 * How far the camera has to go over the ground, along x and z, until every point is inside of the margins and no deeper than `deepest`.
 * Only as far as it takes, so not at all if they are already. Points too far apart for one picture stick out on both sides alike.
 */
export function reach(points: Point[], pose: Pose, aspect: number, margins: Margins, deepest = Infinity): [x: number, z: number] {
  const { right, up } = axes(pose.azimuth, pose.pitch);
  const tall = Math.tan(FIELD_OF_VIEW / 2);
  const [side, above, below] = [tall * aspect * (1 - 2 * margins.side), tall * (1 - 2 * margins.top), tall * (1 - 2 * margins.bottom)];
  const [sinA, cosA, sinP, cosP] = [Math.sin(pose.azimuth), Math.cos(pose.azimuth), Math.sin(pose.pitch), Math.cos(pose.pitch)];
  const least = (low: number, high: number) => (low > high ? (low + high) / 2 : clamp(0, low, high));
  const seen = points.map((point) => {
    const from: Point = [point[0] - pose.x, point[1] - pose.y, point[2] - pose.z];
    return { r: dot(from, right), u: dot(from, up), depth: depthOf(point, pose) };
  });
  // Every yard ahead brings a point closer and further down in the picture. Hardly so at the horizon, but nobody leaves the picture up there.
  const down = sinP - above * cosP;
  const ahead = least(
    Math.max(...seen.map(({ u, depth }) => Math.max(down > 0.05 ? (u - above * depth) / down : -Infinity, (depth - deepest) / cosP))),
    Math.min(...seen.map(({ u, depth }) => (u + below * depth) / (sinP + below * cosP))),
  );
  const wide = seen.map(({ r, depth }) => ({ r, half: side * (depth - ahead * cosP) }));
  const across = least(Math.max(...wide.map(({ r, half }) => r - half)), Math.min(...wide.map(({ r, half }) => r + half)));
  return [cosA * across - sinA * ahead, -sinA * across - cosA * ahead];
}

const DEGREE = Math.PI / 180;
/** Lowest and highest pitch of each view. A tall frame looks down more steeply, which shows more field and costs no size. */
const PITCH: Record<View, [number, number]> = { broadcast: [21, 52], sideline: [17, 48], above: [89, 89] };
const MARGINS: Record<View, Margins> = {
  broadcast: { top: 0.13, bottom: 0.07, side: 0.07 },
  sideline: { top: 0.14, bottom: 0.1, side: 0.07 },
  above: { top: 0.1, bottom: 0.06, side: 0.06 },
};
/** At least this share of the picture stays free at the bottom. */
export const above = (floor: number, margins: Margins): Margins => ({ ...margins, bottom: Math.max(margins.bottom, floor) });

/** The picture of a view that has all of the play in it, whatever the shape of the frame. `orbit` is how far the visitor turned it. */
export function frameView(view: View, points: Point[], aspect: number, orbit = 0, floor = 0): Pose {
  const [low, high] = PITCH[view];
  const margins = above(floor, MARGINS[view]);
  let azimuth = view === "sideline" ? Math.PI / 2 : 0;
  // From above a long throw goes along the longer side of a wide frame, where it is much larger.
  if (view === "above") {
    const [upright, across] = [0, Math.PI / 2].map((way) => fit(points, way, low * DEGREE, aspect, margins).distance);
    if (across! * 1.25 < upright!) azimuth = Math.PI / 2;
  }
  azimuth += orbit;
  let best = fit(points, azimuth, low * DEGREE, aspect, margins);
  for (let pitch = low + 1; pitch <= high && best.slack > 0; pitch++) best = fit(points, azimuth, pitch * DEGREE, aspect, margins);
  return best;
}

/** Where a point is in the picture, from -1 to 1 to the right and up, or null behind the camera. */
export function project(point: Point, pose: Pose, aspect: number): [number, number] | null {
  const { forward, right, up } = axes(pose.azimuth, pose.pitch);
  const from: Point = [point[0] - pose.x, point[1] - pose.y, point[2] - pose.z];
  const depth = dot(from, forward) + pose.distance;
  if (depth <= 0) return null;
  const tall = Math.tan(FIELD_OF_VIEW / 2) * depth;
  return [dot(from, right) / (tall * aspect), dot(from, up) / tall];
}

const KEYS = ["azimuth", "pitch", "x", "y", "z", "distance"] as const;
const nowhere = (): Pose => ({ azimuth: 0, pitch: 0, x: 0, y: 0, z: 0, distance: 0 });

/**
 * Takes the camera to another place without a jolt. It keeps how far away from there it still is, and that dies out like a spring that doesn't
 * overshoot. Where the camera belongs may move with the play meanwhile. It goes along with that at once, so at rest the picture is only a matter of the time.
 */
export class Glide {
  private away = nowhere();
  private speed = nowhere();

  /** The camera is at `from`, and belongs at `to` from now on. If that is half a field away, as after a long run, it is there at once. */
  start(from: Pose, to: Pose) {
    if (Math.hypot(from.x - to.x, from.z - to.z) > 45) return this.stop();
    for (const key of KEYS) this.away[key] = from[key] - to[key];
  }
  stop() {
    this.away = nowhere();
    this.speed = nowhere();
  }
  /** True while it is still on the way. */
  step(seconds: number): boolean {
    const pull = 9;
    const time = clamp(seconds, 0, 0.1);
    const kept = Math.exp(-pull * time);
    let moving = false;
    for (const key of KEYS) {
      const change = (this.speed[key] + pull * this.away[key]) * time;
      this.speed[key] = (this.speed[key] - pull * change) * kept;
      this.away[key] = (this.away[key] + change) * kept;
      if (Math.abs(this.away[key]) > 1e-3 || Math.abs(this.speed[key]) > 1e-2) moving = true;
    }
    if (!moving) this.stop();
    return moving;
  }
  /** Where the camera is now, if it belongs at `goal`. */
  from(goal: Pose): Pose {
    const pose = nowhere();
    for (const key of KEYS) pose[key] = goal[key] + this.away[key];
    return pose;
  }
}
