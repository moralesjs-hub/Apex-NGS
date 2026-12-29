import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { useSeason } from "./state";

export interface Receiver {
  player_id: string;
  player_name: string;
  team: string;
  /** His team today, when it isn't `team`. */
  now_team?: string | null;
  season: number;
  targets: number;
  receptions: number;
  yards: number;
  tds: number;
  cushion: number;
  separation: number;
  catch_pct: number;
  air_yards: number;
  route_separation_index: number;
  cushion_delta: number;
  /** "WR" or "TE". Missing or null when it isn't known. */
  position?: string | null;
}

export interface Quarterback {
  player_id: string;
  player_name: string;
  team: string;
  now_team?: string | null;
  season: number;
  attempts: number;
  completion_pct: number;
  time_to_throw: number;
  aggressiveness: number;
  cpoe: number;
  passer_rating: number;
  pressure_risk_index: number;
}

/** The positions that have a list of their own in the API, by its name there. */
export type StatPosition = "rb" | "edge" | "dt" | "lb" | "cb" | "s" | "k" | "p";
/** Someone at one of those. `K` is the measures that his position has, by their keys in measures.ts. */
export type Specialist<K extends string = string> = Player & { season: number } & Record<K, number>;
/** One game. A figure that isn't out yet is null. */
export type SpecialistWeek<K extends string = string> = { week: number } & Record<K, number | null>;

export type Player = Pick<Receiver, "player_id" | "player_name" | "team" | "now_team">;

export interface Scheme {
  scheme: string;
  projected_separation: number;
  baseline_diff: number;
  /** The receiver's. It comes from the same limits as `leverage_rating`, which the site no longer shows, nor `win_rate`. */
  chances: "Low" | "Medium" | "High";
  win_rate: number;
  leverage_rating: "OFFENSIVE ADVANTAGE" | "NEUTRAL" | "DEFENSIVE LOCKDOWN";
  /** Which side the note is for. */
  coaching_note_for: "offense" | "defense";
  coaching_mandate: string;
}

export interface Matchup extends Player {
  season: number;
  baseline_separation: number;
  baseline_cushion: number;
  air_yards: number;
  route_separation_index: number;
  schemes: Scheme[];
}

/** Weeks below the Next Gen Stats volume cutoff are missing, so week numbers can skip. */
export interface ReceiverWeek { week: number; targets: number; separation: number | null; cushion: number | null }
export interface QuarterbackWeek { week: number; attempts: number; time_to_throw: number | null; passer_rating: number | null }

/** `seasons` has his totals for every season, newest first. An API from before that leaves it out. */
export interface Trend<W, T> { weeks: W[]; seasons?: T[] }

/** `can_rewrite` is false when a report is saved and this visitor may not replace it. */
export interface SavedDossier { player_id: string; season: number; dossier: string | null; can_rewrite: boolean }
export interface GeneratedDossier { player_id: string; player_name: string; position_type: string; dossier: string; can_rewrite: boolean }

export interface SystemStatus {
  seasons: number[];
  ai_configured: boolean;
  ai_model: string;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function unreachable(err: unknown) {
  const timedOut = err instanceof DOMException && err.name === "TimeoutError";
  return new ApiError(timedOut ? "The answer took too long. Try again in a moment." : "This site can't be reached. Check your connection.", 0);
}

/** For visitors, who can only wait. What didn't load is up to the page. */
const BROKEN = "This site had a problem. Try again in a minute.";

/** Throws ApiError on every failure, with a message for visitors; status 0 means the API could not be reached or timed out. */
async function send(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw unreachable(err);
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    const detail = body && typeof body === "object" && "detail" in body ? body.detail : null;
    throw new ApiError(typeof detail === "string" ? detail : res.status >= 500 ? BROKEN : "This site couldn't answer that request.", res.status);
  }
  return res;
}

/** Reads JSON. Fails the same way as `send`. */
export async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<T> {
  const res = await send(path, init, timeoutMs);
  try {
    return (await res.json()) as T;
  } catch {
    // Something between the visitor and the API answered, such as a proxy's error page, so it counts as a server failure.
    throw new ApiError(BROKEN, 502);
  }
}

export const postJson = <T>(path: string, body?: unknown, timeoutMs?: number) =>
  request<T>(
    path,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
    timeoutMs,
  );

/** Next Gen Stats only lists players above its own volume cutoff, so this loads the whole cohort. */
const WHOLE_COHORT = 0;

/** A player without a saved report gets one first: up to 65 seconds to write it and 16 to make it searchable. */
const PDF_TIMEOUT_MS = 120_000;

/** The name a Content-Disposition header gives a file, or null. `filename*` can hold any letter, so it wins. */
export function fileNameFrom(disposition: string | null): string | null {
  const encoded = /filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i.exec(disposition ?? "")?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Badly encoded, so use the plain name.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(disposition ?? "");
  return (plain?.[1] ?? plain?.[2])?.trim() || null;
}

/** Saves a player's report to the visitor's device. */
export async function downloadPdf(playerId: string, season: number) {
  const res = await send(`/api/scout/export-pdf/${encodeURIComponent(playerId)}?season=${season}`, {}, PDF_TIMEOUT_MS);
  const file = await res.blob().catch((err: unknown) => { throw unreachable(err); });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = fileNameFrom(res.headers.get("Content-Disposition")) ?? "scouting-report.pdf";
  link.click();
  // Safari on iOS asks the visitor first, and only then reads the file.
  setTimeout(() => URL.revokeObjectURL(link.href), 40_000);
}

/** Older versions of the API only send the first two. */
interface Seasons {
  seasons: number[];
  default: number | null;
  /** The latest week with figures, by season. Playoff weeks don't count, as in the season totals. */
  last_week?: Record<string, number>;
  /** Whether the default season's last week still has games to come. */
  in_progress?: boolean;
  updated_at?: string | null;
}

export const useSeasons = () =>
  useQuery({ queryKey: ["seasons"], queryFn: () => request<Seasons>("/api/analytics/seasons") });

/** The latest week in the figures of the season on screen, or null if that isn't known. */
export function useStatsWeek(): number | null {
  const season = useSeason();
  return useSeasons().data?.last_week?.[season] ?? null;
}

/** The three kinds of player lists, for useQuery. */
export const receiversQuery = (season: number) =>
  queryOptions({
    queryKey: ["receivers", season],
    queryFn: async () =>
      (await request<{ data: Receiver[] }>(`/api/analytics/receivers?min_targets=${WHOLE_COHORT}&season=${season}`)).data,
    placeholderData: keepPreviousData,
  });

export const quarterbacksQuery = (season: number) =>
  queryOptions({
    queryKey: ["qbs", season],
    queryFn: async () =>
      (await request<{ data: Quarterback[] }>(`/api/analytics/qbs?min_attempts=${WHOLE_COHORT}&season=${season}`)).data,
    placeholderData: keepPreviousData,
  });

export const positionQuery = (position: StatPosition, season: number) =>
  queryOptions({
    queryKey: ["position", position, season],
    queryFn: async () => (await request<{ data: Specialist[] }>(`/api/analytics/positions/${position}?season=${season}`)).data,
    placeholderData: keepPreviousData,
  });

export const useReceivers = (season: number) => useQuery(receiversQuery(season));
export const useQuarterbacks = (season: number) => useQuery(quarterbacksQuery(season));

/** Everyone with figures in the latest season, for the names. `position` is the one whose page has him, and `team` his team today. */
export const usePlayersNow = (enabled: boolean) =>
  useQuery({
    queryKey: ["players"],
    queryFn: async () => (await request<{ data: (Player & { position: string })[] }>("/api/analytics/players")).data,
    enabled,
  });

/** Figures that the season summary lines use for comparisons. */
export interface PassLine { yards: number; tds: number; interceptions: number; cpoe: number | null }
export interface RunLine { yards: number; tds: number; over_expected_per_carry: number | null }
export interface CatchLine { yards: number; tds: number; separation: number | null }

/** A player on the week's injury report who may not play. */
export interface Injured { player_id: string; name: string; position: string; status: string; injury: string | null }
/** Someone to watch in a game to come, with his season so far. */
export type Watched = { player_id: string; name: string } & (
  | { position: "QB"; figures: PassLine }
  | { position: "RB"; figures: RunLine }
  | { position: "WR" | "TE"; figures: CatchLine }
);
/** Ranks are null for a finished game, and until every team has played three. */
export interface WeekTeam {
  team: string; wins: number; losses: number; ties: number; offense_rank: number | null; defense_rank: number | null; injured: Injured[]; watch: Watched[];
}
/** Who had the most yards of anyone in a game. */
interface Leader { player_id: string; name: string; position: string; team: string; yards: number; tds: number }
export interface Leaders { passing: Leader & { interceptions: number }; receiving: Leader & { receptions: number }; running: Leader & { carries: number } }
export interface WeekGame {
  game_id: string; kickoff: string; home: WeekTeam; away: WeekTeam; home_score: number | null; away_score: number | null;
  /** Nobody is at home. */
  neutral: boolean;
  /** The points the home team is favored by. */
  spread: number | null;
  /** The points that both teams together are expected to score. */
  total: number | null;
  /** Null until the box score is in, which can be a day after the score. The playoffs have none. */
  leaders: Leaders | null;
}
/** `round` is null in the regular season. */
export interface WeekNumber { week: number; round: "WC" | "DIV" | "CON" | "SB" | null }
export interface Week {
  season: number | null; week: number | null; current_week: number | null; weeks: WeekNumber[]; games: WeekGame[];
  /** When the scores were loaded. */
  updated_at: string | null;
  /** The id of the game of the week. */
  headline: string | null;
  /** The figures of everyone at the positions of those to watch, to compare them with. */
  everyone: { QB: PassLine[]; RB: RunLine[]; WR: CatchLine[]; TE: CatchLine[] };
}

/** With no week, the one now on. */
export const useWeek = (week: number | null) =>
  useQuery({
    queryKey: ["week", week],
    queryFn: () => request<Week>(`/api/analytics/week${week === null ? "" : `?week=${week}`}`),
    placeholderData: keepPreviousData,
    // For a page left open since this morning. The browser keeps an answer as long, so asking sooner gets the same one.
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: true,
  });

/** Figures for one side of the ball. On both sides a higher `epa`, `pass` and `rush` is better; `yards` and `turnovers` are what happened. */
export interface TeamSide { epa: number; pass: number; rush: number; yards: number; turnovers: number }
export interface TeamWeek {
  week: number; opponent: string; home: boolean; points: number | null; points_allowed: number | null; offense: number; defense: number | null;
}
export interface TeamStats {
  team: string; wins: number; losses: number; ties: number; points: number; points_allowed: number;
  offense: TeamSide; defense: TeamSide; weeks: TeamWeek[];
  next: { week: number; home: boolean; opponent: string; kickoff: string } | null;
}
export interface Teams { season: number; through_week: number | null; data: TeamStats[] }

export const useTeams = (season: number) =>
  useQuery({
    queryKey: ["teams", season],
    queryFn: () => request<Teams>(`/api/analytics/teams?season=${season}`),
    placeholderData: keepPreviousData,
  });

export const usePositionTrend = <K extends string, W extends string>(position: StatPosition, playerId: string, season: number) =>
  useQuery({
    queryKey: ["position-trend", position, playerId, season],
    queryFn: () =>
      request<Trend<SpecialistWeek<W>, Specialist<K>>>(`/api/analytics/positions/${position}/${encodeURIComponent(playerId)}?season=${season}`),
  });

export const useMatchup = (playerId: string | undefined, season: number) =>
  useQuery({
    queryKey: ["matchup", playerId, season],
    queryFn: () => request<Matchup>(`/api/analytics/matchup-simulation/${encodeURIComponent(playerId!)}?season=${season}`),
    enabled: !!playerId,
  });

export const useTrend = <W extends ReceiverWeek | QuarterbackWeek, T>(playerId: string | undefined, season: number) =>
  useQuery({
    queryKey: ["trend", playerId, season],
    queryFn: () => request<Trend<W, T>>(`/api/analytics/player-trend/${encodeURIComponent(playerId!)}?season=${season}`),
    enabled: !!playerId,
  });

export const useStatus = () =>
  useQuery({ queryKey: ["status"], queryFn: () => request<SystemStatus>("/api/system/status") });

/** Names the writing of one report, so other parts of the page can tell that it is under way. */
export const writeDossierKey = (kind: "receiver" | "qb", playerId: string, season: number) => ["write-dossier", kind, playerId, season];
