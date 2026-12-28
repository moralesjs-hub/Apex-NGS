import type { Measure } from "./ui/Scatter";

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
  yards: { label: "Receiving yards", short: "Yards", kind: "volume", note: "Yards gained on catches", unit: "", digits: 0 },
  tds: { label: "Touchdowns", short: "TDs", kind: "volume", note: "Touchdown catches", unit: "", digits: 0 },
  space: { label: "Room for the depth", short: "Room", kind: "quality", note: "Yards from the nearest defender, above or below what receivers get on throws of the same depth", unit: "yd", digits: 2, signed: true },
  completion_pct: { label: "Completion rate", short: "Completed", kind: "volume", note: "Share of his passes that were caught", unit: "%", digits: 1 },
  time_to_throw: { label: "Time to throw", kind: "style", note: "Average seconds from snap to throw", unit: "s", digits: 2 },
  aggressiveness: { label: "Tight-window throws", short: "Tight-window", kind: "style", note: "Share of throws with a defender within a yard of the target", unit: "%", digits: 1 },
  cpoe: { label: "Completions over expected", short: "Over expected", kind: "quality", note: "Completions per 100 throws, above or below what throws that hard usually get", unit: "pts", digits: 1, signed: true },
  passer_rating: { label: "Passer rating", kind: "quality", note: "Standard rating, from 0 to 158.3", unit: "", digits: 1 },
  pressure_risk_index: { label: "Pressure risk", kind: "style", note: "Time to throw combined with tight-window throws", unit: "", digits: 2 },
  attempts: { label: "Attempts", kind: "volume", note: "Passes he threw", unit: "", digits: 0 },

  carries: { label: "Carries", kind: "volume", note: "Times he ran with the ball", unit: "", digits: 0 },
  rush_yards: { label: "Rushing yards", short: "Yards", kind: "volume", note: "Yards gained on the ground", unit: "", digits: 0 },
  rush_yards_per_game: { label: "Rushing yards a game", short: "Yards a game", kind: "quality", note: "Rushing yards for each game he played", unit: "yd", digits: 1 },
  rush_tds: { label: "Rushing touchdowns", short: "TDs", kind: "volume", note: "Touchdowns scored on the ground", unit: "", digits: 0 },
  yards_per_carry: { label: "Yards per carry", kind: "quality", note: "Average gain of a run", unit: "yd", digits: 2 },
  over_expected_per_carry: { label: "Yards over expected per carry", short: "Over expected", kind: "quality", note: "Yards a run gained above or below what the blocking and defenders usually allow", unit: "yd", digits: 2, signed: true },
  stacked_box_pct: { label: "Stacked boxes", kind: "style", note: "Share of his runs against eight or more defenders near the line", unit: "%", digits: 1 },
  time_to_line: { label: "Time behind the line", short: "Time to line", kind: "style", note: "Average seconds until he crosses the line of scrimmage", unit: "s", digits: 2 },
  receiving_yards: { label: "Receiving yards", short: "Rec. yards", kind: "volume", note: "Yards gained on catches", unit: "", digits: 0 },

  snaps: { label: "Snaps", kind: "volume", note: "Plays he was on the field for on defense", unit: "", digits: 0 },
  tackles: { label: "Tackles", kind: "volume", note: "Solo and assisted tackles", unit: "", digits: 0 },
  tackles_per_game: { label: "Tackles a game", kind: "style", note: "Solo and assisted tackles for each game he played", unit: "", digits: 2 },
  tackles_for_loss: { label: "Tackles for loss", short: "For loss", kind: "volume", note: "Tackles behind the line of scrimmage", unit: "", digits: 0 },
  missed_tackle_pct: { label: "Missed tackles", kind: "style", note: "Share of his tackle tries that failed, so lower is better", unit: "%", digits: 1 },
  sacks: { label: "Sacks", kind: "volume", note: "Tackles of the quarterback before he throws, where a shared one counts half", unit: "", digits: 1 },
  qb_hits: { label: "Quarterback hits", short: "QB hits", kind: "volume", note: "Times he knocked the quarterback down, sacks included", unit: "", digits: 0 },
  pressures: { label: "Pressures", kind: "volume", note: "Hurries, hits and sacks of the quarterback", unit: "", digits: 0 },
  pressures_per_game: { label: "Pressures a game", kind: "quality", note: "Hurries, hits and sacks for each game he played", unit: "", digits: 2 },
  passes_defended: { label: "Passes defended", short: "Defended", kind: "volume", note: "Passes he broke up or intercepted", unit: "", digits: 0 },
  def_interceptions: { label: "Interceptions", kind: "volume", note: "Passes he caught from the other team", unit: "", digits: 0 },
  forced_fumbles: { label: "Forced fumbles", kind: "volume", note: "Times he knocked the ball loose", unit: "", digits: 0 },
  targets_allowed: { label: "Targets against him", short: "Targets", kind: "volume", note: "Passes thrown at the player he covered", unit: "", digits: 0 },
  completion_allowed_pct: { label: "Completions allowed", short: "Caught", kind: "style", note: "Share of the passes at him that were caught, so lower is better", unit: "%", digits: 1 },
  yards_allowed_per_game: { label: "Yards allowed a game", kind: "style", note: "Receiving yards given up for each game he played, so lower is better", unit: "yd", digits: 1 },
  yards_per_target_allowed: { label: "Yards allowed per target", short: "Yards per target", kind: "style", note: "Average gain of the passes at him, so lower is better", unit: "yd", digits: 1 },
  rating_allowed: { label: "Passer rating allowed", short: "Rating allowed", kind: "style", note: "Passer rating of the throws at him, so lower is better", unit: "", digits: 1 },

  fg_attempts: { label: "Field goal tries", short: "Tries", kind: "volume", note: "Field goals he tried", unit: "", digits: 0 },
  fg_made: { label: "Field goals made", short: "Made", kind: "volume", note: "Field goals he made", unit: "", digits: 0 },
  fg_made_per_game: { label: "Field goals made a game", kind: "volume", note: "Field goals made for each game he played", unit: "", digits: 1 },
  fg_pct: { label: "Field goal accuracy", short: "Accuracy", kind: "quality", note: "Share of his field goal tries that were good", unit: "%", digits: 1 },
  fg_distance: { label: "Average distance", short: "Distance", kind: "style", note: "Average distance of his field goal tries", unit: "yd", digits: 1 },
  fg_long: { label: "Longest field goal", short: "Longest", kind: "quality", note: "Longest field goal he made", unit: "yd", digits: 0 },
  fg_made_50: { label: "Made from 50 yards or more", short: "From 50+", kind: "volume", note: "Field goals made from 50 yards or more", unit: "", digits: 0 },
  extra_point_pct: { label: "Extra points", kind: "quality", note: "Share of his extra points that were good", unit: "%", digits: 1 },

  punts: { label: "Punts", kind: "volume", note: "Times he punted", unit: "", digits: 0 },
  punt_average: { label: "Punt average", short: "Average", kind: "style", note: "Average distance of a punt", unit: "yd", digits: 1 },
  punt_net_average: { label: "Net punt average", short: "Net average", kind: "quality", note: "Average distance after returns and touchbacks are taken off", unit: "yd", digits: 1 },
  punt_long: { label: "Longest punt", short: "Longest", kind: "quality", note: "Longest punt of the season", unit: "yd", digits: 0 },
  inside_20_pct: { label: "Punts inside the 20", short: "Inside 20", kind: "quality", note: "Share of punts that left the other team within 20 yards of its own goal line", unit: "%", digits: 1 },
  touchback_pct: { label: "Touchbacks", kind: "style", note: "Share of punts that went into the end zone, so lower is better", unit: "%", digits: 1 },
};

/** The words of a measure, for a table column or a figure. */
export function wordsFor(key: string) {
  const { label, short, note } = MEASURES[key]!;
  return { key, label: short ?? label, name: label, note };
}

/** A measure for a table column, chart axis or figure, for rows that hold it under its own key. */
export function measureOf<K extends string>(key: K): Measure<Record<K, number>> {
  const { digits, unit, signed: withSign } = MEASURES[key]!;
  const percent = unit === "%";
  return {
    ...wordsFor(key),
    value: (row) => row[key],
    // Half sacks are the only halves, so whole ones stay whole.
    format: (value) => (withSign ? signed(value, digits) : key === "sacks" ? String(value) : value.toFixed(digits)) + (percent ? "%" : ""),
    unit: percent ? undefined : { yd: "yards", s: "s" }[unit],
  };
}

/** "+0.41" or "−0.41", with a real minus sign. */
export function signed(value: number, digits: number): string {
  const text = Math.abs(value).toFixed(digits);
  return Number(text) === 0 ? text : `${value > 0 ? "+" : "\u2212"}${text}`;
}
