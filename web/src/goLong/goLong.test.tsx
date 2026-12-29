import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import about from "./data/about.json";
import { loadHistoryTable } from "../history/load";
import * as game from "./game";
import {
  DAILY_LIMIT, eraLabel, gamesLeftToday, highestScore, isFinished, loadPlayers, loadSet, loadUniqueSet, makeSearch, number, practiceDay,
  QUESTIONS, rankFor, saveAnswers, savedAnswers, saveDailyGame, SECONDS, seenQuestions, setNumber, streak, today, todayGames,
} from "./game";
import { BLITZ_PREFS_KEY, buildTeamDrive, readBlitzNflTeams } from "./teamBonus";
import { finishToday } from "./testing";

const all = (tier: number | null) => Array.from({ length: QUESTIONS }, () => ({ name: tier === null ? null : "Somebody", tier }));

beforeEach(() => {
  window.localStorage.clear();
  window.scrollTo = () => {};
  vi.stubGlobal("fetch", async () => Response.json({ detail: "Not in this test" }, { status: 404 }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
async function begin() {
  const skip = screen.queryByRole("button", { name: "Skip intro" });
  if (skip) fireEvent.click(skip);
  await waitFor(() => expect(button("Start").disabled).toBe(false));
  fireEvent.click(button("Start"));
}

it("turns the day at midnight in New York, in winter and in summer", () => {
  expect(today(new Date("2026-12-27T04:59:00Z"))).toBe(1);
  expect(today(new Date("2026-12-27T05:00:00Z"))).toBe(2);
  expect(today(new Date("2026-12-28T05:00:00Z"))).toBe(3);
  expect(today(new Date("2027-07-01T03:59:00Z")) + 1).toBe(today(new Date("2027-07-01T04:00:00Z")));
});

it("goes round the sets, and never practises today's", () => {
  expect([1, about.days, about.days + 1, 0].map(setNumber)).toEqual([1, about.days, 1, about.days]);
  for (const day of [1, 30, about.days]) {
    for (const roll of [0, 0.5, 0.999999]) expect(setNumber(practiceDay(day, roll))).not.toBe(setNumber(day));
  }
});

it("has ten fair questions in every set", async () => {
  const players = await loadPlayers();
  for (let day = 1; day <= about.days; day++) {
    const set = await loadSet(day);
    expect(set).toHaveLength(QUESTIONS);
    expect(new Set(set.map((q) => q.text)).size).toBe(QUESTIONS);
    expect(set.filter((q) => q.ngs)).toHaveLength(3);
    expect(set.filter((q) => !q.ngs && q.since === 1999)).toHaveLength(7);
    for (const question of set) {
      const right = Object.entries(question.tiers);
      expect(right.length).toBeGreaterThanOrEqual(8);
      // Otherwise 1,000 yards would be out of reach.
      expect(right.some(([, tier]) => tier === 4), `${day}: ${question.text}`).toBe(true);
      expect(eraLabel(question)).toMatch(question.ngs ? /^Next Gen Stats · Since 201[68]$/ : /^All time · Since 1999$/);
      for (const [player] of right) {
        expect(players[Number(player)]).toBeTruthy();
        expect(number(question, Number(player))).toMatch(/ in (1999|20\d\d)$/);
      }
    }
  }
});

it("finds players by any part of the name, without accents or marks, and through typos", () => {
  const search = makeSearch([["Josh Allen", "QB"], ["Ja'Marr Chase", "WR"], ["Amon-Ra St. Brown", "WR"], ["Ezekiel Ansah", "DE"], ["Keenan Allen", "WR"]]);
  expect(search("allen")).toEqual([0, 4]);
  expect(search("JAMARR")).toEqual([1]);
  expect(search("st brown")).toEqual([2]);
  expect(search("amon ra")).toEqual([2]);
  expect(search("Ezekial Ansa")).toEqual([3]);
  expect(search("a")).toEqual([]);
  expect(search("zzzzzz")).toEqual([]);
});

it("counts days in a row, and starts over after a missed one", () => {
  saveAnswers(5, all(0));
  saveAnswers(6, all(0).slice(1));
  expect([streak(6), isFinished(6)]).toEqual([1, false]);
  saveAnswers(6, all(0));
  saveAnswers(6, all(0));
  expect([streak(6), streak(7), streak(8)]).toEqual([2, 2, 0]);
  saveAnswers(8, all(0));
  expect(streak(8)).toBe(1);
});

it("ignores saved answers it can't read", () => {
  for (const bad of ["{", "7", '{"day":3,"answers":"x"}', '{"day":3,"answers":[{"name":"A","tier":9}]}']) {
    window.localStorage.setItem("apex-ngs.go-long", bad);
    expect(savedAnswers(3)).toEqual([]);
  }
});

it("keeps every page shut until the day's ten are played, then opens the one that was asked for", async () => {
  const user = userEvent.setup();
  open("/start-sit?week=5");
  expect(screen.getByRole("heading", { name: "Welcome to Apex" })).toBeTruthy();
  await user.click(button("Next"));
  expect(screen.getByRole("heading", { name: "Play Go Long to unlock Apex" })).toBeTruthy();
  await user.click(button("Next"));
  expect(screen.getByRole("heading", { name: "Stats, fantasy, and Blitz inside" })).toBeTruthy();
  await user.click(button("Got it, let's play"));
  expect(window.localStorage.getItem("apex-ngs.welcome-seen")).toBe("1");
  expect(screen.getByText("Locked")).toBeTruthy();
  expect(screen.getByText("Apex is locked until you finish today's Go Long.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Play today's Go Long to enter Apex" })).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  await begin();

  const [players, set] = await Promise.all([loadPlayers(), loadSet(today())]);
  const longest = Number(Object.entries(set[0]!.tiers).find(([, tier]) => tier === 4)![0]);
  // A name that two players share could mean the other one, so this picks from the list.
  await user.type(screen.getByRole("combobox", { name: "Player's name" }), players[longest]![0]);
  await user.click(screen.getAllByRole("option", { name: new RegExp(`^${players[longest]![0]}`) })[0]!);
  expect(screen.getByRole("heading", { name: "Hail Mary" })).toBeTruthy();
  await user.click(button("Next question"));
  cleanup();

  // Closing the page keeps the place.
  open("/start-sit?week=5");
  await user.click(await screen.findByRole("button", { name: "Go on with question 2" }));
  for (let i = 2; i <= QUESTIONS; i++) {
    expect(screen.getByText(`${i} of ${QUESTIONS}`)).toBeTruthy();
    await user.click(button("Skip"));
    expect(screen.queryByRole("navigation")).toBeNull();
    await user.click(button(i < QUESTIONS ? "Next question" : "See your score"));
  }
  expect(screen.getByRole("heading", { name: "100 yards" })).toBeTruthy();
  expect(screen.getByText("Unlocked")).toBeTruthy();
  expect(screen.getByText("Apex is unlocked.")).toBeTruthy();
  expect(screen.getByText("You can play games 2 and 3 today (plus a team bonus) on Go Long. The next 3 arrive at midnight New York time.")).toBeTruthy();
  expect(screen.getByText("100 yd")).toBeTruthy();
  await user.click(button("Enter Apex"));
  expect(await screen.findByRole("heading", { name: "Who should I start?" })).toBeTruthy();
  expect(window.location.search).toBe("?week=5");
  cleanup();

  open("/lineup");
  expect(screen.getByRole("navigation", { name: "Sections" })).toBeTruthy();
}, 20_000);

it("answers with Enter once, says how close a wrong name was, and stops when time is up", async () => {
  const user = userEvent.setup();
  open("/");
  await begin();
  const [players, set] = await Promise.all([loadPlayers(), loadSet(today())]);
  const search = makeSearch(players);
  const first = (wanted: (i: number) => boolean) => players.findIndex(([name], i) => wanted(i) && search(name)[0] === i);
  const near = first((i) => set[0]!.best[i] !== undefined && set[0]!.tiers[i] === undefined);
  await user.type(screen.getByRole("combobox", { name: "Player's name" }), `${players[near]![0]}{Enter}`);
  expect(screen.getByRole("status").textContent).toBe(`Not ${players[near]![0]}. His best is ${number(set[0]!, near)}. Try another.`);
  await user.type(screen.getByRole("combobox", { name: "Player's name" }), `${players[first((i) => set[0]!.tiers[i] === 0)]![0]}{Enter}`);
  expect(screen.getByRole("heading", { name: "Checkdown" })).toBeTruthy();

  vi.useFakeTimers();
  fireEvent.click(button("Next question"));
  act(() => { vi.advanceTimersByTime(SECONDS * 1000 - 500); });
  expect(screen.getByRole("combobox", { name: "Player's name" })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole("heading", { name: "Incomplete" })).toBeTruthy();
  expect(savedAnswers(today())).toHaveLength(2);
});

it("doesn't ask for the game where nothing can be saved, since every reload would start it over", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("off"); });
  open("/start-sit");
  expect(await screen.findByRole("heading", { name: "Who should I start?" })).toBeTruthy();
});

it("maps scores to Icon, Hall of Fame, Pro Bowl, Starter, and Practice Squad", () => {
  expect([1000, 850, 800, 750, 600, 500, 350, 200, 0].map((s) => rankFor(s).name)).toEqual([
    "Icon", "Hall of Fame", "Hall of Fame", "Pro Bowl", "Pro Bowl", "Starter", "Starter", "Practice Squad", "Practice Squad",
  ]);
});

it("caps daily play at 3 games, avoids repeat questions, saves responses, and tracks highest score", async () => {
  const g1 = await loadSet(today());
  saveAnswers(today(), all(0), g1);
  expect(todayGames(today())).toHaveLength(1);
  expect(gamesLeftToday(today())).toBe(2);

  const g2 = await loadUniqueSet(today(), seenQuestions(), () => 0.2);
  expect(g2.some((q) => g1.some((prev) => prev.text === q.text))).toBe(false);
  expect(saveDailyGame(today(), all(3), g2)?.score).toBe(750);

  const g3 = await loadUniqueSet(today(), seenQuestions(), () => 0.7);
  expect(g3.some((q) => seenQuestions().includes(q.text))).toBe(false);
  expect(saveDailyGame(today(), all(4), g3)?.rank).toBe("Icon");

  expect(gamesLeftToday(today())).toBe(0);
  expect(saveDailyGame(today(), all(0), g3)).toBeNull();
  expect(todayGames(today())).toHaveLength(DAILY_LIMIT);
  expect(highestScore(today())).toBe(1000);
});

it("supports arrow-key selection in the dropdown and shows saved games on /go-long", async () => {
  const user = userEvent.setup();
  finishToday();
  open("/go-long");
  expect(screen.getByRole("heading", { name: "0 yards" })).toBeTruthy();
  expect(screen.getByText(/Rank:/)).toBeTruthy();
  await user.click(button("Play game 2 of 3"));
  const input = await screen.findByRole("combobox", { name: "Player's name" });
  await user.type(input, "allen");
  await user.keyboard("{ArrowDown}");
  const options = screen.getAllByRole("option");
  expect(options.length).toBeGreaterThan(1);
  expect(options[1]!.getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{ArrowUp}");
  expect(options[0]!.getAttribute("aria-selected")).toBe("true");
  await user.click(button("Skip"));
  expect(savedAnswers(today())).toHaveLength(QUESTIONS);
  for (let i = 2; i <= QUESTIONS; i++) {
    fireEvent.click(button("Next question"));
    fireEvent.click(button("Skip"));
  }
  fireEvent.click(button("See your score"));
  expect(screen.getByText(/Today's games \(2 of 3\)/)).toBeTruthy();
  expect(screen.getByText(/Highest score:/)).toBeTruthy();
});

it("requires at least 8 games played on every NGS rate or average question", async () => {
  const [goPlayers, histPlayers, qb, rb, wr] = await Promise.all([
    loadPlayers(),
    loadHistoryTable("players"),
    loadHistoryTable("qb"),
    loadHistoryTable("rb"),
    loadHistoryTable("wr"),
  ]);
  const idToName = new Map(histPlayers.map((p) => [p.player_id, p.name.toLowerCase()]));
  const gamesPlayed = new Map<string, number>();
  for (const row of [...qb, ...rb, ...wr]) {
    const nm = idToName.get(row.player_id);
    if (!nm) continue;
    const key = `${nm}|${row.season}`;
    gamesPlayed.set(key, Math.max(gamesPlayed.get(key) ?? 0, row.games));
  }
  const checked = new Set<string>();
  for (let day = 1; day <= about.days; day++) {
    const set = await loadSet(day);
    for (const q of set) {
      if (!q.ngs || q.text.toLowerCase().includes("pass that flew") || checked.has(q.text)) continue;
      checked.add(q.text);
      expect(q.minGames, q.text).toBe(8);
      for (const idxStr of Object.keys(q.tiers)) {
        const [, yr] = q.best[idxStr]!;
        if (yr <= 2025) {
          const gp = gamesPlayed.get(`${goPlayers[Number(idxStr)]![0].toLowerCase()}|${yr}`);
          if (gp !== undefined) expect(gp, `${q.text} -> ${goPlayers[Number(idxStr)]![0]} (${yr})`).toBeGreaterThanOrEqual(8);
        }
      }
    }
  }
  expect(checked.size).toBeGreaterThanOrEqual(20);
});

it("reads only NFL teams from Blitz preferences and builds verified franchise bonus drives", async () => {
  window.localStorage.setItem(BLITZ_PREFS_KEY, JSON.stringify({
    favoriteTeams: [
      "San Francisco 49ers",
      "Los Angeles Lakers",
      "New York Yankees",
      "Florida Panthers",
      "Winnipeg Jets",
      "San Francisco Giants",
      "St. Louis Cardinals",
      "Los Angeles Rams",
      "Los Angeles Chargers",
      "Las Vegas Raiders",
      "Washington Commanders",
      "san francisco 49ers",
    ],
  }));
  expect(readBlitzNflTeams()).toEqual(["SF", "LA", "LAC", "LV", "WAS"]);

  window.localStorage.setItem(BLITZ_PREFS_KEY, "{bad json");
  expect(readBlitzNflTeams()).toEqual([]);

  const [goPlayers, players, qb, rb, wr] = await Promise.all([
    loadPlayers(),
    loadHistoryTable("players"),
    loadHistoryTable("qb"),
    loadHistoryTable("rb"),
    loadHistoryTable("wr"),
  ]);
  for (const [code, expectedSince] of [["SF", 1999], ["HOU", 2002], ["WAS", 1999]] as const) {
    const drive = buildTeamDrive(code, goPlayers, { players, qb, rb, wr }, () => 0.3);
    expect(drive).toHaveLength(QUESTIONS);
    expect(new Set(drive.map((q) => q.text)).size).toBe(QUESTIONS);
    for (const q of drive) {
      expect(q.ngs).toBe(false);
      expect(q.since).toBe(expectedSince);
      expect(q.last).toBe(2025);
      const entries = Object.entries(q.tiers);
      expect(entries.length, `${code}: ${q.text}`).toBeGreaterThanOrEqual(6);
      expect(entries.some(([, tier]) => tier === 4), `${code}: ${q.text}`).toBe(true);
      for (const [idxStr] of entries) {
        expect(goPlayers[Number(idxStr)]).toBeTruthy();
        expect(number(q, Number(idxStr))).toMatch(/ in (1999|20\d\d)$/);
      }
    }
  }
});

it("links to Blitz when no NFL team is saved and runs a team bonus without using daily games", async () => {
  const user = userEvent.setup();
  finishToday();
  open("/go-long");
  expect(screen.getByRole("link", { name: "My teams inside Blitz" }).getAttribute("href")).toBe("/blitz");
  expect(button("Play game 2 of 3").disabled).toBe(false);
  expect(screen.queryByRole("button", { name: /bonus \(/ })).toBeNull();
  cleanup();

  // Only non-NFL teams saved in Blitz should behave the same as no NFL teams saved.
  window.localStorage.setItem(BLITZ_PREFS_KEY, JSON.stringify({ favoriteTeams: ["Los Angeles Lakers", "New York Yankees"] }));
  expect(readBlitzNflTeams()).toEqual([]);
  open("/go-long");
  expect(screen.getByRole("link", { name: "My teams inside Blitz" }).getAttribute("href")).toBe("/blitz");
  expect(screen.queryByRole("button", { name: /bonus \(/ })).toBeNull();
  expect(button("Play game 2 of 3").disabled).toBe(false);
  cleanup();

  // Blocked or unreadable storage must still let readBlitzNflTeams fall back cleanly.
  const getItemSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  expect(readBlitzNflTeams()).toEqual([]);
  getItemSpy.mockRestore();

  window.localStorage.setItem(BLITZ_PREFS_KEY, JSON.stringify({ favoriteTeams: ["San Francisco 49ers", "Golden State Warriors"] }));
  open("/go-long");
  const bonusBtn = await screen.findByRole("button", { name: /Play 49ers bonus \(1999 to 2025\)/ });
  await user.click(bonusBtn);
  expect(await screen.findByText(/49ers bonus · All time · Since 1999/)).toBeTruthy();
  expect(screen.getByText("Stats through 2025.")).toBeTruthy();
  expect(screen.queryByText(/Stats through week/)).toBeNull();
  for (let i = 1; i <= QUESTIONS; i++) {
    fireEvent.click(button("Skip"));
    fireEvent.click(button(i < QUESTIONS ? "Next question" : "See your score"));
  }
  expect(screen.getByText(/49ers bonus \(1999 to 2025\) · You threw for/)).toBeTruthy();
  expect(gamesLeftToday(today())).toBe(2);
  expect(todayGames(today())).toHaveLength(1);
});

it("records streak, finished day, and reload summary when Game 1 is saved via saveDailyGame", async () => {
  const g1 = await loadSet(today());
  saveAnswers(today() - 1, all(0), g1);
  expect(streak(today())).toBe(1);

  const saved = saveDailyGame(today(), all(2), g1);
  expect(saved?.number).toBe(1);
  expect(isFinished(today())).toBe(true);
  expect(savedAnswers(today())).toHaveLength(QUESTIONS);
  expect(streak(today())).toBe(2);
  expect(todayGames(today())).toHaveLength(1);
});

it("shows an inline error when startNext fails and recovers on retry", async () => {
  const user = userEvent.setup();
  const spy = vi.spyOn(game, "loadUniqueSet").mockRejectedValueOnce(new Error("network"));
  finishToday();
  open("/go-long");
  await user.click(button("Play game 2 of 3"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("The next game didn't load. Try again.");
  expect(button("Play game 2 of 3").disabled).toBe(false);
  spy.mockRestore();
  await user.click(button("Play game 2 of 3"));
  expect(await screen.findByRole("combobox", { name: "Player's name" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("omits role=listbox when no players match and announces empty state in role=status", async () => {
  const user = userEvent.setup();
  finishToday();
  open("/go-long");
  await user.click(button("Play game 2 of 3"));
  const input = await screen.findByRole("combobox", { name: "Player's name" });
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.type(input, "zzzzzz");
  expect(screen.queryByRole("listbox")).toBeNull();
  const empty = screen.getByText("No player by that name since 1999.");
  expect(empty.getAttribute("role")).toBe("status");
});

it("keeps completed games in state and shows a notice on /go-long when storage is blocked", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  open("/go-long");
  expect(await screen.findByText("Saving is off in this browser, so progress only lasts for this visit.")).toBeTruthy();
  fireEvent.click(button("Start"));
  await screen.findByRole("combobox", { name: "Player's name" });
  for (let i = 1; i <= QUESTIONS; i++) {
    fireEvent.click(button("Skip"));
    fireEvent.click(button(i < QUESTIONS ? "Next question" : "See your score"));
  }
  expect(screen.getByText(/Today's games \(1 of 3\)/)).toBeTruthy();
  expect(screen.getByText("You can play games 2 and 3 today (plus a team bonus) on Go Long. The next 3 arrive at midnight New York time.")).toBeTruthy();
  expect(screen.getAllByText("0 yd").length).toBeGreaterThanOrEqual(QUESTIONS + 1);
  expect(document.querySelectorAll("i[data-zero]")).toHaveLength(QUESTIONS);
  expect(button("Play game 2 of 3")).toBeTruthy();
});
