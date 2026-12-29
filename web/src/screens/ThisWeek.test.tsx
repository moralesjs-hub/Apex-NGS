import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Watched, Week, WeekGame, WeekTeam } from "../api";
import { ThisWeek } from "./ThisWeek";

const side = (team: string, extra: Partial<WeekTeam> = {}): WeekTeam => ({
  team, wins: 9, losses: 5, ties: 0, offense_rank: null, defense_rank: null, injured: [], watch: [], ...extra,
});
const game = (id: string, away: WeekTeam, home: WeekTeam, extra: Partial<WeekGame> = {}): WeekGame => ({
  game_id: id, kickoff: "2099-01-04T18:00:00Z", neutral: false, away, home, home_score: null, away_score: null, spread: 2.5, total: 47.5, leaders: null, ...extra,
});
const led = (player_id: string, name: string, position: string, team: string, yards: number, tds: number) => ({ player_id, name, position, team, yards, tds });

const PURDY: Watched = { player_id: "purdy", name: "Brock Purdy", position: "QB", figures: { yards: 3476, tds: 32, interceptions: 6, cpoe: 4.1 } };
const KITTLE: Watched = { player_id: "kittle", name: "George Kittle", position: "TE", figures: { yards: 762, tds: 1, separation: null } };
const WALKER: Watched = { player_id: "walker", name: "Kenneth Walker III", position: "RB", figures: { yards: 1104, tds: 10, over_expected_per_carry: null } };
const DONE = game("done", side("HOU", { wins: 6, losses: 9 }), side("PHI"), {
  kickoff: "2020-01-02T18:00:00Z", away_score: 17, home_score: 13, spread: -6.5, total: 35.5,
  leaders: {
    passing: { ...led("stroud", "C.J. Stroud", "QB", "HOU", 201, 1), interceptions: 1 },
    receiving: { ...led("smith", "DeVonta Smith", "WR", "PHI", 90, 0), receptions: 6 },
    running: { ...led("barkley", "Saquon Barkley", "RB", "PHI", 77, 1), carries: 19 },
  },
});
const AHEAD = game("ahead", side("SF", {
  wins: 13, losses: 1, offense_rank: 1, defense_rank: 7, watch: [PURDY, KITTLE],
  injured: [
    { player_id: "kittle", name: "George Kittle", position: "TE", status: "Questionable", injury: "knee" },
    { player_id: "evans", name: "Mike Evans", position: "WR", status: "Out", injury: null },
  ],
}), side("KC", { offense_rank: 7, defense_rank: 3, watch: [WALKER] }));
const LATER = game("later", side("NYG"), side("DET"), { kickoff: "2099-01-05T18:00:00Z", total: null });
const WEEK: Week = {
  season: 2026, week: 16, current_week: 16, weeks: [15, 16, 17].map((week) => ({ week, round: null })), updated_at: "2026-12-27T19:56:05Z", headline: "ahead",
  games: [DONE, AHEAD, LATER], everyone: { QB: Array.from({ length: 11 }, (_, i) => ({ yards: 300 * i, tds: i, interceptions: i, cpoe: i - 5 })), RB: [], WR: [], TE: [] },
};
const GAMES = "/api/analytics/history/games?after=2025";

let answers: Record<string, unknown>;
let asked: string[];
let scrolled: string[];
beforeEach(() => {
  asked = [];
  scrolled = [];
  answers = {
    "/api/analytics/week": WEEK,
    "/api/analytics/week?week=15": { ...WEEK, week: 15, headline: "done", games: [DONE] },
    "/api/fantasy/weather?week=16": { week: 16, games: [{ teams: ["KC", "SF"], kind: "cold", text: "12°F, wind 9 mph" }] },
    [GAMES]: { through: 2026, columns: ["season", "week", "type", "date", "away", "away_score", "home", "home_score", "neutral"], rows: [
      [2026, 3, "REG", "2026-09-27", "KC", 10, "SF", 24, false], [2026, 16, "REG", "2026-12-27", "SF", 3, "KC", 0, false],
    ] },
  };
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const answer = await answers[url];
    return answer ? Response.json(answer) : Response.json({ detail: "The database is asleep" }, { status: 500 });
  });
  vi.stubGlobal("scrollBy", vi.fn());
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.getAttribute("aria-label")!); };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function Where() {
  return <output data-testid="url">{useLocation().search}</output>;
}
/** The last address is the one on screen, and the ones before it are what Back goes to. */
const show = (...addresses: string[]) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={addresses.length ? addresses : ["/this-week"]}>
        <ThisWeek /><Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const address = () => screen.getByTestId("url").textContent;
const card = (name: string) => screen.findByRole("article", { name });
const opener = (name: string) => screen.getByRole("button", { name: new RegExp(`^(More|Less) about ${name}$`) });
const isOpen = (name: string) => opener(name).getAttribute("aria-expanded") === "true";
const menu = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Week" });
/** Lets every answer arrive. */
const settle = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 20); }));

describe("a week", () => {
  it("has the games still to come first, one of them named at the top, and says how fresh the scores are", async () => {
    show();
    await card("49ers at Chiefs");

    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Sunday, January 4", "Monday, January 5", "Final scores"]);
    expect(screen.getByText(/^One to watch/).textContent).toBe("One to watch: 49ers at Chiefs, 13-1 against 9-5.");
    expect(screen.getByText(/^Scores last updated \w+, Dec 2\d/)).toBeTruthy();
    expect(screen.queryByText("Neutral field")).toBeNull();
  });

  it("is another one when the menu says so, which the address keeps, and this one without it", async () => {
    show("/this-week?team=SF");
    await card("49ers at Chiefs");

    await userEvent.selectOptions(menu(), "15");

    expect(await screen.findByRole("heading", { name: "Week 15" })).toBeTruthy();
    expect(address()).toBe("?week=15");
    expect(screen.getByText(/^Game of the week/).textContent).toBe("Game of the week: Texans at Eagles, 17-13.");
    expect(screen.queryByText(/last updated/)).toBeNull();
    await userEvent.selectOptions(menu(), "16");
    expect(address()).toBe("");
  });

  it("stays chosen in the menu while its games load", async () => {
    let arrive = (_: unknown) => {};
    const week = answers["/api/analytics/week?week=15"];
    answers["/api/analytics/week?week=15"] = new Promise((resolve) => { arrive = resolve; });
    show();
    await card("49ers at Chiefs");

    await userEvent.selectOptions(menu(), "15");

    expect(menu().value).toBe("15");
    arrive(week);
    expect(await screen.findByRole("heading", { name: "Week 15" })).toBeTruthy();
    expect(menu().value).toBe("15");
  });

  it.each(["abc", "-1", "1e1", "160"])("is this week for ?week=%s", async (week) => {
    show(`/this-week?week=${week}`);

    expect(await card("49ers at Chiefs")).toBeTruthy();
    expect(asked[0]).toBe("/api/analytics/week");
  });

  it("asks again when the fan comes back later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    show();
    await card("49ers at Chiefs");
    const comeBack = () => fireEvent(document, new Event("visibilitychange", { bubbles: true }));
    const times = () => asked.filter((url) => url === "/api/analytics/week").length;

    comeBack();
    await settle();
    expect(times()).toBe(1);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    comeBack();
    await settle();
    expect(times()).toBe(2);
  });

  it("asks for no forecast once every game has started", async () => {
    show("/this-week?week=15");
    await card("Texans at Eagles");

    expect(asked.filter((url) => url.includes("weather"))).toEqual([]);
  });

  it("goes on with the playoffs, which have no forecast and leave the records as they were", async () => {
    const weeks = [...WEEK.weeks, { week: 22, round: "SB" as const }];
    answers["/api/analytics/week"] = { ...WEEK, week: 22, current_week: 22, weeks, headline: null, games: [{ ...AHEAD, neutral: true }] };
    show();
    const final = await card("49ers vs Chiefs");

    expect(screen.getByRole("heading", { name: "Super Bowl" })).toBeTruthy();
    expect(within(menu()).getByRole("option", { name: "Super Bowl (now)" })).toBeTruthy();
    expect(within(final).getByText("Neutral field")).toBeTruthy();
    expect(screen.getByText(/^Records are from the regular season/)).toBeTruthy();
    expect(asked.filter((url) => url.includes("weather"))).toEqual([]);
  });

  it("says when there are no games yet, and offers another try on a failure", async () => {
    answers["/api/analytics/week"] = { ...WEEK, season: null, week: null, current_week: null, weeks: [], updated_at: null, headline: null, games: [] };
    show();
    expect(await screen.findByText("No games yet")).toBeTruthy();

    cleanup();
    delete answers["/api/analytics/week"];
    show();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("a game", () => {
  it("has the matchup and the line, and the rest on a tap", async () => {
    show();
    const ahead = await card("49ers at Chiefs");
    expect(ahead.textContent).toContain("49ers13-1atChiefs9-5The 49ers have the league's best offense, the Chiefs its 3rd best defense.Chiefs favored by 2.5");
    expect(within(ahead).queryByRole("link")).toBeNull();
    expect(asked).not.toContain(GAMES);

    await userEvent.click(opener("49ers at Chiefs"));

    expect(within(ahead).getByText("Expected points, both teams: 47.5")).toBeTruthy();
    expect(within(ahead).getAllByRole("listitem").slice(0, 4).map((li) => li.textContent)).toEqual(["49ers offense1st", "Chiefs defense3rd", "Chiefs offense7th", "49ers defense7th"]);
    expect([...ahead.querySelectorAll<HTMLElement>("[data-side]")].map((bar) => `${bar.dataset.side} ${bar.style.width}`))
      .toEqual(["offense 100%", "defense 93.75%", "offense 81.25%", "defense 81.25%"]);
    expect(await within(ahead).findByText("12°F, wind 9 mph")).toBeTruthy();
    expect(address()).toBe("?team=KC");
    expect(scrolled).toEqual([]); // it stays where it was tapped
  });

  it("names who to watch and who may not play, with links to this season", async () => {
    show("/this-week?season=2024&team=SF");
    const ahead = within(await card("49ers at Chiefs"));

    expect(ahead.getAllByRole("link", { name: "George Kittle" })[0]!.closest("li")!.textContent).toBe("George KittleTE, questionable762 yards, 1 touchdown");
    expect(ahead.getByRole("link", { name: "Brock Purdy" }).closest("li")!.textContent)
      .toBe("Brock PurdyQB3,476 yards, 32 touchdowns, 6 interceptionsPlenty of yards, and he hits throws that usually fall incomplete.");
    expect(ahead.getByRole("link", { name: "Kenneth Walker III" }).closest("li")!.textContent).toBe("Kenneth Walker IIIRB1,104 rushing yards, 10 touchdowns");
    expect(ahead.getByRole("link", { name: "Mike Evans" }).closest("li")!.textContent).toBe("Mike Evans WR, 49ers. Out");
    expect(ahead.getByText("Only quarterbacks, running backs, receivers and tight ends.")).toBeTruthy();
    const goes = (name: string) => ahead.getAllByRole("link", { name })[0]!.getAttribute("href");
    expect([goes("Brock Purdy"), goes("49ers this season"), goes("Chiefs since 1999")])
      .toEqual(["/quarterbacks?season=2026&qb=purdy", "/teams?season=2026&team=SF", "/history?team=KC"]);
  });

  it("has the last meetings before it, and says if this season's are missing", async () => {
    show("/this-week?team=SF");
    const ahead = within(await card("49ers at Chiefs"));
    expect(await ahead.findByText("Sep 27, 2026: 49ers 24, Chiefs 10")).toBeTruthy();
    expect(await ahead.findByText("The Chiefs won 4 of the last 5.")).toBeTruthy();
    expect(ahead.queryByText(/Dec 27, 2026/)).toBeNull();

    cleanup();
    delete answers[GAMES];
    show("/this-week?team=SF");
    expect(await screen.findByText("Games of this season didn't load, so they are missing here.")).toBeTruthy();
    expect(screen.getByText("Oct 20, 2024: Chiefs 28, 49ers 18")).toBeTruthy();
  });

  it("has its score when it is over, whether the favorite won, and who did it", async () => {
    show("/this-week?team=HOU");
    const done = await card("Texans at Eagles");

    expect(done.textContent).toContain("Final, Thu, Jan 2Texans6-917atEagles9-513The Texans were favored by 6.5 and won by 4.");
    expect(within(done).getAllByRole("listitem").slice(0, 3).map((li) => li.textContent)).toEqual([
      "C.J. StroudQB, TexansPassing: 201 yards, 1 touchdown, 1 interception",
      "DeVonta SmithWR, EaglesReceiving: 90 yards, 6 catches",
      "Saquon BarkleyRB, EaglesRunning: 77 yards, 1 touchdown, 19 runs",
    ]);
    expect(within(done).getByText("Expected points, both teams: 35.5. They scored 30.")).toBeTruthy();
    expect(within(done).queryByText("How they match up")).toBeNull();
  });

  it("has no forecast before there is one, or once it has started", async () => {
    for (const [kickoff, kind] of [[AHEAD.kickoff, "later"], ["2020-01-01T18:00:00Z", "cold"]]) {
      answers["/api/analytics/week"] = { ...WEEK, games: [{ ...AHEAD, kickoff }, LATER] };
      answers["/api/fantasy/weather?week=16"] = { week: 16, games: [{ teams: ["KC", "SF"], kind, text: "12°F" }] };
      show("/this-week?team=SF");
      await settle();
      expect(asked.at(-1)).toBe("/api/fantasy/weather?week=16");
      expect([isOpen("49ers at Chiefs"), screen.queryByText("12°F")]).toEqual([true, null]);
      cleanup();
    }
  });

  it("says that the score is still to come once it has started", async () => {
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    answers["/api/analytics/week"] = { ...WEEK, games: [{ ...AHEAD, kickoff: ago(1) }, { ...LATER, kickoff: ago(6) }] };
    show();

    expect((await card("49ers at Chiefs")).textContent).toContain("Underway, score to come");
    expect((await card("Giants at Lions")).textContent).toContain("Played, score to come");
  });
});

describe("a link to one game", () => {
  it("opens it and brings it into view", async () => {
    answers["/api/analytics/week?week=16"] = WEEK;
    show("/this-week?week=16&team=SF");
    await card("49ers at Chiefs");

    expect([isOpen("49ers at Chiefs"), isOpen("Giants at Lions")]).toEqual([true, false]);
    expect(scrolled).toEqual(["49ers at Chiefs"]);
  });

  it("is what the address becomes, so only one is open", async () => {
    show("/this-week?team=SF");
    await card("49ers at Chiefs");

    await userEvent.click(opener("Giants at Lions"));
    expect([address(), isOpen("49ers at Chiefs"), isOpen("Giants at Lions")]).toEqual(["?team=DET", false, true]);
    await userEvent.click(screen.getByRole("link", { name: "49ers at Chiefs" }));
    expect([isOpen("49ers at Chiefs"), isOpen("Giants at Lions")]).toEqual([true, false]);
    expect(scrolled).toEqual(["49ers at Chiefs", "49ers at Chiefs"]);
    await userEvent.click(opener("49ers at Chiefs"));
    expect([address(), isOpen("49ers at Chiefs")]).toEqual(["", false]);
  });

  it("leaves the place on the page to the browser after Back", async () => {
    show("/teams", "/this-week?team=SF");
    await card("49ers at Chiefs");

    expect([isOpen("49ers at Chiefs"), scrolled]).toEqual([true, []]);
  });

  it("says if the team has no game", async () => {
    show("/this-week?team=CHI");
    await waitFor(() => expect(screen.getByText("The Bears have no game here.")).toBeTruthy());

    cleanup();
    show("/this-week?team=constructor");
    await card("49ers at Chiefs");
    expect(screen.queryByText(/no game here/)).toBeNull();
  });
});
