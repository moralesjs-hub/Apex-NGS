import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";

/** Holds the Compare download back until a test lets it finish. */
const download = vi.hoisted(() => {
  const gate = { finish: () => {}, done: Promise.resolve() };
  gate.done = new Promise<void>((resolve) => { gate.finish = resolve; });
  return gate;
});
vi.mock("./screens/Compare", async () => {
  await download.done;
  return { Compare: () => <h1>Compare is here</h1> };
});

const PLAYERS = [["1", "Ja'Marr Chase"], ["2", "Justin Jefferson"]].map(([player_id, player_name]) => ({ player_id, player_name, team: "CIN" }));

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/seasons")) return Response.json({ seasons: [2026, 2025], default: 2026 });
    if (url.includes("/analytics/receivers"))
      return Response.json({ data: PLAYERS.map((p) => ({ ...p, season: 2026, targets: 50, receptions: 30, cushion: 6, separation: 3, catch_pct: 60, air_yards: 9, route_separation_index: 1, cushion_delta: 0 })) });
    if (url.includes("/player-trend/")) return Response.json({ weeks: [] });
    return Response.json({ detail: "Not in this test" }, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(url: string) {
  window.history.replaceState(null, "", url);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BrowserRouter><App /></BrowserRouter>
    </QueryClientProvider>,
  );
}
const menu = (name: string) => within(screen.getByRole("navigation", { name: "Screens" })).getByRole("link", { name });
const address = () => window.location.pathname + window.location.search;
const pause = (ms: number) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));

it("keeps a menu click while the next screen downloads, whatever the old screen still writes", async () => {
  open("/");
  await userEvent.type(await screen.findByRole("searchbox"), "ch");
  await userEvent.click(menu("Compare"));
  await pause(400);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Receivers");
  expect(address()).toBe("/compare");

  // Turning back saves the filter that was dropped on the way out.
  await userEvent.click(menu("Receivers"));
  await waitFor(() => expect(address()).toBe("/?q=ch"));
  await userEvent.click(menu("Compare"));

  // The season belongs to every screen, so the one on its way opens with it.
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Season" }), "2025");
  expect(address()).toBe("/compare?season=2025");

  await act(async () => download.finish());
  expect(await screen.findByRole("heading", { name: "Compare is here" })).toBeTruthy();
  await waitFor(() => expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Season" }).value).toBe("2025"));
  expect(address()).toBe("/compare?season=2025");
});

it("groups the screens under two sections and reopens each where it was left", async () => {
  open("/start-sit?week=5");
  const section = (name: string) => within(screen.getByRole("navigation", { name: "Sections" })).getByRole("link", { name });
  const tabs = () => within(screen.getByRole("navigation", { name: "Screens" })).getAllByRole("link").map((a) => a.textContent);
  expect(within(screen.getByRole("navigation", { name: "Sections" })).getAllByRole("link")).toHaveLength(2);
  expect(section("Fantasy").getAttribute("aria-current")).toBe("true");
  expect(section("Stats").getAttribute("aria-current")).toBeNull();
  expect(tabs()).toEqual(["Start/Sit", "Lineup"]);

  await userEvent.click(section("Stats"));
  expect(address()).toBe("/");
  expect(tabs()).toEqual(["Receivers", "Quarterbacks", "Compare", "Coverage", "Search"]);
  await userEvent.click(menu("Coverage"));
  await waitFor(() => expect(menu("Coverage").getAttribute("aria-current")).toBe("page"));
  await userEvent.click(section("Fantasy"));
  expect(address()).toBe("/start-sit?week=5");
  await userEvent.click(section("Stats"));
  expect(address()).toBe("/coverage");

  await userEvent.click(screen.getByRole("link", { name: "Data status" }));
  expect(address()).toBe("/status");
  await waitFor(() => expect(section("Stats").getAttribute("aria-current")).toBeNull());
  expect(screen.queryByRole("navigation", { name: "Screens" })).toBeNull();
});
