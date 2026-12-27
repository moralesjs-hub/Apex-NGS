import { BufferGeometry, Float32BufferAttribute, Vector3 } from "three";
import type { Spot } from "../types";

/** Yards on the field to the 3D scene: downfield is away from the camera (-z), the offense's right is +x and up is +y. */
export const toScene = ({ x, y }: Spot, height = 0, into = new Vector3()) => into.set(y, height, -x);

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** 0 before `from`, 1 after `to`, and smooth between them. */
export const smooth = (from: number, to: number, value: number) => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

export interface YardNumber {
  /** Yards from the ball. */
  x: number;
  value: number;
  /** Which way the nearer goal line is, for the arrow: 1 downfield, -1 behind, 0 at midfield. */
  toward: -1 | 0 | 1;
}

/** The numbers painted every ten yards, from where the ball is. */
export function yardNumbers(yardsToEndZone: number): YardNumber[] {
  return [10, 20, 30, 40, 50, 60, 70, 80, 90].map((toGoal) => ({
    x: yardsToEndZone - toGoal,
    value: Math.min(toGoal, 100 - toGoal),
    toward: toGoal === 50 ? 0 : toGoal < 50 ? 1 : -1,
  }));
}

/** "Amon-Ra St. Brown" is St. Brown and "Marvin Harrison Jr." is Harrison. */
export function lastName(name: string) {
  const words = name.trim().split(/\s+/).filter((word, i) => i === 0 || !/^(jr|sr|ii|iii|iv|v)\.?$/i.test(word));
  return words.slice(1).join(" ") || name;
}

/** A picture lying on the grass. `right` is the direction its text runs, and `cell` the part of the texture: left, top, right, bottom from 0 to 1. */
export interface Decal { at: Spot; right: Spot; width: number; height: number; cell: [number, number, number, number] }

export function decalGeometry(decals: Decal[]) {
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (const { at, right, width, height, cell: [left, top, far, bottom] } of decals) {
    const first = position.length / 3;
    // Up in the text is a quarter turn left from its direction, seen from above.
    const up = { x: right.y, y: -right.x };
    for (const [across, along] of [[-1, 1], [1, 1], [1, -1], [-1, -1]] as const) {
      const x = at.x + (right.x * across * width + up.x * along * height) / 2;
      const y = at.y + (right.y * across * width + up.y * along * height) / 2;
      position.push(y, 0, -x);
      uv.push(across < 0 ? left : far, 1 - (along > 0 ? top : bottom));
    }
    index.push(first, first + 2, first + 1, first, first + 3, first + 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}
