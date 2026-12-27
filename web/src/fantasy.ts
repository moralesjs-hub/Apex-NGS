import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { postJson, request } from "./api";
import type { Player } from "./api";

export type Scoring = "ppr" | "half" | "standard";
export type Label = "Toss-up" | "Lean" | "Good" | "Strong";

export const LABELS: Label[] = ["Toss-up", "Lean", "Good", "Strong"];
export const SCORINGS: { value: Scoring; label: string }[] = [
  { value: "ppr", label: "PPR" },
  { value: "half", label: "Half PPR" },
  { value: "standard", label: "Standard" },
];

/** Percentages, 0 to 100, of pairs where the choice outscored the other player. */
export interface Accuracy {
  seasons: number[];
  pairs: number;
  close_pairs: number;
  formula: number;
  average: number;
  formula_close: number;
  average_close: number;
  /** Null when no pair got that label. */
  labels: Record<Label, number | null>;
  by_season: Record<string, { formula_close: number | null; average_close: number | null; labels: Record<Label, number | null> }>;
}

export interface FantasyStatus {
  loaded: boolean;
  season: number | null;
  week: number | null;
  weeks: { week: number; upcoming: boolean }[];
  updated_at: string | null;
  questions: { enabled: boolean; left: number; limit: number };
}

export interface FantasyPlayer extends Player { position: string }

export interface PickPlayer {
  player_id: string;
  player_name: string;
  position: string;
  team: string | null;
  opponent: string | null;
  home: boolean | null;
  kickoff: string | null;
  points: number | null;
  season_average: number | null;
  status: "ok" | "bye" | "out" | "started" | "no_data";
  note: string | null;
  /** Fantasy points scored, once played. */
  actual: number | null;
}

export interface Pick {
  season: number;
  week: number;
  scoring: Scoring;
  upcoming: boolean;
  /** Player ids. `runner_up` is null when only one can play. */
  pick: string | null;
  runner_up: string | null;
  label: Label | null;
  /** How often picks like this outscored the one other player. Null when that wasn't measured for this case. */
  chance: number | null;
  headline: string;
  /** Why there is no percentage, or why to be careful. */
  notice: string | null;
  reasons: string[];
  other_side: string[];
  would_change: string[];
  /** Best first, unavailable players last. */
  players: PickPlayer[];
}

export interface SourceTable { title: string; columns: string[]; rows: (string | number | null)[][]; note: string | null }

export interface Answer {
  kind: "answer" | "numbers" | "cannot";
  /** Set for "answer". Plain text. */
  answer: string | null;
  /** Set for "numbers" and "cannot". */
  message: string | null;
  sources: SourceTable[];
  questions_left: number;
}

export interface GradedPick {
  season: number;
  week: number;
  pick: string;
  over: string;
  label: Label;
  pick_points: number | null;
  over_points: number | null;
  right: boolean | null;
}

export interface TrackRecord {
  scoring: Scoring;
  accuracy: Accuracy;
  graded: number;
  formula_right: number;
  average_right: number;
  waiting: number;
  picks: GradedPick[];
}

export interface Question {
  question: string;
  player_ids: string[];
  week: number;
  scoring: Scoring;
  history: { question: string; answer: string }[];
}

const ASK_TIMEOUT_MS = 60_000;
const STATUS_KEY = ["fantasy-status"];

export const useFantasyStatus = () =>
  useQuery({ queryKey: STATUS_KEY, queryFn: () => request<FantasyStatus>("/api/fantasy/status") });

interface Players {
  players: FantasyPlayer[];
  /** Pairs of ids to try in Start/Sit. Both can still play this week. */
  examples?: [string, string][];
}
const PLAYERS = {
  queryKey: ["fantasy-players"],
  queryFn: () => request<Players>("/api/fantasy/players"),
};
const listOf = (data: Players) => data.players;
export const useFantasyPlayers = () => useQuery({ ...PLAYERS, select: listOf });

const examplesOf = ({ players, examples = [] }: Players) =>
  examples.flatMap((pair) => {
    const [a, b] = pair.map((id) => players.find((p) => p.player_id === id));
    return a && b ? [[a, b] as const] : [];
  });
export const useExamples = () => useQuery({ ...PLAYERS, select: examplesOf }).data ?? [];

export interface GameWeather {
  teams: string[];
  kind: "fair" | "wind" | "rain" | "snow" | "cold" | "indoors" | "roof" | "later";
  text: string;
}

/** What to expect at each game of a week that is still to come. Only an extra, so the pages work without any answer. */
export function useGameWeather(week: number, upcoming: boolean): GameWeather[] {
  const { data } = useQuery({
    queryKey: ["fantasy-weather", week],
    queryFn: () => request<{ games?: GameWeather[] }>(`/api/fantasy/weather?week=${week}`),
    enabled: upcoming,
    staleTime: 30 * 60_000,
    retry: false,
  });
  return (upcoming && data?.games) || [];
}

/** What to expect at a player's game, if it is still to come. */
export function useWeather(week: number, upcoming: boolean): (player: PickPlayer) => GameWeather | undefined {
  const games = useGameWeather(week, upcoming);
  return ({ team, status, actual }) =>
    upcoming && team && status !== "started" && actual === null ? games.find((game) => game.teams.includes(team)) : undefined;
}

export const useTrackRecord = (scoring: Scoring) =>
  useQuery({
    queryKey: ["fantasy-record", scoring],
    queryFn: () => request<TrackRecord>(`/api/fantasy/track-record?scoring=${scoring}`),
    placeholderData: keepPreviousData,
  });

/** The pick for two to four players. A null week means the current one. */
export function usePick(playerIds: string[], week: number | null, scoring: Scoring) {
  const client = useQueryClient();
  const key = (forWeek: number | null) => ["fantasy-pick", playerIds, forWeek, scoring];
  return useQuery({
    queryKey: key(week),
    queryFn: async () => {
      const pick = await postJson<Pick>("/api/fantasy/pick", { player_ids: playerIds, week, scoring });
      // The page then writes the week it got into the URL. That must not ask again.
      if (week === null) client.setQueryData(key(pick.week), pick);
      return pick;
    },
    enabled: playerIds.length >= 2,
    placeholderData: keepPreviousData,
    // Someone who comes back to this tab near kickoff needs to know that a game has started.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** One question, sent once. Every try counts towards the daily limit, so nothing here repeats it. */
export const askQuestion = (question: Question) => postJson<Answer>("/api/fantasy/ask", question, ASK_TIMEOUT_MS);

/** Keeps the "questions left" count in step without asking the API for it after every answer. */
export function useQuestionsLeft() {
  const client = useQueryClient();
  return {
    set: (left: number) =>
      client.setQueryData<FantasyStatus>(STATUS_KEY, (old) => old && { ...old, questions: { ...old.questions, left } }),
    /** After a failure nobody told us whether the question was counted. */
    refresh: () => void client.invalidateQueries({ queryKey: STATUS_KEY }),
  };
}

const SCORING_KEY = "apex-ngs.scoring";
const isScoring = (value: string | null): value is Scoring => SCORINGS.some((s) => s.value === value);

/** The URL wins, then what this visitor used last. Storage can be blocked, and then PPR is the default. */
export function readScoring(fromUrl: string | null): Scoring {
  if (isScoring(fromUrl)) return fromUrl;
  try {
    const saved = window.localStorage.getItem(SCORING_KEY);
    return isScoring(saved) ? saved : "ppr";
  } catch {
    return "ppr";
  }
}

export function rememberScoring(scoring: Scoring) {
  try {
    window.localStorage.setItem(SCORING_KEY, scoring);
  } catch {
    // The URL still holds the choice.
  }
}

/** API times are UTC, with or without the Z. */
export const utc = (time: string) => new Date(/(Z|[+-]\d\d:?\d\d)$/.test(time) ? time : `${time}Z`);

/** In the visitor's own time zone. */
export const localTime = (time: string) =>
  utc(time).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Short, for a page about a single week. */
export const gameTime = (time: string) => utc(time).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

export const zone = (time: string) =>
  new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(utc(time)).find((part) => part.type === "timeZoneName")?.value;

export const formatPoints = (value: number, digits = 1) =>
  value.toFixed(digits).replace("-", "\u2212").replace(/^\u2212(0\.0+)$/, "$1");

/** Two results to compare, with a second decimal when one would make different scores look the same. */
export function formatResults(a: number, b: number): [string, string] {
  const digits = a !== b && formatPoints(a) === formatPoints(b) ? 2 : 1;
  return [formatPoints(a, digits), formatPoints(b, digits)];
}
