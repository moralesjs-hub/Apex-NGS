import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { Color, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayClock } from "./clock";
import { Field3D, type Field3DProps } from "./Field3D";
import { fit, frameView, Glide, type Point, project } from "./field3d/camera";
import { bend, newPosture, pose, type Role } from "./field3d/footballer";
import { type Label, placeLabels } from "./field3d/labels";
import { chanceColor, ribbon } from "./field3d/overlay";
import { decalGeometry, lastName, yardNumbers } from "./field3d/place";
import { follow } from "./field3d/squad";
import { simulate } from "./motion";
import { PLAY } from "./testing";
import type { View } from "./types";

const simulation = simulate(PLAY, PLAY.setup, 2.4);
const props = (clock: PlayClock): Field3DProps => ({
  play: PLAY, simulation, clock, view: "broadcast", layers: { zones: true, paths: true }, summary: "Love throws to Williams.",
  zones: [{ fromX: 0, toX: 5, fromY: -8, toY: 8, chance: 0.7 }],
});

afterEach(cleanup);

// jsdom has no WebGL, like some browsers.
describe("Field3D without WebGL", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("says what is missing, and what the picture would show", () => {
    render(<StrictMode><Field3D {...props(new PlayClock())} /></StrictMode>);
    expect(screen.getByRole("img", { name: "Love throws to Williams." })).toBeTruthy();
    expect(screen.getByText(/needs WebGL/).textContent).toContain("The numbers still work.");
    expect(document.querySelector("canvas")).toBeNull();
  });

  it("still moves the clock while the play runs, until the end", () => {
    const clock = new PlayClock();
    clock.setEnd(1);
    render(<StrictMode><Field3D {...props(clock)} /></StrictMode>);
    act(() => vi.advanceTimersByTime(500));
    expect(clock.time).toBe(0);
    act(() => { clock.play(); vi.advanceTimersByTime(500); });
    expect(clock.time).toBeGreaterThan(0.4);
    expect(clock.time).toBeLessThan(0.52);
    act(() => vi.advanceTimersByTime(700));
    expect(clock.time).toBe(1);
    expect(clock.playing).toBe(false);
  });

  it("lets go of the clock when it is taken away or gets another one", () => {
    const [first, second] = [new PlayClock(), new PlayClock()];
    first.setEnd(9);
    second.setEnd(9);
    const { rerender, unmount } = render(<Field3D {...props(first)} />);
    rerender(<Field3D {...props(second)} view="above" layers={{ zones: false, paths: false }} zones={[]} />);
    act(() => { first.play(); second.play(); vi.advanceTimersByTime(300); });
    expect(first.time).toBe(0);
    expect(second.time).toBeGreaterThan(0.2);
    unmount();
    const { time } = second;
    vi.advanceTimersByTime(300);
    expect(second.time).toBe(time);
  });
});

describe("the field", () => {
  it("has the right numbers in the right places", () => {
    // From the other team's 53 yards out, midfield is 3 yards ahead.
    const numbers = yardNumbers(53);
    expect(numbers.find(({ x }) => x === 3)).toMatchObject({ value: 50, toward: 0 });
    expect(numbers.find(({ x }) => x === 43)).toMatchObject({ value: 10, toward: 1 });
    expect(numbers.find(({ x }) => x === -7)).toMatchObject({ value: 40, toward: -1 });
    expect(numbers.map(({ value }) => value)).toEqual([10, 20, 30, 40, 50, 40, 30, 20, 10]);
  });

  it("lays pictures on the grass with their face up and the right way around", () => {
    // Read from behind the offense: its text runs to the right.
    const at = decalGeometry([{ at: { x: 10, y: 4 }, right: { x: 0, y: 1 }, width: 2, height: 1, cell: [0, 0, 1, 1] }]);
    const corner = (i: number) => new Vector3().fromBufferAttribute(at.getAttribute("position"), i);
    expect(corner(0).toArray()).toEqual([3, 0, -10.5]);
    expect(corner(2).toArray()).toEqual([5, 0, -9.5]);
    const [a, b, c] = [0, 1, 2].map((i) => corner(at.index!.getX(i)));
    expect(b!.sub(a!).cross(c!.sub(a!)).y).toBeGreaterThan(0);
  });

  it("draws a line in as many pieces as there are moments, so that it can stop at any of them", () => {
    const spots = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0 }];
    expect(ribbon(spots, 0.2).index!.count).toBe(18);
    expect(ribbon(spots, 0.2, 0.5).index!.count).toBe(18);
    expect([...ribbon(spots, 0.2).getAttribute("position").array].every(Number.isFinite)).toBe(true);
  });

  it("gets lighter with every bit of chance", () => {
    const light = (chance: number) => { const { r, g, b } = chanceColor(chance, new Color()); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    for (let chance = 0.15; chance < 0.9; chance += 0.05) expect(light(chance + 0.05)).toBeGreaterThan(light(chance));
    expect(light(1)).toBeLessThanOrEqual(1);
  });

  it("shortens names to what is on a shirt", () => {
    expect(["Jordan Love", "Amon-Ra St. Brown", "Marvin Harrison Jr.", "Kenneth Walker III", "Demetrius Flannigan-Fowles", "Prince"].map(lastName))
      .toEqual(["Love", "St. Brown", "Harrison", "Walker", "Flannigan-Fowles", "Prince"]);
  });
});

describe("the camera", () => {
  const play = (depth: number, side: number): Point[] => [[0, 0, 7], [0, 2.6, 7], [side, 0, -depth], [side, 2.6, -depth], [side / 2, 4 + depth / 5, -depth / 2], [-6, 0, 8], [6, 0, -9]];
  const cases = (["broadcast", "sideline", "above"] as View[]).flatMap((view) => [2.2, 16 / 9, 0.95, 0.6].flatMap((aspect) => [4, 18, 50].map((depth) => ({ view, aspect, depth }))));

  it.each(cases)("has all of a $depth yard throw in the $view picture, $aspect wide", ({ view, aspect, depth }) => {
    for (const orbit of [0, 0.7, -0.7]) {
      const points = play(depth, -20);
      const camera = frameView(view, points, aspect, orbit);
      const seen = points.map((point) => project(point, camera, aspect)!);
      for (const [x, y] of seen) {
        expect(Math.abs(x)).toBeLessThan(0.93);
        expect(Math.abs(y)).toBeLessThan(0.93);
      }
      // And no further away than it has to be.
      const [width, height] = [0, 1].map((i) => Math.max(...seen.map((at) => at[i]!)) - Math.min(...seen.map((at) => at[i]!)));
      expect(Math.max(width!, height!)).toBeGreaterThan(1.4);
    }
  });

  it("looks down more steeply in a tall frame", () => {
    expect(frameView("broadcast", play(18, -20), 0.95).pitch).toBeGreaterThan(frameView("broadcast", play(18, -20), 16 / 9).pitch);
  });

  it("shows downfield up from behind, and to the right from the sideline and for long throws from above", () => {
    const [behind, beside] = [frameView("broadcast", play(18, 5), 1.8), frameView("sideline", play(18, 5), 1.8)];
    const move = (camera: typeof behind) => { const [a, b] = [project([0, 0, 0], camera, 1.8)!, project([0, 0, -10], camera, 1.8)!]; return [b[0] - a[0], b[1] - a[1]]; };
    expect(move(behind)[1]).toBeGreaterThan(0.1);
    expect(move(beside)[0]).toBeGreaterThan(0.1);
    expect(frameView("above", play(5, -20), 1.8).azimuth).toBe(0);
    expect(frameView("above", play(50, -20), 1.8).azimuth).toBeCloseTo(Math.PI / 2);
    expect(frameView("above", play(50, -20), 0.95).azimuth).toBe(0);
  });

  it("glides to a goal, without going past it", () => {
    const margins = { top: 0.1, bottom: 0.1, side: 0.1 };
    const [from, to] = [fit(play(5, -20), 0, 0.4, 1.8, margins), fit(play(50, 10), 1.5, 0.9, 1.8, margins)];
    const glide = new Glide();
    expect(glide.step(from, 0.016)).toBe(false);
    let moves = 0;
    let last = from.distance;
    while (glide.step(to, 0.016)) {
      expect(glide.pose!.distance).toBeGreaterThanOrEqual(last - 1e-9);
      last = glide.pose!.distance;
      if (++moves > 300) break;
    }
    expect(moves).toBeGreaterThan(20);
    expect(moves).toBeLessThan(150);
    expect(glide.pose!.distance).toBeCloseTo(to.distance);
    expect(glide.pose!.azimuth).toBeCloseTo(1.5);
  });
});

describe("the labels", () => {
  const frame = { width: 360, height: 380 };
  const overlap = (labels: Label[]) => {
    const at = placeLabels(labels, frame);
    return labels.some((a, i) => labels.some((b, j) => j > i
      && at[i]!.left < at[j]!.left + b.width && at[j]!.left < at[i]!.left + a.width && at[i]!.top < at[j]!.top + b.height && at[j]!.top < at[i]!.top + a.height));
  };
  const label = (x: number, y: number, below = false): Label => ({ x, y, width: 80, height: 20, below });

  it("stay where they belong when there is room", () => {
    expect(placeLabels([label(100, 100), label(250, 100), label(100, 160, true)], frame)).toEqual([{ left: 60, top: 80 }, { left: 210, top: 80 }, { left: 60, top: 160 }]);
  });

  it("never cover each other, wherever the men are", () => {
    for (let x = 0; x <= 360; x += 12) for (let y = 0; y <= 380; y += 19) {
      expect(overlap([label(180, 200), label(x, y), label(200, 210, true), label(170, 195)])).toBe(false);
      expect(overlap([label(355, 15), label(x, y, true), label(350, 5), label(340, 30, true)])).toBe(false);
    }
  });

  it("stay in the picture", () => {
    for (const { left, top } of placeLabels([label(-50, -40), label(500, 600, true)], frame)) {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThanOrEqual(280);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThanOrEqual(360);
    }
  });
});

describe("the players", () => {
  it("bend elbows and knees without changing the length of a bone", () => {
    const [root, joint] = [new Vector3(0, 1, 0), new Vector3()];
    for (const end of [new Vector3(0.1, 0.3, -0.2), new Vector3(0, 0.2, 0), new Vector3(3, 0, 1)]) {
      bend(root, end, new Vector3(0, 0, -1), 0.47, 0.45, joint);
      expect(joint.distanceTo(root)).toBeCloseTo(0.47);
      expect(end.distanceTo(joint)).toBeCloseTo(0.45);
      expect(joint.z).toBeLessThanOrEqual(Math.max(0, end.z));
    }
  });

  it("keep one foot on the ground in every stance and at every speed", () => {
    for (const role of ["line", "skill", "passer", "back"] as Role[]) for (const speed of [0, 1.5, 4]) for (const time of [0, 0.2, 2]) for (let phase = 0; phase < 1; phase += 0.1) {
      const { feet, hip } = pose({ role, defense: false, speed, phase, aside: 0, time }, newPosture());
      expect(Math.min(feet[0].y, feet[1].y)).toBeGreaterThan(0.09);
      if (speed < 2) expect(Math.min(feet[0].y, feet[1].y)).toBeLessThan(0.16);
      expect(hip).toBeGreaterThan(0.5);
      expect(hip).toBeLessThan(1);
    }
  });

  it("move their legs with the time of the play, forwards and backwards", () => {
    const tracks = follow(simulation);
    expect(tracks).toHaveLength(22);
    for (const { spots, phase } of tracks) {
      expect(phase).toHaveLength(spots.length);
      expect(phase.every((steps, k) => k === 0 || steps >= phase[k - 1]!)).toBe(true);
    }
    expect(tracks[PLAY.target]!.phase.at(-1)! - tracks[PLAY.target]!.phase[0]!).toBeGreaterThan(5);
  });
});
