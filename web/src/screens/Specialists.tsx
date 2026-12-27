import { usePosition, usePositionTrend, type Specialist, type SpecialistWeek, type StatPosition } from "../api";
import { measureOf } from "../measures";
import { useSeason } from "../state";
import { Explorer, type ExplorerConfig } from "../ui/Explorer";
import { Figures, Seasons, Weekly } from "../ui/PlayerDetail";
import type { Measure } from "../ui/Scatter";
import type { TrendPoint } from "../ui/TrendChart";

type Row = Specialist;
type M = Measure<Row>;
const m = (key: string): M => measureOf(key);
const list = (...keys: string[]) => keys.map(m);

interface Setup {
  config: ExplorerConfig<Row>;
  /** The figures of the selected player. */
  main: M[];
  weekly: { title: string; /** The season average, as the dashed line. */ average: M; toPoint: (week: SpecialistWeek) => TrendPoint };
}

const shared = { urlKey: "player", empty: "These come with one of the next updates. Try again later, or pick another season above." } as const;
const many = (count: number | null | undefined, one: string) => `${count ?? 0} ${one}${count === 1 ? "" : "s"}`;
const point = (key: string, note: (w: SpecialistWeek) => string) => (w: SpecialistWeek) => ({ week: w.week, value: w[key] ?? null, note: note(w) });
const bySnaps = (w: SpecialistWeek) => many(w.snaps, "snap");

const ENOUGH_SNAPS = "Lists players with at least 12 defensive snaps for each week of the season so far.";
const PRESSURES = "Pressures are hurries, hits and sacks of the quarterback, as counted by Pro Football Reference. The latest week can be missing.";
const COVERAGE = "What a defender allows is counted by Pro Football Reference, which decides who covered whom. The latest week can be missing.";

const rush = (title: string, noun: string, lede: string): Setup => ({
  config: {
    ...shared, title, noun, lede,
    x: m("tackles_per_game"), y: m("pressures_per_game"), size: m("snaps"), color: m("sacks"),
    xTitle: "Tackles a game", yTitle: "Pressures a game",
    columns: list("sacks", "pressures", "qb_hits", "tackles_for_loss", "tackles", "missed_tackle_pct", "forced_fumbles", "snaps"),
    leaders: [{ label: "Most sacks", measure: m("sacks") }, { label: "Most pressures", measure: m("pressures") }],
    notes: [PRESSURES, ENOUGH_SNAPS],
  },
  main: list("sacks", "pressures", "qb_hits", "tackles_for_loss", "tackles", "missed_tackle_pct"),
  weekly: { title: "Pressures by week", average: m("pressures_per_game"), toPoint: point("pressures", bySnaps) },
});

const SETUPS: Record<StatPosition, Setup> = {
  rb: {
    config: {
      ...shared, title: "Running backs", noun: "running backs",
      lede: "How crowded the line is when they run, and what they gain beyond what was there.",
      x: m("stacked_box_pct"), y: m("over_expected_per_carry"), size: m("carries"), color: m("yards_per_carry"),
      xTitle: "Runs against eight or more defenders near the line (%)", yTitle: "Yards over expected per carry",
      columns: list("rush_yards", "yards_per_carry", "over_expected_per_carry", "stacked_box_pct", "time_to_line", "rush_tds", "carries", "receiving_yards"),
      leaders: [{ label: "Most rushing yards", measure: m("rush_yards") }, { label: "Most over expected", measure: m("over_expected_per_carry") }],
      notes: ["Yards over expected compares each run with what the blockers and defenders around it usually allow.", "Next Gen Stats only lists backs with enough carries."],
    },
    main: list("rush_yards", "yards_per_carry", "over_expected_per_carry", "stacked_box_pct", "time_to_line", "rush_tds"),
    weekly: { title: "Rushing yards by week", average: m("rush_yards_per_game"), toPoint: point("rush_yards", (w) => w.carries === 1 ? "1 carry" : `${w.carries} carries`) },
  },
  edge: rush("Edge rushers", "edge rushers", "How often the outside pass rushers get to the quarterback, and how much they tackle."),
  dt: rush("Defensive tackles", "defensive tackles", "How often the big men inside get to the quarterback, and how much they tackle."),
  lb: {
    config: {
      ...shared, title: "Linebackers", noun: "linebackers",
      lede: "How many tackles they make, and how often a try fails.",
      x: m("tackles_per_game"), y: m("missed_tackle_pct"), size: m("snaps"), color: m("tackles_for_loss"),
      xTitle: "Tackles a game", yTitle: "Missed tackles (% of tries)",
      columns: list("tackles", "tackles_for_loss", "missed_tackle_pct", "sacks", "pressures", "passes_defended", "def_interceptions", "snaps"),
      leaders: [{ label: "Most tackles", measure: m("tackles") }, { label: "Most for loss", measure: m("tackles_for_loss") }],
      notes: ["Linebackers who mostly rush the quarterback are under Edge.", ENOUGH_SNAPS],
    },
    main: list("tackles", "tackles_for_loss", "missed_tackle_pct", "sacks", "pressures", "passes_defended"),
    weekly: { title: "Tackles by week", average: m("tackles_per_game"), toPoint: point("tackles", bySnaps) },
  },
  cb: {
    config: {
      ...shared, title: "Cornerbacks", noun: "cornerbacks",
      lede: "How often passes at them are caught, and how far those go. Lower left is best.",
      x: m("completion_allowed_pct"), y: m("yards_per_target_allowed"), size: m("targets_allowed"), color: m("passes_defended"),
      xTitle: "Completions allowed (% of passes at him)", yTitle: "Yards allowed per target",
      columns: list("passes_defended", "def_interceptions", "rating_allowed", "completion_allowed_pct", "yards_per_target_allowed", "targets_allowed", "tackles", "snaps"),
      leaders: [{ label: "Most passes defended", measure: m("passes_defended") }, { label: "Lowest rating allowed", measure: m("rating_allowed"), lowest: true }],
      notes: ["Safeties who mostly cover the slot are here too.", COVERAGE, `${ENOUGH_SNAPS} They also need one pass thrown at them for each week.`],
    },
    main: list("passes_defended", "def_interceptions", "rating_allowed", "completion_allowed_pct", "yards_per_target_allowed", "targets_allowed"),
    weekly: { title: "Yards allowed by week", average: m("yards_allowed_per_game"), toPoint: point("yards_allowed", (w) => many(w.targets_allowed, "target")) },
  },
  s: {
    config: {
      ...shared, title: "Safeties", noun: "safeties",
      lede: "How much they tackle, and how passes at them turn out. Lower right is best.",
      x: m("tackles_per_game"), y: m("rating_allowed"), size: m("snaps"), color: m("passes_defended"),
      xTitle: "Tackles a game", yTitle: "Passer rating allowed",
      columns: list("tackles", "passes_defended", "def_interceptions", "rating_allowed", "yards_per_target_allowed", "missed_tackle_pct", "targets_allowed", "snaps"),
      leaders: [{ label: "Most tackles", measure: m("tackles") }, { label: "Lowest rating allowed", measure: m("rating_allowed"), lowest: true }],
      notes: [COVERAGE, `${ENOUGH_SNAPS} They also need one pass thrown at them for each week.`],
    },
    main: list("tackles", "passes_defended", "def_interceptions", "rating_allowed", "missed_tackle_pct", "targets_allowed"),
    weekly: { title: "Tackles by week", average: m("tackles_per_game"), toPoint: point("tackles", bySnaps) },
  },
  k: {
    config: {
      ...shared, title: "Kickers", noun: "kickers",
      lede: "How far they try from, and how often it is good.",
      x: m("fg_distance"), y: m("fg_pct"), size: m("fg_attempts"), color: m("fg_made_50"),
      xTitle: "Average distance of a try (yards)", yTitle: "Field goals made (% of tries)",
      columns: list("fg_pct", "fg_made", "fg_attempts", "fg_distance", "fg_made_50", "fg_long", "extra_point_pct"),
      leaders: [{ label: "Most accurate", measure: m("fg_pct") }, { label: "Most from 50+", measure: m("fg_made_50") }],
      notes: ["Lists kickers with at least one field goal try for every two weeks of the season so far."],
    },
    main: list("fg_pct", "fg_made", "fg_distance", "fg_made_50", "fg_long", "extra_point_pct"),
    weekly: { title: "Field goals made by week", average: m("fg_made_per_game"), toPoint: point("fg_made", (w) => (w.fg_attempts === 1 ? "1 try" : `${w.fg_attempts} tries`)) },
  },
  p: {
    config: {
      ...shared, title: "Punters", noun: "punters",
      lede: "How far they kick, and how much of it is left after the return.",
      x: m("punt_average"), y: m("punt_net_average"), size: m("punts"), color: m("inside_20_pct"),
      xTitle: "Punt average (yards)", yTitle: "Net average (yards)",
      columns: list("punt_net_average", "punt_average", "inside_20_pct", "touchback_pct", "punt_long", "punts"),
      leaders: [{ label: "Best net average", measure: m("punt_net_average") }, { label: "Most inside the 20", measure: m("inside_20_pct") }],
      notes: ["Net average takes off return yards, and 20 yards for a touchback.", "Lists punters with at least one punt for each week of the season so far."],
    },
    main: list("punt_net_average", "punt_average", "inside_20_pct", "touchback_pct", "punt_long", "punts"),
    weekly: { title: "Net average by week", average: m("punt_net_average"), toPoint: point("punt_net_average", (w) => many(w.punts, "punt")) },
  },
};

/** The page of a position that has nothing more than figures: no field drawing, report or comparison. */
export function Specialists({ position }: { position: StatPosition }) {
  const query = usePosition(position, useSeason());
  return <Explorer config={SETUPS[position].config} query={query}>{(player) => <Detail position={position} player={player} />}</Explorer>;
}

function Detail({ position, player }: { position: StatPosition; player: Row }) {
  const { main, weekly } = SETUPS[position];
  const trend = usePositionTrend(position, player.player_id, player.season);
  return (
    <>
      <Figures row={player} measures={main} />
      <Seasons query={trend} measures={main} />
      <Weekly title={weekly.title} query={trend} measure={weekly.average} row={player} toPoint={weekly.toPoint} />
    </>
  );
}
