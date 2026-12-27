import { clamp } from "./place";

/** A label on the picture, in pixels. `x` and `y` are the point it belongs to, and it goes above or below that. */
export interface Label { x: number; y: number; width: number; height: number; below?: boolean }
export interface Placed { left: number; top: number }

const GAP = 4;
/** Labels start to make room this many pixels before they would touch, so none of them jumps. */
const EARLY = 16;

/** Puts labels where they belong, and moves later ones out of the way of earlier ones. */
export function placeLabels(labels: Label[], frame: { width: number; height: number }): Placed[] {
  const placed: (Placed & Label)[] = [];
  return labels.map((label) => {
    const { width, height, below } = label;
    const left = clamp(label.x - width / 2, GAP, Math.max(GAP, frame.width - width - GAP));
    let top = below ? label.y : label.y - height;
    const way = below ? 1 : -1;
    for (const other of [...placed].sort((a, b) => way * (a.top - b.top))) {
      const apart = Math.abs(left + width / 2 - other.left - other.width / 2) - (width + other.width) / 2;
      const clear = below ? other.top + other.height + GAP : other.top - height - GAP;
      const past = way * (top - clear);
      if (apart >= EARLY || past >= 0 || (below ? top + height : -top) <= (below ? other.top : -other.top - other.height)) continue;
      top -= past * way * clamp(1 - (apart - GAP) / (EARLY - GAP), 0, 1);
    }
    top = clamp(top, GAP, Math.max(GAP, frame.height - height - GAP));
    // Against the edge of the picture there may be no room on its own side.
    const hits = (at: number) => placed.find((other) => Math.abs(left + width / 2 - other.left - other.width / 2) < (width + other.width) / 2 && at < other.top + other.height && at + height > other.top);
    for (let tries = 0, hit = hits(top); hit && tries < labels.length; tries++, hit = hits(top)) top = below ? hit.top - height - GAP : hit.top + hit.height + GAP;
    placed.push({ ...label, left, top });
    return { left, top };
  });
}
