import { Color, DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from "three";
import type { Layers, Play, Simulation, Spot, View, Zone } from "../types";
import { axes, FIELD_OF_VIEW, frameView, Glide, type Point, type Pose, project } from "./camera";
import { type Label, placeLabels } from "./labels";
import { Paths, Zones } from "./overlay";
import { FONT, NIGHT } from "./palette";
import { clamp, mix, smooth } from "./place";
import { follow, Squad, type Track } from "./squad";
import { Turf } from "./turf";

/** The labels on top of the picture. React writes them, and the scene moves them. */
export interface Tags { passer: HTMLElement; target: HTMLElement; nearest: HTMLElement; gap: HTMLElement }

/** How far the visitor can turn the camera, in radians. */
const MOST_ORBIT = 0.75;

/** Null where the browser can't draw in 3D. */
function openContext(canvas: HTMLCanvasElement) {
  if (typeof WebGL2RenderingContext === "undefined") return null;
  return canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
}

/** The field and everything on it. It only draws when asked to, and never touches React. */
export class FieldScene {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera((FIELD_OF_VIEW * 180) / Math.PI, 1, 1, 900);
  private readonly turf: Turf;
  private readonly squad: Squad;
  private readonly zones: Zones;
  private readonly paths = new Paths();
  private readonly glide = new Glide();
  private readonly key = new DirectionalLight("#fff6e0", 2.1);
  private readonly rim = new DirectionalLight("#cfe4ff", 1.9);

  private play: Play | null = null;
  private simulation: Simulation | null = null;
  private tracks: Track[] = [];
  /** Where the target and the closest defender are when the ball arrives. */
  private meeting: [Spot, Spot] = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  /** Everything that has to be in the picture. */
  private points: Point[] = [];
  private view: View = "broadcast";
  private orbit = 0;
  /** Where the camera should be. Null when something has changed since it was worked out. */
  private wanted: Pose | null = null;
  private width = 0;
  private height = 0;
  private gapAt: Spot = { x: 0, y: 0 };
  private gone = false;
  /** Who has his name at his feet when the ball arrives. */
  private below = { target: false, nearest: false };

  /** Null if there is no WebGL. */
  static open(tags: Tags): FieldScene | null {
    const canvas = document.createElement("canvas");
    try {
      const context = openContext(canvas);
      return context && new FieldScene(canvas, context, tags);
    } catch {
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, context: WebGL2RenderingContext, private readonly tags: Tags) {
    this.canvas = canvas;
    this.renderer = new WebGLRenderer({ canvas, context, antialias: true });
    const anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.turf = new Turf(anisotropy);
    this.squad = new Squad(anisotropy);
    this.zones = new Zones(anisotropy);
    this.scene.background = new Color(NIGHT);
    this.scene.add(new HemisphereLight("#dfeee6", "#1a3a2b", 1.5), this.key, this.key.target, this.rim, this.rim.target, this.turf.group, this.zones.group, this.paths.group, this.squad.group);
  }

  /** The canvases draw their text at once, and again when the font has come. True if anything changed. */
  async loadFont(): Promise<boolean> {
    if (!document.fonts || document.fonts.check(`800 100px ${FONT}`)) return false;
    await document.fonts.load(`800 100px ${FONT}`, "0123456789%");
    if (this.gone) return false;
    this.turf.redraw();
    this.squad.redraw();
    this.zones.redraw();
    return true;
  }

  setSize(width: number, height: number) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (!width || !height || (width === this.width && height === this.height && ratio === this.renderer.getPixelRatio())) return;
    [this.width, this.height] = [width, height];
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.arrange();
    if (this.simulation) this.glide.jump(this.goal());
  }

  setPlay(play: Play, simulation: Simulation) {
    this.play = play;
    this.simulation = simulation;
    this.tracks = follow(simulation);
    this.turf.place(play.situation.yardsToEndZone, play.situation.toGo);
    this.squad.set(play, { passer: play.passer, target: play.target, nearest: play.attackers.length + simulation.nearest }, this.tracks);
    const { attackers, defenders } = simulation.at(simulation.arrival);
    this.meeting = [attackers[play.target]!, defenders[simulation.nearest]!];
    this.arrange();
  }

  setZones(zones: Zone[]) {
    this.zones.set(zones);
    this.write();
  }

  setLayers({ zones, paths }: Layers) {
    this.zones.group.visible = zones;
    this.paths.shown = paths;
  }

  setView(view: View) {
    this.view = view;
    this.orbit = 0;
    this.arrange();
  }

  /** Turns the camera around the play by this many radians. */
  turn(by: number) {
    this.orbit = clamp(this.orbit + by, -MOST_ORBIT, MOST_ORBIT);
    this.wanted = null;
  }

  /** How many pixels a yard is, so far from the camera. */
  private pixels(distance: number) { return this.height / (2 * Math.tan(FIELD_OF_VIEW / 2) * distance); }
  /** Players are larger than life, and more so from far away. */
  private larger(distance: number) { return clamp(23 / this.pixels(distance), 1.25, 1.75); }

  private goal(): Pose { return (this.wanted ??= frameView(this.view, this.points, this.width / this.height, this.orbit)); }

  /** What depends on how large the play is in the picture: the size of the players, the weight of the lines, and what must be in view. */
  private arrange() {
    const { play, simulation } = this;
    if (!play || !simulation || !this.width) return;
    const { passer, target } = play;
    const men = [this.tracks[passer]!, this.tracks[target]!, this.tracks[play.attackers.length + simulation.nearest]!];
    const until = Math.ceil((simulation.arrival + 0.3) / 0.05);
    this.points = men.flatMap(({ spots }) => spots.slice(0, until).filter((_, k) => k % 3 === 0 || k === until - 1).flatMap(({ x, y }): Point[] => [[y, 0, -x], [y, 2.6, -x]]));
    for (let i = 0; i <= 8; i++) {
      const { ball } = simulation.at(simulation.release + ((simulation.arrival - simulation.release) * i) / 8);
      this.points.push([ball.y, ball.height + 0.6, -ball.x]);
    }
    // Enough of the line and the backfield to tell what is going on.
    this.points.push([-7, 0, 9], [7, 0, 9], [-7, 0, -13], [7, 0, -13]);

    this.wanted = null;
    const goal = this.goal();
    const line = Math.max(0.17, 2.6 / this.pixels(goal.distance));
    const scale = this.larger(goal.distance);
    this.paths.set(simulation, men[1]!, men[2]!, line, scale);

    /** In pixels, down from the top. */
    const seen = ({ x, y }: Spot) => { const at = project([y, 0, -x], goal, this.width / this.height) ?? [0, 0]; return { x: ((at[0] + 1) / 2) * this.width, y: ((1 - at[1]) / 2) * this.height }; };
    const [a, b] = this.meeting;
    const [seenA, seenB] = [seen(a), seen(b)];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    // The line that measures the gap goes below the two men, or beside them if one stands behind the other. On the right, if its label fits there.
    const apart = Math.abs(seenA.x - seenB.x) > Math.abs(seenA.y - seenB.y);
    let way = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    const aside = seen({ x: a.x + way.x, y: a.y + way.y });
    const room = this.width - Math.max(seenA.x, seenB.x) > 130;
    if (apart ? aside.y < seenA.y : aside.x > seenA.x !== room) way = { x: -way.x, y: -way.y };
    const off = 0.95 * scale;
    this.paths.measure(a, b, way, off, line);
    this.gapAt = { x: (a.x + b.x) / 2 + way.x * (off + line * 2), y: (a.y + b.y) / 2 + way.y * (off + line * 2) };

    // If one stands behind the other, the man in front has his name at his feet and doesn't hide the other with it.
    this.below = { target: !apart && seenA.y > seenB.y, nearest: !apart && seenB.y >= seenA.y };
    this.write();
  }

  private write() {
    if (!this.simulation || !this.width) return;
    const goal = this.goal();
    const aspect = this.width / this.height;
    const size = clamp(16 / this.pixels(goal.distance), 1.25, 3);
    this.zones.write(Math.round(goal.azimuth / (Math.PI / 2)) === 1, clamp(1 / Math.sin(goal.pitch), 1, 2.1), size, ({ fromX, toX }, { x, y }) => {
      const [at, near, far] = [x, fromX, toX].map((x) => project([y, 0, -x], goal, aspect));
      if (!at || !near || !far || Math.abs(at[0]) > 0.95 || Math.abs(at[1]) > 0.94) return false;
      // Far away the patches are too thin to write in.
      return Math.hypot((near[0] - far[0]) * this.width, (near[1] - far[1]) * this.height) / 2 > 17;
    });
  }

  /** Draws the moment, after moving the camera on by so many seconds. True while the camera is still on its way. */
  draw(time: number, seconds: number, eased: boolean): boolean {
    const { play, simulation } = this;
    if (!play || !simulation || !this.width) return false;
    const goal = this.goal();
    let moving = false;
    if (eased) moving = this.glide.step(goal, seconds); else this.glide.jump(goal);
    const pose = this.glide.pose!;

    const { forward } = axes(pose.azimuth, pose.pitch);
    this.camera.rotation.set(-pose.pitch, pose.azimuth, 0, "YXZ");
    this.camera.position.set(pose.x - forward[0] * pose.distance, pose.y - forward[1] * pose.distance, pose.z - forward[2] * pose.distance);
    // Light from over the camera's shoulder, and from behind the players to lift them off the grass.
    this.key.target.position.set(pose.x, 0, pose.z);
    this.key.position.set(pose.x - forward[0] * 30 + forward[2] * 14, 34, pose.z - forward[2] * 30 - forward[0] * 14);
    this.rim.target.position.copy(this.key.target.position);
    this.rim.position.set(pose.x + forward[0] * 40 - forward[2] * 22, 22, pose.z + forward[2] * 40 + forward[0] * 22);
    this.turf.watch(pose);

    const now = clamp(time, 0, simulation.end);
    const scale = this.larger(pose.distance);
    this.squad.move(simulation, now, scale);
    this.paths.move(simulation, now);
    this.renderer.render(this.scene, this.camera);
    this.label(play, simulation, now, scale);
    return moving;
  }

  private label(play: Play, simulation: Simulation, time: number, scale: number) {
    const { tags, squad, width, height } = this;
    const on = (at: Vector3): [number, number] => {
      SPOT.copy(at).project(this.camera);
      return [((SPOT.x + 1) / 2) * width, ((1 - SPOT.y) / 2) * height];
    };
    const { attackers, defenders } = simulation.at(time);
    const gap = this.paths.shown && time >= simulation.arrival - 1e-3;
    const wanted: { tag: HTMLElement; label: Label }[] = [];
    // A name that belongs at his feet when the ball arrives gets there on the way.
    const down = smooth(simulation.arrival - 1, simulation.arrival - 0.35, time);
    const name = (tag: HTMLElement, man: number, spot: Spot, share: number) => {
      const [x, y] = on(squad.heads[man]!);
      const height = tag.offsetHeight;
      const feet = Math.max(on(AT.set(spot.y, 0, -spot.x))[1] + 8, on(AT.set(spot.y, 0, -spot.x + 0.6 * scale))[1] + 4);
      const top = mix(y - 7 - height, feet, share);
      const below = share > 0.5;
      wanted.push({ tag, label: { x, y: below ? top : top + height, width: tag.offsetWidth, height, below } });
    };
    name(tags.target, play.target, attackers[play.target]!, this.below.target ? down : 0);
    name(tags.nearest, play.attackers.length + simulation.nearest, defenders[simulation.nearest]!, this.below.nearest ? down : 0);
    if (gap) {
      const [x, y] = on(AT.set(this.gapAt.y, 0, -this.gapAt.x));
      const [mx, my] = on(AT.set((this.meeting[0].y + this.meeting[1].y) / 2, 0, -(this.meeting[0].x + this.meeting[1].x) / 2));
      const w = tags.gap.offsetWidth;
      const h = tags.gap.offsetHeight;
      const long = Math.hypot(x - mx, y - my) || 1;
      wanted.push({ tag: tags.gap, label: { x: x + ((x - mx) / long) * (w / 2 + 4), y: y + ((y - my) / long) * (h / 2 + 4) - h / 2, width: w, height: h, below: true } });
    }
    name(tags.passer, play.passer, attackers[play.passer]!, 0);
    tags.gap.style.visibility = gap ? "visible" : "hidden";
    placeLabels(wanted.map(({ label }) => label), { width, height }).forEach(({ left, top }, i) => {
      const { style } = wanted[i]!.tag;
      style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
    });
  }

  dispose() {
    this.gone = true;
    this.turf.dispose();
    this.squad.dispose();
    this.zones.dispose();
    this.paths.dispose();
    this.renderer.dispose();
    // Browsers only allow a few at a time, and clean up late.
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
const SPOT = new Vector3();
const AT = new Vector3();
