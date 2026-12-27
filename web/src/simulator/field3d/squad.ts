import {
  BufferGeometry, CanvasTexture, Color, DynamicDrawUsage, Euler, Float32BufferAttribute, Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry,
  Quaternion, SRGBColorSpace, Vector2, Vector3,
} from "three";
import type { Man, Play, Role, Simulation, Spot } from "../types";
import { bend, cycle, FOREARM, newPosture, type Part, PARTS, pose, SHIN, type Stance, THIGH, UPPER_ARM } from "./footballer";
import { CHALK, DEFENSE_BRIGHT, FONT, NIGHT, OFFENSE_BRIGHT } from "./palette";
import { clamp, mix, smooth, toScene } from "./place";
import { ORDER } from "./turf";

/** Seconds between the moments that are looked at beforehand. */
const STEP = 0.05;
const MEN = 22;

/** One man over the whole play. */
export interface Track { spots: Spot[]; /** Pairs of steps taken, so that legs move the same whichever way time runs. */ phase: number[] }

/** Walks through the play once, for the legs, the lines on the field and the camera. */
export function follow(simulation: Simulation): Track[] {
  const count = Math.ceil(simulation.end / STEP) + 1;
  const tracks: Track[] = Array.from({ length: MEN }, (_, i) => ({ spots: [], phase: [(i * 0.37) % 1] }));
  for (let k = 0; k < count; k++) {
    const { attackers, defenders } = simulation.at(Math.min(simulation.end, k * STEP));
    [...attackers, ...defenders].forEach(({ x, y, speed }, i) => {
      const { spots, phase } = tracks[i]!;
      spots.push({ x, y });
      if (k > 0) phase.push(phase[k - 1]! + (speed * STEP) / cycle(speed));
    });
  }
  return tracks;
}
/** A place between the moments of a track: the one before, and how far on from it. */
const moment = (track: Track, time: number): [number, number] => {
  const at = clamp(time / STEP, 0, track.spots.length - 1.001);
  return [Math.max(0, Math.floor(at)), at - Math.floor(at)];
};

const LINE = new Set<Role>(["LT", "LG", "C", "RG", "RT", "LDE", "LDT", "NT", "RDT", "RDE"]);
/** A sixth lineman stands like the other five, wherever he is. */
const stanceOf = ({ pos, role }: Man): Stance => (role === "QB" ? "passer" : LINE.has(role) || ["T", "G", "C", "OL", "LS"].includes(pos) ? "line" : role === "RB" ? "back" : "skill");

/** How many of each part a player has. */
const COPIES: Record<Part, number> = { torso: 1, hips: 1, helmet: 1, face: 1, upperArm: 2, forearm: 2, thigh: 2, shin: 2, shoe: 2 };
const WEARS: Record<Part, "shirt" | "trousers" | "own"> = { torso: "shirt", hips: "trousers", helmet: "shirt", face: "own", upperArm: "shirt", forearm: "own", thigh: "trousers", shin: "shirt", shoe: "own" };

const NUMBER_COLUMNS = 6;
const NUMBER_ROWS = 4;
/** Corners of the number on the back, then on the chest, in the yards of the torso. */
const NUMBER_CORNERS = [
  [-0.2, 0.52, 0.243], [0.2, 0.52, 0.243], [0.17, 0.17, 0.19], [-0.17, 0.17, 0.19],
  [0.2, 0.52, -0.243], [-0.2, 0.52, -0.243], [-0.17, 0.17, -0.19], [0.17, 0.17, -0.19],
].map(([x, y, z]) => new Vector3(x, y, z));

function numberGeometry() {
  const uv: number[] = [];
  const index: number[] = [];
  for (let man = 0; man < MEN; man++) {
    const [left, top] = [(man % NUMBER_COLUMNS) / NUMBER_COLUMNS, 1 - Math.floor(man / NUMBER_COLUMNS) / NUMBER_ROWS];
    const [right, bottom] = [left + 1 / NUMBER_COLUMNS, top - 1 / NUMBER_ROWS];
    for (const side of [0, 1]) {
      const first = (man * 2 + side) * 4;
      uv.push(left, top, right, top, right, bottom, left, bottom);
      index.push(first, first + 2, first + 1, first, first + 3, first + 2);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(new Float32Array(MEN * 8 * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

/** A soft picture from a function of the place in it, -1 to 1 both ways, to how much of it is there. */
function softTexture(size: number, strength: (x: number, y: number) => number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d")!;
  const image = c.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const [x, y] = [((i % size) + 0.5) / size, (Math.floor(i / size) + 0.5) / size];
    image.data.set([255, 255, 255, 255 * clamp(strength(x * 2 - 1, y * 2 - 1), 0, 1)], i * 4);
  }
  c.putImageData(image, 0, 0);
  return new CanvasTexture(canvas);
}
/** At a night game everyone has four faint shadows, one for each tower of floodlights. */
const shadowTexture = () => softTexture(128, (x, y) => {
  const under = 0.62 * (1 - smooth(0.05, 0.3, Math.hypot(x, y)));
  const long = [[1, 0.62], [-1, 0.7], [0.82, -1], [-0.75, -1]].map(([a, b]) => {
    const size = Math.hypot(a!, b!);
    const along = (x * a! + y * b!) / size;
    const off = Math.abs(x * b! - y * a!) / size;
    return along < 0 ? 0 : 0.34 * (1 - smooth(0.03, 0.12 + along * 0.06, off)) * (1 - smooth(0.15, 0.95, along));
  });
  return Math.max(under, 1 - long.reduce((light, shade) => light * (1 - shade), 1));
});
const ringTexture = () => softTexture(128, (x, y) => {
  const r = Math.hypot(x, y);
  return Math.max(smooth(0.66, 0.71, r) * (1 - smooth(0.8, 0.85, r)), 0.34 * (1 - smooth(0.2, 1, r)));
});

function ballGeometry() {
  const outline = Array.from({ length: 11 }, (_, i) => { const t = i / 5 - 1; return new Vector2(Math.max(0, 0.1 * (1 - Math.abs(t) ** 2.2)), t * 0.17); });
  const geometry = new LatheGeometry(outline, 10).rotateX(Math.PI / 2);
  const [leather, stripe] = [new Color("#a85a2a"), new Color(CHALK)];
  const at = geometry.getAttribute("position");
  geometry.setAttribute("color", new Float32BufferAttribute(Array.from({ length: at.count }, (_, i) => { const z = Math.abs(at.getZ(i)); return (z > 0.09 && z < 0.12 ? stripe : leather).toArray(); }).flat(), 3));
  return geometry;
}

/** The men who matter for the throw. Null is one who may not stand out, or doesn't matter. */
export interface Stars { passer: number; target: number | null; nearest: number | null }

/** Both teams, the ball, and what is on the ground beneath them. */
export class Squad {
  readonly group = new Group();
  /** Where the top of each man's head is. */
  readonly heads = Array.from({ length: MEN }, () => new Vector3());
  readonly ball = new Vector3();
  private readonly cloth = new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
  private readonly shell = new MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.05 });
  private readonly meshes: Record<Part, InstancedMesh>;
  private readonly shadows: InstancedMesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly rings: InstancedMesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly shirts = document.createElement("canvas");
  private readonly shirtTexture = new CanvasTexture(this.shirts);
  private readonly numbers = new Mesh(numberGeometry(), new MeshStandardMaterial({ map: this.shirtTexture, transparent: true, roughness: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  private readonly leather = new Mesh(ballGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, emissive: "#3a1c0a" }));
  private men: { man: Man; stance: Stance }[] = [];
  private tracks: Track[] = [];
  private stars: Stars = { passer: 0, target: 0, nearest: MEN - 1 };

  constructor(anisotropy: number) {
    const parts = Object.entries(PARTS) as [Part, () => BufferGeometry][];
    this.meshes = Object.fromEntries(parts.map(([part, make]) => {
      const mesh = new InstancedMesh(make(), part === "helmet" ? this.shell : this.cloth, MEN * COPIES[part]);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      // Everyone moves, so what is out of the picture isn't worth working out.
      mesh.frustumCulled = false;
      return [part, mesh];
    })) as unknown as Record<Part, InstancedMesh>;
    const flat = () => new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.shadows = new InstancedMesh(flat(), new MeshBasicMaterial({ color: "#020604", map: shadowTexture(), transparent: true, depthWrite: false }), MEN + 1);
    this.rings = new InstancedMesh(flat(), new MeshBasicMaterial({ map: ringTexture(), transparent: true, depthWrite: false }), 3);
    this.shadows.renderOrder = ORDER.shadows;
    this.rings.renderOrder = ORDER.rings;
    this.shirtTexture.colorSpace = SRGBColorSpace;
    this.shirtTexture.anisotropy = anisotropy;
    this.numbers.renderOrder = ORDER.paths + 1;
    for (const mesh of [this.shadows, this.rings, this.numbers]) mesh.frustumCulled = false;
    this.group.add(...Object.values(this.meshes), this.shadows, this.rings, this.numbers, this.leather);
  }

  set(play: Play, stars: Stars, tracks: Track[]) {
    this.tracks = tracks;
    this.stars = stars;
    this.men = [...play.attackers, ...play.defenders].map((man) => ({ man, stance: stanceOf(man) }));
    const shades = {
      offense: { shirt: new Color("#e2ac2b"), quiet: new Color("#ad8216"), trousers: new Color("#c6d0c9") },
      defense: { shirt: new Color("#6a9fee"), quiet: new Color("#3f6db5"), trousers: new Color("#1b3157") },
    };
    const night = new Color(NIGHT);
    const color = new Color();
    this.men.forEach((_, i) => {
      const team = i < play.attackers.length ? shades.offense : shades.defense;
      const star = this.isStar(i);
      for (const [part, mesh] of Object.entries(this.meshes) as [Part, InstancedMesh][]) {
        const wears = WEARS[part];
        if (wears === "own") color.set("#fff"); else color.copy(wears === "shirt" && !star ? team.quiet : team[wears]);
        // The others stand back, so that the eye finds the three who matter.
        if (!star) color.lerp(night, wears === "shirt" ? 0.12 : 0.5);
        for (let copy = 0; copy < COPIES[part]; copy++) mesh.setColorAt(i * COPIES[part] + copy, color);
      }
    });
    for (const mesh of Object.values(this.meshes)) mesh.instanceColor!.needsUpdate = true;
    this.rings.setColorAt(0, color.set(OFFENSE_BRIGHT));
    this.rings.setColorAt(1, color.set(OFFENSE_BRIGHT));
    this.rings.setColorAt(2, color.set(DEFENSE_BRIGHT));
    this.rings.instanceColor!.needsUpdate = true;
    this.redraw();
  }
  private isStar(i: number) { return i === this.stars.passer || i === this.stars.target || i === this.stars.nearest; }

  /** The numbers on the shirts. Again once the app's font is there. */
  redraw() {
    const [w, h] = [128, 112];
    this.shirts.width = w * NUMBER_COLUMNS;
    this.shirts.height = h * NUMBER_ROWS;
    const c = this.shirts.getContext("2d")!;
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    c.font = `800 124px ${FONT}`;
    this.men.forEach(({ man }, i) => {
      if (man.number === null) return;
      c.globalAlpha = this.isStar(i) ? 1 : 0.62;
      c.fillStyle = i < MEN / 2 ? "#1b1503" : CHALK;
      c.fillText(String(man.number), ((i % NUMBER_COLUMNS) + 0.5) * w, (Math.floor(i / NUMBER_COLUMNS) + 1) * h - 11, w - 10);
    });
    this.shirtTexture.needsUpdate = true;
  }

  /** Puts everyone where he is at this time. `scale` makes them larger than life, to be seen from far away. */
  move(simulation: Simulation, time: number, scale: number) {
    const frame = simulation.at(time);
    const everyone = [...frame.attackers, ...frame.defenders];
    const { ball } = frame;

    // Whoever is closest to the ball holds it, unless it is in the air.
    const holder = everyone.reduce((best, man, i) => (Math.hypot(man.x - ball.x, man.y - ball.y) < Math.hypot(everyone[best]!.x - ball.x, everyone[best]!.y - ball.y) ? i : best), 0);
    const by = everyone[holder]!;
    const near = 1 - smooth(0.45, 0.9, Math.hypot(ball.x - by.x, ball.y - by.y));
    const larger = mix(1, scale, near);
    const here = { x: by.x + (ball.x - by.x) * larger, y: by.y + (ball.y - by.y) * larger };
    toScene(here, ball.height + (scale - 1) * Math.min(ball.height, 2.1), this.ball);

    const corners = this.numbers.geometry.getAttribute("position");
    everyone.forEach(({ x, y, heading, speed }, i) => {
      const { stance } = this.men[i]!;
      const track = this.tracks[i]!;
      const [k, u] = moment(track, time);
      const [from, to] = [track.spots[k]!, track.spots[k + 1]!];
      const aside = speed > 0.3 ? Math.atan2(to.y - from.y, to.x - from.x) - heading : 0;
      pose({ stance, defense: i >= MEN / 2, speed: speed / scale, phase: mix(track.phase[k]!, track.phase[k + 1]!, u), aside, time }, POSTURE);

      BODY.compose(toScene({ x, y }, 0, V), Q.setFromAxisAngle(UP, -heading), SIZE.setScalar(scale));
      HIPS.copy(BODY).multiply(M.makeTranslation(0, POSTURE.hip, 0));
      CHEST.copy(HIPS).multiply(M.makeRotationX(-POSTURE.lean));
      this.put("torso", i, CHEST);
      this.put("hips", i, M.copy(HIPS).multiply(N.makeRotationX(-POSTURE.lean * 0.45)));
      M.copy(CHEST).multiply(N.makeRotationFromEuler(E.set(POSTURE.lean * 0.8, 0, 0)).setPosition(0, 0.86, -0.03));
      this.put("helmet", i, M);
      this.put("face", i, M);
      this.heads[i]!.set(0, 0.24, 0).applyMatrix4(M);
      NUMBER_CORNERS.forEach((corner, j) => { V.copy(corner).applyMatrix4(CHEST); corners.setXYZ(i * 8 + j, V.x, V.y, V.z); });

      // Hands go to the ball when it is within reach.
      INVERSE.copy(CHEST).invert();
      BALL.copy(this.ball).applyMatrix4(INVERSE);
      const grab = i === holder || this.isStar(i) ? 1 - smooth(0.75, 1.5, BALL.distanceTo(V.set(0, 0.45, -0.1))) : 0;
      for (const side of [0, 1] as const) {
        const out = side ? 1 : -1;
        const hand = POSTURE.hands[side];
        // The passer throws with one hand. The other points the way.
        const throwing = i === this.stars.passer ? smooth(1.45, 1.95, ball.height) : 0;
        const mine = side ? grab : grab * (1 - throwing);
        if (mine > 0) hand.lerp(V.set(BALL.x + out * 0.1 * (1 - throwing), BALL.y - 0.03, BALL.z + 0.04), mine);
        this.limb("upperArm", "forearm", i * 2 + side, CHEST, V.set(out * 0.41, 0.54, 0), hand, POLE.set(out * 0.75, -0.6, 0.55), UPPER_ARM, FOREARM + 0.04);
        const foot = POSTURE.feet[side];
        this.limb("thigh", "shin", i * 2 + side, BODY, V.set(out * 0.12, POSTURE.hip - 0.08, 0), foot, POLE.set(out * (stance === "line" ? 0.25 : 0.08), 0.1, -1), THIGH, SHIN);
        // Toes hang while the foot is in the air.
        this.put("shoe", i * 2 + side, M.copy(BODY).multiply(N.makeRotationX(-clamp((foot.y - 0.1) * 2.6, 0, 1.1)).setPosition(foot)));
      }
      this.shadows.setMatrixAt(i, M.compose(toScene({ x, y }, 0, V), Q.identity(), SIZE.setScalar(3.3 * scale)));
    });
    corners.needsUpdate = true;

    const small = 1.4 * scale;
    // It points the way it flies, and turns around itself.
    const before = simulation.at(Math.max(0, time - 0.03)).ball;
    const flying = time > simulation.release && time <= simulation.arrival;
    V.subVectors(toScene(ball, ball.height), toScene(before, before.height, W));
    if (flying && V.lengthSq() > 1e-6) this.leather.quaternion.setFromUnitVectors(BACK, V.normalize().negate()).multiply(Q.setFromAxisAngle(BACK, time * 30));
    else this.leather.quaternion.setFromEuler(E.set(-0.5, 0.4 - by.heading, 0));
    this.leather.position.copy(this.ball);
    this.leather.scale.setScalar(small);
    this.shadows.setMatrixAt(MEN, M.compose(toScene(here, 0, V), Q.identity(), SIZE.setScalar(flying ? 1.15 * scale : 0.001)));

    const { passer, target, nearest } = this.stars;
    [passer, target, nearest].forEach((man, i) => {
      if (man === null) return this.rings.setMatrixAt(i, M.makeScale(0, 0, 0));
      const { x, y } = everyone[man]!;
      this.rings.setMatrixAt(i, M.compose(toScene({ x, y }, 0, V), Q.identity(), SIZE.setScalar(1.75 * scale)));
    });
    for (const mesh of [...Object.values(this.meshes), this.shadows, this.rings]) mesh.instanceMatrix.needsUpdate = true;
  }

  private put(part: Part, copy: number, matrix: Matrix4) { this.meshes[part].setMatrixAt(copy, matrix); }

  /** Two bones from `root` to `end`, both in the space of `parent`. */
  private limb(upper: Part, lower: Part, copy: number, parent: Matrix4, root: Vector3, end: Vector3, pole: Vector3, first: number, second: number) {
    ROOT.copy(root);
    bend(ROOT, end, pole, first, second, JOINT);
    for (const [part, from, to] of [[upper, ROOT, JOINT], [lower, JOINT, end]] as const) {
      BONE.compose(from, Q.setFromUnitVectors(DOWN, W.subVectors(to, from).normalize()), ONE);
      this.put(part, copy, BONE.premultiply(parent));
    }
  }

  dispose() {
    for (const mesh of [...Object.values(this.meshes), this.shadows, this.rings]) { mesh.geometry.dispose(); mesh.dispose(); }
    for (const { material } of [this.shadows, this.rings]) { material.map!.dispose(); material.dispose(); }
    for (const { geometry, material } of [this.numbers, this.leather]) { geometry.dispose(); material.dispose(); }
    this.shirtTexture.dispose();
    this.cloth.dispose();
    this.shell.dispose();
  }
}

// Used again for every man and frame, so that drawing leaves nothing to clean up.
const POSTURE = newPosture();
const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const BACK = new Vector3(0, 0, 1);
const ONE = new Vector3(1, 1, 1);
const [V, W, ROOT, JOINT, POLE, BALL, SIZE] = Array.from({ length: 7 }, () => new Vector3()) as [Vector3, Vector3, Vector3, Vector3, Vector3, Vector3, Vector3];
const [M, N, BODY, HIPS, CHEST, BONE, INVERSE] = Array.from({ length: 7 }, () => new Matrix4()) as [Matrix4, Matrix4, Matrix4, Matrix4, Matrix4, Matrix4, Matrix4];
const Q = new Quaternion();
const E = new Euler();
