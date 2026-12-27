import {
  BufferGeometry, CanvasTexture, CatmullRomCurve3, Color, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, SRGBColorSpace, TubeGeometry,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Simulation, Spot, Zone } from "../types";
import { CHALK, DEFENSE_BRIGHT, FONT, NIGHT, OFFENSE_BRIGHT } from "./palette";
import { clamp, type Decal, decalGeometry, mix, smooth, toScene } from "./place";
import type { Track } from "./squad";
import { ORDER } from "./turf";

/** Seconds between the points of a line. */
const STEP = 0.05;
/** How long the trail behind the ball is when nothing else is drawn. */
const TRAIL = 0.45;
/** How long the lines take to come, once they may. */
const COMING = 0.25;
const [AHEAD, DONE, ARC, EDGE] = [0.42, 0.95, 0.26, 0.7];

/** From unlikely to likely: from shade on the grass to pale mint. One hue that only gets lighter, so it reads without telling colours apart. */
const RAMP = ["#08211b", "#1f6a55", "#58b896", "#b8f2d8"].map((color) => new Color(color));
export function chanceColor(chance: number, into = new Color()): Color {
  const at = clamp((chance - 0.12) / 0.8, 0, 1) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(at));
  return into.copy(RAMP[i]!).lerp(RAMP[i + 1]!, at - i);
}

/** A painted line through the spots, with as many corners for each piece, so part of it can be drawn. `dash` leaves out every other so many yards. */
export function ribbon(spots: Spot[], width: number, dash = 0): BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  let far = 0;
  spots.forEach((spot, i) => {
    const [before, after] = [spots[Math.max(0, i - 1)]!, spots[Math.min(spots.length - 1, i + 1)]!];
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const [dx, dy] = [((after.y - before.y) / length) * (width / 2), (-(after.x - before.x) / length) * (width / 2)];
    position.push(spot.y - dy, 0, -(spot.x - dx), spot.y + dy, 0, -(spot.x + dx));
    if (i === spots.length - 1) return;
    const next = spots[i + 1]!;
    const middle = far + Math.hypot(next.x - spot.x, next.y - spot.y) / 2;
    far = middle * 2 - far;
    const first = i * 2;
    // A piece that isn't drawn still has its corners, but all in one place.
    if (dash && Math.floor(middle / dash) % 2) index.push(first, first, first, first, first, first);
    else index.push(first, first + 1, first + 2, first + 1, first + 3, first + 2);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

const flat = (color: string, opacity: number, order: number) => {
  const mesh = new Mesh<BufferGeometry, MeshBasicMaterial>(new BufferGeometry(), new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: DoubleSide }));
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  return mesh;
};
const swap = (mesh: Mesh<BufferGeometry, MeshBasicMaterial>, geometry: BufferGeometry) => { mesh.geometry.dispose(); mesh.geometry = geometry; };

const ARC_SIDES = 5;

/** The lines of the play: where the target and the closest defender run, the throw, and how far apart they are when it arrives. */
export class Paths {
  readonly group = new Group();
  private readonly routes = [
    { ahead: flat(OFFENSE_BRIGHT, AHEAD, ORDER.paths), done: flat(OFFENSE_BRIGHT, DONE, ORDER.paths) },
    { ahead: flat(DEFENSE_BRIGHT, AHEAD, ORDER.paths), done: flat(DEFENSE_BRIGHT, DONE, ORDER.paths) },
  ];
  private readonly arc = flat(CHALK, ARC, ORDER.paths + 2);
  private readonly trail = flat(CHALK, 0.95, ORDER.paths + 2);
  private readonly gap = flat(CHALK, 1, ORDER.paths + 0.2);
  /** Dark around the line, which may cross chalk. */
  private readonly edge = flat(NIGHT, EDGE, ORDER.paths + 0.1);
  private pieces = 1;
  shown = true;
  /** How much of the lines is there. They go at once, but come within a moment. */
  private there = 1;
  /** Without anything about the closest defender. */
  alone = false;
  /** Whether the space between the two says anything about the throw. */
  measured = true;

  constructor() {
    this.group.add(...this.routes.flatMap(({ ahead, done }) => [ahead, done]), this.arc, this.trail, this.gap, this.edge);
  }

  /** `yard` is how wide a line of the usual weight is, in yards. `raise` puts the ball's line where the ball is drawn. */
  set(simulation: Simulation, target: Track, nearest: Track, yard: number, scale: number) {
    const { release, arrival } = simulation;
    const until = Math.ceil(arrival / STEP) + 1;
    [target, nearest].forEach((track, i) => {
      const { ahead, done } = this.routes[i]!;
      const spots = track.spots.slice(0, until);
      swap(ahead, ribbon(spots, yard, i ? 0.8 : 0));
      swap(done, ribbon(spots, yard * 1.15, i ? 0.8 : 0));
    });

    this.pieces = Math.max(8, Math.ceil((arrival - release) / STEP));
    const points = Array.from({ length: this.pieces + 1 }, (_, i) => {
      const { ball } = simulation.at(mix(release, arrival, i / this.pieces));
      return toScene(ball, ball.height + (scale - 1) * Math.min(ball.height, 2.1));
    });
    const curve = new CatmullRomCurve3(points);
    swap(this.arc, new TubeGeometry(curve, this.pieces, yard * 0.2, ARC_SIDES));
    swap(this.trail, new TubeGeometry(curve, this.pieces, yard * 0.27, ARC_SIDES));
  }

  /** The line that measures the gap, beside the two men and with an end at each of them. `off` is how many yards beside, on the side `way`. */
  measure(a: Spot, b: Spot, way: Spot, off: number, yard: number) {
    const from = { x: a.x + way.x * off, y: a.y + way.y * off };
    const to = { x: b.x + way.x * off, y: b.y + way.y * off };
    const tick = (at: Spot) => [{ x: at.x - way.x * off * 0.45, y: at.y - way.y * off * 0.45 }, { x: at.x + way.x * yard * 1.6, y: at.y + way.y * yard * 1.6 }];
    for (const [mesh, width] of [[this.gap, 0.8], [this.edge, 2.2]] as const) {
      const lines = [[from, to], tick(from), tick(to)].map((spots) => ribbon(spots, yard * width));
      swap(mesh, mergeGeometries(lines));
      for (const line of lines) line.dispose();
    }
  }

  /** Lets some seconds pass. True while the lines are still coming. */
  come(seconds: number, eased: boolean): boolean {
    this.there = !this.shown ? 0 : eased ? Math.min(1, this.there + seconds / COMING) : 1;
    return this.shown && this.there < 1;
  }

  /** Whether the line that measures the gap is there at this time. */
  measures({ arrival }: Simulation, time: number) { return this.shown && this.measured && !this.alone && time >= arrival - 1e-3; }

  move(simulation: Simulation, time: number) {
    const { release, arrival } = simulation;
    const { there } = this;
    const steps = Math.floor(clamp(time, 0, arrival) / STEP + 1e-6);
    for (const [i, { ahead, done }] of this.routes.entries()) {
      ahead.visible = done.visible = this.shown && !(i && this.alone);
      ahead.material.opacity = AHEAD * there;
      done.material.opacity = DONE * there;
      done.geometry.setDrawRange(0, steps * 6);
    }
    this.arc.visible = this.shown;
    this.arc.material.opacity = ARC * there;
    this.gap.visible = this.edge.visible = this.measures(simulation, time);
    this.gap.material.opacity = there;
    this.edge.material.opacity = EDGE * there;

    const each = ARC_SIDES * 6;
    const at = (when: number) => Math.round(clamp((when - release) / (arrival - release), 0, 1) * this.pieces);
    const start = at(mix(time - TRAIL, release, there));
    const end = at(time);
    this.trail.visible = end > start;
    this.trail.geometry.setDrawRange(start * each, (end - start) * each);
    // Once it is caught, the way it came steps back.
    this.trail.material.opacity = mix(0.95, 0.5, smooth(arrival, arrival + 0.4, time));
  }

  dispose() {
    this.group.traverse((thing) => { if (thing instanceof Mesh) { thing.geometry.dispose(); thing.material.dispose(); } });
  }
}

/** The patches next to each other at this depth. On the goal line that is the end zone, where the data puts all throws into it. */
export function stripAt(zones: Zone[], depth: number): Zone[] {
  const starts = zones.map(({ fromX }) => fromX).sort((a, b) => a - b);
  const start = starts.findLast((from) => from <= depth) ?? starts[0];
  return zones.filter(({ fromX }) => fromX === start);
}

/** How many patches lie side by side, and the pixels for the number in each of them. */
const SIDE_BY_SIDE = 3;
const [CELL_WIDTH, CELL_HEIGHT] = [128, 72];

/** The chance of a throw to each patch of the field, painted on the grass. */
export class Zones {
  readonly group = new Group();
  private readonly tiles = flat("#fff", 0.5, ORDER.zones);
  private readonly labels = flat("#fff", 0.88, ORDER.zones + 0.5);
  private readonly canvas = document.createElement("canvas");
  private readonly texture = new CanvasTexture(this.canvas);
  private zones: Zone[] = [];
  /** The patches with their number on them. */
  private strip: Zone[] = [];

  constructor(anisotropy: number) {
    this.canvas.width = SIDE_BY_SIDE * CELL_WIDTH;
    this.canvas.height = CELL_HEIGHT;
    this.tiles.material.vertexColors = true;
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = anisotropy;
    this.labels.material.map = this.texture;
    this.group.add(this.tiles, this.labels);
  }

  set(zones: Zone[]) {
    this.zones = zones;
    const tiles = decalGeometry(zones.map(({ fromX, toX, fromY, toY }) => ({
      at: { x: (fromX + toX) / 2, y: (fromY + toY) / 2 }, right: { x: 0, y: 1 }, width: toY - fromY - 0.3, height: toX - fromX - 0.3, cell: [0, 0, 1, 1],
    })));
    const color = new Color();
    tiles.setAttribute("color", new Float32BufferAttribute(zones.flatMap(({ chance }) => { const { r, g, b } = chanceColor(chance, color); return [r, g, b, r, g, b, r, g, b, r, g, b]; }), 3));
    swap(this.tiles, tiles);
  }

  /** Again once the app's font is there. */
  redraw() {
    const c = this.canvas.getContext("2d")!;
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = `680 58px ${FONT}`;
    // The same for all of them. From here on dark stands out more from the patch than chalk does.
    c.fillStyle = this.strip.reduce((sum, { chance }) => sum + chance, 0) / this.strip.length > 0.66 ? "#0b1c16" : CHALK;
    this.strip.forEach(({ chance }, i) => c.fillText(`${Math.round(chance * 100)}%`, (i + 0.5) * CELL_WIDTH, 0.54 * CELL_HEIGHT, CELL_WIDTH - 8));
    this.texture.needsUpdate = true;
  }

  /**
   * Writes the chances of a throw as deep as this one to either side, to be read from where the camera is. The colours tell the rest, and more
   * numbers would only be in the way of the players. `stretch` makes up for looking along the ground, like writing on a road.
   */
  write(depth: number, sideways: boolean, stretch: number, size: number, legible: (zone: Zone, at: Spot) => boolean) {
    this.strip = stripAt(this.zones, depth);
    this.redraw();
    swap(this.labels, decalGeometry(this.strip.flatMap((zone, i): Decal[] => {
      const { fromX, toX, fromY, toY } = zone;
      // On the outside there are yard numbers in the middle, so nearer to the hash marks.
      const middle = (fromY + toY) / 2;
      const at = { x: (fromX + toX) / 2, y: Math.abs(middle) < 9 ? middle : Math.sign(middle) * 12 };
      if (!legible(zone, at)) return [];
      const [wide, deep] = sideways ? [toX - fromX, 7] : [6, toX - fromX];
      const height = Math.min(size * stretch, deep * 0.72);
      const width = Math.min((size * CELL_WIDTH) / CELL_HEIGHT, wide * 0.92);
      return [{ at, right: sideways ? { x: 1, y: 0 } : { x: 0, y: 1 }, width, height, cell: [i / SIDE_BY_SIDE, 0, (i + 1) / SIDE_BY_SIDE, 1] }];
    })));
  }

  dispose() {
    this.texture.dispose();
    for (const { geometry, material } of [this.tiles, this.labels]) { geometry.dispose(); material.dispose(); }
  }
}
