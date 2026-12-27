import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { type BufferAttribute, type Camera, Color, type InstancedMesh, Matrix4, type Mesh, type Object3D, Vector3 } from "three";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayClock } from "./clock";
import { Field3D, type Field3DProps } from "./Field3D";
import { depthOf, fit, frameView, Glide, type Point, type Pose, project, reach } from "./field3d/camera";
import { bend, newPosture, pose, type Stance } from "./field3d/footballer";
import { type Label, placeLabels } from "./field3d/labels";
import { chanceColor, ribbon, stripAt } from "./field3d/overlay";
import { lastName } from "./field3d/names";
import { decalGeometry, mix, yardNumbers } from "./field3d/place";
import { FieldScene, type Tags } from "./field3d/scene";
import { film, pointsOf, runOf, type Shot } from "./field3d/shot";
import { follow } from "./field3d/squad";
import { guessing } from "./guess";
import { estimatedSeparation, loadPlays, SEASONS, zones } from "./model";
import { simulate } from "./motion";
import { PLAY, turned } from "./testing";
import type { Man, Play, Simulation, Spot, ThrowSetup, View } from "./types";

// jsdom has no WebGL. This does the only sums of the renderer that the scene relies on.
vi.mock("three", async (original) => ({
  ...(await original<typeof import("three")>()),
  WebGLRenderer: class {
    capabilities = { getMaxAnisotropy: () => 1 };
    getPixelRatio = () => 1;
    setPixelRatio() {}
    setSize() {}
    render(scene: Object3D, camera: Camera) { scene.updateMatrixWorld(); camera.updateMatrixWorld(); }
    dispose() {}
    forceContextLoss() {}
  },
}));

const VIEWS: View[] = ["broadcast", "sideline", "above"];
const LAPTOP = { width: 890, height: 380 };
const PHONE = { width: 358, height: 380 };
const simulation = simulate(PLAY, PLAY.setup, 2.4);
const run = (play: Play, setup: ThrowSetup = play.setup) => simulate(play, setup, estimatedSeparation(play, setup));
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
    expect(screen.getByText(/needs WebGL/).textContent).toContain("The rest still works.");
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

describe("the space around the target", () => {
  it("is written as the rough estimate it is", () => {
    render(<Field3D {...props(new PlayClock())} />);
    expect(screen.getByText("about 2 yd")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\d\.\d/);
  });

  it("is left out when somebody else really has the ball, but not once the throw is another one", () => {
    const play = { ...PLAY, result: { ...PLAY.result, complete: false, yards: 0, intercepted: true, interceptor: 4 } };
    const { rerender } = render(<Field3D {...props(new PlayClock())} play={play} simulation={simulate(play, play.setup, 2.4)} />);
    expect(document.body.textContent).not.toMatch(/ yd/);
    rerender(<Field3D {...props(new PlayClock())} play={play} simulation={simulate(play, { ...play.setup, airYards: 30 }, 2.4)} />);
    expect(screen.getByText("about 2 yd")).toBeTruthy();
  });
});

describe("before the ball lands in the guessing game", () => {
  it("the picture has no text about the defense", () => {
    const clock = new PlayClock();
    const { rerender } = render(<Field3D {...props(clock)} blind />);
    const text = () => screen.getByRole("img").textContent;
    const [passer, target, nearest] = [PLAY.attackers[PLAY.passer]!, PLAY.attackers[PLAY.target]!, PLAY.defenders[simulation.nearest]!].map(({ name }) => lastName(name));
    expect(text()).toBe(`${passer}${target}`);
    rerender(<Field3D {...props(clock)} />);
    expect(text()).toBe(`${passer}${target}${nearest}about 2 yd`);
  });

  it("nor after it, unless one of them has the ball", () => {
    const clock = new PlayClock();
    const play = { ...PLAY, result: { ...PLAY.result, complete: false, intercepted: true, interceptor: simulation.nearest } };
    const { rerender } = render(<Field3D {...props(clock)} close />);
    const [passer, target, nearest] = [PLAY.attackers[PLAY.passer]!, PLAY.attackers[PLAY.target]!, PLAY.defenders[simulation.nearest]!].map(({ name }) => lastName(name));
    expect(screen.getByRole("img").textContent).toBe(`${passer}${target}`);
    rerender(<Field3D {...props(clock)} play={play} simulation={run(play)} close />);
    expect(screen.getByRole("img").textContent).toBe(`${passer}${target}${nearest}`);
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

  it("writes the chances where the ball comes down, which for the goal line is the end zone", () => {
    const patches = [0, 5, 10].flatMap((fromX) => [-1, 0, 1].map((side) => ({ fromX, toX: fromX === 10 ? 20 : fromX + 5, fromY: side * 10 - 5, toY: side * 10 + 5, chance: 0.5 })));
    const strip = (depth: number) => stripAt(patches, depth).map(({ fromX, fromY }) => [fromX, fromY]);
    expect(strip(7)).toEqual([[5, -15], [5, -5], [5, 5]]);
    expect(strip(10)[0]).toEqual([10, -15]);
    expect([strip(-3)[0]![0], strip(40)[0]![0], strip(4.9)[0]![0]]).toEqual([0, 10, 0]);
    expect(stripAt([], 7)).toEqual([]);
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
    expect(glide.step(0.016)).toBe(false);
    glide.start(from, to);
    expect(glide.from(to).distance).toBeCloseTo(from.distance);
    let moves = 0;
    let last = from.distance;
    while (glide.step(0.016)) {
      expect(glide.from(to).distance).toBeGreaterThanOrEqual(last - 1e-9);
      last = glide.from(to).distance;
      if (++moves > 300) break;
    }
    expect(moves).toBeGreaterThan(20);
    expect(moves).toBeLessThan(150);
    expect(glide.from(to).distance).toBe(to.distance);
    expect(glide.from(to).azimuth).toBe(1.5);
  });

  it("goes only as far as it takes to have someone in the picture", () => {
    const margins = { top: 0.1, bottom: 0.05, side: 0.05 };
    for (const view of VIEWS) for (const orbit of [0, 0.6]) {
      const still = frameView(view, play(18, -20), 2.3, orbit);
      const seen = ([x, y, z]: Point, by = [0, 0]) => project([x, y, z], { ...still, x: still.x + by[0]!, z: still.z + by[1]! }, 2.3)!;
      expect(reach([[0, 0, 0], [0, 2, -5]], still, 2.3, margins).map(Math.abs)).toEqual([0, 0]);
      for (const point of [[0, 0, -90], [30, 0, -20], [-26, 0, 30], [5, 0, 60]] as Point[]) {
        const [x, y] = seen(point, reach([point], still, 2.3, margins));
        expect(Math.abs(x)).toBeLessThan(0.9 + 1e-6);
        expect(y).toBeGreaterThan(-0.9 - 1e-6);
        // Next to the horizon is good enough, as nobody can leave the picture there.
        expect(y).toBeLessThan(view === "sideline" ? 1 : 0.8 + 1e-6);
      }
    }
  });
});

/* Real plays, as the camera has to deal with all of them. */
const all: Play[] = [];
beforeAll(async () => { for (const season of SEASONS) all.push(...(await loadPlays(season))); });
const real = (id: string) => all.find((play) => play.id === id)!;
const LONG = "2024_11_MIN_TEN-2742";
const OPENING = "2025_09_CHI_CIN-5069";
const STOLEN = "2023_12_NO_ATL-3052";

const camera = (play: Play, simulation: Simulation, view: View, frame: typeof LAPTOP, orbit = 0) =>
  film(view, pointsOf(view, play, simulation, follow(simulation)), runOf(play, simulation), frame.width / frame.height, orbit);
/** Whoever has the ball once it has come down. */
const carrier = (play: Play, { at, nearest }: Simulation, time: number) => { const { attackers, defenders } = at(time); return play.result.intercepted ? defenders[nearest]! : attackers[play.target]!; };
/** How far from the middle of the picture a man is, from head to feet. 1 is the edge. */
const out = ({ x, y }: Spot, camera: Parameters<typeof project>[1], { width, height }: typeof LAPTOP) =>
  Math.max(...[0, 2.2].flatMap((up) => (project([y, up, -x], camera, width / height) ?? [9]).map(Math.abs)));

describe("the camera after the catch", () => {
  it("keeps whoever has the ball in the picture to the end, and those who are at him then", () => {
    const some = all.filter((play, i) => i % (play.result.intercepted ? 9 : 30) === 0 || [LONG, OPENING, STOLEN].includes(play.id));
    expect(some.length).toBeGreaterThan(50);
    for (const play of some) {
      const simulation = run(play);
      const { arrival, end } = simulation;
      const him = (time: number) => carrier(play, simulation, time);
      for (const view of VIEWS) for (const frame of [LAPTOP, PHONE]) {
        const shot = camera(play, simulation, view, frame);
        for (let k = 0; k <= 40; k++) { const time = mix(arrival, end, k / 40); expect(out(him(time), shot.at(time), frame), `${play.id} ${view} ${time}`).toBeLessThan(1); }
        // And it goes about as far as he does.
        const went = Math.hypot(shot.at(end).x - shot.still.x, shot.at(end).z - shot.still.z);
        expect(went, `${play.id} ${view}`).toBeLessThan(Math.hypot(him(end).x - him(arrival).x, him(end).y - him(arrival).y) * 1.3 + 5);
        if (!play.result.complete) continue;
        const { attackers, defenders } = simulation.at(end);
        const around = [...attackers, ...defenders].filter(({ x, y }) => Math.hypot(x - him(end).x, y - him(end).y) < 6);
        for (const man of around) expect(out(man, shot.at(end), frame), `${play.id} ${view}`).toBeLessThan(1);
      }
    }
  });

  it("stands still until then, starts without a jolt and never rushes", () => {
    const simulation = run(real(LONG));
    const { release, arrival, end } = simulation;
    for (const view of VIEWS) {
      const { still, at } = camera(real(LONG), simulation, view, LAPTOP);
      for (const time of [0, release, arrival]) expect(at(time)).toMatchObject({ x: still.x, z: still.z });
      expect(Math.abs(at(end).z - still.z)).toBeGreaterThan(40);
      const speed = (time: number) => Math.hypot(at(time + 0.05).x - at(time).x, at(time + 0.05).z - at(time).z) / 0.05;
      expect(speed(arrival)).toBeLessThan(2.5);
      for (let time = arrival; time < end - 0.05; time += 0.05) expect(speed(time)).toBeLessThan(12);
    }
  });

  it("only depends on the time, and doesn't move for someone who stays in the picture", () => {
    const long = camera(real(LONG), run(real(LONG)), "broadcast", LAPTOP);
    const [there, later] = [long.at(9), long.at(12)];
    expect(later.z).toBeLessThan(there.z - 10);
    expect(long.at(9)).toEqual(there);
    // A catch for a few yards, in the middle of the field.
    const short = all.find(({ result, setup, situation }) => result.complete && result.yards > 8 && result.yards - setup.airYards === 2 && situation.yardsToEndZone > 30 && setup.side === "middle")!;
    const simulation = run(short);
    for (const view of VIEWS) { const { still, at } = camera(short, simulation, view, LAPTOP); expect(at(simulation.end)).toBe(still); }
  });

  it("doesn't let him run away until he is tiny, though he would still be in the picture", () => {
    const simulation = run(real(LONG));
    const { x, y } = simulation.at(simulation.end).attackers[real(LONG).target]!;
    const { still, at } = camera(real(LONG), simulation, "broadcast", LAPTOP);
    expect(out({ x, y }, still, LAPTOP)).toBeLessThan(1);
    const [before, after] = [still, at(simulation.end)].map((pose) => depthOf([y, 0, -x], pose));
    expect(after).toBeLessThan(before! * 0.65);
  });

  it("goes with the ball in the guessing game, wherever the play ends, and then with whoever has it", () => {
    const some = all.filter((play, i) => (play.result.intercepted ? i % 15 === 0 : play.result.complete && i % 60 === 0) || [LONG, STOLEN].includes(play.id));
    expect(some.length).toBeGreaterThan(30);
    for (const play of some) {
      const [one, two] = [play, turned(play)].map((play) => ({ play, ...guessing(play) })) as [ReturnType<typeof guessing> & { play: Play }, ReturnType<typeof guessing> & { play: Play }];
      const { question, answer: { release, arrival, end } } = one;
      for (const view of VIEWS) for (const frame of [LAPTOP, PHONE]) {
        const name = `${play.id} ${view} ${frame.width}`;
        const [{ still, at }, other] = [one, two].map(({ play, asked, question, answer }) => film(view, pointsOf(view, asked, question, follow(question)), runOf(play, answer), frame.width / frame.height, 0, 0, question)) as [Shot, Shot];
        for (const time of [0, release / 2, release]) for (const [key, value] of Object.entries(still)) expect(at(time)[key as keyof Pose], name).toBeCloseTo(value, 9);
        let before = still;
        for (let time = release; time <= end; time += 0.05) {
          const now = at(time);
          // Until the ball is down it is only about the throw.
          if (time <= Math.min(arrival, two.answer.arrival)) for (const [key, value] of Object.entries(other.at(time))) expect(now[key as keyof Pose], name).toBeCloseTo(value, 2);
          else if (time >= arrival) expect(out(carrier(play, one.answer, time), now, frame), name).toBeLessThan(1);
          // Steadily, and by no more than a tenth between two of these moments.
          expect(now.distance, name).toBeLessThanOrEqual(before.distance);
          expect(now.distance / before.distance, name).toBeGreaterThan(0.9);
          before = now;
        }
        // After a long throw it is there when the ball is.
        if (question.arrival - release > 1.6) expect(at(question.arrival).distance, name).toBeLessThanOrEqual(21);
        expect(at(end).distance, name).toBeLessThanOrEqual(21);
        expect(out(carrier(play, one.answer, end), at(end), frame), name).toBeLessThan(0.45);
      }
    }
  });

  it("copes with a changed play, which stops when the ball arrives", () => {
    const play = real(LONG);
    const simulation = run(play, { ...play.setup, airYards: 20 });
    expect(simulation.end).toBe(simulation.arrival);
    expect(runOf(play, simulation)).toBeNull();
    for (const view of VIEWS) { const { still, at } = camera(play, simulation, view, PHONE); expect(at(simulation.end)).toBe(still); expect(Object.values(still).every(Number.isFinite)).toBe(true); }
  });
});

describe("the camera above", () => {
  it("has all 22 men in the picture at the snap and at the throw", () => {
    for (const play of all.filter(({ id }, i) => i % 40 === 0 || id === OPENING)) {
      const simulation = run(play);
      for (const frame of [LAPTOP, PHONE]) {
        const { still } = camera(play, simulation, "above", frame);
        for (const time of [0, simulation.release]) {
          const { attackers, defenders } = simulation.at(time);
          for (const man of [...attackers, ...defenders]) expect(out(man, still, frame), play.id).toBeLessThan(0.97);
        }
      }
    }
  });
});

describe("the scene", () => {
  let tags: Tags;
  let field: FieldScene;
  beforeEach(() => {
    vi.stubGlobal("WebGL2RenderingContext", class {});
    // Whatever is painted on this paper is lost, but the scene can be put together with it.
    const paper = new Proxy({} as Record<string, unknown>, { get: (kept, name: string) => kept[name] ?? (name === "createImageData" ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {}) });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => paper) as never);
    const tag = () => document.createElement("span");
    tags = { passer: tag(), target: tag(), nearest: tag(), gap: tag() };
    field = FieldScene.open(tags)!;
    field.setSize(LAPTOP.width, LAPTOP.height);
  });
  afterEach(() => { field.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  const show = (play: Play, simulation: Simulation, view: View = "broadcast") => {
    field.setView(view);
    field.setPlay(play, simulation);
    field.setZones(zones(play.setup, play.situation));
    field.setLayers({ zones: true, paths: true });
  };
  const meshes = () => { const found: Mesh[] = []; field["scene"].traverse((thing) => { if ("isMesh" in thing) found.push(thing as Mesh); }); return found; };
  const there = (tag: HTMLElement) => Number(tag.style.opacity);
  const view = () => field["camera"].matrixWorld.toArray();

  it("puts everyone where the simulation has him, at any time and in every view", () => {
    for (const play of [real(LONG), real(STOLEN), real(OPENING)]) for (const view of VIEWS) {
      const simulation = run(play);
      show(play, simulation, view);
      for (const time of [0, simulation.release, simulation.arrival, simulation.end]) {
        field.draw(time, 0, false);
        const { attackers, defenders, ball } = simulation.at(time);
        const men: (Spot & Partial<Man>)[] = [...attackers, ...defenders];
        // Whoever leans forward or runs has his head a little ahead of his feet.
        field["squad"].heads.forEach((head, i) => {
          expect(Math.hypot(head.x - men[i]!.y, head.z + men[i]!.x)).toBeLessThan(2);
          expect(head.y).toBeGreaterThan(1.2);
        });
        expect(field["squad"].ball.distanceTo(new Vector3(ball.y, ball.height, -ball.x))).toBeLessThan(2.5);
        for (const mesh of meshes()) {
          const numbers = [mesh.geometry.getAttribute("position"), (mesh as InstancedMesh).instanceMatrix].filter(Boolean) as BufferAttribute[];
          for (const { array } of numbers) expect(array.every(Number.isFinite)).toBe(true);
        }
      }
    }
    expect(meshes().length).toBeGreaterThan(25);
  });

  it("shows the same picture at the same time, whatever came before", () => {
    const simulation = run(real(LONG));
    show(real(LONG), simulation);
    const at = (time: number) => { field.draw(time, 0.016, true); return view(); };
    const [start, late] = [at(0), at(11)];
    expect(late[14]).toBeLessThan(start[14]! - 40);
    expect(at(simulation.end)).not.toEqual(late);
    expect(at(11)).toEqual(late);
    expect(at(0)).toEqual(start);
  });

  it("turns to another view on the way and not at once, but without motion if asked to", () => {
    const { end } = run(real(LONG));
    show(real(LONG), run(real(LONG)));
    field.draw(end, 0, true);
    const before = view();
    field.setView("sideline");
    expect(field.draw(end, 0, true)).toBe(true);
    view().forEach((value, i) => expect(value).toBeCloseTo(before[i]!));
    let steps = 0;
    while (field.draw(end, 0.016, true)) if (++steps > 300) break;
    expect(steps).toBeGreaterThan(20);
    expect(steps).toBeLessThan(200);
    const after = view();
    field.setView("broadcast");
    expect(field.draw(end, 0, false)).toBe(false);
    expect(view()).toEqual(before);
    field.setView("sideline");
    field.draw(end, 0, false);
    expect(view()).toEqual(after);
  });

  it("names those who are in the picture, and leaves the others behind", () => {
    const simulation = run(real(LONG));
    show(real(LONG), simulation);
    field.draw(0, 0, false);
    expect([tags.passer, tags.target, tags.nearest, tags.gap].map(there)).toEqual([1, 1, 1, 0]);
    field.draw(simulation.arrival, 0, false);
    expect([tags.passer, tags.target, tags.nearest, tags.gap].map(there)).toEqual([1, 1, 1, 1]);
    field.draw(simulation.end, 0, false);
    expect([tags.passer, tags.target, tags.nearest, tags.gap].map(there)).toEqual([0, 1, 1, 0]);
  });

  it("measures no gap on a real interception, or without the paths", () => {
    const [play, simulation] = [real(STOLEN), run(real(STOLEN))];
    show(play, simulation);
    field.draw(simulation.arrival, 0, false);
    expect([there(tags.gap), field["paths"]["gap"].visible]).toEqual([0, false]);
    const changed = run(play, { ...play.setup, pressure: !play.setup.pressure });
    field.setPlay(play, changed);
    field.draw(changed.end, 0, false);
    expect([there(tags.gap), field["paths"]["gap"].visible]).toEqual([1, true]);
    field.setLayers({ zones: true, paths: false });
    field.draw(changed.end, 0, false);
    expect([there(tags.gap), field["paths"]["gap"].visible]).toEqual([0, false]);
  });

  /** The guessing game up to the guess, as its page shows it. */
  const ask = (play: Play) => {
    const { asked, question, answer } = guessing(play);
    // There was another one before.
    field.setPlay(PLAY, simulation);
    field.setGame(true, true);
    field.setView("broadcast");
    field.setPlay(asked, question);
    field.setZones([]);
    field.setLayers({ zones: false, paths: true });
    field.draw(question.end, 0, true);
    return { question, answer };
  };
  const lines = () => { const { ahead, done } = field["paths"]["routes"][1]!; return { shown: done.visible, strength: [ahead.material.opacity, done.material.opacity] }; };

  it("tells nothing in the guessing game before the ball lands, and then only shows who has it", () => {
    const some = all.filter(({ id, result }, i) => (result.intercepted ? i % 7 === 0 || id === STOLEN : result.complete && i % 90 === 0));
    expect(some.filter(({ result }) => result.intercepted).length).toBeGreaterThan(9);
    const at = new Matrix4();
    const ringed = () => [1, 2].map((i) => { field["squad"]["rings"].getMatrixAt(i, at); return at.getMaxScaleOnAxis() > 0; });
    /** How far his name is below the top of a man's head, in pixels. */
    const below = (tag: HTMLElement, man: number) => Number(/, (.+)px/.exec(tag.style.transform)![1]) - ((1 - field["squad"].heads[man]!.clone().project(field["camera"]).y) / 2) * LAPTOP.height;
    /** Where the camera is at each moment of the flight. */
    const flight = (play: Play) => {
      const { question, answer } = ask(play);
      const first = view();
      const unmarked = () => {
        expect([tags.nearest, tags.gap].map(there), play.id).toEqual([0, 0]);
        expect([lines().shown, ...ringed()], play.id).toEqual([false, true, false]);
        // At his feet, the name would tell that someone is behind him.
        expect(below(tags.target, play.target), play.id).toBeLessThan(0);
      };
      for (const time of [0, question.end / 2, question.end]) { field.draw(time, 0.1, true); expect(view(), play.id).toEqual(first); unmarked(); }

      field.setPlay(play, answer);
      field.setLayers({ zones: false, paths: false });
      const seen: number[][] = [];
      for (let time = answer.release; time < answer.arrival; time += 0.1) {
        expect(field.draw(time, 0.1, true), play.id).toBe(false);
        seen.push(view());
        unmarked();
        // Only the ball has a trail.
        expect(field["paths"]["arc"].visible || field["paths"]["routes"].some(({ done }) => done.visible), play.id).toBe(false);
      }
      expect(seen[0], play.id).toEqual(first);

      // Then his name is there, over his head, and nobody else's. Without a jump.
      field.draw(answer.arrival, 0, true);
      const before = view();
      field.setGame(false, true);
      field.setLayers({ zones: false, paths: true });
      field.draw(answer.arrival, 0, true);
      expect(view(), play.id).toEqual(before);
      const taken = play.result.intercepted;
      const [tag, man] = taken ? [tags.nearest, play.attackers.length + answer.nearest] : [tags.target, play.target];
      expect([tags.target, tags.nearest, tags.gap].map((tag) => there(tag) > 0.9), play.id).toEqual([!taken, taken, false]);
      expect([lines().shown, ...ringed()], play.id).toEqual([taken, !taken, taken]);
      const over = below(tag, man);
      expect(over, play.id).toBeLessThan(0);
      field.draw(Math.min(answer.end, answer.arrival + 0.2), 0.2, true);
      expect(Math.abs(below(tag, man) - over), play.id).toBeLessThan(8);
      return seen;
    };
    for (const play of some) {
      const [one, two] = [flight(play), flight(turned(play))];
      for (let k = 0; k < Math.min(one.length, two.length); k++) one[k]!.forEach((value, i) => expect(value, play.id).toBeCloseTo(two[k]![i]!, 2));
    }
  // On a busy computer this takes longer than a test may.
  }, 20_000);

  it("doesn't leave the space around the target behind on the men when the camera goes on", () => {
    let gone = 0;
    for (const play of all.filter(({ result }, i) => result.complete && result.yards > 9 && i % 40 === 0)) for (const view of VIEWS) {
      const simulation = run(play);
      show(play, simulation, view);
      for (let time = simulation.arrival; time <= simulation.end; time += 0.1) {
        field.draw(time, 0.1, false);
        if (there(tags.gap) < 0.05) { gone++; continue; }
        const { x, y } = field["gapAt"];
        const line = ((1 - new Vector3(y, 0, -x).project(field["camera"]).y) / 2) * LAPTOP.height;
        expect(Math.abs(Number(/, (.+)px/.exec(tags.gap.style.transform)![1]) - line), `${play.id} ${time}`).toBeLessThan(45);
      }
    }
    expect(gone).toBeGreaterThan(20);
  });

  it("lets the lines come within a moment, or at once without motion", () => {
    for (const eased of [true, false]) {
      const { answer } = ask(real(STOLEN));
      const full = lines().strength;
      field.setPlay(real(STOLEN), answer);
      field.setLayers({ zones: false, paths: false });
      field.draw(answer.release, 0.1, eased);
      field.setGame(false, true);
      field.setLayers({ zones: false, paths: true });
      // Asks for more pictures until they are there, also when the play stands still.
      const seen: number[] = [];
      while (field.draw(answer.arrival, 0.05, eased) && seen.length < 99) { seen.push(lines().strength[1]!); expect(lines().shown).toBe(true); }
      if (eased) { expect(seen.length).toBeGreaterThan(2); expect(seen.length).toBeLessThan(8); } else expect(seen).toEqual([]);
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
      expect(lines().strength).toEqual(full);
    }
  });

  it("is with another play at once, and on its way when only the throw is another one", () => {
    show(real(OPENING), run(real(OPENING)));
    field.draw(0, 0, true);
    const play = real(LONG);
    show(play, run(play));
    expect(field.draw(0, 0, true)).toBe(false);
    const before = view();
    field.draw(0, 0.5, true);
    expect(view()).toEqual(before);
    show(play, run(play, { ...play.setup, airYards: 4 }));
    expect(field.draw(0, 0, true)).toBe(true);
    view().forEach((value, i) => expect(value).toBeCloseTo(before[i]!));
    while (field.draw(0, 0.1, true));
    expect(view()).not.toEqual(before);
  });

  it("writes three chances on the grass and no more", () => {
    show(real(OPENING), run(real(OPENING)), "above");
    expect(field["zones"]["labels"].geometry.getAttribute("position").count).toBe(3 * 4);
    field.setZones([]);
    expect(field["zones"]["labels"].geometry.getAttribute("position").count).toBe(0);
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
    for (const stance of ["line", "skill", "passer", "back"] as Stance[]) for (const speed of [0, 1.5, 4]) for (const time of [0, 0.2, 2]) for (let phase = 0; phase < 1; phase += 0.1) {
      const { feet, hip } = pose({ stance, defense: false, speed, phase, aside: 0, time }, newPosture());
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
