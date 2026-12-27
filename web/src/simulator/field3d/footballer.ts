import { BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, TorusGeometry, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, mix, smooth } from "./place";

/**
 * A footballer of a dozen simple parts, about two yards tall, who faces -z. The parts are made once, and every player is a set of
 * placed copies. `Posture` says where hands and feet are, and `bend` finds the elbows and knees in between.
 */

type Ring = [y: number, halfWidth: number, halfDepth: number, z?: number];

/** A solid with flat sides through eight-cornered rings, from top to bottom. */
function loft(rings: Ring[], color = "#fff"): BufferGeometry {
  const corners = rings.map(([y, w, d, z = 0]) => {
    const [cw, cd] = [w * 0.62, d * 0.5];
    return [[cw, d], [w, cd], [w, -cd], [cw, -d], [-cw, -d], [-w, -cd], [-w, cd], [-cw, d]].map(([x, depth]) => new Vector3(x, y, depth! + z));
  });
  const points: Vector3[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    for (let j = 0; j < 8; j++) {
      const [a, b, c, d] = [corners[i]![j]!, corners[i]![(j + 1) % 8]!, corners[i + 1]![(j + 1) % 8]!, corners[i + 1]![j]!];
      points.push(a, b, c, a, c, d);
    }
  }
  const [first, last] = [corners[0]!, corners.at(-1)!];
  for (let j = 1; j < 7; j++) points.push(first[0]!, first[j + 1]!, first[j]!, last[0]!, last[j]!, last[j + 1]!);
  return paint(new BufferGeometry().setFromPoints(points), color);
}

/** Flat sides, all of one colour. */
function paint(geometry: BufferGeometry, color: string): BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  if (flat !== geometry) geometry.dispose();
  flat.deleteAttribute("uv");
  flat.computeVertexNormals();
  const { r, g, b } = new Color(color);
  flat.setAttribute("color", new Float32BufferAttribute(Array.from({ length: flat.getAttribute("position").count }, () => [r, g, b]).flat(), 3));
  return flat;
}

const DARK = "#10201a";
/** Lengths of the bones in yards. */
export const THIGH = 0.47;
export const SHIN = 0.45;
export const UPPER_ARM = 0.32;
export const FOREARM = 0.3;
const ANKLE = 0.1;

/** Bones hang down from where they are attached. */
export const PARTS = {
  torso: () => loft([[0.7, 0.13, 0.12], [0.63, 0.36, 0.2], [0.53, 0.44, 0.235], [0.42, 0.37, 0.225], [0.18, 0.245, 0.175], [-0.04, 0.215, 0.16]]),
  hips: () => loft([[0.07, 0.22, 0.165], [-0.05, 0.235, 0.18], [-0.19, 0.18, 0.15]]),
  helmet: () => loft([[0.235, 0.09, 0.12], [0.2, 0.165, 0.2], [0.1, 0.212, 0.258], [-0.02, 0.215, 0.262], [-0.13, 0.185, 0.225], [-0.18, 0.15, 0.16, 0.03]]),
  /** Not in the colour of the team: the dark opening, the mask and the stripe. */
  face: () => mergeGeometries([
    loft([[0.05, 0.13, 0.03, -0.25], [-0.02, 0.15, 0.05, -0.24], [-0.17, 0.12, 0.05, -0.2]], DARK),
    ...[-0.06, -0.125].map((y) => paint(new BoxGeometry(0.3, 0.022, 0.03).translate(0, y, -0.32), "#e8eee9")),
    ...[-0.14, 0.14].map((x) => paint(new BoxGeometry(0.022, 0.022, 0.16).translate(x, -0.09, -0.25), "#e8eee9")),
    paint(new BoxGeometry(0.022, 0.1, 0.03).translate(0, -0.1, -0.325), "#e8eee9"),
    paint(new TorusGeometry(0.232, 0.022, 4, 10, Math.PI * 0.8).scale(1.12, 1, 1.6).rotateY(Math.PI / 2).rotateX(-0.35), "#e8eee9"),
  ]),
  upperArm: () => loft([[0.06, 0.1, 0.11], [-0.1, 0.12, 0.125], [-UPPER_ARM - 0.02, 0.078, 0.085]]),
  forearm: () => mergeGeometries([
    loft([[0.03, 0.076, 0.082], [-0.12, 0.075, 0.08], [-0.24, 0.055, 0.06]], "#1c2f27"),
    loft([[-0.22, 0.062, 0.068], [-0.31, 0.075, 0.075], [-0.4, 0.045, 0.055]], "#dfe7e1"),
  ]),
  thigh: () => loft([[0.06, 0.13, 0.15], [-0.14, 0.135, 0.152], [-THIGH - 0.03, 0.088, 0.1]]),
  shin: () => loft([[0.03, 0.086, 0.096], [-0.15, 0.092, 0.105], [-SHIN, 0.055, 0.062]]),
  shoe: () => loft([[0.05, 0.06, 0.07], [-0.02, 0.072, 0.13, -0.05], [-ANKLE, 0.08, 0.17, -0.07]], "#e4ebe6"),
};
export type Part = keyof typeof PARTS;

/** What a man is doing, which decides how he stands when he isn't running. */
export type Stance = "line" | "skill" | "passer" | "back";

export interface Posture {
  /** Height of the hips. */
  hip: number;
  /** Radians forward. */
  lean: number;
  /** Relative to the hips on the ground, x to his right, z behind him. Feet and hands, left and right. */
  feet: [Vector3, Vector3];
  /** Relative to the chest, before it leans. */
  hands: [Vector3, Vector3];
}
export const newPosture = (): Posture => ({ hip: 0, lean: 0, feet: [new Vector3(), new Vector3()], hands: [new Vector3(), new Vector3()] });

/** How far he gets in two steps, in his own yards. */
export const cycle = (speed: number) => 1.05 + 0.27 * speed;

export interface Moving {
  stance: Stance;
  defense: boolean;
  /** Yards per second, seen at his own size. */
  speed: number;
  /** Steps so far, in pairs. */
  phase: number;
  /** Which way he moves, against the way he faces. */
  aside: number;
  /** Seconds since the snap. */
  time: number;
}

/** The stance before the snap, the way he runs, and everything in between. */
export function pose({ stance, defense, speed, phase, aside, time }: Moving, into: Posture): Posture {
  const running = smooth(0.4, 2.6, speed);
  const fast = clamp(speed / 7.5, 0, 1);
  // Linemen come out of a crouch and then push with their hands before them.
  const set = 1 - smooth(0, 0.45, time);
  const pushing = stance === "line" ? smooth(0.05, 0.4, time) * (1 - smooth(3.6, 5.5, speed)) : 0;

  const still = stance === "line" ? mix(0.8, 0.56, set) : stance === "passer" ? 0.9 : stance === "back" ? mix(0.86, 0.74, set) : defense ? mix(0.86, 0.78, set) : mix(0.88, 0.82, set);
  const stoop = stance === "line" ? mix(0.34, 1.12, set) : stance === "passer" ? 0.06 : stance === "back" ? mix(0.25, 0.62, set) : defense ? mix(0.25, 0.48, set) : mix(0.2, 0.5, set);
  // Up and down twice in each pair of steps.
  into.hip = mix(still, mix(0.88, 0.85, fast) + 0.035 * fast * Math.cos(4 * Math.PI * phase), running * (stance === "line" ? 0.7 : 1));
  into.lean = mix(stoop, (stance === "passer" ? 0.1 : 0.16) + 0.26 * fast, running) * mix(1, Math.cos(aside), running * 0.8) + 0.12 * pushing;

  const onGround = mix(0.6, 0.24, fast);
  const step = (cycle(speed) * onGround) / 2;
  for (const side of [0, 1] as const) {
    const out = side ? 1 : -1;
    const foot = into.feet[side];
    const u = (((phase + side / 2) % 1) + 1) % 1;
    const down = u < onGround;
    const swing = down ? 0 : (u - onGround) / (1 - onGround);
    const along = down ? mix(step, -step, u / onGround) : mix(-step, step, swing * swing * (3 - 2 * swing));
    const lift = down ? 0 : Math.sin(Math.PI * swing ** 0.75) * mix(0.09, 0.42, fast);
    const wide = stance === "line" ? 0.27 : defense ? 0.22 : 0.15;
    const stagger = (stance === "line" || !defense) && stance !== "passer" ? 0.17 * out : 0.03 * out;
    foot.set(
      mix(wide * out, 0.1 * out + Math.sin(aside) * along, running),
      ANKLE + lift * running,
      mix(stagger, -Math.cos(aside) * along, running),
    );

    // Arms swing against the legs.
    const forward = Math.sin(2 * Math.PI * (phase + side / 2) + 0.4) * fast;
    const hand = into.hands[side];
    hand.set(out * mix(0.4, 0.3, running), mix(0.1, 0.2 + 0.16 * Math.abs(forward), running), mix(-0.26, -0.2 + 0.34 * forward, running));
    if (stance === "line") {
      hand.lerp(REST.set(out * 0.2, 0.5, -0.5), pushing);
      // One hand on the ground.
      if (set > 0) hand.lerp(side === 1 ? REST.set(0.12, -0.02, -0.4) : REST.set(-0.34, 0.12, -0.24), set);
    } else if (stance === "back" && set > 0) hand.lerp(REST.set(out * 0.24, 0.02, -0.2), set);
  }
  return into;
}
const REST = new Vector3();

/** Where the joint between two bones is, so that they reach from `root` to `end`, on the side of `pole`. Moves `end` closer if it is out of reach. */
export function bend(root: Vector3, end: Vector3, pole: Vector3, first: number, second: number, into: Vector3): Vector3 {
  const way = into.subVectors(end, root);
  const far = clamp(way.length(), Math.abs(first - second) + 0.01, first + second - 0.004);
  if (way.lengthSq() < 1e-8) way.set(0, -1, 0);
  way.normalize();
  end.copy(root).addScaledVector(way, far);
  const along = (first * first + far * far - second * second) / (2 * far);
  const off = Math.sqrt(Math.max(0, first * first - along * along));
  SIDE.copy(pole).addScaledVector(way, -pole.dot(way));
  if (SIDE.lengthSq() < 1e-8) SIDE.set(1, 0, 0).addScaledVector(way, -way.x);
  SIDE.normalize();
  return way.multiplyScalar(along).add(root).addScaledVector(SIDE, off);
}
const SIDE = new Vector3();
