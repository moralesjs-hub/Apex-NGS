import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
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
const CHANCES: Record<string, string> = { "OFFENSIVE ADVANTAGE": "High", NEUTRAL: "Medium", "DEFENSIVE LOCKDOWN": "Low" };
const scheme = (name: string, win: number, rating: string) => ({
  chances: CHANCES[rating],
  scheme: name, projected_separation: 3.4, baseline_diff: 0.4, win_rate: win, leverage_rating: rating,
  coaching_note_for: rating === "OFFENSIVE ADVANTAGE" ? "offense" : "defense", coaching_mandate: `Note on ${name}`,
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
let client: QueryClient;
const show = (url = "/coverage") => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <SeasonContext value={2025}><Coverage /><Where /></SeasonContext>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const checked = () => screen.getAllByRole<HTMLInputElement>("radio").find((r) => r.checked)?.value;
const order = () => screen.getAllByRole<HTMLInputElement>("radio").map((r) => r.value).join("");

describe("Coverage", () => {
  it("opens on the highest index receiver and the toughest coverage", async () => {
    show();
    expect(await screen.findByRole("heading", { name: "Top Index against Cover 4" })).toBeTruthy();
    expect(checked()).toBe("4");
    expect(screen.getByText("Note on Cover 4 (Quarters / Match)")).toBeTruthy();
    expect(screen.queryByText(/LOCKDOWN|ADVANTAGE/)).toBeNull();
    expect(screen.getByRole("button", { name: "Export PDF report" })).toBeTruthy();
    expect(screen.queryByText(/you had selected/)).toBeNull();
  });

  it("says which side the coaching note is for", async () => {
    show("/coverage?cov=1");
    expect(await screen.findByText("For the offense")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: /^Cover 4/ }));
    expect(screen.getByText("For the defense")).toBeTruthy();
    expect(screen.queryByText("For the offense")).toBeNull();
  });

  it("falls back when the URL names an unknown receiver or coverage, and says so for the receiver", async () => {
    show("/coverage?wr=gone&cov=5&order=what");
    expect(await screen.findByRole("heading", { name: "Top Index against Cover 4" })).toBeTruthy();
    expect(screen.getByText("The player you had selected has no 2025 figures, so this is Top Index, who has the most room for the cushion given.")).toBeTruthy();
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

  it("orders by chances, and by number when they are the same", async () => {
    show();
    await screen.findAllByRole("radio");
    await userEvent.click(screen.getByRole("button", { name: "Lowest chances" }));
    expect(order()).toBe("42361");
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

  it("keeps what is loaded when loading it again in the background fails", async () => {
    show();
    await screen.findAllByRole("radio");
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    });
    expect(client.getQueryCache().getAll().every((q) => q.isDisabled() || q.state.status === "error")).toBe(true);
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when a season has no receivers", async () => {
    players = [];
    show();
    expect(await screen.findByText("No receivers or tight ends for 2025")).toBeTruthy();
  });
});

it("shows a change that matches the rounded figures", () => {
  expect(changeFromBaseline(3.47, 2.94)).toBe("+0.6");
  expect(changeFromBaseline(2.55, 3.19)).toBe("−0.7"); // Shown as 2.5 and 3.2.
  expect(changeFromBaseline(2.5, 3)).toBe("−0.5");
  expect(changeFromBaseline(3.01, 2.98)).toBe("no change");
});

it("shows chances in words, as estimates and without a percentage", async () => {
  show("/coverage?wr=a&cov=2");
  expect(await screen.findByRole("radio", { name: /^Cover 2, .*Medium chances\. Estimated separation/, checked: true })).toBeTruthy();
  expect([screen.getAllByText("High").length, screen.getAllByText("Medium").length, screen.getAllByText("Low").length]).toEqual([1, 3, 1]);
  expect(document.body.textContent).not.toMatch(/\d%|win rate|lockdown|advantage/i);
  expect(screen.getByText(/hand-written rules.*not measured results/)).toBeTruthy();
});

it("says which team a traded receiver plays for today, and finds him by it", async () => {
  players = [PLAYERS[1]!, { ...receiver("a", "Josh Downs", 2), team: "IND", now_team: "KC" } as (typeof PLAYERS)[number]];
  show("/coverage");
  const box = await screen.findByRole<HTMLInputElement>("combobox", { name: "Receiver" });
  expect(box.value).toBe("Josh Downs, IND, now\u00a0KC");
  await userEvent.type(box, "chiefs");
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Josh DownsIND, now\u00a0KC"]);
});
