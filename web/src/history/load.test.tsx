import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { THROUGH, useHistory } from "./load";
import type { Packed } from "./types";

const NEXT = THROUGH + 1;
/** Someone who played before and still does, and someone new. */
const PEOPLE: Packed = {
  through: NEXT, columns: ["player_id", "name", "position", "first", "last", "team"],
  rows: [["00-0035676", "A.J. Brown", "WR", NEXT, NEXT, "NE"], ["new", "New Guy", "RB", NEXT, NEXT, "SF"]],
};
let answer: () => Promise<Response>;
beforeEach(() => vi.stubGlobal("fetch", vi.fn(() => answer())));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const load = <T,>(hook: () => T) => {
  const queries = client();
  return renderHook(hook, { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queries}>{children}</QueryClientProvider> });
};

it("shows the finished seasons at once, and adds the one being played", async () => {
  let arrive = (_: Response) => {};
  answer = () => new Promise((resolve) => { arrive = resolve; });
  const { result } = load(() => useHistory("teams"));

  await waitFor(() => expect(result.current.rows.length).toBeGreaterThan(800));
  expect(result.current).toMatchObject({ isPending: false, recent: "loading" });
  expect(result.current.rows[0]).toMatchObject({ season: 1999, team: "ARI", wins: 6, losses: 10 });
  expect(Math.max(...result.current.rows.map((t) => t.season))).toBe(THROUGH);

  arrive(Response.json({ through: NEXT, columns: ["season", "team", "wins"], rows: [[NEXT, "SF", 13]] }));
  await waitFor(() => expect(result.current.recent).toBe("ready"));
  expect(result.current.rows.at(-1)).toEqual({ season: NEXT, team: "SF", wins: 13 });
  expect(fetch).toHaveBeenCalledWith(`/api/analytics/history/teams?after=${THROUGH}`, expect.anything());
});

it("keeps the finished seasons when the newer ones don't load", async () => {
  answer = async () => Response.json({ detail: "Asleep" }, { status: 503 });
  const { result } = load(() => useHistory("teams"));

  await waitFor(() => expect(result.current.recent).toBe("failed"));
  await waitFor(() => expect(result.current.rows.length).toBeGreaterThan(800));
  expect(result.current.error).toBeNull();
});

it("lists everyone once, with today's team and all his years", async () => {
  answer = async () => Response.json(PEOPLE);
  const { result } = load(() => useHistory("players"));

  await waitFor(() => expect(result.current.rows.some((p) => p.player_id === "new")).toBe(true));
  expect(result.current.rows.filter((p) => p.player_id === "00-0035676")).toEqual([
    { player_id: "00-0035676", name: "A.J. Brown", position: "WR", first: 2019, last: NEXT, team: "NE" },
  ]);
});
