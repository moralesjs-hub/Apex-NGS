import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { postJson, request } from "./api";
import type { Label, PickPlayer, Scoring } from "./fantasy";

export type Slot = "QB" | "RB" | "WR" | "TE" | "FLEX" | "SUPERFLEX";
export type Slots = Record<Slot, number>;

export const SLOTS: { slot: Slot; label: string; short: string; most: number; takes: string[] }[] = [
  { slot: "QB", label: "QB", short: "QB", most: 2, takes: ["QB"] },
  { slot: "RB", label: "RB", short: "RB", most: 4, takes: ["RB"] },
  { slot: "WR", label: "WR", short: "WR", most: 5, takes: ["WR"] },
  { slot: "TE", label: "TE", short: "TE", most: 3, takes: ["TE"] },
  { slot: "FLEX", label: "FLEX", short: "FLEX", most: 4, takes: ["RB", "WR", "TE"] },
  { slot: "SUPERFLEX", label: "Superflex", short: "SFLEX", most: 2, takes: ["QB", "RB", "WR", "TE"] },
];
export const slotInfo = (slot: Slot) => SLOTS.find((s) => s.slot === slot)!;
export const USUAL_SLOTS: Slots = { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, SUPERFLEX: 0 };
export const MAX_ROSTER = 25;

export const countPlayers = (n: number) => `${n} player${n === 1 ? "" : "s"}`;

export interface Starter { slot: Slot; player: PickPlayer | null; locked: boolean; /** His game is over without him: he adds nothing to the total. */ absent: boolean }
export interface Call {
  slot: Slot;
  start: string;
  over: string;
  gap: number;
  label: Label | null;
  chance: number | null;
  reasons: string[];
  /** Whether Start/Sit gives the same answer for these two. */
  comparable: boolean;
}
export interface Lineup {
  season: number;
  week: number;
  scoring: Scoring;
  upcoming: boolean;
  starters: Starter[];
  bench: PickPlayer[];
  /** Projections, or actual points for players who are done. */
  total: number | null;
  calls: Call[];
  notice: string | null;
}

export interface HistoryWeek { week: number; formula: number; average: number; best: number }
export interface HistoryTotals {
  formula: number;
  average: number;
  best: number;
  weeks: number;
  ahead: number;
  behind: number;
  level: number;
}
export interface LineupHistory {
  season: number;
  scoring: Scoring;
  weeks: HistoryWeek[];
  totals: HistoryTotals | null;
  notice: string | null;
}

/** The same players and spots are the same question, in whatever order they were added. */
const sorted = (ids: string[]) => [...ids].sort();

/** The best lineup from these players. A null week means the current one. */
export function useLineup(roster: string[], slots: Slots, started: string[], week: number | null, scoring: Scoring) {
  const client = useQueryClient();
  const [player_ids, locked] = [sorted(roster), sorted(started)];
  const key = (forWeek: number | null) => ["fantasy-lineup", player_ids, writeSlots(slots), locked, forWeek, scoring];
  return useQuery({
    queryKey: key(week),
    queryFn: async () => {
      const lineup = await postJson<Lineup>("/api/fantasy/lineup", { player_ids, week, scoring, slots, started: locked });
      // The page then writes the week it got into the URL. That must not ask again.
      if (week === null) client.setQueryData(key(lineup.week), lineup);
      return lineup;
    },
    enabled: roster.length > 0,
    placeholderData: keepPreviousData,
    // Someone who comes back to this tab near kickoff needs to know that a game has started.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** What lineups from today's roster would have scored in the weeks that are over. */
export function useLineupHistory(roster: string[], slots: Slots, scoring: Scoring, enabled: boolean) {
  const player_ids = sorted(roster);
  return useQuery({
    queryKey: ["fantasy-lineup-history", player_ids, writeSlots(slots), scoring],
    queryFn: () => postJson<LineupHistory>("/api/fantasy/lineup/history", { player_ids, scoring, slots }, 30_000),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export interface Example { week: number; roster: string[] }
/** A roster to try and the week to show it in. Null until it is known, and when there is none. */
export function useExampleLineup(enabled: boolean): Example | null {
  const { data } = useQuery({
    queryKey: ["fantasy-lineup-example"],
    queryFn: () => request<{ week: number | null; player_ids: string[] }>("/api/fantasy/lineup/example"),
    enabled,
  });
  // What was fetched earlier stays in memory, also once there is a roster.
  return enabled && data?.week ? { week: data.week, roster: data.player_ids } : null;
}

// In the URL

/** Every id is "00-00" and five digits, so the five digits are enough. Any other id is written in full. */
export function readRoster(param: string | null): string[] {
  const ids = (param ?? "").split(".").flatMap((part) =>
    /^\d{5}$/.test(part) ? [`00-00${part}`] : /^[A-Za-z0-9-]{1,20}$/.test(part) ? [part] : [],
  );
  return [...new Set(ids)].slice(0, MAX_ROSTER);
}
export const writeRoster = (ids: string[]) => ids.map((id) => /^00-00(\d{5})$/.exec(id)?.[1] ?? id).join(".") || null;

/** Six counts, such as 1-2-2-1-1-0. Null when it isn't a set of spots the API accepts. */
export function readSlots(param: unknown): Slots | null {
  if (typeof param !== "string" || !/^\d(-\d){5}$/.test(param)) return null;
  const counts = param.split("-").map(Number);
  if (counts.every((n) => n === 0) || counts.some((n, i) => n > SLOTS[i]!.most)) return null;
  return Object.fromEntries(SLOTS.map(({ slot }, i) => [slot, counts[i]])) as Slots;
}
export const writeSlots = (slots: Slots) => SLOTS.map(({ slot }) => slots[slot]).join("-");
export const slotsParam = (slots: Slots) => (writeSlots(slots) === writeSlots(USUAL_SLOTS) ? null : writeSlots(slots));

export const describeSlots = (slots: Slots) =>
  SLOTS.filter(({ slot }) => slots[slot] > 0).map(({ slot, label }) => `${slots[slot]} ${label}`).join(", ");

// On this device

const SAVED_KEY = "apex-ngs.lineup";
export interface Saved { roster: string[]; slots: Slots }

export function readSaved(): Saved {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(SAVED_KEY) ?? "null");
    if (saved && typeof saved === "object") {
      const { roster, slots } = saved as Record<string, unknown>;
      return { roster: readRoster(typeof roster === "string" ? roster : null), slots: readSlots(slots) ?? USUAL_SLOTS };
    }
  } catch {
    // Blocked, or not ours.
  }
  return { roster: [], slots: USUAL_SLOTS };
}

/** What is in storage now, to notice a change by another tab. Null when it is empty or blocked. */
export function readStored(): string | null {
  try {
    return window.localStorage.getItem(SAVED_KEY);
  } catch {
    return null;
  }
}

export function save({ roster, slots }: Saved) {
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify({ roster: writeRoster(roster), slots: writeSlots(slots) }));
  } catch {
    // The URL still holds the roster.
  }
}

const STARTED_KEY = "apex-ngs.started";
/** Who the visitor said he started, by week, such as {"2026-16": "10001.10004"}. A Sleeper league has its own, such as "2026-16-L1". */
function readMarks(): Record<string, unknown> {
  try {
    const marks: unknown = JSON.parse(window.localStorage.getItem(STARTED_KEY) ?? "null");
    return marks && typeof marks === "object" ? { ...marks } : {};
  } catch {
    return {};
  }
}
const markKey = (season: number, week: number, league: string | null) => [season, week, league].filter((part) => part !== null).join("-");
export function readStarted(season: number, week: number, league: string | null): string[] {
  const ids = readMarks()[markKey(season, week, league)];
  return readRoster(typeof ids === "string" ? ids : null);
}
export function saveStarted(season: number, week: number, league: string | null, ids: string[]) {
  // Last season's can go.
  const marks = Object.entries(readMarks()).filter(([key]) => key.startsWith(`${season}-`));
  try {
    window.localStorage.setItem(STARTED_KEY, JSON.stringify({ ...Object.fromEntries(marks), [markKey(season, week, league)]: writeRoster(ids) ?? "" }));
  } catch {
    // The URL still holds them.
  }
}

export const sameRoster = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** How many spots these positions can fill. Spots that take fewer positions come first, so each player goes where he is needed. */
export function spotsFilled(positions: string[], slots: Slots): number {
  const left = [...positions];
  let filled = 0;
  for (const { slot, takes } of SLOTS) {
    for (let n = 0; n < slots[slot]; n++) {
      const at = left.findIndex((position) => takes.includes(position));
      if (at < 0) break;
      left.splice(at, 1);
      filled++;
    }
  }
  return filled;
}
