import {
  BoxGeometry, type BufferGeometry, CanvasTexture, Color, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, ShaderMaterial, SRGBColorSpace, Vector2,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { HALF_WIDTH } from "../types";
import { axes, type Pose } from "./camera";
import { CHALK, FONT, GRASS, NIGHT } from "./palette";
import { type Decal, decalGeometry, yardNumbers } from "./place";

/** Things that lie on the grass are drawn in this order and never hide each other. The grass leaves no depth, so they can all be at height 0. */
export const ORDER = { grass: -10, zones: 1, numbers: 2, marks: 3, shadows: 4, rings: 5, paths: 6 };

const vertex = /* glsl */ `
varying vec2 place;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  place = vec2(-world.z, world.x);
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

/**
 * The grass and all lines on it, worked out for each pixel. A picture of a whole field sharp enough to stand next to would be huge.
 * `place` is yards downfield and to the right of the ball, and `goal` how far the end zone is.
 */
const fragment = /* glsl */ `
varying vec2 place;
uniform float goal;
uniform float toGo;
uniform vec2 focus;
uniform float reach;
uniform vec3 grass;
uniform vec3 chalk;
uniform vec3 night;

const float HALF_WIDTH = ${HALF_WIDTH.toFixed(2)};

// The share of a pixel that a painted line covers. A far line gets fainter and not jagged.
float painted(float off, float width, float pixel) {
  return clamp((min(off + pixel * 0.5, width * 0.5) - max(off - pixel * 0.5, -width * 0.5)) / pixel, 0.0, 1.0);
}
float every(float at, float period) { return mod(at + period * 0.5, period) - period * 0.5; }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

void main() {
  float toGoal = goal - place.x;
  float side = abs(place.y);
  vec2 pixel = max(fwidth(place), vec2(1e-4));
  float inside = painted(place.y, HALF_WIDTH * 2.0, pixel.y);
  float played = painted(toGoal - 50.0, 100.0, pixel.x);
  float whole = painted(toGoal - 50.0, 120.0, pixel.x);
  float endZone = whole * (1.0 - played) * inside;

  // Mown in stripes of five yards, one way and the other.
  float mown = painted(every(toGoal - 2.5, 10.0), 5.0, pixel.x + 0.25);
  vec3 color = grass * mix(0.84, 1.1, mown);
  color *= 0.86 + 0.28 * noise(place * 0.45);
  float blades = noise(place * vec2(9.0, 22.0)) * 0.6 + noise(place * vec2(31.0, 47.0)) * 0.4;
  color *= mix(1.0, 0.72 + 0.56 * blades, 1.0 - smoothstep(0.02, 0.11, max(pixel.x, pixel.y)));
  color = mix(color, grass * 0.42, max(endZone, 1.0 - whole * inside));

  float lines = painted(every(toGoal, 5.0), 0.15, pixel.x) * played * inside * 0.62;
  float ticks = max(painted(side - 3.4, 0.66, pixel.y), painted(side - HALF_WIDTH + 0.7, 0.66, pixel.y));
  lines = max(lines, painted(every(toGoal, 1.0), 0.12, pixel.x) * ticks * played * 0.6);
  // The white border all around, and the goal lines.
  float border = painted(place.y, HALF_WIDTH * 2.0 + 3.6, pixel.y) * painted(toGoal - 50.0, 123.6, pixel.x) - whole * inside;
  lines = max(lines, border * 0.45);
  lines = max(lines, painted(abs(toGoal - 50.0) - 50.0, 0.26, pixel.x) * inside * 0.9);
  float diagonal = painted(every(place.x + place.y, 4.0), 0.9, pixel.x + pixel.y);
  lines = max(lines, endZone * diagonal * 0.13);

  // Where the play starts, and dashed the line it has to reach.
  lines = max(lines, painted(place.x, 0.24, pixel.x) * inside);
  float dashes = painted(every(place.y, 2.2), 1.35, pixel.y);
  lines = max(lines, painted(place.x - toGo, 0.26, pixel.x) * inside * dashes);
  color = mix(color, chalk, lines);

  // The floodlights are on the play.
  float far = length((place - focus) / reach);
  color = mix(color, night, smoothstep(0.34, 1.42, far) * 0.95);
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`;

/** One cell each for the digits 0 to 5 and the arrow. */
const CELLS = 7;
const cellOf = (place: number): Decal["cell"] => [place / CELLS, 0, (place + 1) / CELLS, 1];

function drawDigits(canvas: HTMLCanvasElement) {
  const [w, h] = [128, 176];
  canvas.width = w * CELLS;
  canvas.height = h;
  const c = canvas.getContext("2d")!;
  c.fillStyle = "#fff";
  c.textAlign = "center";
  c.textBaseline = "alphabetic";
  for (let digit = 0; digit <= 5; digit++) {
    c.save();
    // Wider than the font has them, like the stencils on a field.
    c.translate((digit + 0.5) * w, h - 12);
    c.scale(1.12, 1);
    c.font = `800 206px ${FONT}`;
    c.fillText(String(digit), 0, 0, w * 0.86);
    c.restore();
  }
  c.beginPath();
  c.moveTo(6.2 * w, h * 0.34);
  c.lineTo(6.75 * w, h * 0.5);
  c.lineTo(6.2 * w, h * 0.66);
  c.fill();
}

/** Digits stand on both sides of their line, and are read from the nearer sideline. */
function numberDecals(yardsToEndZone: number): Decal[] {
  return yardNumbers(yardsToEndZone).flatMap(({ x, value, toward }) =>
    [-1, 1].flatMap((side) => {
      const right = { x: side, y: 0 };
      const y = side * (HALF_WIDTH - 9.6);
      const digits = [Math.floor(value / 10), 0].map((digit, i): Decal => ({ at: { x: x + side * (i ? 1.25 : -1.25), y }, right, width: 2, height: 2.75, cell: cellOf(digit) }));
      return toward ? [...digits, { at: { x: x + toward * 2.95, y: y - side * 0.35 }, right: { x: toward, y: 0 }, width: 1.1, height: 1.5, cell: cellOf(6) }] : digits;
    }),
  );
}

function goalpostGeometry() {
  const tube = (length: number, radius: number) => new CylinderGeometry(radius, radius, length, 8, 1);
  return mergeGeometries([
    tube(3.33, 0.13).translate(0, 1.665, -2),
    tube(2, 0.1).rotateX(Math.PI / 2).translate(0, 3.33, -1),
    tube(6.17, 0.09).rotateZ(Math.PI / 2).translate(0, 3.33, 0),
    tube(10, 0.07).translate(-3.08, 8.33, 0),
    tube(10, 0.07).translate(3.08, 8.33, 0),
  ]);
}

/** Everything that stands still: grass, lines, numbers and goalposts. */
export class Turf {
  readonly group = new Group();
  private readonly grass = new ShaderMaterial({
    vertexShader: vertex, fragmentShader: fragment, depthWrite: false,
    uniforms: {
      goal: { value: 50 }, toGo: { value: 10 }, focus: { value: new Vector2() }, reach: { value: 30 },
      grass: { value: new Color(GRASS) }, chalk: { value: new Color(CHALK) }, night: { value: new Color(NIGHT) },
    },
  });
  private readonly digits = document.createElement("canvas");
  private readonly texture: CanvasTexture;
  private readonly numbers: Mesh<BufferGeometry, MeshBasicMaterial>;
  /** What stands at the goal line that the offense attacks, and at its own. The goalposts come first. */
  private readonly ends = [new Group(), new Group()];
  private readonly standing = [
    { geometry: goalpostGeometry(), material: new MeshLambertMaterial({ color: CHALK }) },
    { geometry: new BoxGeometry(0.16, 0.5, 0.16).translate(0, 0.25, 0), material: new MeshLambertMaterial({ color: "#ef8a74", emissive: "#5a2a1e" }) },
  ] as const;

  constructor(anisotropy: number) {
    drawDigits(this.digits);
    this.texture = new CanvasTexture(this.digits);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = anisotropy;
    this.numbers = new Mesh(decalGeometry([]), new MeshBasicMaterial({ color: CHALK, map: this.texture, transparent: true, opacity: 0.78, depthWrite: false }));
    this.numbers.renderOrder = ORDER.numbers;
    this.numbers.frustumCulled = false;

    const ground = new Mesh(new PlaneGeometry(700, 700).rotateX(-Math.PI / 2), this.grass);
    ground.renderOrder = ORDER.grass;
    ground.frustumCulled = false;
    const [posts, pylon] = this.standing;
    for (const end of this.ends) {
      end.add(new Mesh(posts.geometry, posts.material).translateZ(-10));
      for (const x of [-HALF_WIDTH, HALF_WIDTH]) for (const z of [0, -10]) end.add(new Mesh(pylon.geometry, pylon.material).translateX(x).translateZ(z));
    }
    this.ends[1]!.rotation.y = Math.PI;
    this.group.add(ground, this.numbers, ...this.ends);
  }

  /** Once the app's font is there. */
  redraw() {
    drawDigits(this.digits);
    this.texture.needsUpdate = true;
  }

  place(yardsToEndZone: number, toGo: number) {
    const { uniforms } = this.grass;
    uniforms.goal!.value = yardsToEndZone;
    // With goal to go, the goal line is the line to reach.
    uniforms.toGo!.value = toGo < yardsToEndZone ? toGo : 1000;
    this.ends[0]!.position.z = -yardsToEndZone;
    this.ends[1]!.position.z = 100 - yardsToEndZone;
    this.numbers.geometry.dispose();
    this.numbers.geometry = decalGeometry(numberDecals(yardsToEndZone));
  }

  /** Lights what the camera looks at, and takes away goalposts that would stand in the way. */
  watch(pose: Pose) {
    const { uniforms } = this.grass;
    (uniforms.focus!.value as Vector2).set(-pose.z, pose.x);
    uniforms.reach!.value = pose.distance * 0.62;
    const { forward } = axes(pose.azimuth, pose.pitch);
    this.ends.forEach((end, i) => {
      const back = end.position.z + (i ? 10 : -10);
      const nearer = pose.x * forward[0] + (pose.z - back) * forward[2];
      end.children[0]!.visible = nearer < pose.distance * 0.25;
    });
  }

  dispose() {
    this.texture.dispose();
    this.numbers.material.dispose();
    this.grass.dispose();
    this.group.traverse((thing) => { if (thing instanceof Mesh) thing.geometry.dispose(); });
    for (const { material } of this.standing) material.dispose();
  }
}
