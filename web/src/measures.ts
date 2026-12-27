/**
 * What a higher number says. "quality": he did better. "style": how he plays, or how he is defended.
 * "mix": worked out from both kinds, so counting it would count the quality twice and reward the style.
 * "volume": how often he was used.
 */
export type Kind = "quality" | "style" | "mix" | "volume";

export interface MeasureInfo {
  label: string;
  /** For tight places, such as table headings. Without one, the label is used. */
  short?: string;
  kind: Kind;
  /** One plain line that explains it, without a full stop. */
  note: string;
  unit: string;
  digits: number;
  signed?: boolean;
}

/** Every measure on the stats screens, by its key in the API. The only place that explains them. */
export const MEASURES: Record<string, MeasureInfo> = {
  separation: { label: "Separation", kind: "quality", note: "Yards from the nearest defender when the ball arrives", unit: "yd", digits: 2 },
  cushion: { label: "Cushion", kind: "style", note: "Yards the defender gives up at the snap", unit: "yd", digits: 2 },
  route_separation_index: { label: "Route separation index", short: "RSI", kind: "mix", note: "Separation won for the cushion given, more for deep targets", unit: "", digits: 2 },
  catch_pct: { label: "Catch rate", kind: "quality", note: "Share of targets caught", unit: "%", digits: 1 },
  air_yards: { label: "Air yards", kind: "style", note: "Average distance downfield of a target", unit: "yd", digits: 1 },
  targets: { label: "Targets", kind: "volume", note: "Passes thrown to him", unit: "", digits: 0 },
  receptions: { label: "Catches", kind: "volume", note: "Passes he caught", unit: "", digits: 0 },
  time_to_throw: { label: "Time to throw", kind: "style", note: "Average seconds from snap to throw", unit: "s", digits: 2 },
  aggressiveness: { label: "Tight-window throws", short: "Tight-window", kind: "style", note: "Share of throws with a defender within a yard of the target", unit: "%", digits: 1 },
  cpoe: { label: "Completion over expected", short: "CPOE", kind: "quality", note: "Completion rate above or below what such throws usually get", unit: "pts", digits: 1, signed: true },
  passer_rating: { label: "Passer rating", kind: "quality", note: "Standard rating, from 0 to 158.3", unit: "", digits: 1 },
  pressure_risk_index: { label: "Pressure risk", kind: "style", note: "Time to throw combined with tight-window throws", unit: "", digits: 2 },
  attempts: { label: "Attempts", kind: "volume", note: "Passes he threw", unit: "", digits: 0 },
};

/** The words of a measure, for a table column or a figure. */
export function wordsFor(key: string) {
  const { label, short, note } = MEASURES[key]!;
  return { key, label: short ?? label, name: label, note };
}

/** "+0.41" or "−0.41", with a real minus sign. */
export function signed(value: number, digits: number): string {
  const text = Math.abs(value).toFixed(digits);
  return Number(text) === 0 ? text : `${value > 0 ? "+" : "\u2212"}${text}`;
}
