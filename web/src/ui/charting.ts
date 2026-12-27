/** Round tick values that fall inside [min, max]. */
export function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const rough = span / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((m) => m * power >= rough) ?? 10) * power;
  const ticks: number[] = [];
  for (let i = Math.ceil(min / step); i * step <= max + step * 1e-6; i++) ticks.push(Number((i * step).toFixed(6)));
  return ticks;
}

/** The range of the values, widened on both sides so marks don't sit on the frame. */
export function paddedExtent(values: number[], pad: number): [number, number] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const room = (max - min || Math.abs(max) || 1) * pad;
  return [min - room, max + room];
}

export const scale = ([d0, d1]: [number, number], r0: number, r1: number) => (value: number) =>
  r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);

export const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

export interface Box { x: number; y: number; w: number; h: number }
export interface LabelTarget {
  id: string; text: string; cx: number; cy: number; r: number;
  /** The label's width, for text that is wider than usual, such as capitals. */
  w?: number;
}
interface Spot extends Box { anchor: "start" | "middle" | "end" }
export interface PlacedLabel extends Spot { id: string; text: string }

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A generous average glyph width at 12px to 13px. */
const CHAR = 6.9;
export const textWidth = (text: string) => text.length * CHAR;
export const LABEL_HEIGHT = 16;

/**
 * Finds a free spot beside each dot, in priority order. A label with no free spot is left out,
 * except the `required` one, which takes the least crowded spot.
 */
export function placeLabels(targets: LabelTarget[], dots: LabelTarget[], taken: Box[], bounds: Box, required?: string): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  for (const t of targets) {
    const w = t.w ?? textWidth(t.text);
    const h = LABEL_HEIGHT;
    const gap = t.r + 5;
    const options: Spot[] = [
      { x: t.cx + gap, y: t.cy - h / 2, w, h, anchor: "start" },
      { x: t.cx - gap - w, y: t.cy - h / 2, w, h, anchor: "end" },
      { x: t.cx - w / 2, y: t.cy - gap - h, w, h, anchor: "middle" },
      { x: t.cx - w / 2, y: t.cy + gap, w, h, anchor: "middle" },
    ];
    const spots = options.filter(
      (s) => s.x >= bounds.x && s.x + w <= bounds.x + bounds.w && s.y >= bounds.y && s.y + h <= bounds.y + bounds.h,
    );
    const cost = (s: Box) =>
      100 * [...taken, ...placed].filter((b) => overlaps(s, b)).length +
      dots.filter((d) => d.id !== t.id && overlaps(s, { x: d.cx - d.r, y: d.cy - d.r, w: d.r * 2, h: d.r * 2 })).length;
    let best: Spot | undefined;
    for (const s of spots) if (!best || cost(s) < cost(best)) best = s;
    if (best && (t.id === required || cost(best) === 0)) placed.push({ ...best, id: t.id, text: t.text });
  }
  return placed;
}
