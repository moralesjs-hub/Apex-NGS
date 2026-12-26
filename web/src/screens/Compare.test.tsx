import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SeasonContext, useUrlState } from "../state";
import { choosePair, Compare, pointsApart } from "./Compare";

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
  w1: [10, 10, 10, 90, 50], w2: [30, 60, 100, 20, 50], w3: [50, 50, 50, 50, 50], w4: [90, 90, 90, 90, 90],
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
function open(url = "/compare") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

test("compares the top two receivers and says who is higher, by how much", async () => {
  open();
  await summary("Each ranks higher on 2 of 5 measures");
  expect(picked()).toEqual(["Top Tom", "Mid Max"]);
  const row = screen.getByRole("listitem", { name: /^Separation\./ });
  expect(row.getAttribute("aria-label")).toBe("Separation. Top Tom: 3.00 yd, 30th percentile. Mid Max: 3.00 yd, 50th percentile. Mid Max 20 points higher");
  expect(within(screen.getByRole("listitem", { name: /^Air yards\./ })).getByText("Level")).toBeTruthy();
});

test("swaps, and picking the other side's player trades places", async () => {
  const user = open("/compare?a=w1&b=w2");
  await summary("Top Tom ranks higher on 3 of 5 measures");
  await user.click(screen.getByRole("button", { name: "Swap" }));
  expect(picked()).toEqual(["Top Tom", "Low Lou"]);
  await user.click(screen.getByRole("combobox", { name: "Player one" }));
  await user.click(screen.getByRole("option", { name: /Low Lou/ }));
  expect(picked()).toEqual(["Low Lou", "Top Tom"]);
  expect(screen.getByTestId("url").textContent).toBe("?a=w1&b=w2");
});

test("changing position resets both players and links to the right screen", async () => {
  const user = open("/compare?a=w1&b=w2&wr=w3");
  await summary("Top Tom ranks higher on 3 of 5 measures");
  expect(screen.getByRole("link", { name: /Low Lou/ }).getAttribute("href")).toBe("/?wr=w1");
  await user.click(screen.getByRole("button", { name: "Quarterbacks" }));
  await summary("Rated Ray ranks higher on all 5 measures");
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
  await summary("Each ranks higher on 2 of 5 measures");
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
  await summary("Old Oz ranks higher on all 5 measures");
  expect(picked()).toEqual(["Old Oz", "Mid Max"]);
  expect(screen.queryByRole("alert")).toBeNull();
  const asked = vi.mocked(fetch).mock.calls.map(([path]) => String(path));
  expect(asked.some((path) => path.includes("w1") && path.includes("2025"))).toBe(false);
});
