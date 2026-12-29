import { notifyManager, useQuery, useQueryClient, type QueryFilters } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { request } from "../api";
import about from "./data/about.json";
import type { Packed, Person, TableName, Tables } from "./types";

/** The last season in ./data. The API has the ones after it. */
export const THROUGH = about.through;

const files = import.meta.glob<Packed>(["./data/*.json", "!./data/about.json"], { import: "default" });

export const unpack = <T,>({ columns, rows }: Packed): T[] =>
  rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]])) as T);

/** Loads one finished-seasons table from ./data without hitting the API. */
export async function loadHistoryTable<N extends TableName>(name: N): Promise<Tables[N][]> {
  return unpack<Tables[N]>(await files[`./data/${name}.json`]!());
}

/** One entry for each player: someone from before who still plays gets his latest name, team and last season. */
function mergePeople(past: Person[], recent: Person[]): Person[] {
  const people = new Map(past.map((p) => [p.player_id, p]));
  for (const now of recent) {
    const before = people.get(now.player_id);
    people.set(now.player_id, before ? { ...now, position: before.position, first: Math.min(before.first, now.first) } : now);
  }
  return [...people.values()];
}

export interface History<T> {
  /** Oldest season first. Empty while loading. */
  rows: T[];
  isPending: boolean;
  error: Error | null;
  refetch: () => void;
  /** How the seasons after THROUGH are doing. The ones before show without waiting for them, and also if they fail. That stays "failed" until a later try works. */
  recent: "loading" | "ready" | "failed";
}

/** A table with every season since 1999. */
export function useHistory<N extends TableName>(name: N, { enabled = true } = {}): History<Tables[N]> {
  type Row = Tables[N];
  const past = useQuery({
    queryKey: ["history", name],
    queryFn: async () => unpack<Row>(await files[`./data/${name}.json`]!()),
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const recent = useQuery({
    queryKey: ["history", name, "recent"],
    queryFn: async () => unpack<Row>(await request<Packed>(`/api/analytics/history/${name}?after=${THROUGH}`)),
    enabled,
  });
  const rows = useMemo<Row[]>(() => {
    if (!past.data) return [];
    const later = recent.data ?? [];
    return name === "players" ? (mergePeople(past.data as Person[], later as Person[]) as Row[]) : [...past.data, ...later];
  }, [name, past.data, recent.data]);
  return {
    rows,
    isPending: past.isPending,
    error: past.error,
    refetch: () => { void past.refetch(); void recent.refetch(); },
    recent: recent.data ? "ready" : recent.errorUpdateCount > 0 ? "failed" : "loading",
  };
}

/** How long the season being played may keep a page waiting, in milliseconds. */
const PATIENCE = 1500;

/** Whether a page can be shown. This season gets a moment to arrive, because it changes nearly every sentence. A slow answer joins later. */
export function useSettled({ isPending, recent }: Pick<History<unknown>, "isPending" | "recent">): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PATIENCE);
    return () => clearTimeout(timer);
  }, []);
  return !isPending && (late || recent !== "loading");
}

const FAILED: QueryFilters = { type: "active", predicate: ({ queryKey, state }) => queryKey[0] === "history" && queryKey[2] === "recent" && state.status === "error" };

/** Whether any table on the page had to do without the season being played, and another try for all of those. */
export function useMissing(): { missing: boolean; retry: () => void } {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const missing = useSyncExternalStore(
    useCallback((notify) => cache.subscribe(notifyManager.batchCalls(notify)), [cache]),
    () => cache.findAll(FAILED).length > 0,
  );
  return { missing, retry: () => void client.refetchQueries(FAILED) };
}
