import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import type { Answer, FantasyStatus, Pick, PickPlayer, Question, TrackRecord } from "../fantasy";
import { choose, findExamples, parseSlots } from "./StartSit";
import { suggestQuestions } from "./StartSitAsk";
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
  opponent: "BAL", home: false, kickoff: "2026-12-27T18:00:00Z", points: 10, season_average: 9, status: "ok", note: null, actual: null, ...over,
});
const makePick = (over: Partial<Pick> = {}): Pick => ({
  season: 2026, week: 16, scoring: "ppr", upcoming: true, pick: "c", runner_up: "j", label: "Lean", chance: 60.3,
  headline: "Start Ja'Marr Chase", reasons: ["More targets."], other_side: ["Better matchup."], would_change: ["An injury."],
  players: [player("c", { points: 18.4 }), player("j", { points: 16.1 })], ...over,
});
const answer = (over: Partial<Answer> = {}): Answer => ({
  kind: "answer", answer: "He scored 20 points.", message: null, questions_left: 6,
  sources: [{ title: "Last 5 games", columns: ["Week", "Points"], rows: [[15, 20]], note: null }], ...over,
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
let ask: (body: Question) => Response | Promise<Response>;
let seasons: () => Response;
const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (url === "/api/fantasy/status") return json(status);
  if (url === "/api/fantasy/players") return json({ players: roster });
  if (url.startsWith("/api/fantasy/track-record")) return json(record);
  if (url === "/api/fantasy/pick") return pick(body);
  if (url === "/api/fantasy/ask") return ask(body);
  return seasons();
});
const sent = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url === `/api/fantasy/${path}`).map(([, init]) => JSON.parse(String(init?.body)));

beforeEach(() => {
  status = {
    loaded: true, season: 2026, week: 16, updated_at: "2026-12-26T02:00:00Z", questions: { enabled: true, left: 7, limit: 10 },
    weeks: [{ week: 5, upcoming: false }, { week: 16, upcoming: true }],
  };
  pick = (body) => json(makePick({ week: body.week ?? 16, scoring: body.scoring as Pick["scoring"] }));
  ask = () => json(answer());
  seasons = () => json({ seasons: [2025, 2026], default: 2026 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let url: URLSearchParams;
function Url() {
  url = new URLSearchParams(useLocation().search);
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
  expect(screen.getByText("Lean: picks like this have been right 60% of the time")).toBeTruthy();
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
  expect(screen.queryByRole("group", { name: "Season" })).toBeNull();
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
  expect(screen.getByText("The pick was wrong: Justin Jefferson scored 24.9, Ja'Marr Chase 12.4.")).toBeTruthy();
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

it("tells the site owner how to load data", async () => {
  status = { ...status, loaded: false, season: null, week: null, weeks: [] };
  open();
  expect(await screen.findByText("python -m src.fantasy.ingest")).toBeTruthy();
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

it("asks with the last three answers as history, and shows answers as text with their sources", async () => {
  ask = (body) => (body.question === "b?" ? json(answer({ kind: "cannot", answer: null, message: "Not in the data." }))
    : json(answer({ answer: `<b>${body.question}</b>`, questions_left: 3 })));
  const user = open("?p=c,j");
  await headline();
  for (const q of ["a?", "b?", "c?", "d?", "e?"]) {
    await user.type(screen.getByLabelText("Your question"), `${q}{Enter}`);
    await screen.findByText(q === "b?" ? "Not in the data." : `<b>${q}</b>`);
  }
  const last = sent("ask").at(-1);
  expect(last).toMatchObject({ question: "e?", player_ids: ["c", "j"], week: 16, scoring: "ppr" });
  expect(last.history).toEqual(["a?", "c?", "d?"].map((q) => ({ question: q, answer: `<b>${q}</b>` })));
  expect(screen.getByText("3 of 10 left today")).toBeTruthy();
  const sources = screen.getAllByText("Where this comes from")[0]!.closest("details")!;
  expect(sources.open).toBe(false);
  expect(within(sources).getByRole("table", { hidden: true })).toBeTruthy();
});

it("keeps each group of players in its own thread", async () => {
  const user = open("?p=c,j");
  await headline();
  await user.type(screen.getByLabelText("Your question"), "a?{Enter}");
  await screen.findByText("He scored 20 points.");
  pick = () => json(makePick({ headline: "Start someone", players: [player("c"), player("j"), player("k")] }));
  await user.click(screen.getByRole("button", { name: "Add another player" }));
  await user.type(await screen.findByRole("combobox", { name: "Player three" }), "kelce{Enter}");
  await screen.findByRole("heading", { name: "Start someone" });
  expect(screen.queryByText("He scored 20 points.")).toBeNull();
  await user.type(screen.getByLabelText("Your question"), "b?{Enter}");
  await waitFor(() => expect(sent("ask")).toHaveLength(2));
  expect(sent("ask")[1].history).toEqual([]);
});

it("shows the numbers openly when the AI text was dropped", async () => {
  ask = () => json(answer({ kind: "numbers", answer: null, message: "Here are the numbers." }));
  const user = open("?p=c,j");
  await headline();
  await user.click(screen.getByRole("button", { name: /last 5 games/ }));
  await screen.findByText("Here are the numbers.");
  expect(screen.getByRole("region", { name: "Last 5 games" })).toBeTruthy();
  expect(screen.queryByText("Where this comes from")).toBeNull();
});

it("never repeats a failed question by itself", async () => {
  ask = () => json({ detail: "Gemini isn't answering." }, 503);
  const user = open("?p=c,j");
  await headline();
  await user.type(screen.getByLabelText("Your question"), "a?{Enter}");
  await screen.findByText("Gemini isn't answering.");
  expect(sent("ask")).toHaveLength(1);
  ask = () => json(answer());
  await user.click(screen.getByRole("button", { name: "Ask again" }));
  await screen.findByText("He scored 20 points.");
  expect(sent("ask")).toHaveLength(2);
});

it("closes the question box when the limit is reached, and picks still work", async () => {
  ask = () => json({ detail: "You've asked all your questions for today." }, 429);
  const user = open("?p=c,j");
  await headline();
  await user.type(screen.getByLabelText("Your question"), "a?{Enter}");
  expect(await screen.findByText("You've asked all your questions for today.")).toBeTruthy();
  expect(screen.queryByLabelText("Your question")).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  await headline();
});

it("hides the question box when the site has no key", async () => {
  status = { ...status, questions: { enabled: false, left: 0, limit: 10 } };
  open("?p=c,j");
  await headline();
  expect(await screen.findByText("AI questions aren't set up on this site. Picks still work.")).toBeTruthy();
  expect(screen.queryByLabelText("Your question")).toBeNull();
});

it("reads slots from any URL, and trades places instead of repeating a player", () => {
  expect(parseSlots(null)).toEqual(["", ""]);
  expect(parseSlots("a,a,b,c,d")).toEqual(["a", "", "b", "c"]);
  expect(choose(["a", "b"], 1, "a")).toEqual(["b", "a"]);
  expect(choose(["a", ""], 1, "b")).toEqual(["a", "b"]);
});

it("offers an example only when both names are in the list exactly once", () => {
  expect(findExamples(roster).map((pair) => pair.map((p) => p.player_id))).toEqual([["c", "j"]]);
  expect(findExamples([...roster, { ...roster[0]!, player_id: "c2" }])).toEqual([]);
});

it("says so when there are too few games for odds, and when a replay was a tie", () => {
  expect(verdict(makePick({ chance: null }))).toBe("Lean: too few games this season to say how often picks like this are right");
  expect(outcome(makePick({ players: [player("c", { actual: 9 }), player("j", { actual: 9 })] }))).toBe("They tied on 9.0 points.");
  expect(outcome(makePick({ players: [player("c", { actual: 9 }), player("j")] }))).toBeNull();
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
