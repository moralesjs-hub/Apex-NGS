import { Color, DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from "three";
import type { Layers, Play, Simulation, Spot, View, Zone } from "../types";
import { axes, depthOf, FIELD_OF_VIEW, Glide, type Point, type Pose, project } from "./camera";
import { type Label, placeLabels } from "./labels";
import { Paths, Zones } from "./overlay";
import { FONT, NIGHT } from "./palette";
import { clamp, mix, smooth } from "./place";
import { film, pointsOf, type Run, runOf, type Shot, stolen } from "./shot";
import { follow, Squad, type Track } from "./squad";
import { Turf } from "./turf";

/** The labels on top of the picture. React writes them, and the scene moves them. */
export interface Tags { passer: HTMLElement; target: HTMLElement; nearest: HTMLElement; gap: HTMLElement }

/** The target and the closest defender. */
type Pair = [Spot, Spot];

/** Pixels at the bottom that the page puts its buttons on. */
const COVERED = 56;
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
  /** What the camera is set up for: the simulation on the field, or the question that it goes on from. */
  private filmed: { simulation: Simulation; tracks: Track[] } | null = null;
  /** Where the target and the closest defender are when the ball arrives, and when the picture ends. */
  private meeting: Pair = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  private parting = this.meeting;
  /** Everything that has to be in the picture until the ball arrives, and what comes then. */
  private points: Point[] = [];
  private run: Run | null = null;
  private view: View = "broadcast";
  private orbit = 0;
  /** Where the camera belongs. Null when something has changed since it was worked out. */
  private shot: Shot | null = null;
  /** Where it was for the last picture, and whether it belongs elsewhere since then. Null if it has nowhere to come from. */
  private drawn: Pose | null = null;
  private changed = false;
  private width = 0;
  private height = 0;
  private gapAt: Spot = { x: 0, y: 0 };
  private gone = false;
  private blind = false;
  /** Whether the camera goes with the ball, and only the man who has it in the end stands out. */
  private close = false;
  /** Who of the two stands out, with his name, a ring and his path. */
  private marked = { target: true, nearest: true };
  /** Who has his name at his feet: when the ball arrives, and later on. */
  private below: [then: Record<"target" | "nearest", boolean>, later: Record<"target" | "nearest", boolean>] = [{ target: false, nearest: false }, { target: false, nearest: false }];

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
    this.drawn = null;
    this.arrange();
  }

  setPlay(play: Play, simulation: Simulation) {
    const tracks = follow(simulation);
    // Before the ball lands another simulation of the same play is the rest of it. If the camera moved for that, it would tell where the play goes.
    const another = this.play?.id !== play.id;
    if (!this.blind || another || !this.filmed) this.filmed = { simulation, tracks };
    // Another play is somewhere else on the field. On the way there one would miss how it starts.
    if (another) this.drawn = null;
    this.play = play;
    this.simulation = simulation;
    this.tracks = tracks;
    this.run = runOf(play, simulation);
    this.turf.place(play.situation.yardsToEndZone, play.situation.toGo);
    this.dress(play, simulation);
    const both = (time: number): Pair => { const { attackers, defenders } = simulation.at(time); return [attackers[play.target]!, defenders[simulation.nearest]!]; };
    [this.meeting, this.parting] = [both(simulation.arrival), both(simulation.end)];
    this.arrange();
  }

  /** For the guessing game: whether nobody may know yet how it ends, and whether the camera goes with the ball. */
  setGame(blind: boolean, close: boolean) {
    const moved = close !== this.close;
    [this.blind, this.close] = [blind, close];
    if (this.play && this.simulation) this.dress(this.play, this.simulation);
    if (moved) this.arrange();
  }
  private dress(play: Play, simulation: Simulation) {
    const lost = this.close && !this.blind && stolen(play, simulation);
    this.marked = { target: !lost, nearest: !this.blind && (!this.close || lost) };
    this.paths.alone = !this.marked.nearest;
    this.squad.set(play, { passer: play.passer, target: lost ? null : play.target, nearest: this.marked.nearest ? play.attackers.length + simulation.nearest : null }, this.tracks);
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
    this.shot = null;
  }

  /** How many pixels a yard is, so far from the camera. */
  private pixels(distance: number) { return this.height / (2 * Math.tan(FIELD_OF_VIEW / 2) * distance); }
  /** Players are larger than life, and more so from far away. */
  private larger(distance: number) { return clamp(23 / this.pixels(distance), 1.25, 1.75); }

  private film(): Shot {
    if (!this.shot) {
      this.shot = film(this.view, this.points, this.run, this.width / this.height, this.orbit, COVERED / this.height, this.close ? this.filmed!.simulation : null);
      this.changed = true;
    }
    return this.shot;
  }

  /** What depends on how large the play is in the picture: the size of the players, the weight of the lines, and what must be in view. */
  private arrange() {
    const { play, simulation, filmed } = this;
    if (!play || !simulation || !filmed || !this.width) return;
    this.points = pointsOf(this.view, play, filmed.simulation, filmed.tracks);
    this.shot = null;
    const { still, at } = this.film();
    const line = Math.max(0.17, 2.6 / this.pixels(still.distance));
    const scale = this.larger(still.distance);
    this.paths.set(simulation, this.tracks[play.target]!, this.tracks[play.attackers.length + simulation.nearest]!, line, scale);

    /** In pixels, down from the top. */
    const seen = ({ x, y }: Spot, from: Pose) => { const at = project([y, 0, -x], from, this.width / this.height) ?? [0, 0]; return { x: ((at[0] + 1) / 2) * this.width, y: ((1 - at[1]) / 2) * this.height }; };
    const sideBySide = (a: Spot, b: Spot) => Math.abs(a.x - b.x) > Math.abs(a.y - b.y);
    const [a, b] = this.meeting;
    const [seenA, seenB] = [seen(a, still), seen(b, still)];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    // The line that measures the gap goes below the two men, or beside them if one stands behind the other. On the right, if its label fits there.
    let way = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    const aside = seen({ x: a.x + way.x, y: a.y + way.y }, still);
    const room = this.width - Math.max(seenA.x, seenB.x) > 130;
    if (sideBySide(seenA, seenB) ? aside.y < seenA.y : aside.x > seenA.x !== room) way = { x: -way.x, y: -way.y };
    const off = 0.95 * scale;
    this.paths.measure(a, b, way, off, line);
    this.paths.measured = !stolen(play, simulation);
    this.gapAt = { x: (a.x + b.x) / 2 + way.x * (off + line * 2), y: (a.y + b.y) / 2 + way.y * (off + line * 2) };

    // If one stands behind the other, the man in front has his name at his feet and doesn't hide the other with it.
    const inFront = (men: Pair, from: Pose) => {
      const [target, nearest] = [seen(men[0], from), seen(men[1], from)];
      const behind = !sideBySide(target, nearest);
      return { target: behind && target.y > nearest.y, nearest: behind && nearest.y >= target.y };
    };
    this.below = [inFront(this.meeting, still), inFront(this.parting, at(simulation.end))];
    this.write();
  }

  private write() {
    if (!this.simulation || !this.width) return;
    const goal = this.film().still;
    const aspect = this.width / this.height;
    const { x: depth } = this.simulation.spot;
    const size = clamp(20 / this.pixels(depthOf([0, 0, -depth], goal)), 1.25, 3);
    const seen = (x: number, y: number) => project([y, 0, -x], goal, aspect);
    this.zones.write(depth, Math.round(goal.azimuth / (Math.PI / 2)) === 1, clamp(1 / Math.sin(goal.pitch), 1, 2.1), size, ({ fromX, toX }, { x, y }) => {
      const [at, near, far] = [seen(x, y), seen(fromX, 0), seen(toX, 0)];
      if (!at || !near || !far || Math.abs(at[0]) > 0.95 || Math.abs(at[1]) > 0.94) return false;
      // Far away the patches are too thin to write in.
      return Math.hypot((near[0] - far[0]) * this.width, (near[1] - far[1]) * this.height) / 2 > 12;
    });
  }

  /** Draws the moment, after letting the camera and the lines come on by so many seconds. True while one of them is still on its way. */
  draw(time: number, seconds: number, eased: boolean): boolean {
    const { play, simulation } = this;
    if (!play || !simulation || !this.width) return false;
    const now = clamp(time, 0, simulation.end);
    const goal = this.film().at(now);
    if (this.changed && this.drawn) this.glide.start(this.drawn, goal);
    if (!eased || !this.drawn) this.glide.stop();
    this.changed = false;
    const [turning, coming] = [this.glide.step(seconds), this.paths.come(seconds, eased)];
    const pose = this.drawn = this.glide.from(goal);

    const { forward } = axes(pose.azimuth, pose.pitch);
    this.camera.rotation.set(-pose.pitch, pose.azimuth, 0, "YXZ");
    this.camera.position.set(pose.x - forward[0] * pose.distance, pose.y - forward[1] * pose.distance, pose.z - forward[2] * pose.distance);
    // Light from over the camera's shoulder, and from behind the players to lift them off the grass.
    this.key.target.position.set(pose.x, 0, pose.z);
    this.key.position.set(pose.x - forward[0] * 30 + forward[2] * 14, 34, pose.z - forward[2] * 30 - forward[0] * 14);
    this.rim.target.position.copy(this.key.target.position);
    this.rim.position.set(pose.x + forward[0] * 40 - forward[2] * 22, 22, pose.z + forward[2] * 40 + forward[0] * 22);
    this.turf.watch(pose);

    const scale = this.larger(pose.distance);
    this.squad.move(simulation, now, scale);
    this.paths.move(simulation, now);
    this.renderer.render(this.scene, this.camera);
    this.label(play, simulation, now, scale);
    return turning || coming;
  }

  private label(play: Play, simulation: Simulation, time: number, scale: number) {
    const { tags, squad, width, height } = this;
    /** In pixels, and how much of it is there: whoever is left behind takes his name out of the picture with him. */
    const on = (at: Vector3): [x: number, y: number, there: number] => {
      SPOT.copy(at).project(this.camera);
      const out = SPOT.z > 1 ? Infinity : Math.max(Math.abs(SPOT.x), Math.abs(SPOT.y));
      return [((SPOT.x + 1) / 2) * width, ((1 - SPOT.y) / 2) * height, 1 - smooth(1, 1.1, out)];
    };
    const { attackers, defenders } = simulation.at(time);
    const wanted: { tag: HTMLElement; label: Label }[] = [];
    const want = (tag: HTMLElement, there: number, label: Label) => {
      tag.style.opacity = there.toFixed(2);
      if (there > 0) wanted.push({ tag, label });
    };
    // A name gets to where it belongs on the way to the ball, and again once it is clear who runs behind whom. In the game there is only one, over his head.
    // Before the guess it would even tell on which side of him a defender is.
    const { arrival } = simulation;
    const [then, later] = this.below;
    const atFeet = (who: "target" | "nearest") => (this.close ? 0 : mix(Number(then[who]) * smooth(arrival - 1, arrival - 0.35, time), Number(later[who]), smooth(arrival + 0.3, arrival + 1.1, time)));
    const name = (tag: HTMLElement, man: number, spot: Spot, share: number) => {
      const [x, y, head] = on(squad.heads[man]!);
      const [, ground, foot] = on(AT.set(spot.y, 0, -spot.x));
      const height = tag.offsetHeight;
      const top = mix(y - 7 - height, Math.max(ground + 8, on(AT.set(spot.y, 0, -spot.x + 0.6 * scale))[1] + 4), share);
      const below = share > 0.5;
      want(tag, Math.max(head, foot), { x, y: below ? top : top + height, width: tag.offsetWidth, height, below });
    };
    if (this.marked.target) name(tags.target, play.target, attackers[play.target]!, atFeet("target"));
    else tags.target.style.opacity = "0";
    if (this.marked.nearest) name(tags.nearest, play.attackers.length + simulation.nearest, defenders[simulation.nearest]!, atFeet("nearest"));
    else tags.nearest.style.opacity = "0";
    if (this.paths.measures(simulation, time)) {
      const [x, y, there] = on(AT.set(this.gapAt.y, 0, -this.gapAt.x));
      const [mx, my] = on(AT.set((this.meeting[0].y + this.meeting[1].y) / 2, 0, -(this.meeting[0].x + this.meeting[1].x) / 2));
      const w = tags.gap.offsetWidth;
      const h = tags.gap.offsetHeight;
      const long = Math.hypot(x - mx, y - my) || 1;
      // Under the buttons the line is as good as gone, and its label would be left on top of the men.
      want(tags.gap, there * (1 - smooth(height - COVERED, height - COVERED / 2, y)), { x: x + ((x - mx) / long) * (w / 2 + 4), y: y + ((y - my) / long) * (h / 2 + 4) - h / 2, width: w, height: h, below: true });
    } else tags.gap.style.opacity = "0";
    name(tags.passer, play.passer, attackers[play.passer]!, 0);
    placeLabels(wanted.map(({ label }) => label), { width, height: height - COVERED }).forEach(({ left, top }, i) => {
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
