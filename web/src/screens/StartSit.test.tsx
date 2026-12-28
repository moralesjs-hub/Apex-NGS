import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { finishToday } from "../goLong/testing";
import type { FantasyStatus, Pick, PickPlayer, TrackRecord } from "../fantasy";
import { choose, parseSlots } from "./StartSit";
import { inFull, suggestQuestions } from "./StartSitAsk";
import { outcome, verdict } from "./StartSitPick";
import { firstGrade } from "./StartSitRecord";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const roster = [
  { player_id: "c", player_name: "Ja'Marr Chase", position: "WR", team: "CIN" },
  { player_id: "j", player_name: "Justin Jefferson", position: "WR", team: "MIN" },
  { player_id: "k", player_name: "Travis Kelce", position: "TE", team: "KC" },
];
const player = (id: string, over: Partial<PickPlayer> = {}): PickPlayer => ({
  ...roster.find((p) => p.player_id === id)!,
  opponent: "BAL", home: false, kickoff: "2026-12-27T18:00:00Z", points: 10, season_average: 9, recent: null, status: "ok", note: null, actual: null, ...over,
});
const makePick = (over: Partial<Pick> = {}): Pick => ({
  season: 2026, week: 16, scoring: "ppr", upcoming: true, pick: "c", runner_up: "j", label: "Lean", chance: 60.3,
  headline: "Start Ja'Marr Chase", notice: null, reasons: ["More targets."], other_side: ["Better matchup."], would_change: ["An injury."],
  players: [player("c", { points: 18.4 }), player("j", { points: 16.1 })], ...over,
});
const record: TrackRecord = {
  scoring: "ppr", graded: 0, formula_right: 0, average_right: 0, waiting: 0, picks: [],
  accuracy: {
    seasons: [2024, 2025, 2026], pairs: 1000, close_pairs: 400, formula: 64, average: 62, formula_close: 58, average_close: 54,
    labels: { "Toss-up": 52, Lean: 60, Good: 70, Strong: 80 }, by_season: {},
  },
};

let status: FantasyStatus;
let pick: (body: { player_ids: string[]; week: number | null; scoring: string }) => Response;
let seasons: () => Response;
const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (url === "/api/fantasy/status") return json(status);
  if (url === "/api/fantasy/players") return json({ players: roster, examples: [["j", "k"], ["c", "gone"]] });
  if (url.startsWith("/api/fantasy/track-record")) return json(record);
  if (url === "/api/fantasy/pick") return pick(body);
  if (url === "/api/system/status") return json({ seasons: [2025], indexed_dossiers: {}, ai_configured: false, ai_model: "a" });
  return seasons();
});
const sent = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url === `/api/fantasy/${path}`).map(([, init]) => JSON.parse(String(init?.body)));

beforeAll(() => {
  // jsdom has no way to open a dialog.
  HTMLDialogElement.prototype.show = HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => {
  status = {
    loaded: true, season: 2026, week: 16, updated_at: "2026-12-26T02:00:00Z",
    weeks: [{ week: 5, upcoming: false }, { week: 16, upcoming: true }],
  };
  pick = (body) => json(makePick({ week: body.week ?? 16, scoring: body.scoring as Pick["scoring"] }));
  seasons = () => json({ seasons: [2025, 2026], default: 2026 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  window.localStorage.clear();
  finishToday();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let url: URLSearchParams;
let navigate: NavigateFunction;
function Url() {
  url = new URLSearchParams(useLocation().search);
  navigate = useNavigate();
  return null;
}
function open(search = "") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/start-sit${search}`]}><App /><Url /></MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const headline = () => screen.findByRole("heading", { name: "Start Ja'Marr Chase" });

it("shows the pick from the URL, asks the API once and completes the URL for sharing", async () => {
  open("?p=c,j");
  await headline();
  expect(screen.getByText("Lean: picks like this have outscored the other player 60% of the time")).toBeTruthy();
  expect(screen.getByText(/one player against one other/)).toBeTruthy();
  await waitFor(() => expect(url.get("week")).toBe("16"));
  expect(url.get("scoring")).toBe("ppr");
  expect(sent("pick")).toEqual([{ player_ids: ["c", "j"], week: null, scoring: "ppr" }]);
  expect(screen.getByRole("img", { name: /18\.4.*16\.1.*2\.3 points apart/ })).toBeTruthy();
});

it("picks by itself once two players are chosen", async () => {
  const user = open();
  await user.click(await screen.findByRole("combobox", { name: "Player one" }));
  await user.keyboard("chase{Enter}");
  expect(await screen.findByText(/Choose one more player/)).toBeTruthy();
  expect(sent("pick")).toEqual([]);
  await user.click(screen.getByRole("combobox", { name: "Player two" }));
  await user.keyboard("jefferson{Enter}");
  await headline();
  await waitFor(() => expect(url.get("p")).toBe("c,j"));
});

it("works without Next Gen Stats data and hides the season switch", async () => {
  seasons = () => json({ detail: "down" }, 500);
  open("?p=c,j");
  await headline();
  cleanup();
  seasons = () => json({ seasons: [2025, 2026], default: 2026 });
  open("?p=c,j");
  await headline();
  expect(screen.queryByRole("combobox", { name: "Season" })).toBeNull();
});

it("names an excluded player and the reason, and doesn't claim odds without a comparison", async () => {
  pick = () => json(makePick({
    runner_up: null, label: null, chance: null, other_side: [], would_change: [],
    players: [player("c"), player("k", { status: "out", note: "Ruled out (ankle)", points: null })],
  }));
  open("?p=c,k");
  await headline();
  expect(within(screen.getByRole("list", { name: "Player status" })).getByText(/Ruled out \(ankle\)/)).toBeTruthy();
  expect(screen.getByRole("row", { name: /Travis Kelce.*Ruled out \(ankle\)/ })).toBeTruthy();
  expect(screen.queryByText(/% of the time/)).toBeNull();
});

it("marks a past week as a replay with the points scored", async () => {
  pick = () => json(makePick({
    week: 5, upcoming: false, players: [player("c", { points: 18.4, actual: 12.4 }), player("j", { points: 16.1, actual: 24.9 })],
  }));
  const user = open("?p=c,j&week=5");
  await headline();
  expect(screen.getByText("Replay of week 5.")).toBeTruthy();
  expect(screen.getByText("Wrong: Justin Jefferson outscored Ja'Marr Chase, 24.9 to 12.4.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Go to week 16" }));
  await waitFor(() => expect(url.get("week")).toBe("16"));
});

it("falls back to the current week when the asked one isn't there, and says so", async () => {
  open("?p=c,j&week=30");
  await headline();
  await waitFor(() => expect(url.get("scoring")).toBe("ppr"));
  expect(screen.getByText("Week 30 isn't available, so this shows week 16.")).toBeTruthy();
});

it("prefers the scoring in the URL over the remembered one, and remembers a change", async () => {
  window.localStorage.setItem("apex-ngs.scoring", "half");
  open("?p=c,j&scoring=standard");
  await headline();
  expect(sent("pick")[0].scoring).toBe("standard");
  cleanup();
  const user = open("?p=c,j");
  await headline();
  expect(sent("pick").at(-1).scoring).toBe("half");
  await user.click(screen.getByRole("button", { name: "PPR" }));
  expect(window.localStorage.getItem("apex-ngs.scoring")).toBe("ppr");
  await waitFor(() => expect(url.get("scoring")).toBe("ppr"));
});

it("works when storage is blocked", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  const user = open("?p=c,j");
  await headline();
  await user.click(screen.getByRole("button", { name: "Standard" }));
  await waitFor(() => expect(sent("pick").at(-1).scoring).toBe("standard"));
});

it("adds a picker with focus in it, and removes one", async () => {
  const user = open("?p=c,j");
  await headline();
  await user.click(screen.getByRole("button", { name: "Add another player" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Player three" })));
  await user.keyboard("kelce{Enter}");
  await waitFor(() => expect(url.get("p")).toBe("c,j,k"));
  await user.click(screen.getByRole("button", { name: "Remove Ja'Marr Chase" }));
  await waitFor(() => expect(url.get("p")).toBe("j,k"));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add another player" }));
});

it("tells a developer how to load data, and visitors only to try again", async () => {
  status = { ...status, loaded: false, season: null, week: null, weeks: [] };
  open();
  expect(await screen.findByText("python -m src.fantasy.ingest")).toBeTruthy();
  cleanup();
  vi.stubEnv("DEV", false);
  open();
  expect((await screen.findByRole("alert")).textContent).toBe("Fantasy data isn't loaded yetTry again in a few minutes.Try again");
  vi.unstubAllEnvs();
});

it("shows what the API said about an unknown player, and retries only what can recover", async () => {
  pick = () => json({ detail: "We don't have data for one of those players." }, 404);
  open("?p=c,zz");
  expect(await screen.findByText("We don't have data for one of those players.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  cleanup();
  pick = () => json({ detail: "Busy." }, 500);
  const user = open("?p=c,j");
  await screen.findByText("Busy.");
  pick = () => json(makePick());
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await headline();
});

it("reads slots from any URL, and trades places instead of repeating a player", () => {
  expect(parseSlots(null)).toEqual(["", ""]);
  expect(parseSlots("a,a,b,c,d")).toEqual(["a", "", "b", "c"]);
  expect(choose(["a", "b"], 1, "a")).toEqual(["b", "a"]);
  expect(choose(["a", ""], 1, "b")).toEqual(["a", "b"]);
});

it("offers only examples whose players are both in the list", async () => {
  const user = open();
  const examples = await screen.findByRole("group", { name: "Examples" });
  expect(within(examples).getAllByRole("button").map((b) => b.textContent)).toEqual(["Justin Jefferson or Travis Kelce"]);
  await user.click(within(examples).getByRole("button"));
  await waitFor(() => expect(sent("pick").at(-1).player_ids).toEqual(["j", "k"]));
  await act(async () => navigate(-1));
  expect(url.get("p")).toBeNull();
  expect(await screen.findByRole("group", { name: "Examples" })).toBeTruthy();
});

it("shows the API's own reason for a missing percentage, with or without a label", async () => {
  const notice = "Travis Kelce has not played since week 9, so he is ranked last.";
  pick = () => json(makePick({ label: "Lean", chance: null, notice }));
  open("?p=c,j");
  const texts = async () => [...(await headline()).parentElement!.children].map((e) => e.textContent);
  expect(await texts()).toEqual(["Start Ja'Marr Chase", `Lean. ${notice}`]);
  cleanup();
  pick = () => json(makePick({ label: null, chance: null, notice }));
  open("?p=c,j");
  expect(await texts()).toEqual(["Start Ja'Marr Chase", notice]);
});

it("doesn't repeat a player's note that the notice already gives", async () => {
  pick = () => json(makePick({
    label: null, chance: null, notice: "Travis Kelce has not played since week 9, so he ranks below players who have been playing.",
    players: [player("c", { note: "Questionable (knee)" }), player("k", { note: "Has not played since week 9" })], runner_up: "k",
  }));
  open("?p=c,k");
  await headline();
  expect(within(screen.getByRole("list", { name: "Player status" })).getAllByRole("listitem").map((e) => e.textContent))
    .toEqual(["Ja'Marr Chase: Questionable (knee)"]);
});

it("adds no reason of its own when the API gives none", () => {
  expect(verdict(makePick({ chance: null }))).toBe("Lean");
  expect(verdict(makePick({ label: null, chance: null }))).toBeNull();
  expect(verdict(makePick({ label: null, chance: null, notice: "Data is old." }))).toBeNull();
  expect(verdict(makePick({ runner_up: null, label: null, chance: null, notice: "Data is old." }))).toMatch(/nobody to compare/);
});

it("judges a replay against the runner-up only, and mentions who beat both", () => {
  const replay = (c: number | null, j: number | null, ...others: number[]) => outcome(makePick({
    players: [player("c", { actual: c }), player("j", { actual: j }),
      ...others.map((actual, i) => player("k", { player_id: `o${i}`, player_name: `Other ${i}`, actual }))],
  }));
  expect(replay(15, 9)).toBe("Right: Ja'Marr Chase outscored Justin Jefferson, 15.0 to 9.0.");
  expect(replay(15, 9, 30)).toBe("Right: Ja'Marr Chase outscored Justin Jefferson, 15.0 to 9.0. Other 0 (30.0) scored more than both.");
  expect(replay(9, 15, 12, 20)).toBe("Wrong: Justin Jefferson outscored Ja'Marr Chase, 15.0 to 9.0. Other 1 (20.0) scored more than both.");
  expect(replay(9, 9, 20, 30)).toBe("Ja'Marr Chase and Justin Jefferson tied on 9.0. Other 1 (30.0) and Other 0 (20.0) scored more than both.");
  expect(replay(12.34, 12.3)).toContain("12.34 to 12.30");
  expect(replay(9, null, 20)).toBeNull();
});

it("leaves out label rates that were never measured", async () => {
  record.accuracy.labels.Strong = null;
  open("?p=c,j");
  await headline();
  expect(await screen.findByText("Right by label: Toss-up 52%, Lean 60%, Good 70%.")).toBeTruthy();
  record.accuracy.labels.Strong = 80;
});

it("brings back the players, week and scoring after a visit to another screen, without giving them to it", async () => {
  const user = open("?p=c,j&week=5&scoring=half&season=2025");
  await headline();
  expect(screen.getByRole("link", { name: "Data status" }).getAttribute("href")).toBe("/status?season=2025");
  await user.click(screen.getByRole("link", { name: "Data status" }));
  await screen.findByRole("combobox", { name: "Season" });
  expect([...url.keys()]).toEqual(["season"]);
  await user.click(screen.getByRole("link", { name: "Fantasy Helper" }));
  await headline();
  expect(Object.fromEntries(url)).toEqual({ season: "2025", p: "c,j", week: "5", scoring: "half" });
});

it("hands a question about the pick to Blitz, with the players, week and scoring it is about", async () => {
  const user = open("?p=c,j&scoring=half");
  await headline();
  await user.type(screen.getByLabelText("Your question"), "Who has the better matchup?{Enter}");
  expect(screen.getByRole("dialog", { name: "Blitz" })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Your question").value).toBe("");
  expect(sent("ask")).toEqual([]);
  expect(inFull("Who has the better matchup?", makePick({ scoring: "half" }))).toBe("Who has the better matchup? (Start or sit: Ja'Marr Chase or Justin Jefferson, week 16, Half PPR)");
});

it("puts the points beside what the chances were worth, and says nothing about a player with too few games", async () => {
  pick = () => json(makePick({ players: [player("c", { recent: { games: 4, points: 21.3, expected: 17 } }), player("j", { recent: null })] }));
  open("?p=c,j");
  await headline();
  const box = within(screen.getByRole("heading", { name: "What the points miss" }).parentElement!);
  expect(box.getByText("Scored more than the chances were worth")).toBeTruthy();
  expect(box.getByText("21.3 points a game over the last 4 games. Chances worth 17.0.")).toBeTruthy();
  expect(box.queryByText("Justin Jefferson")).toBeNull();
});

it("offers the next week when everyone chosen has already played", async () => {
  status.weeks = [{ week: 16, upcoming: true }, { week: 17, upcoming: true }];
  const over = { status: "started" as const, points: null };
  pick = (body) => json(makePick(body.week === 17 ? { week: 17 } : { pick: null, runner_up: null, label: null, chance: null, headline: "None of these players can start", players: [player("c", over), player("j", over)] }));
  const user = open("?p=c,j&week=16");
  await user.click(await screen.findByRole("button", { name: "Try week 17" }));
  await headline();
  expect(url.get("week")).toBe("17");
});

it("suggests three questions even when only one player can play", () => {
  expect(suggestQuestions(makePick())).toHaveLength(3);
  expect(suggestQuestions(makePick({ runner_up: null }))).toHaveLength(3);
});

it("says when the first pick will be graded", () => {
  const open = { season: 2026, week: 15, pick: "A", over: "B", label: "Lean" as const, pick_points: null, over_points: null, right: null };
  expect(firstGrade(record, 2026, 16)).toContain("once week 16 is over");
  expect(firstGrade({ ...record, waiting: 1, picks: [{ ...open, week: 17 }, open] }, 2026, 16)).toMatch(/1 pick is waiting.*once week 17/);
});
