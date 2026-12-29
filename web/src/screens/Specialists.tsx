import { usePositionTrend, type Specialist, type SpecialistWeek, type StatPosition } from "../api";
import { AskBlitz } from "../blitz/AskBlitz";
import { useList } from "../lists";
import { measureOf } from "../measures";
import { LENSES } from "../perspective";
import { useSeason } from "../state";
import { aboutPlayer, Explorer, type ExplorerConfig } from "../ui/Explorer";
import { HistoryLink } from "../ui/links";
import { Figures, Seasons, Weekly } from "../ui/PlayerDetail";
import type { Measure } from "../ui/Scatter";
import { ScreenLink } from "../ui/ScreenLink";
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
    lens: LENSES.edge, tone: "defense", x: m("sacks"), y: m("pressures"), volume: m("snaps"),
    xTitle: "Sacks", yTitle: "Hurries, hits and sacks of the quarterback",
    columns: list("sacks", "pressures", "qb_hits", "tackles_for_loss", "tackles", "missed_tackle_pct", "forced_fumbles", "snaps"),
    notes: [PRESSURES, ENOUGH_SNAPS],
  },
  main: list("sacks", "pressures", "qb_hits", "tackles_for_loss", "tackles", "missed_tackle_pct"),
  weekly: { title: "Pressures by week", average: m("pressures_per_game"), toPoint: point("pressures", bySnaps) },
});

export const SETUPS: Record<StatPosition, Setup> = {
  rb: {
    config: {
      ...shared, title: "Running backs", noun: "running backs",
      lede: "Yards add up with every carry. The real question is what a back gains that the blocking didn't give.",
      lens: LENSES.rb, x: m("rush_yards"), y: m("over_expected_per_carry"), volume: m("carries"),
      xTitle: "Rushing yards", yTitle: "Yards per run, against what the blocking gave",
      columns: list("rush_yards", "over_expected_per_carry", "yards_per_carry", "stacked_box_pct", "time_to_line", "rush_tds", "carries", "receiving_yards"),
      notes: ["Yards over expected compares each run with what the blockers and defenders around it usually allow.", "Next Gen Stats only lists backs with enough carries."],
    },
    main: list("rush_yards", "yards_per_carry", "over_expected_per_carry", "stacked_box_pct", "time_to_line", "rush_tds"),
    weekly: { title: "Rushing yards by week", average: m("rush_yards_per_game"), toPoint: point("rush_yards", (w) => w.carries === 1 ? "1 carry" : `${w.carries} carries`) },
  },
  edge: rush("Edge rushers", "edge rushers", "A sack is one play. A hurried throw changes the play too, and the box score leaves it out."),
  dt: rush("Defensive tackles", "defensive tackles", "A sack is one play. A hurried throw changes the play too, and the box score leaves it out."),
  lb: {
    config: {
      ...shared, title: "Linebackers", noun: "linebackers",
      lede: "Tackles count the ones that worked. Nobody counts the ones that got away.",
      lens: LENSES.lb, tone: "defense", x: m("tackles"), y: { ...m("missed_tackle_pct"), less: true }, volume: m("snaps"),
      xTitle: "Tackles", yTitle: "Missed tackles (% of tries), fewest at the top",
      columns: list("tackles", "missed_tackle_pct", "tackles_for_loss", "sacks", "pressures", "passes_defended", "def_interceptions", "snaps"),
      notes: ["Linebackers who mostly rush the quarterback are under Edge.", ENOUGH_SNAPS],
    },
    main: list("tackles", "tackles_for_loss", "missed_tackle_pct", "sacks", "pressures", "passes_defended"),
    weekly: { title: "Tackles by week", average: m("tackles_per_game"), toPoint: point("tackles", bySnaps) },
  },
  cb: {
    config: {
      ...shared, title: "Cornerbacks", noun: "cornerbacks",
      lede: "The best ones are rarely thrown at, so interceptions say little. Yards given up say more.",
      lens: LENSES.cb, tone: "defense", x: m("def_interceptions"), y: { ...m("yards_per_target_allowed"), less: true }, volume: m("targets_allowed"),
      xTitle: "Interceptions", yTitle: "Yards given up per throw, fewest at the top",
      columns: list("def_interceptions", "yards_per_target_allowed", "passes_defended", "rating_allowed", "completion_allowed_pct", "targets_allowed", "tackles", "snaps"),
      notes: ["Safeties who mostly cover the slot are here too.", COVERAGE, `${ENOUGH_SNAPS} They also need one pass thrown at them for each week.`],
    },
    main: list("passes_defended", "def_interceptions", "rating_allowed", "completion_allowed_pct", "yards_per_target_allowed", "targets_allowed"),
    weekly: { title: "Yards allowed by week", average: m("yards_allowed_per_game"), toPoint: point("yards_allowed", (w) => many(w.targets_allowed, "target")) },
  },
  s: {
    config: {
      ...shared, title: "Safeties", noun: "safeties",
      lede: "An interception makes the highlights. What they give up on every other throw doesn't.",
      lens: LENSES.s, tone: "defense", x: m("def_interceptions"), y: { ...m("yards_per_target_allowed"), less: true }, volume: m("targets_allowed"),
      xTitle: "Interceptions", yTitle: "Yards given up per throw, fewest at the top",
      columns: list("def_interceptions", "yards_per_target_allowed", "tackles", "passes_defended", "rating_allowed", "missed_tackle_pct", "targets_allowed", "snaps"),
      notes: [COVERAGE, `${ENOUGH_SNAPS} They also need one pass thrown at them for each week.`],
    },
    main: list("tackles", "passes_defended", "def_interceptions", "rating_allowed", "missed_tackle_pct", "targets_allowed"),
    weekly: { title: "Tackles by week", average: m("tackles_per_game"), toPoint: point("tackles", bySnaps) },
  },
  k: {
    config: {
      ...shared, title: "Kickers", noun: "kickers",
      lede: "A short kick and a long one count the same in the accuracy. They aren't the same kick.",
      lens: LENSES.k, tone: "neutral", x: m("fg_pct"), y: m("fg_distance"), volume: m("fg_attempts"),
      xTitle: "Field goals made (% of tries)", yTitle: "Average distance of a try (yards)",
      columns: list("fg_pct", "fg_distance", "fg_made", "fg_attempts", "fg_made_50", "fg_long", "extra_point_pct"),
      notes: ["Lists kickers with at least one field goal try for every two weeks of the season so far."],
    },
    main: list("fg_pct", "fg_made", "fg_distance", "fg_made_50", "fg_long", "extra_point_pct"),
    weekly: { title: "Field goals made by week", average: m("fg_made_per_game"), toPoint: point("fg_made", (w) => (w.fg_attempts === 1 ? "1 try" : `${w.fg_attempts} tries`)) },
  },
  p: {
    config: {
      ...shared, title: "Punters", noun: "punters",
      lede: "A long punt that comes back isn't a long punt.",
      lens: LENSES.p, tone: "neutral", x: m("punt_average"), y: m("punt_net_average"), volume: m("punts"),
      xTitle: "Punt average (yards)", yTitle: "Average after the return (yards)",
      columns: list("punt_average", "punt_net_average", "inside_20_pct", "touchback_pct", "punt_long", "punts"),
      notes: ["Net average takes off return yards, and 20 yards for a touchback.", "Lists punters with at least one punt for each week of the season so far."],
    },
    main: list("punt_net_average", "punt_average", "inside_20_pct", "touchback_pct", "punt_long", "punts"),
    weekly: { title: "Net average by week", average: m("punt_net_average"), toPoint: point("punt_net_average", (w) => many(w.punts, "punt")) },
  },
};

/** The page of a position that has nothing more than figures: no field drawing or report. */
export function Specialists({ position }: { position: StatPosition }) {
  const query = useList<Row>(position, useSeason());
  return <Explorer config={SETUPS[position].config} query={query}>{(player) => <Detail position={position} player={player} />}</Explorer>;
}

function Detail({ position, player }: { position: StatPosition; player: Row }) {
  const { main, weekly } = SETUPS[position];
  const trend = usePositionTrend(position, player.player_id, player.season);
  return (
    <>
      <nav className="row" aria-label="More on this player">
        <AskBlitz question={aboutPlayer(player)}>Ask Blitz about this</AskBlitz>
        <ScreenLink className="button" path="/compare" extra={{ a: player.player_id, pos: position }}>Compare</ScreenLink>
        {position === "rb" && <HistoryLink player={player.player_id} className="button">Every season since 1999</HistoryLink>}
      </nav>
      <Figures row={player} measures={main} />
      <Seasons query={trend} measures={main} />
      <Weekly title={weekly.title} query={trend} measure={weekly.average} row={player} toPoint={weekly.toPoint} />
    </>
  );
}
