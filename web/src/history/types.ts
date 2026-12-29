/*
  The tables behind History. Finished seasons are in ./data, made by scripts/build_history.py. The seasons after those come from
  /api/analytics/history/{table} in the same columns, which src/ingestion/history.py makes for both.
  Teams have today's code in every season: LA for the Rams in St. Louis, LAC for San Diego, LV for Oakland.
  Nobody recorded the plays of three games: Ravens at Rams in 1999, Chargers at Chiefs and Bills at Dolphins in 2000. Records and
  points count them. The figures per play and those of the players don't, so Kurt Warner's 1999 is a game short.
*/

/** A regular season game, or the round of the playoffs: wild card, divisional, conference championship, Super Bowl. */
export type Round = "REG" | "WC" | "DIV" | "CON" | "SB";

/** One team's regular season, and how its year ended. */
export interface TeamSeason {
  season: number;
  team: string;
  wins: number;
  losses: number;
  ties: number;
  /** Points scored and given up in the whole regular season. */
  points: number;
  allowed: number;
  /** Points added and taken away per play, the same figures as on Teams. Higher is better on both. */
  offense: number;
  defense: number;
  /** Whoever coached the most games. Null for a season that isn't in ./data yet. */
  coach: string | null;
  /** Whoever threw the most passes for the team. */
  qb: string | null;
  /** "champion", or the round that it lost in. Empty without playoffs, which shows when the divisional round is set. Null until then. */
  finish: "champion" | Exclude<Round, "REG"> | "" | null;
}

/** A finished game. */
export interface Game {
  season: number;
  week: number;
  type: Round;
  /** Such as "2025-09-07". */
  date: string;
  away: string;
  away_score: number;
  home: string;
  home_score: number;
  /** Nobody was at home, as in a Super Bowl. */
  neutral: boolean;
}

export interface PlayerSeason {
  player_id: string;
  season: number;
  /** The last one he played for that season. */
  team: string;
  /** Those in which he threw, ran or was thrown to. He may have played in more. */
  games: number;
}

/** Regular season totals of a quarterback. What Next Gen Stats adds is null before 2016 and for passers it doesn't list. */
export interface PasserSeason extends PlayerSeason {
  attempts: number;
  /** Null in a season that isn't in ./data yet, for a passer whom Next Gen Stats doesn't list. */
  completions: number | null;
  yards: number;
  tds: number;
  interceptions: number;
  rush_yards: number;
  rush_tds: number;
  time_to_throw: number | null;
  cpoe: number | null;
}

/** Of a running back. `yards` and `tds` are his rushing. Yards over expected begin in 2018, stacked boxes in 2016. */
export interface RunnerSeason extends PlayerSeason {
  carries: number;
  yards: number;
  tds: number;
  receptions: number;
  rec_yards: number;
  over_expected_per_carry: number | null;
  stacked_box_pct: number | null;
}

/** Of a wide receiver or tight end. Nobody counted targets from 2003 to 2008, so those are null. */
export interface CatcherSeason extends PlayerSeason {
  position: "WR" | "TE";
  receptions: number;
  targets: number | null;
  yards: number;
  tds: number;
  separation: number | null;
  cushion: number | null;
}

/** Everyone in the three player tables. His position says which one has him: QB in `qb`, RB in `rb`, WR and TE in `wr`. */
export interface Person { player_id: string; name: string; position: "QB" | "RB" | "WR" | "TE"; first: number; last: number; team: string }

export interface Tables { teams: TeamSeason; games: Game; qb: PasserSeason; rb: RunnerSeason; wr: CatcherSeason; players: Person }
export type TableName = keyof Tables;

/** How a table travels: each column named once. */
export interface Packed { through: number | null; columns: string[]; rows: unknown[][] }
