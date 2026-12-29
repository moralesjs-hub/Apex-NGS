import { signed } from "../measures";
import { count, perPlay, whole } from "../words";
import type { CatcherSeason, PasserSeason, Person, PlayerSeason, RunnerSeason, TeamSeason } from "./types";

/** Something to judge a season by. The chart has a column of it for each one. */
export interface Stat<T> {
  /** Its name in the address. */
  key: string;
  label: string;
  /** What the columns show, in one line. */
  note: string;
  value: (row: T) => number | null;
  /** Short, with its unit: "13 wins". */
  text: (value: number) => string;
  /** A total grows with every game, so a season still being played is on pace for more of it. */
  total?: boolean;
  /** Which end is the good one. Left out where neither is. */
  better?: "more" | "less";
  /** Whose work it is, which decides the color. */
  side?: "offense" | "defense";
}

type Tally = Pick<TeamSeason, "wins" | "losses" | "ties">;
export const played = (t: Tally) => t.wins + t.losses + t.ties;
/** How the league ranks records: a tie counts half. */
export const winShare = (t: Tally) => (t.wins + t.ties / 2) / played(t);

export interface TeamStat extends Stat<TeamSeason> {
  better: "more" | "less";
  /** What ranks a season. */
  order: (row: TeamSeason) => number;
  /** What a headline calls the season at each end. */
  best: string;
  worst: string;
  /** Known only for whole seasons and the one being played, not after each game. */
  perPlay?: boolean;
}

const scored = (t: TeamSeason) => t.points / played(t);
const allowed = (t: TeamSeason) => t.allowed / played(t);

export const TEAM_STATS: TeamStat[] = [
  {
    key: "wins", label: "Wins", note: "Wins in the regular season.", best: "best record", worst: "worst record",
    value: (t) => t.wins, order: winShare, text: (v) => count(v, "win"), total: true, better: "more",
  },
  {
    key: "points", label: "Points scored", note: "Points scored in a game, on average.", best: "most", worst: "fewest",
    value: scored, order: scored, text: (v) => `${v.toFixed(1)} a game`, better: "more", side: "offense",
  },
  {
    key: "allowed", label: "Points allowed", note: "Points given up in a game, on average. Fewer is better.", best: "fewest", worst: "most",
    value: allowed, order: allowed, text: (v) => `${v.toFixed(1)} a game`, better: "less", side: "defense",
  },
  {
    key: "offense", label: "Offense", note: "Points the offense adds on each play. Below zero, it costs its team points.", best: "best offense", worst: "worst offense",
    value: (t) => t.offense, order: (t) => t.offense, text: (v) => `${perPlay(v)} a play`, better: "more", side: "offense", perPlay: true,
  },
  {
    key: "defense", label: "Defense", note: "Points the defense takes away on each play. Higher is better.", best: "best defense", worst: "worst defense",
    value: (t) => t.defense, order: (t) => t.defense, text: (v) => `${perPlay(v)} a play`, better: "more", side: "defense", perPlay: true,
  },
];

export interface PlayerStat<T extends PlayerSeason> extends Stat<T> {
  /** For a headline, if `text` is too short for one. */
  say?: (value: number) => string;
  /** From Next Gen Stats, which has it since this season. */
  since?: number;
  /** Decimals. Two seasons that look the same count as the same. */
  digits: number;
  /** How often it could have happened to him. Few interceptions only mean something with enough passes. */
  tries?: (row: T) => number;
  /** What a headline calls the season with the highest value, and with the lowest. */
  most?: string;
  least?: string;
}

type Totals = PlayerSeason & { yards: number; tds: number };
const yards = (note: string): PlayerStat<Totals> => ({
  key: "yards", label: "Yards", note, value: (r) => r.yards, text: (v) => count(v, "yard"), digits: 0, total: true, better: "more", side: "offense",
});
const touchdowns = (note: string): PlayerStat<Totals> => ({
  key: "touchdowns", label: "Touchdowns", note, value: (r) => r.tds, text: (v) => count(v, "touchdown"), digits: 0, total: true, better: "more", side: "offense",
});
const catches: PlayerStat<PlayerSeason & { receptions: number }> = {
  key: "catches", label: "Catches", note: "Passes he caught in the regular season.",
  value: (r) => r.receptions, text: (v) => (v === 1 ? "1 catch" : `${whole(v)} catches`), digits: 0, total: true, better: "more", side: "offense",
};
/** "4.1 completions above expected", or below. */
const beyond = (value: number, digits: number, what: string, per: string) =>
  `${Math.abs(value).toFixed(digits)} ${what} ${value < 0 ? "below" : "above"} expected ${per}`;

export const PASSER_STATS: PlayerStat<PasserSeason>[] = [
  yards("Passing yards in the regular season."),
  touchdowns("Touchdown passes in the regular season."),
  {
    key: "interceptions", label: "Interceptions", note: "His passes that the other team caught. Fewer is better.",
    value: (r) => r.interceptions, text: (v) => count(v, "interception"), digits: 0, total: true, better: "less", side: "offense",
    tries: (r) => r.attempts,
  },
  {
    key: "accuracy", label: "Completions above expected", note: "Completions in every 100 passes, above or below what is usual for throws that difficult.",
    value: (r) => r.cpoe, text: (v) => `${signed(v, 1)} per 100 passes`, say: (v) => beyond(v, 1, "completions", "per 100 passes"),
    digits: 1, better: "more", side: "offense", since: 2016, most: "best season", least: "worst season",
  },
  {
    key: "time", label: "Time to throw", note: "Seconds from the snap to the throw, on average. Quicker isn't always better.",
    value: (r) => r.time_to_throw, text: (v) => `${v.toFixed(2)} seconds`, say: (v) => `${v.toFixed(2)} seconds to throw`,
    digits: 2, side: "offense", since: 2016, most: "slowest season", least: "quickest season",
  },
];

export const RUNNER_STATS: PlayerStat<RunnerSeason>[] = [
  yards("Rushing yards in the regular season."),
  touchdowns("Rushing touchdowns in the regular season."),
  catches,
  {
    key: "extra", label: "Yards above expected per run", note: "Yards he gains on each run, above or below what the blocking usually gives.",
    value: (r) => r.over_expected_per_carry, text: (v) => `${signed(v, 1)} yards a run`, say: (v) => beyond(v, 1, "yards", "per run"),
    digits: 1, better: "more", side: "offense", since: 2018, most: "best season", least: "worst season",
  },
];

export const CATCHER_STATS: PlayerStat<CatcherSeason>[] = [
  yards("Receiving yards in the regular season."),
  touchdowns("Touchdown catches in the regular season."),
  catches,
  {
    key: "room", label: "Room when the ball arrives", note: "Yards between him and the nearest defender when the ball arrives, on average.",
    value: (r) => r.separation, text: (v) => `${v.toFixed(1)} yards`, say: (v) => `${v.toFixed(1)} yards of room`,
    digits: 1, better: "more", side: "offense", since: 2016, most: "most open season", least: "least open season",
  },
];

/** One of them, and all of them. */
export const NOUNS: Record<Person["position"], [string, string]> = {
  QB: ["quarterback", "quarterbacks"], RB: ["running back", "running backs"], WR: ["wide receiver", "wide receivers"], TE: ["tight end", "tight ends"],
};
