import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SeasonContext } from "../state";
import { changeFromBaseline, Coverage } from "./Coverage";

const receiver = (id: string, name: string, rsi: number) => ({
  player_id: id, player_name: name, team: "AAA", season: 2025, targets: 80, receptions: 50, cushion: 6, separation: 3,
  catch_pct: 60, air_yards: 9, route_separation_index: rsi, cushion_delta: -3,
});
const PLAYERS = [receiver("a", "Low Index", 0.5), receiver("b", "Top Index", 1.2)];
const scheme = (name: string, win: number, rating: string) => ({
  scheme: name, projected_separation: 3.4, baseline_diff: 0.4, win_rate: win, leverage_rating: rating, coaching_mandate: `Note on ${name}`,
});
const SCHEMES = [
  scheme("Cover 1 (Press-Man)", 70, "OFFENSIVE ADVANTAGE"),
  scheme("Cover 2 (Two-High Zone)", 55, "NEUTRAL"),
  scheme("Cover 3 (Single-High Zone)", 60, "NEUTRAL"),
  scheme("Cover 4 (Quarters / Match)", 41, "DEFENSIVE LOCKDOWN"),
  scheme("Cover 6 (Split Field)", 58, "NEUTRAL"),
];

let failMatchup = false;
let players = PLAYERS;
beforeEach(() => {
  failMatchup = false;
  players = PLAYERS;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/receivers")) return Response.json({ data: players });
    if (failMatchup) return Response.json({ detail: "Projection broke" }, { status: 500 });
    const id = /simulation\/(\w+)/.exec(url)?.[1];
    const p = PLAYERS.find((r) => r.player_id === id)!;
    return Response.json({ ...p, baseline_separation: 3, baseline_cushion: 6, schemes: SCHEMES });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  return <output data-testid="url">{useLocation().search}</output>;
}
const show = (url = "/coverage") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <SeasonContext value={2025}><Coverage /><Where /></SeasonContext>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const checked = () => screen.getAllByRole<HTMLInputElement>("radio").find((r) => r.checked)?.value;
const order = () => screen.getAllByRole<HTMLInputElement>("radio").map((r) => r.value).join("");

describe("Coverage", () => {
  it("opens on the highest index receiver and the toughest coverage", async () => {
    show();
    expect(await screen.findByRole("heading", { name: "Top Index against Cover 4" })).toBeTruthy();
    expect(checked()).toBe("4");
    expect(screen.getByText("Note on Cover 4 (Quarters / Match)")).toBeTruthy();
    expect(screen.queryByText(/LOCKDOWN|ADVANTAGE/)).toBeNull();
    expect(screen.getByRole("link", { name: "Export PDF report" }).getAttribute("href")).toBe("/api/scout/export-pdf/b?season=2025");
  });

  it("falls back when the URL names an unknown receiver or coverage", async () => {
    show("/coverage?wr=gone&cov=5&order=what");
    expect(await screen.findByRole("heading", { name: "Top Index against Cover 4" })).toBeTruthy();
    expect(order()).toBe("12346");
  });

  it("honours the URL and moves with the arrow keys", async () => {
    show("/coverage?wr=a&cov=2");
    await screen.findByRole("heading", { name: "Low Index against Cover 2" });
    screen.getByRole("radio", { name: /^Cover 2/ }).focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(checked()).toBe("3");
    expect(screen.getByTestId("url").textContent).toBe("?wr=a&cov=3");
  });

  it("orders by win rate", async () => {
    show();
    await screen.findAllByRole("radio");
    await userEvent.click(screen.getByRole("button", { name: "Lowest win rate" }));
    expect(order()).toBe("42631");
    expect(screen.getByTestId("url").textContent).toBe("?order=win");
  });

  it("explains a failed projection and recovers on retry", async () => {
    failMatchup = true;
    show();
    await screen.findByText("Projection broke");
    failMatchup = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findAllByRole("radio")).length).toBe(5);
  });

  it("says when a season has no receivers", async () => {
    players = [];
    show();
    expect(await screen.findByText("No receivers for 2025")).toBeTruthy();
  });
});

it("shows a change that matches the rounded figures", () => {
  expect(changeFromBaseline(3.47, 2.94)).toBe("+0.6");
  expect(changeFromBaseline(2.55, 3.19)).toBe("−0.7"); // Shown as 2.5 and 3.2.
  expect(changeFromBaseline(2.5, 3)).toBe("−0.5");
  expect(changeFromBaseline(3.01, 2.98)).toBe("no change");
});

it("labels win rates as estimates", async () => {
  show("/coverage?wr=a&cov=2");
  expect(await screen.findByRole("radio", { name: /Estimated win rate \d+ percent/, checked: true })).toBeTruthy();
  expect(screen.getByText("Estimated win rate")).toBeTruthy();
  expect(screen.getByText(/hand-written rules.*not measured results/)).toBeTruthy();
});
