import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import about from "./data/about.json";
import {
  isFinished, loadPlayers, loadSet, makeSearch, number, practiceDay, QUESTIONS, saveAnswers, savedAnswers, SECONDS, setNumber, streak, today,
} from "./goLong";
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
    for (const question of set) {
      const right = Object.entries(question.tiers);
      expect(right.length).toBeGreaterThanOrEqual(8);
      // Otherwise 1,000 yards would be out of reach.
      expect(right.some(([, tier]) => tier === 4), `${day}: ${question.text}`).toBe(true);
      for (const [player] of right) {
        expect(players[Number(player)]).toBeTruthy();
        expect(number(question, Number(player))).toMatch(/ in 20\d\d$/);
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
  expect(screen.getByRole("heading", { name: "Play today's Go Long to enter Apex" })).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
  await begin();

  const [players, set] = await Promise.all([loadPlayers(), loadSet(today())]);
  const longest = Number(Object.entries(set[0]!.tiers).find(([, tier]) => tier === 4)![0]);
  // A name that two players share could mean the other one, so this picks from the list.
  await user.type(screen.getByRole("textbox"), players[longest]![0]);
  await user.click(screen.getAllByRole("button", { name: new RegExp(`^${players[longest]![0]}`) })[0]!);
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
  await user.type(screen.getByRole("textbox"), `${players[near]![0]}{Enter}`);
  expect(screen.getByRole("status").textContent).toBe(`Not ${players[near]![0]}. His best is ${number(set[0]!, near)}. Try another.`);
  await user.type(screen.getByRole("textbox"), `${players[first((i) => set[0]!.tiers[i] === 0)]![0]}{Enter}`);
  expect(screen.getByRole("heading", { name: "Checkdown" })).toBeTruthy();

  vi.useFakeTimers();
  fireEvent.click(button("Next question"));
  act(() => { vi.advanceTimersByTime(SECONDS * 1000 - 500); });
  expect(screen.getByRole("textbox")).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole("heading", { name: "Incomplete" })).toBeTruthy();
  expect(savedAnswers(today())).toHaveLength(2);
});

it("doesn't ask for the game where nothing can be saved, since every reload would start it over", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("off"); });
  open("/start-sit");
  expect(await screen.findByRole("heading", { name: "Who should I start?" })).toBeTruthy();
});

it("offers practice in the menu without touching the day's score", async () => {
  finishToday();
  open("/go-long");
  expect(screen.getByRole("heading", { name: "0 yards" })).toBeTruthy();
  fireEvent.click(button("Practice with another set"));
  fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
  expect(savedAnswers(today())).toHaveLength(QUESTIONS);
  for (let i = 2; i <= QUESTIONS; i++) {
    fireEvent.click(button("Next question"));
    fireEvent.click(button("Skip"));
  }
  fireEvent.click(button("See your score"));
  expect(screen.getByText("In practice, you threw for")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Copy/ })).toBeNull();
});
