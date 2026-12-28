import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { finishToday } from "./goLong/testing";
import { POSITIONS } from "./positions";

const receiver = (player_id: string, player_name: string, position: string | null, rsi: number) => ({
  player_id, player_name, position, team: "CIN", season: 2026, targets: 50, receptions: 30, cushion: 6, separation: 3, catch_pct: 60,
  air_yards: 9, route_separation_index: rsi, cushion_delta: 0,
});
const RECEIVERS = [receiver("w", "Ja'Marr Chase", "WR", 1), receiver("t", "Trey McBride", "TE", 2), receiver("n", "New Guy", null, 0.5)];
const corner = (player_id: string, player_name: string, passes_defended: number, rating_allowed: number) => ({
  player_id, player_name, team: "CLE", season: 2026, passes_defended, rating_allowed, def_interceptions: 1, completion_allowed_pct: 50,
  yards_per_target_allowed: 6, yards_allowed_per_game: 40, targets_allowed: 50, tackles: 40, snaps: 800,
});

beforeEach(() => {
  finishToday();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/seasons")) return Response.json({ seasons: [2026], default: 2026 });
    if (url.includes("/analytics/receivers")) return Response.json({ data: RECEIVERS });
    if (url.includes("/positions/cb/")) return Response.json({ weeks: [{ week: 1, yards_allowed: 40, targets_allowed: 1 }, { week: 2, yards_allowed: null, targets_allowed: null }], seasons: [] });
    if (url.includes("/positions/cb")) return Response.json({ data: [corner("1", "Denzel Ward", 19, 53), corner("2", "Clark Phillips", 5, 30)] });
    if (url.includes("/positions/")) return Response.json({ data: [] });
    if (url.includes("/player-trend/")) return Response.json({ weeks: [] });
    return Response.json({ detail: "Not in this test" }, { status: 404 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(url: string) {
  window.history.replaceState(null, "", url);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BrowserRouter><App /></BrowserRouter>
    </QueryClientProvider>,
  );
}
const address = () => window.location.pathname + window.location.search;
const positions = () => screen.getByRole("navigation", { name: "Positions" });
const pick = (name: string) => userEvent.click(within(positions()).getByRole("link", { name }));
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

it("groups every position, and reopens Players on the last one", async () => {
  open("/receivers");
  await heading("Wide receivers");
  const groups = within(positions()).getAllByRole("group").map((g) => [g.getAttribute("aria-label"), within(g).getAllByRole("link").length]);
  expect(groups).toEqual([["Offense", 4], ["Defense", 5], ["Special teams", 2]]);
  expect(new Set(POSITIONS.map((p) => p.path)).size).toBe(11);

  await pick("CB, cornerbacks");
  await heading("Cornerbacks");
  await userEvent.click(await screen.findByRole("button", { name: "Clark Phillips" }));
  expect(address()).toBe("/cornerbacks?player=2");
  await waitFor(() => expect(document.title).toBe("Clark Phillips | Apex-NGS"));
  await pick("K, kickers");
  expect(address()).toBe("/kickers"); // one position's player means nothing to another
  expect(await screen.findByText(/one of the next updates/)).toBeTruthy();
  await pick("CB, cornerbacks");
  expect(address()).toBe("/cornerbacks?player=2");

  const menu = screen.getByRole("navigation", { name: "Screens" });
  await userEvent.click(within(menu).getByRole("link", { name: "Coverage" }));
  await waitFor(() => expect(screen.queryByRole("navigation", { name: "Positions" })).toBeNull());
  await userEvent.click(within(menu).getByRole("link", { name: "Players" }));
  expect(address()).toBe("/cornerbacks?player=2");
});

it("shows a position's figures, with the lowest rating allowed as a lead", async () => {
  open("/cornerbacks");
  const leaders = within(await screen.findByRole("list", { name: /Leaders/ })).getAllByRole("button").map((b) => b.textContent);
  expect(leaders).toEqual(["Most passes defended Denzel Ward 19", "Lowest rating allowed Clark Phillips 30.0"]);
  // A game that isn't charted yet is a gap.
  expect((await screen.findAllByRole("img", { name: /^Week/ })).map((p) => p.getAttribute("aria-label"))).toEqual(["Week 1: 40.0 yards, 1 target"]);
});

it("keeps tight ends apart from wide receivers, and sends older links to one to his page", async () => {
  open("/receivers");
  expect(await screen.findByText("2 wide receivers")).toBeTruthy();
  cleanup();

  open("/receivers?wr=t&season=2026");
  await heading("Tight ends");
  expect(address()).toBe("/tight-ends?season=2026&player=t");
  expect(screen.getByText("1 tight ends")).toBeTruthy();
  cleanup();

  // Coverage leaves him in the address, which must not make Wide receivers impossible to open.
  open("/tight-ends?wr=t");
  await heading("Tight ends");
  await pick("WR, wide receivers");
  await heading("Wide receivers");
  await waitFor(() => expect(address()).toBe("/receivers"));
});
