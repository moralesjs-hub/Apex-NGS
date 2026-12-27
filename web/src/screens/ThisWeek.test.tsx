import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Week, WeekGame, WeekTeam } from "../api";
import { favorite, groups, ThisWeek } from "./ThisWeek";

const side = (team: string, extra: Partial<WeekTeam> = {}): WeekTeam => ({
  team, wins: 9, losses: 5, ties: 0, offense_rank: 3, defense_rank: 21, injured: [], ...extra,
});
const game = (id: string, away: WeekTeam, home: WeekTeam, extra: Partial<WeekGame> = {}): WeekGame => ({
  game_id: id, kickoff: "2099-01-04T18:00:00Z", away, home, home_score: null, away_score: null, spread: 2.5, total: 47.5, ...extra,
});
const DONE = game("done", side("HOU"), side("PHI"), { kickoff: "2020-01-02T18:00:00Z", away_score: 17, home_score: 13, spread: -6.5, total: 35.5 });
const AHEAD = game("ahead", side("SF", { injured: [{ name: "George Kittle", position: "TE", status: "Out", injury: "knee" }] }), side("KC"));
const WEEK: Week = { season: 2026, week: 16, current_week: 16, weeks: [15, 16, 17], games: [DONE, AHEAD] };

let answers: Record<string, unknown>;
let asked: string[];
beforeEach(() => {
  asked = [];
  answers = {
    "/api/analytics/week": WEEK,
    "/api/analytics/week?week=15": { ...WEEK, week: 15, games: [DONE] },
    "/api/fantasy/weather?week=16": { week: 16, games: [{ teams: ["KC", "SF"], kind: "cold", text: "12°F, wind 9 mph" }] },
  };
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return url in answers ? Response.json(answers[url]) : Response.json({ detail: "The database is asleep" }, { status: 500 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  return <output data-testid="url">{useLocation().search}</output>;
}
const show = (url = "/this-week") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <ThisWeek /><Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const card = (name: string) => within(screen.getByRole("article", { name }));

describe("This week", () => {
  it("shows the games still to come first, with the line, ranks, weather and who may not play", async () => {
    show();
    const ahead = await screen.findByRole("article", { name: "49ers at Chiefs" });

    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.at(-1)).toBe("Final scores");
    expect(headings[0]).toMatch(/January 4/);
    expect(ahead.textContent).toContain("Line Chiefs by 2.5");
    expect(ahead.textContent).toContain("Total 47.5");
    expect(card("49ers at Chiefs").getAllByText("Offense 3rd")).toHaveLength(2);
    expect(await card("49ers at Chiefs").findByText("12°F, wind 9 mph")).toBeTruthy();
    expect(card("49ers at Chiefs").getByText("1 player out or in doubt")).toBeTruthy();
    expect(card("49ers at Chiefs").getByText(/George Kittle/).textContent).toContain("TE, 49ers. Out (knee)");
  });

  it("gives a finished game its score and how the line came out, without ranks", async () => {
    show();
    await screen.findByRole("article", { name: "Texans at Eagles" });

    const done = screen.getByRole("article", { name: "Texans at Eagles" });
    expect(done.textContent).toContain("Final");
    expect(done.textContent).toContain("Line was Texans by 6.5");
    expect(done.textContent).toContain("Total 35.5, scored 30");
    expect(within(done).queryByText(/Offense/)).toBeNull();
  });

  it("links each team to its page", async () => {
    show();

    const link = await screen.findByRole("link", { name: "49ers" });
    expect(link.getAttribute("href")).toBe("/teams?team=SF");
  });

  it("goes to another week, which the address keeps, and back to this one", async () => {
    show();
    await screen.findByRole("article", { name: "49ers at Chiefs" });

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "15");

    expect(await screen.findByRole("heading", { name: "Week 15" })).toBeTruthy();
    expect(screen.getByTestId("url").textContent).toBe("?week=15");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "16");
    expect(screen.getByTestId("url").textContent).toBe("");
  });

  it("asks for no forecast once every game has started", async () => {
    show("/this-week?week=15");
    await screen.findByRole("article", { name: "Texans at Eagles" });

    expect(asked.filter((url) => url.includes("weather"))).toEqual([]);
  });

  it("says when there are no games yet, and offers another try on a failure", async () => {
    answers["/api/analytics/week"] = { season: null, week: null, current_week: null, weeks: [], games: [] };
    show();
    expect(await screen.findByText("No games yet")).toBeTruthy();

    cleanup();
    delete answers["/api/analytics/week"];
    show();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the line and the order", () => {
  it("names the favorite", () => {
    expect([favorite(AHEAD), favorite(DONE), favorite({ ...AHEAD, spread: 0 }), favorite({ ...AHEAD, spread: null })])
      .toEqual(["Chiefs by 2.5", "Texans by 6.5", "Even", null]);
  });

  it("keeps a finished week in the order it was played", () => {
    expect(groups([DONE]).map(([, games]) => games.map((g) => g.game_id))).toEqual([["done"]]);
    expect(groups([DONE])[0]![0]).toMatch(/January 2/);
  });
});
