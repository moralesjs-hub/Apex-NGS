import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Reading } from "../perspective";
import { SeasonContext, useUrlState } from "../state";
import { answer, choosePair, Compare } from "./Compare";

type Row = [id: string, name: string, yards: number, separation: number];
const RECEIVERS: Record<string, Row[]> = {
  "2026": [["w1", "Low Lou", 500, 4], ["w2", "Top Tom", 900, 2], ["w3", "Mid Max", 700, 3]],
  "2025": [["w3", "Mid Max", 700, 3], ["w4", "Old Oz", 800, 3.5], ["w5", "Third Theo", 100, 2]],
};
const CORNERS = [["c1", "Quiet Quinn", 1, 9], ["c2", "Rated Ray", 5, 5], ["c3", "Third Ty", 3, 7]] as const;
let broken: boolean;

beforeEach(() => {
  broken = false;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (broken) return Response.json({ detail: "Database is down" }, { status: 500 });
    const url = new URL(path, "http://test");
    const season = url.searchParams.get("season")!;
    if (url.pathname.endsWith("/receivers")) return Response.json({
      data: RECEIVERS[season]!.map(([player_id, player_name, yards, separation]) => ({
        player_id, player_name, yards, separation, team: "SEA", season: Number(season), position: "WR", targets: 50, receptions: 30, tds: 2,
        cushion: 6, catch_pct: 60, air_yards: 9, route_separation_index: 1, cushion_delta: 0,
      })),
    });
    if (url.pathname.endsWith("/positions/cb")) return Response.json({
      data: CORNERS.map(([player_id, player_name, def_interceptions, yards_per_target_allowed]) => ({
        player_id, player_name, def_interceptions, yards_per_target_allowed, team: "SEA", season: Number(season), targets_allowed: 50, tackles: 40,
        snaps: 800, passes_defended: 9, rating_allowed: 80, completion_allowed_pct: 60, yards_allowed_per_game: 40,
      })),
    });
    return Response.json({ detail: "Not in this test" }, { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Host() {
  const { get, set } = useUrlState();
  return (
    <SeasonContext value={Number(get("season") ?? 2026)}>
      <Compare />
      <button onClick={() => set({ season: 2025 })}>Go to 2025</button>
      <output data-testid="url">{useLocation().search}</output>
    </SeasonContext>
  );
}
let client: QueryClient;
function open(url = "/compare") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}><Host /></MemoryRouter></QueryClientProvider>);
  return userEvent.setup();
}
const picker = (name: string) => screen.getByRole<HTMLInputElement>("combobox", { name });
const picked = () => [picker("Player one"), picker("Player two")].map((i) => i.value.split(",")[0]);
const url = () => screen.getByTestId("url").textContent;

test("chooses defaults, honours known ids and never the same player twice", () => {
  const ranked = ["x", "y", "z"].map((player_id) => ({ player_id, player_name: player_id, team: "" }));
  const pair = (a: string | null, b: string | null, selected: string | null = null) => Object.values(choosePair(ranked, { a, b, selected }));
  expect(pair(null, null)).toEqual(["x", "y"]);
  expect(pair(null, null, "z")).toEqual(["z", "x"]);
  expect(pair("y", "gone", "z")).toEqual(["y", "x"]);
  expect(pair("z", "z")).toEqual(["z", "x"]);
  expect(pair(null, "x")).toEqual(["y", "x"]);
  expect(pair(null, "x", "x")).toEqual(["y", "x"]);
  expect(choosePair(ranked.slice(0, 1), { a: null, b: null, selected: null })).toEqual({ a: "x", b: undefined });
});

test("says where the box score and what it misses disagree, agree or are level", () => {
  const reading = (known: number, missed: number) => ({ known: { at: known }, missed: { at: missed } }) as Reading;
  const says = (a: Reading | undefined, b: Reading | undefined) => answer(["Al", "Bo"], [a, b]);
  expect(says(reading(1, 0), reading(0, 1))).toBe("The box score favors Al. What it misses favors Bo.");
  expect(says(reading(1, 1), reading(0, 0))).toBe("Al leads Bo on both (each card compares with the full list).");
  expect(says(reading(1, 0), reading(1, 1))).toBe("Bo leads Al on what it misses. Even on the box score.");
  expect(says(reading(0, 1), reading(1, 1))).toBe("Bo leads Al on the box score. Even on what it misses.");
  expect(says(reading(1, 1), reading(1, 1))).toBeNull();
  expect(says(undefined, reading(1, 1))).toBeNull();
});

test("opens on the box score's top two, with an answer, both pictures and all figures", async () => {
  open();
  expect(await screen.findByText("The box score favors Top Tom. What it misses favors Mid Max.")).toBeTruthy();
  expect(picked()).toEqual(["Top Tom", "Mid Max"]);
  expect(within(screen.getByRole("region", { name: "Top Tom" })).getByText("Gets less open than the yards suggest")).toBeTruthy();
  const cells = within(screen.getByRole("table")).getByRole("rowheader", { name: /^Receiving yards/ }).closest("tr")!;
  expect(within(cells).getAllByRole("cell").map((td) => td.textContent)).toEqual(["900", "700"]);
});

test("a link with the same player twice says so, and its address becomes the pair on screen", async () => {
  const user = open("/compare?a=w3&b=w3");
  expect(await screen.findByText("Mid Max was chosen twice, so Mid Max and Top Tom are compared instead.")).toBeTruthy();
  await waitFor(() => expect(url()).toBe("?a=w3&b=w2"));
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(screen.queryByText(/chosen twice/)).toBeNull();
  expect(url()).toBe("?a=w2&b=w3");
});

test("picking the other side's player trades places", async () => {
  const user = open("/compare?a=w2&b=w1");
  await screen.findByRole("table");
  await user.click(picker("Player one"));
  await user.click(screen.getByRole("option", { name: /Low Lou/ }));
  expect(picked()).toEqual(["Low Lou", "Top Tom"]);
  expect(url()).toBe("?a=w1&b=w2");
});

test("every position can be compared, and another one starts with its own players and links", async () => {
  const user = open("/compare?a=w1&b=w2&wr=w3");
  await screen.findByRole("table");
  expect(screen.getByRole("link", { name: /Low Lou/ }).getAttribute("href")).toBe("/receivers?wr=w1");
  const position = screen.getByRole("combobox", { name: "Position" });
  expect(within(position).getAllByRole("option")).toHaveLength(11);
  await user.selectOptions(position, "cb");
  expect(await screen.findByText("Rated Ray leads Third Ty on both (each card compares with the full list).")).toBeTruthy();
  expect(url()).toBe("?wr=w3&pos=cb");
  expect(screen.getByRole("link", { name: /Rated Ray/ }).getAttribute("href")).toMatch(/^\/cornerbacks\?.*player=c2/);
});

test("players missing from a season give way to others, and it says so until others are picked", async () => {
  const user = open("/compare?a=w1&b=w3");
  await screen.findByRole("table");
  await user.click(screen.getByRole("button", { name: "Go to 2025" }));
  expect(await screen.findByText("A player you had selected has no 2025 figures here, so Old Oz and Mid Max are compared instead.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(screen.queryByText(/compared instead/)).toBeNull();
  cleanup();
  open("/compare?a=gone&b=lost");
  expect(await screen.findByText(/^The players you had selected have no 2026 figures here/)).toBeTruthy();
});

test("a failed load can be retried, and what is loaded stays when loading it again fails", async () => {
  broken = true;
  const user = open();
  await screen.findByText("Database is down");
  broken = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("table");
  broken = true;
  await act(async () => { await client.refetchQueries(); });
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.queryByText("Database is down")).toBeNull();
});
