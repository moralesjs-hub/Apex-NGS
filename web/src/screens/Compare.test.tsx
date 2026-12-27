import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SeasonContext, useUrlState } from "../state";
import type { Percentiles } from "../api";
import { choosePair, Compare, pointsApart, summarize, whatCounts } from "./Compare";

const KEYS = ["separation", "cushion", "route_separation_index", "catch_pct", "air_yards"];
const QB_KEYS = ["time_to_throw", "aggressiveness", "cpoe", "passer_rating", "pressure_risk_index"];
type Row = [id: string, name: string, score: number];
const RECEIVERS: Record<string, Row[]> = {
  "2026": [["w1", "Low Lou", 0.5], ["w2", "Top Tom", 0.9], ["w3", "Mid Max", 0.7]],
  "2025": [["w3", "Mid Max", 0.7], ["w4", "Old Oz", 0.8]],
};
/** Tops the RSI list, but is below the 15 targets the API needs to rank a player. */
const BARELY_USED = { player_id: "w9", player_name: "Barely Used", team: "SEA", targets: 14, route_separation_index: 9 };
const QBS: Row[] = [["q1", "Quiet Quinn", 80], ["q2", "Rated Ray", 110]];
const RANKS: Record<string, number[]> = {
  w1: [10, 10, 10, 90, 50], w2: [30, 60, 100, 20, 50], w3: [50, 50, 50, 10, 50], w4: [90, 90, 90, 90, 90],
  q1: [10, 10, 10, 10, 10], q2: [20, 20, 20, 20, 20],
};
let failing: Record<string, number>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  failing = {};
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    const url = new URL(path, "http://test");
    const season = url.searchParams.get("season")!;
    const player = (row: Row) => ({ player_id: row[0], player_name: row[1], team: "SEA", season: Number(season) });
    if (url.pathname.endsWith("/receivers")) return json({
      data: [{ ...BARELY_USED, season: Number(season) }, ...RECEIVERS[season]!.map((r) => ({ ...player(r), targets: 50, route_separation_index: r[2] }))],
    });
    if (url.pathname.endsWith("/qbs")) return json({ data: QBS.map((r) => ({ ...player(r), attempts: 300, passer_rating: r[2] })) });
    const id = url.pathname.split("/").pop()!;
    const status = failing[id];
    if (status) return json({ detail: "Broken" }, status);
    const row = [...RECEIVERS[season]!, ...QBS].find((r) => r[0] === id);
    if (!row) return json({ detail: "Player not found in active cohort." }, 404);
    const keys = id.startsWith("q") ? QB_KEYS : KEYS;
    return json({
      ...player(row), position: "WR/TE", categories: keys, keys,
      percentiles: Object.fromEntries(keys.map((k, i) => [k, RANKS[id]![i]])),
      raw: Object.fromEntries(keys.map((k) => [k, k === "cpoe" ? -2.5 : 3])),
    });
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
const picked = () => screen.getAllByRole<HTMLInputElement>("combobox").map((i) => i.value.split(",")[0]);
const summary = (text: string) => screen.findByRole("heading", { level: 2, name: text });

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

test("counts gaps from the ranks on screen, and never calls a small gap level", () => {
  expect(pointsApart(47.4, 27.6)).toBe(19);
  expect(pointsApart(47.4, 46.6)).toBe(1);
  expect(pointsApart(46.6, 47.4)).toBe(-1);
  expect(pointsApart(50, 50)).toBe(0);
});

test("the headline is about measures of quality only", () => {
  const profile = (player_name: string, keys: string[], ranks: number[]): Percentiles => ({
    player_id: player_name, player_name, team: "", position: "QB", categories: keys, keys, raw: {},
    percentiles: Object.fromEntries(keys.map((k, i) => [k, ranks[i]!])),
  });
  const quarterbacks = (goff: number[], mccord: number[]) => summarize(profile("Jared Goff", QB_KEYS, goff), profile("Kyle McCord", QB_KEYS, mccord));
  expect(quarterbacks([10, 10, 60, 90, 10], [90, 90, 5, 10, 90])).toBe("Jared Goff leads on completion over expected and passer rating");
  expect(quarterbacks([90, 90, 5, 10, 90], [10, 10, 60, 90, 10])).toBe("Kyle McCord leads on completion over expected and passer rating");
  expect(quarterbacks([10, 10, 60, 10, 10], [90, 90, 5, 90, 90])).toBe("Jared Goff leads on completion over expected, Kyle McCord on passer rating");
  expect(quarterbacks([10, 10, 60, 50, 10], [90, 90, 60, 10, 90])).toBe("Jared Goff leads on passer rating, level on completion over expected");
  expect(quarterbacks([10, 10, 60, 50, 10], [90, 90, 60, 50, 90])).toBe("Level on completion over expected and passer rating");
  // Cushion, air yards and the index made from them say nothing here.
  expect(summarize(profile("A", KEYS, [50, 99, 99, 50, 99]), profile("B", KEYS, [50, 1, 1, 50, 1]))).toBe("Level on separation and catch rate");

  expect(whatCounts(KEYS)).toBe(
    "The headline is only about separation and catch rate. Cushion and air yards describe a playing style, not quality, and route separation index is worked out from the other measures.",
  );
  expect(whatCounts(QB_KEYS)).toBe(
    "The headline is only about completion over expected and passer rating. Time to throw, tight-window throws and pressure risk describe a playing style, not quality.",
  );
});

test("a link with the same player twice says so, and its address becomes the pair on screen", async () => {
  const user = open("/compare?a=w3&b=w3");
  expect(await screen.findByText("Mid Max was chosen twice, so Mid Max and Top Tom are compared instead.")).toBeTruthy();
  expect(picked()).toEqual(["Mid Max", "Top Tom"]);
  await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("?a=w3&b=w2"));
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(screen.queryByText(/chosen twice/)).toBeNull();
  expect(screen.getByTestId("url").textContent).toBe("?a=w2&b=w3");
});

test("compares the top two receivers and says who is higher, by how much", async () => {
  open();
  await summary("Top Tom leads on catch rate, Mid Max on separation");
  expect(picked()).toEqual(["Top Tom", "Mid Max"]);
  const row = screen.getByRole("listitem", { name: /^Separation\./ });
  expect(row.getAttribute("aria-label")).toBe("Separation. Top Tom: 3.00 yd, 30th percentile. Mid Max: 3.00 yd, 50th percentile. Mid Max 20 points higher");
  expect(within(screen.getByRole("listitem", { name: /^Air yards\./ })).getByText("Level")).toBeTruthy();
});

test("swaps, and picking the other side's player trades places", async () => {
  const user = open("/compare?a=w1&b=w2");
  await summary("Low Lou leads on catch rate, Top Tom on separation");
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(picked()).toEqual(["Top Tom", "Low Lou"]);
  await user.click(screen.getByRole("combobox", { name: "Player one" }));
  await user.click(screen.getByRole("option", { name: /Low Lou/ }));
  expect(picked()).toEqual(["Low Lou", "Top Tom"]);
  expect(screen.getByTestId("url").textContent).toBe("?a=w1&b=w2");
});

test("changing position resets both players and links to the right screen", async () => {
  const user = open("/compare?a=w1&b=w2&wr=w3");
  await summary("Low Lou leads on catch rate, Top Tom on separation");
  expect(screen.getByRole("link", { name: /Low Lou/ }).getAttribute("href")).toBe("/receivers?wr=w1");
  await user.click(screen.getByRole("button", { name: "Quarterbacks" }));
  await summary("Rated Ray leads on completion over expected and passer rating");
  expect(screen.getByTestId("url").textContent).toBe("?wr=w3&pos=qb");
  expect(screen.getByRole("link", { name: /Rated Ray/ }).getAttribute("href")).toBe("/quarterbacks?wr=w3&qb=q2");
  expect(screen.getAllByText("\u22122.5")).toHaveLength(2);
});

test("focus on a row highlights the radar axis, and the reverse", async () => {
  open();
  const row = await screen.findByRole("listitem", { name: /^Cushion\./ });
  const axis = screen.getByRole("img", { name: /^Cushion\./ });
  row.focus();
  await waitFor(() => expect(axis.hasAttribute("data-active")).toBe(true));
  row.blur();
  await waitFor(() => expect(row.hasAttribute("data-active")).toBe(false));
  axis.focus();
  await waitFor(() => expect(row.hasAttribute("data-active")).toBe(true));
});

test("one player failing leaves the other up, with a retry only where it can help", async () => {
  failing = { w3: 500 };
  const user = open();
  await screen.findByText("Ranks for Mid Max didn't load");
  await summary("Ranks for Top Tom");
  failing = {};
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await summary("Top Tom leads on catch rate, Mid Max on separation");
  cleanup();

  failing = { w2: 404 };
  open();
  await screen.findByText("Top Tom isn't ranked in 2026");
  await summary("Ranks for Mid Max");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("after a season switch, players missing from the season give way to defaults", async () => {
  const user = open("/compare?a=w1&b=w3");
  await screen.findByRole("listitem", { name: /^Separation\. Low Lou/ });
  await user.click(screen.getByRole("button", { name: "Go to 2025" }));
  await summary("Old Oz leads on separation and catch rate");
  expect(picked()).toEqual(["Old Oz", "Mid Max"]);
  expect(screen.getByText("A player you had selected has no 2025 figures, so Old Oz and Mid Max are compared instead.")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  const asked = vi.mocked(fetch).mock.calls.map(([path]) => String(path));
  expect(asked.some((path) => path.includes("w1") && path.includes("2025"))).toBe(false);
});

test("says which chosen players it had to replace, until others are picked", async () => {
  const user = open("/compare?a=gone&b=w9");
  const note = "Barely Used has too few plays in 2026 to be ranked, and a player you had selected has no 2026 figures, so Top Tom and Mid Max are compared instead.";
  expect(await screen.findByText(note)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(screen.queryByText(/compared instead/)).toBeNull();
  cleanup();

  open("/compare?a=gone&b=lost");
  expect(await screen.findByText("The players you had selected have no 2026 figures, so Top Tom and Mid Max are compared instead.")).toBeTruthy();
  cleanup();

  // The player brought along from another screen counts as chosen, unless player one was picked here.
  open("/compare?wr=gone");
  expect(await screen.findByText(/^A player you had selected has no 2026 figures/)).toBeTruthy();
  cleanup();
  open("/compare?a=w1&wr=gone");
  await screen.findByRole("listitem", { name: /^Separation\. Low Lou/ });
  expect(screen.queryByText(/you had selected/)).toBeNull();
  cleanup();
  open();
  await summary("Top Tom leads on catch rate, Mid Max on separation");
  expect(screen.queryByText(/you had selected/)).toBeNull();
});

test("keeps the ranks when loading them again in the background fails", async () => {
  open();
  await summary("Top Tom leads on catch rate, Mid Max on separation");
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  await act(async () => {
    await client.refetchQueries();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  });
  expect(client.getQueryCache().getAll().every((q) => q.isDisabled() || q.state.status === "error")).toBe(true);
  await summary("Top Tom leads on catch rate, Mid Max on separation");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("marks each number with its player's color", async () => {
  open("/compare?a=w1&b=w2");
  const row = await screen.findByRole("listitem", { name: /^Separation\./ });
  expect([...row.querySelectorAll("span[data-tone]")].map((e) => e.getAttribute("data-tone"))).toEqual(["offense", "defense"]);
});
