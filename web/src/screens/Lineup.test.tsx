import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { finishToday } from "../goLong/testing";
import type { PickPlayer } from "../fantasy";
import type { HistoryTotals, Lineup, LineupHistory } from "../lineup";
import { reportHeadline } from "./LineupHistory";
import { readScreenshots } from "../rosterImage";
import { sureness, totalLabel, whyEmpty } from "./LineupResult";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const id = (n: number) => `00-00${n}`;
const all = ([
  [10001, "Josh Allen", "QB", "BUF"], [10002, "Bijan Robinson", "RB", "ATL"], [10003, "Chase Brown", "RB", "CIN"],
  [10004, "Ja'Marr Chase", "WR", "CIN"], [10005, "Justin Jefferson", "WR", "MIN"], [10006, "Travis Kelce", "TE", "KC"],
  [10007, "Nico Collins", "WR", "HOU"], [10008, "DeVonta Smith", "WR", "PHI"],
] as const).map(([n, player_name, position, team]) => ({ player_id: id(n), player_name, position, team }));
const FULL = "10001.10002.10003.10004.10005.10006.10007.10008";
const player = (n: number, over: Partial<PickPlayer> = {}): PickPlayer => ({
  ...all.find((p) => p.player_id === id(n))!,
  opponent: "DET", home: true, kickoff: "2026-12-27T18:00:00Z", points: 10, season_average: 9, recent: null, status: "ok", note: null, actual: null, ...over,
});
const makeLineup = (over: Partial<Lineup> = {}): Lineup => ({
  season: 2026, week: 16, scoring: "ppr", upcoming: true, total: 40.5, notice: null,
  starters: [
    { slot: "QB", player: player(10001, { points: 22.3 }), locked: false, absent: false },
    { slot: "RB", player: null, locked: false, absent: false },
    { slot: "FLEX", player: player(10005, { points: 18.2, home: false }), locked: false, absent: false },
  ],
  bench: [player(10007, { points: 17 }), player(10004, { status: "started", note: "Game has already started" }), player(10002, { status: "out", note: "Ruled out (knee)", points: null })],
  calls: [{ slot: "FLEX", start: id(10005), over: id(10007), gap: 1.2, label: "Lean", chance: 60.2, reasons: ["More targets."], comparable: true }],
  ...over,
});
const totals: HistoryTotals = { formula: 1500.4, average: 1458.1, best: 1800, weeks: 15, ahead: 8, behind: 5, level: 2 };
const makeHistory = (over: Partial<LineupHistory> = {}): LineupHistory => ({
  season: 2026, scoring: "ppr", totals, notice: null,
  weeks: [{ week: 1, formula: 120.2, average: 100.1, best: 140 }, { week: 2, formula: 90, average: 90, best: 95.5 }], ...over,
});

let lineup: (body: Record<string, unknown>) => Response;
let history: () => Response;
let loaded: boolean;
let sleeper: (path: string) => Response;
let weather: () => Response;
const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
  if (url === "/api/fantasy/status") {
    return json({
      loaded, season: 2026, week: 16, updated_at: null, questions: { enabled: false, left: 0, limit: 0 },
      weeks: [{ week: 5, upcoming: false }, { week: 16, upcoming: true }, { week: 17, upcoming: true }],
    });
  }
  if (url === "/api/fantasy/players") return json({ players: all });
  if (url === "/api/fantasy/sleeper-ids") return json({ players: Object.fromEntries(all.map((p, i) => [String(i + 1), p.player_id])), others: { 50: "K", 51: "WR" } });
  if (url.startsWith("https://api.sleeper.app/v1")) return sleeper(url.slice(26));
  if (url === "/api/fantasy/lineup") return lineup(JSON.parse(String(init.body)));
  if (url === "/api/fantasy/weather?week=16") return weather();
  if (url === "/api/fantasy/lineup/history") return history();
  if (url === "/api/fantasy/lineup/example") return json({ week: 17, player_ids: all.map((p) => p.player_id) });
  return json({ detail: "Not in this test" }, 404);
});
const sent = (path = "lineup") =>
  fetchMock.mock.calls.filter(([url]) => url === `/api/fantasy/${path}`).map(([, init]) => JSON.parse(String(init?.body)));

beforeEach(() => {
  loaded = true;
  lineup = (body) => json(makeLineup({ week: (body.week as number | null) ?? 16 }));
  history = () => json(makeHistory());
  weather = () => json({ games: [] });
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

vi.mock("../rosterImage", () => ({ readScreenshots: vi.fn() }));
const picture = () => new File(["x"], "team.png", { type: "image/png" });

let url: URLSearchParams;
let navigate: NavigateFunction;
function Url() {
  url = new URLSearchParams(useLocation().search);
  navigate = useNavigate();
  return null;
}
function open(search = "") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })}>
      <MemoryRouter initialEntries={[`/lineup${search}`]}><App /><Url /></MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const title = () => screen.findByRole("heading", { name: "Your best lineup, week 16" });
const saved = () => JSON.parse(window.localStorage.getItem("apex-ngs.lineup") ?? "null") as unknown;
const store = (roster: string, slots = "1-2-2-1-1-0") => window.localStorage.setItem("apex-ngs.lineup", JSON.stringify({ roster, slots }));

it("adds players one after another from the same box, and keeps them in the URL and on this device", async () => {
  const user = open();
  await user.click(await screen.findByRole("combobox", { name: "Add a player" }));
  await user.keyboard("chase{Enter}");
  await title();
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Add a player" }));
  await user.keyboard("jefferson{Enter}");
  await waitFor(() => expect(url.get("roster")).toBe("10003.10005"));
  expect(saved()).toEqual({ roster: "10003.10005", slots: "1-2-2-1-1-0" });
  expect(screen.getByText("Justin Jefferson added. 2 players on the roster.").getAttribute("role")).toBe("status");
  // Someone on the roster isn't offered again.
  await user.keyboard("jefferson");
  expect(screen.getByText('No player or team matches "jefferson".')).toBeTruthy();
});

it("loses nobody when players are added faster than the page redraws", async () => {
  const user = open();
  const box = await screen.findByRole("combobox", { name: "Add a player" });
  await user.click(box);
  await user.keyboard("allen{Enter}bijan{Enter}kelce{Enter}collins{Enter}smith{Enter}");
  await waitFor(() => expect(url.get("roster")).toBe("10001.10002.10006.10007.10008"));
  expect(saved()).toMatchObject({ roster: "10001.10002.10006.10007.10008" });
});

it("asks the same question for the same players in another order, once", async () => {
  open("?roster=10005.10001&week=16&scoring=ppr");
  await title();
  expect(sent()).toEqual([{
    player_ids: [id(10001), id(10005)], week: 16, scoring: "ppr", started: [],
    slots: { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, SUPERFLEX: 0 },
  }]);
});

it("completes the URL without asking again", async () => {
  open("?roster=10005.10001");
  await title();
  await waitFor(() => expect(url.get("week")).toBe("16"));
  expect(url.get("scoring")).toBe("ppr");
  expect(sent()).toHaveLength(1);
});

it("names the spot of a close call only when the benched player could fill it", async () => {
  const call = { ...makeLineup().calls[0]!, slot: "RB" as const, start: id(10003) };
  lineup = () => json(makeLineup({
    starters: [{ slot: "RB", player: player(10003), locked: false, absent: false }],
    bench: [player(10007), player(10002)],
    calls: [{ ...call, over: id(10007) }, { ...call, over: id(10002) }],
  }));
  open(`?roster=${FULL}`);
  expect(await screen.findByRole("heading", { name: "Start Chase Brown over Nico Collins" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Start Chase Brown over Bijan Robinson at RB" })).toBeTruthy();
});

it("shows starters, bench, empty spots and close calls", async () => {
  open(`?roster=${FULL}`);
  await title();
  const starters = within(screen.getByRole("list", { name: "Starters" })).getAllByRole("listitem");
  expect(starters.map((li) => li.textContent)).toEqual([
    expect.stringMatching(/^QBJosh AllenQB, BUF vs DET.*22\.3projected$/),
    "RBEmptyNobody left can play. On your bench: Bijan Robinson, ruled out (knee).",
    expect.stringMatching(/^FLEXJustin JeffersonWR, MIN at DET/),
  ]);
  expect(within(screen.getByRole("list", { name: "Bench" })).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByRole("heading", { name: "Start Justin Jefferson over Nico Collins at FLEX" })).toBeTruthy();
  expect(screen.getByText("Lean, 1.2 points apart. Picks like this have been right 60% of the time.")).toBeTruthy();
  const link = new URL(screen.getByRole("link", { name: "Compare them in Start/Sit: Justin Jefferson and Nico Collins" }).getAttribute("href")!, "http://x");
  expect(link.pathname).toBe("/start-sit");
  expect(Object.fromEntries(link.searchParams)).toEqual({ p: `${id(10005)},${id(10007)}`, week: "16", scoring: "ppr" });
});

it("locks in someone whose game has started, for that week only", async () => {
  const user = open(`?roster=${FULL}`);
  await user.click(await screen.findByRole("button", { name: "I started Ja'Marr Chase" }));
  await waitFor(() => expect(sent().at(-1).started).toEqual([id(10004)]));
  expect(url.get("started")).toBe("10004");
  // Saying so about a shared roster doesn't make it this visitor's.
  expect(saved()).toBeNull();
  await user.selectOptions(screen.getByRole("combobox", { name: "Week" }), "5");
  await waitFor(() => expect(url.get("week")).toBe("5"));
  expect(url.get("started")).toBeNull();
  expect(screen.getByText("Replay of week 5.")).toBeTruthy();
});

it("changes the lineup spots within their limits, and remembers them", async () => {
  const user = open(`?roster=${FULL}`);
  await title();
  const button = screen.getByRole("button", { name: /^Lineup spots/ });
  expect(button.textContent).toBe("Lineup spots: 1 QB, 2 RB, 2 WR, 1 TE, 1 FLEX");
  await user.click(button);
  await user.click(screen.getByRole("button", { name: "More Superflex spots" }));
  await waitFor(() => expect(sent().at(-1).slots.SUPERFLEX).toBe(1));
  expect(url.get("slots")).toBe("1-2-2-1-1-1");
  expect(saved()).toEqual({ roster: FULL, slots: "1-2-2-1-1-1" });
  await user.click(screen.getByRole("button", { name: "More Superflex spots" }));
  const more = screen.getByRole("button", { name: "More Superflex spots" });
  expect(more.getAttribute("aria-disabled")).toBe("true");
  await user.click(more);
  expect(url.get("slots")).toBe("1-2-2-1-1-2");
  expect(document.activeElement).toBe(more);
});

it("removes with focus on the next player, clears, and undoes both", async () => {
  const user = open("?roster=10001.10004.10005");
  await user.click(await screen.findByRole("button", { name: "Remove Ja'Marr Chase" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove Justin Jefferson" })));
  await user.click(screen.getByRole("button", { name: "Clear" }));
  const undo = screen.getByRole("button", { name: "Undo" });
  await waitFor(() => expect(document.activeElement).toBe(undo));
  expect(url.get("roster")).toBeNull();
  expect(saved()).toMatchObject({ roster: null });
  await user.click(undo);
  expect(url.get("roster")).toBe("10001.10005");
  expect(saved()).toMatchObject({ roster: "10001.10005" });
});

it("brings back the saved roster and spots", async () => {
  store("10001.10005", "1-2-2-1-2-0");
  open();
  await title();
  await waitFor(() => expect(url.get("roster")).toBe("10001.10005"));
  expect(url.get("slots")).toBe("1-2-2-1-2-0");
});

it("doesn't touch the saved roster for someone else's link until it is changed", async () => {
  store("10001.10005", "2-2-2-1-1-0");
  const user = open("?roster=10002.10004");
  expect(await screen.findByText(/^This isn't the roster saved on this device/)).toBeTruthy();
  await title();
  expect(sent()[0].slots.QB).toBe(1);
  expect(saved()).toEqual({ roster: "10001.10005", slots: "2-2-2-1-1-0" });
  await user.click(await screen.findByRole("button", { name: "Remove Ja'Marr Chase" }));
  expect(saved()).toMatchObject({ roster: "10002" });
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(saved()).toMatchObject({ roster: "10001.10005" });
  await user.click(screen.getByRole("button", { name: "Show my saved roster" }));
  expect(url.get("roster")).toBe("10001.10005");
  expect(url.get("slots")).toBe("2-2-2-1-1-0");
});

it("adds a pasted roster, asks about unclear names and says what it couldn't use", async () => {
  const user = open();
  await user.click(await screen.findByRole("button", { name: "Paste a roster" }));
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Names/ });
  await user.click(box);
  await user.paste("QB josh allen BUF\nBijan Robinson\nD. Smith\nNobody Real\nRavens D/ST");
  await user.click(screen.getByRole("button", { name: "Add these players" }));
  expect(url.get("roster")).toBe("10001.10002");
  expect(box.value).toBe("Nobody Real");
  expect(screen.getByText("Not found:").parentElement!.textContent).toContain("Nobody Real");
  expect(screen.getByText("Left out:").parentElement!.textContent).toContain("Ravens D/ST");
  await user.click(within(screen.getByRole("group", { name: 'Is "D. Smith" this player?' })).getByRole("button", { name: "DeVonta Smith, WR, PHI" }));
  expect(url.get("roster")).toBe("10001.10002.10008");
  expect(screen.queryByRole("group", { name: /D\. Smith/ })).toBeNull();
});

it("doesn't call the box empty after the last question is answered", async () => {
  const user = open();
  await user.click(await screen.findByRole("button", { name: "Paste a roster" }));
  await user.click(screen.getByRole("textbox", { name: /^Names/ }));
  await user.paste("D. Smith");
  await user.click(screen.getByRole("button", { name: "Add these players" }));
  await user.click(screen.getByRole("button", { name: "DeVonta Smith, WR, PHI" }));
  expect(url.get("roster")).toBe("10008");
  expect(screen.queryByText(/no names in the box/)).toBeNull();
});

it("closes the paste box when everybody was found", async () => {
  const user = open();
  await user.click(await screen.findByRole("button", { name: "Paste a roster" }));
  await user.click(screen.getByRole("textbox", { name: /^Names/ }));
  await user.paste("Josh Allen, Bijan Robinson");
  await user.click(screen.getByRole("button", { name: "Add these players" }));
  expect(screen.queryByRole("textbox", { name: /^Names/ })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: /^Your best lineup/ })));
});

it("starts with nothing but the ways to add players", async () => {
  open();
  await screen.findByRole("button", { name: "Add from a screenshot" });
  expect(screen.getByRole("heading", { name: "Add your players" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Week" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Lineup spots/ })).toBeNull();
});

it("adds the players in a screenshot and asks about unclear ones", async () => {
  vi.mocked(readScreenshots).mockResolvedValueOnce({ found: [all[0]!, all[3]!], unclear: [{ text: "d smith", options: [all[7]!, all[6]!] }], unread: 1 });
  const user = open("?roster=10001");
  await user.upload(await screen.findByLabelText("Screenshots of your team"), [picture(), picture()]);
  expect(await screen.findByText("Found 2 players.")).toBeTruthy();
  expect(screen.getByText(/One file couldn't be opened/)).toBeTruthy();
  expect(vi.mocked(readScreenshots).mock.lastCall![0]).toHaveLength(2);
  await waitFor(() => expect(url.get("roster")).toBe("10001.10004"));
  await user.click(within(screen.getByRole("group", { name: 'Which player is "d smith"?' })).getByRole("button", { name: /DeVonta Smith/ }));
  await waitFor(() => expect(url.get("roster")).toBe("10001.10004.10008"));
  expect(screen.queryByRole("group", { name: /d smith/ })).toBeNull();
});

it("says when a screenshot has no players or can't be read", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(readScreenshots).mockResolvedValueOnce({ found: [], unclear: [], unread: 0 }).mockRejectedValueOnce(new Error("offline"));
  const user = open();
  const input = await screen.findByLabelText("Screenshots of your team");
  await user.upload(input, picture());
  expect(await screen.findByText(/^No players were found/)).toBeTruthy();
  await user.upload(input, picture());
  expect(await screen.findByText(/^That didn't work/)).toBeTruthy();
  expect(url.get("roster")).toBeNull();
});

it("shows the lineup first on a phone, and the roster when asked", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("scrollTo", vi.fn());
  const user = open(`?roster=${FULL}`);
  await title();
  expect(screen.queryByRole("combobox", { name: "Add a player" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Edit roster" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Your roster" })));
  await user.click(screen.getByRole("button", { name: "Remove Travis Kelce" }));
  expect(screen.getByRole("combobox", { name: "Add a player" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "See my lineup" }));
  expect(screen.queryByRole("combobox", { name: "Add a player" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: /^Your best lineup/ })));
});

/** Sleeper numbers the players of `all` from 1. */
const league = (league_id: string, name: string) => ({ league_id, name, total_rosters: 10, roster_positions: ["QB", "RB", "WR", "FLEX", "K", "BN"], scoring_settings: { rec: 0.5, pass_td: 4 } });
const onSleeper = (leagues: unknown[], team: Record<string, unknown>) => (path: string) =>
  path === "/user/jaden" ? json({ user_id: "7", display_name: "Jaden" })
  : path === "/user/7/leagues/nfl/2026" ? json(leagues)
  : path === "/state/nfl" ? json({ week: 16, leg: 16 })
  : path.endsWith("/rosters") ? json([{ owner_id: "8", players: ["6"] }, { owner_id: "7", ...team }])
  : json(null);
const TEAM = { players: ["1", "2", "4", "5", "7", "50", "DEN"], starters: ["1", "7", "50", "DEN"] };
async function enter(user: ReturnType<typeof open>, name: string) {
  const box = screen.queryByLabelText("Your Sleeper username");
  if (!box) await user.click(await screen.findByRole("button", { name: "Get my team from Sleeper" }));
  await user.clear(screen.getByLabelText("Your Sleeper username"));
  await user.type(screen.getByLabelText("Your Sleeper username"), `${name}{Enter}`);
}

it("loads a team from Sleeper and lists what to change there", async () => {
  sleeper = onSleeper([league("L1", "Office"), league("L2", "Family")], TEAM);
  const user = open();
  await enter(user, "nobody");
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Sleeper has no user called "nobody"/);
  await enter(user, "jaden");
  await user.click(await screen.findByRole("button", { name: /^Family/ }));
  // Allen starts in both. Jefferson takes the place of Collins.
  const changes = await screen.findByRole("region", { name: /^1 change to make in Sleeper/ });
  expect(within(changes).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["StartJustin Jefferson18.2BenchNico Collins17.0"]);
  expect(changes.textContent).toContain("+1.2 projected");
  expect(within(changes).getByRole("link", { name: /^Open Sleeper/ }).getAttribute("href")).toBe("https://sleeper.com/leagues/L2");
});

it("keeps the Sleeper team fresh, but not over a roster that was changed here", async () => {
  sleeper = onSleeper([league("L1", "Office")], TEAM);
  const user = open();
  // The only league needs no choosing.
  await enter(user, "jaden");
  await title();
  expect(url.get("roster")).toBe("10001.10007.10002.10004.10005");
  expect(url.get("scoring")).toBe("half");
  expect(url.get("slots")).toBe("1-1-1-0-1-0");
  expect(sent().at(-1).started).toEqual([id(10001), id(10007)]);
  expect(screen.queryByRole("button", { name: /^I started/ })).toBeNull();

  sleeper = onSleeper([], { ...TEAM, players: [...TEAM.players, "3"] });
  await user.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(url.get("roster")).toBe("10001.10007.10002.10004.10005.10003"));

  await user.click(screen.getByRole("button", { name: "Remove Chase Brown" }));
  expect(await screen.findByText(/^The roster or lineup spots here aren't/)).toBeTruthy();
  expect(screen.queryByText(/in Sleeper$/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Use my Sleeper team" }));
  await waitFor(() => expect(url.get("roster")).toContain("10003"));

  sleeper = () => { throw new TypeError("offline"); };
  await user.click(await screen.findByRole("button", { name: "Check again" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Sleeper can't be reached/);
  await title();
});

const HOME = "10001.10007.10002.10004.10005";
/** The only league, imported. */
async function withTeam(team: Record<string, unknown> = TEAM, search = "") {
  sleeper = onSleeper([league("L1", "Office")], team);
  const user = open(search);
  await enter(user, "jaden");
  await waitFor(() => expect(url.get("roster")).toMatch(/^10001\./));
  await screen.findByText(/^From Sleeper, checked/);
  return user;
}

const OTHER = { players: ["3", "4", "6"], starters: ["3"] };
/** Two leagues with a team of their own. The second one scores PPR and has a spot for a tight end. */
const twoLeagues = (path: string) => {
  const leagues = [league("L1", "Office"), { ...league("L2", "Family"), roster_positions: ["QB", "RB", "WR", "TE"], scoring_settings: { rec: 1 } }];
  return onSleeper(leagues, path.includes("L2") ? OTHER : TEAM)(path);
};
const place = () => ["roster", "slots", "scoring", "week"].map((key) => url.get(key));
async function withTwo() {
  sleeper = twoLeagues;
  const user = open();
  await enter(user, "jaden");
  await user.click(await screen.findByRole("button", { name: /^Office/ }));
  await waitFor(() => expect(place()).toEqual([HOME, "1-1-1-0-1-0", "half", "16"]));
  return user;
}
const leagueBox = () => screen.findByRole<HTMLSelectElement>("combobox", { name: "Sleeper league" });

it("switches between Sleeper leagues from the bar, and back with Undo", async () => {
  const user = await withTwo();
  const box = await leagueBox();
  expect([...box.options].map((o) => o.text)).toEqual(["Office", "Family"]);
  await user.selectOptions(screen.getByRole("combobox", { name: "Week" }), "17");
  await user.selectOptions(box, "Family");
  await waitFor(() => expect(place()).toEqual(["10003.10004.10006", "1-1-1-1-0-0", "ppr", "17"]));
  expect(box.value).toBe("L2");
  expect(document.activeElement).toBe(box);
  expect(screen.getByText("Switched to Family.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(place()).toEqual([HOME, "1-1-1-0-1-0", "half", "17"]));
  expect(box.value).toBe("L1");
});

it("offers the leagues on the next visit, also when Sleeper doesn't answer", async () => {
  await withTwo();
  cleanup();
  sleeper = () => { throw new TypeError("offline"); };
  const user = open();
  const box = await leagueBox();
  await user.selectOptions(box, "Family");
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Sleeper can't be reached/);
  expect(box.value).toBe("L1");
  expect(url.get("roster")).toBe(HOME);
  sleeper = twoLeagues;
  await user.selectOptions(box, "Family");
  await waitFor(() => expect(url.get("roster")).toBe("10003.10004.10006"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("finds the leagues of a team that was read before they were remembered", async () => {
  await withTwo();
  cleanup();
  window.localStorage.removeItem("apex-ngs.sleeper-leagues");
  open();
  expect([...(await leagueBox()).options].map((o) => o.text)).toEqual(["Office", "Family"]);
});

it("ends with the league that was chosen last, whichever answers first", async () => {
  const user = await withTwo();
  const box = await leagueBox();
  let answer = () => {};
  const waiting = new Promise<void>((done) => { answer = done; });
  const usual = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (to, init) => {
    if (to.endsWith("/L2/rosters")) await waiting;
    return usual(to, init);
  });
  await user.selectOptions(box, "Family");
  expect(box.value).toBe("L2");
  await user.selectOptions(box, "Office");
  answer();
  await act(() => new Promise((done) => { setTimeout(done, 50); }));
  fetchMock.mockImplementation(usual);
  expect(box.value).toBe("L1");
  expect(url.get("roster")).toBe(HOME);
});

it("doesn't put a league on screen after Undo", async () => {
  store("10001.10002");
  const user = await withTwo();
  const box = await leagueBox();
  let answer = () => {};
  const waiting = new Promise<void>((done) => { answer = done; });
  const usual = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (to, init) => {
    if (to.endsWith("/L2/rosters")) await waiting;
    return usual(to, init);
  });
  await user.selectOptions(box, "Family");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(url.get("roster")).toBe("10001.10002"));
  answer();
  await act(() => new Promise((done) => { setTimeout(done, 50); }));
  fetchMock.mockImplementation(usual);
  expect(url.get("roster")).toBe("10001.10002");
  expect(saved()).toMatchObject({ roster: "10001.10002" });
  expect(box.value).toBe("L1");
});

it("keeps who has started apart for each league", async () => {
  // Sleeper is still in week 15, so its starters say nothing about week 16.
  const user = await (async () => {
    const before = twoLeagues;
    sleeper = (path) => (path === "/state/nfl" ? json({ week: 15 }) : before(path));
    const user = open();
    await enter(user, "jaden");
    await user.click(await screen.findByRole("button", { name: /^Office/ }));
    return user;
  })();
  // Chase is on both teams.
  await user.click(await screen.findByRole("button", { name: "I started Ja'Marr Chase" }));
  await waitFor(() => expect(url.get("started")).toBe("10004"));
  await user.selectOptions(await leagueBox(), "Family");
  await waitFor(() => expect(url.get("roster")).toBe("10003.10004.10006"));
  expect(url.get("started")).toBeNull();
  await user.selectOptions(await leagueBox(), "Office");
  await waitFor(() => expect(url.get("roster")).toBe(HOME));
  expect(url.get("started")).toBe("10004");
});

it("shows an example in the week it is for, and starts over with this week", async () => {
  const user = open();
  await user.click(await screen.findByRole("button", { name: "See an example" }));
  await waitFor(() => expect(url.get("week")).toBe("17"));
  expect(url.get("roster")).toBe(FULL);
  expect(await screen.findByText(/^This is an example roster/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "See an example" })).toBeNull();
  expect(saved()).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear" }));
  expect([url.get("roster"), url.get("week")]).toEqual([null, null]);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect([url.get("roster"), url.get("week")]).toEqual([FULL, "17"]);
  expect(await screen.findByText(/^This is an example roster/)).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "Remove Josh Allen" }));
  // Changed, it is the visitor's own.
  expect(screen.queryByText(/^This is an example roster/)).toBeNull();
});

it("goes back from the example to the first screen", async () => {
  const user = open();
  await user.click(await screen.findByRole("button", { name: "See an example" }));
  await waitFor(() => expect(url.get("roster")).toBe(FULL));
  await act(async () => navigate(-1));
  expect(url.get("roster")).toBeNull();
  expect(await screen.findByRole("button", { name: "See an example" })).toBeTruthy();
});

it("closes a weather note on Escape or a tap elsewhere, which still does what it does", async () => {
  weather = () => json({ games: [{ teams: ["BUF", "MIN", "HOU"], kind: "rain", text: "Rain, 40 degrees" }] });
  const user = open(`?roster=${FULL}`);
  const symbol = (name: string) => screen.findByRole("button", { name: `Weather for ${name}` });
  const notes = () => screen.queryAllByText("Rain, 40 degrees.");
  const allen = await symbol("Josh Allen");
  await user.click(allen);
  await user.keyboard("{Escape}");
  expect(notes()).toHaveLength(0);
  expect(document.activeElement).toBe(allen);
  await user.click(allen);
  await user.click(notes()[0]!);
  expect(notes()).toHaveLength(1);
  await user.click(await symbol("Nico Collins"));
  expect(notes()).toHaveLength(1);
  expect(allen.getAttribute("aria-expanded")).toBe("false");
  await user.click(screen.getByRole("heading", { name: "Bench" }));
  expect(notes()).toHaveLength(0);
  await user.click(allen);
  await user.click(screen.getByRole("button", { name: "Remove Travis Kelce" }));
  expect(notes()).toHaveLength(0);
  expect(url.get("roster")).not.toContain("10006");
  // Before the click the note is still there, or the button would move away from under a finger.
  await user.click(allen);
  await user.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("button", { name: "Clear" }) });
  expect(notes()).toHaveLength(1);
});

it("only gives Sleeper advice for the lineup spots of the league", async () => {
  const user = await withTeam();
  await screen.findByRole("region", { name: /to make in Sleeper/ });
  await user.click(screen.getByRole("button", { name: /^Lineup spots/ }));
  await user.click(screen.getByRole("button", { name: "More Superflex spots" }));
  expect(await screen.findByText(/^The roster or lineup spots here aren't/)).toBeTruthy();
  expect(screen.queryByRole("region", { name: /to make in Sleeper/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Use my Sleeper team" }));
  await waitFor(() => expect(url.get("slots")).toBe("1-1-1-0-1-0"));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: /^Your best lineup/ })));
});

it("brings back the saved roster, scoring and league when an import is undone", async () => {
  store("10003.10006", "1-1-1-1-1-0");
  // A friend's link is on screen, which must not end up as the saved roster.
  const user = await withTeam(TEAM, "?roster=10008&scoring=ppr");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(saved()).toEqual({ roster: "10003.10006", slots: "1-1-1-1-1-0" });
  await waitFor(() => expect([url.get("roster"), url.get("scoring")]).toEqual(["10008", "ppr"]));
});

it("opens a Sleeper team in its league's scoring, whatever was chosen on another page", async () => {
  await withTeam();
  cleanup();
  window.localStorage.setItem("apex-ngs.scoring", "ppr");
  open();
  await title();
  await waitFor(() => expect(url.get("scoring")).toBe("half"));
  expect(sent().at(-1).scoring).toBe("half");
  cleanup();
  // A choice in the address still counts.
  open("?scoring=standard");
  await title();
  expect(sent().at(-1).scoring).toBe("standard");
});

it("puts starters whose games have begun in the link", async () => {
  lineup = (body) => {
    const { starters } = makeLineup();
    return json(makeLineup({ week: (body.week as number | null) ?? 16, starters: [{ ...starters[0]!, locked: (body.started as string[]).includes(id(10001)) }, ...starters.slice(1)] }));
  };
  await withTeam();
  await waitFor(() => expect(url.get("started")).toBe("10001"));
});

it("says when a Sleeper starter isn't in the data, can't be replaced or is on injured reserve", async () => {
  // 51 is a receiver without games, and Robinson is ruled out.
  await withTeam({ players: ["1", "7", "2", "5", "51"], starters: ["1", "2", "51"], reserve: ["5"] });
  const list = await screen.findByRole("region", { name: "1 change to make in Sleeper" });
  expect(list.textContent).toMatch(/Start.*Jefferson.*Bench.*Robinson.*On injured reserve in Sleeper, so move Justin Jefferson off it first/);
  expect(list.textContent).not.toContain("projected");
});

it("doesn't call a lineup the best one when a starter can't play", async () => {
  await withTeam({ players: ["1", "7", "2", "5"], starters: ["1", "5", "2"] });
  const list = await screen.findByRole("region", { name: "1 change to make in Sleeper" });
  expect(list.textContent).toMatch(/Bench.*Bijan Robinson.*Ruled out \(knee\)\. Nobody else on your roster fits/);
});

it("doesn't compare a best ball league", async () => {
  sleeper = onSleeper([{ ...league("L1", "Office"), settings: { best_ball: 1 } }], TEAM);
  await enter(open(), "jaden");
  expect(await screen.findByText(/^This is a best ball league/)).toBeTruthy();
  expect(screen.queryByText(/to make in Sleeper/)).toBeNull();
});

it("asks for the league again in a new season", async () => {
  await withTeam();
  cleanup();
  const kept = JSON.parse(window.localStorage.getItem("apex-ngs.sleeper")!) as object;
  window.localStorage.setItem("apex-ngs.sleeper", JSON.stringify({ ...kept, season: 2025 }));
  open();
  await title();
  expect(screen.queryByText(/From Sleeper/)).toBeNull();
  expect(screen.getByRole("button", { name: "Get my team from Sleeper" })).toBeTruthy();
});

it("leaves a saved roster alone when an old link to the Sleeper team is refreshed", async () => {
  await withTeam();
  cleanup();
  const kept = JSON.parse(window.localStorage.getItem("apex-ngs.sleeper")!) as object;
  window.localStorage.setItem("apex-ngs.sleeper", JSON.stringify({ ...kept, at: 0 }));
  store("10003.10006");
  sleeper = onSleeper([], { ...TEAM, players: [...TEAM.players, "3"] });
  fetchMock.mockClear();
  open(`?roster=${HOME}&slots=1-1-1-0-1-0`);
  await title();
  await waitFor(() => expect(fetchMock.mock.calls.some(([to]) => to.endsWith("/rosters"))).toBe(true));
  await act(() => new Promise((done) => { setTimeout(done, 50); }));
  expect(saved()).toEqual({ roster: "10003.10006", slots: "1-2-2-1-1-0" });
  expect(url.get("roster")).toBe(HOME);
});

it("follows a Sleeper team that another tab has read", async () => {
  await withTeam();
  const kept = JSON.parse(window.localStorage.getItem("apex-ngs.sleeper")!) as object;
  window.localStorage.setItem("apex-ngs.sleeper", JSON.stringify({ ...kept, roster: `${HOME}.10003` }));
  store(`${HOME}.10003`, "1-1-1-0-1-0");
  act(() => { window.dispatchEvent(new Event("storage")); });
  await waitFor(() => expect(url.get("roster")).toBe(`${HOME}.10003`));
  expect(await screen.findByText(/^From Sleeper, checked/)).toBeTruthy();
});

it("takes back a change that replaced the saved roster with someone else's", async () => {
  store("10003.10006");
  const user = open("?roster=10001.10005");
  await user.click(await screen.findByRole("combobox", { name: "Add a player" }));
  await user.keyboard("smith{Enter}");
  await waitFor(() => expect(saved()).toEqual({ roster: "10001.10005.10008", slots: "1-2-2-1-1-0" }));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(saved()).toEqual({ roster: "10003.10006", slots: "1-2-2-1-1-0" });
  expect(url.get("roster")).toBe("10001.10005");
});

it("remembers who started, by week, for the visitor's own roster", async () => {
  store(FULL);
  const user = open();
  await user.click(await screen.findByRole("button", { name: "I started Ja'Marr Chase" }));
  await waitFor(() => expect(url.get("started")).toBe("10004"));
  const week = screen.getByRole("combobox", { name: "Week" });
  await user.selectOptions(week, "5");
  await waitFor(() => expect(url.get("week")).toBe("5"));
  expect(url.get("started")).toBeNull();
  await user.selectOptions(week, "16");
  await waitFor(() => expect(url.get("started")).toBe("10004"));
  cleanup();
  open();
  await waitFor(() => expect(url.get("started")).toBe("10004"));
  await waitFor(() => expect(sent().at(-1).started).toEqual([id(10004)]));
  await user.click(await screen.findByRole("button", { name: "I started Ja'Marr Chase", pressed: true }));
  cleanup();
  open();
  await title();
  expect(url.get("started")).toBeNull();
});

it("removes one player for a double tap, and brings back that he has started", async () => {
  const user = open(`?roster=${FULL}&week=16&scoring=ppr&started=10001`);
  await user.click(await screen.findByRole("button", { name: "Remove Josh Allen" }));
  await user.click(screen.getByRole("button", { name: "Remove Bijan Robinson" }));
  expect(url.get("roster")).toBe("10002.10003.10004.10005.10006.10007.10008");
  expect(url.get("started")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(url.get("roster")).toBe(FULL);
  expect(url.get("started")).toBe("10001");
});

it("grades itself on the roster, in a chart and a table", async () => {
  open(`?roster=${FULL}`);
  expect(await screen.findByText(/^Over 15 weeks this tool's lineups/)).toBeTruthy();
  expect(sent("lineup/history")).toEqual([{ player_ids: all.map((p) => p.player_id), scoring: "ppr", slots: sent()[0].slots }]);
  expect(screen.getByRole("img", { name: "Week 1: This tool 120.2, Highest averages 100.1, Best possible 140.0" })).toBeTruthy();
  const rows = screen.getAllByRole("row", { hidden: true }).map((row) => [...row.children].map((cell) => cell.textContent));
  expect(rows).toContainEqual(["1", "120.2", "100.1", "140.0", "+20.1"]);
  expect(rows).toContainEqual(["All", "1,500.4", "1,458.1", "1,800.0", "+42.3"]);
  expect(screen.getByText(/today's roster for every week/)).toBeTruthy();
});

it("doesn't replay the season for a few players", async () => {
  open("?roster=10001.10005");
  await title();
  expect(await screen.findByText(/^Add enough players to fill most/)).toBeTruthy();
  expect(sent("lineup/history")).toEqual([]);
});

it("keeps the lineup when the report card fails, and tries again", async () => {
  history = () => json({ detail: "The report card broke." }, 500);
  const user = open(`?roster=${FULL}`);
  expect(await screen.findByText(/^The report card broke\./)).toBeTruthy();
  await title();
  history = () => json(makeHistory());
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/^Over 15 weeks/)).toBeTruthy();
});

it("offers another try when the API can't be reached, and not when the roster is the problem", async () => {
  lineup = () => { throw new TypeError("offline"); };
  const user = open("?roster=10001.10005");
  expect(await screen.findByText("This site can't be reached. Check your connection.")).toBeTruthy();
  lineup = () => json(makeLineup());
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await title();
  cleanup();
  lineup = () => json({ detail: "We don't have data for one of those players." }, 404);
  open("?roster=10001.99999");
  expect(await screen.findByText("We don't have data for one of those players.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(await screen.findByRole("button", { name: "Remove Unknown player" })).toBeTruthy();
});

it("tells the site owner how to load data", async () => {
  loaded = false;
  open();
  expect(await screen.findByText("Fantasy data isn't loaded yet")).toBeTruthy();
});

it("works when storage is blocked", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  const user = open("?roster=10001.10004.10005");
  await user.click(await screen.findByRole("button", { name: "Remove Ja'Marr Chase" }));
  await title();
  expect(url.get("roster")).toBe("10001.10005");
});

it("keeps the roster in the menu link, away from other screens", async () => {
  const user = open("?roster=10001.10005");
  await title();
  await waitFor(() => expect(url.get("week")).toBe("16"));
  const menu = within(screen.getByRole("navigation", { name: "Screens" }));
  await user.click(menu.getByRole("link", { name: "Start/Sit" }));
  expect(url.toString()).toBe("");
  await user.click(menu.getByRole("link", { name: "Lineup" }));
  expect(url.get("roster")).toBe("10001.10005");
});

/** What another tab does: it writes, and this one is told. */
const otherTab = (roster: string, slots?: string) => act(() => { store(roster, slots); window.dispatchEvent(new StorageEvent("storage", { key: "apex-ngs.lineup" })); });

it("shows and keeps what another tab changed", async () => {
  store("10001.10005");
  const user = open("?roster=10001.10005");
  await title();
  otherTab("10001.10005.10006", "1-2-3-1-1-0");
  await waitFor(() => expect(url.get("roster")).toBe("10001.10005.10006"));
  expect(url.get("slots")).toBe("1-2-3-1-1-0");
  expect(screen.queryByText(/^This isn't the roster saved/)).toBeNull();
  // Even when the news of it hasn't arrived yet.
  store("10001.10005.10006.10007", "1-2-3-1-1-0");
  await user.click(screen.getByRole("button", { name: "Remove Josh Allen" }));
  expect(saved()).toEqual({ roster: "10005.10006.10007", slots: "1-2-3-1-1-0" });
  expect(url.get("roster")).toBe("10005.10006.10007");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(url.get("roster")).toBe("10001.10005.10006.10007");
});

it("takes over the first roster from another tab, but not on top of a shared one", async () => {
  open();
  await screen.findByRole("combobox", { name: "Add a player" });
  otherTab("10001");
  await waitFor(() => expect(url.get("roster")).toBe("10001"));
  cleanup();
  open("?roster=10002.10004");
  await title();
  otherTab("10001.10006");
  expect(url.get("roster")).toBe("10002.10004");
  expect(await screen.findByText(/^This isn't the roster saved/)).toBeTruthy();
});

it("undoes only the roster, and keeps who has started and the week", async () => {
  const user = open(`?roster=${FULL}&week=16&scoring=ppr&started=10003`);
  await user.click(await screen.findByRole("button", { name: "Remove Travis Kelce" }));
  await user.click(await screen.findByRole("button", { name: "I started Ja'Marr Chase" }));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(url.get("roster")).toBe(FULL);
  expect(url.get("started")).toBe("10003.10004");
  await user.click(screen.getByRole("button", { name: "Remove Travis Kelce" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Week" }), "5");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(url.get("roster")).toBe(FULL);
  expect(url.get("week")).toBe("5");
  expect(url.get("started")).toBeNull();
});

it("links to Start/Sit only when that gives the same answer", async () => {
  lineup = () => json(makeLineup({ calls: makeLineup().calls.map((call) => ({ ...call, comparable: false })) }));
  open(`?roster=${FULL}`);
  await screen.findByRole("heading", { name: /^Start Justin Jefferson over/ });
  expect(screen.queryByRole("link", { name: /^Compare them/ })).toBeNull();
});

it("shows zero for a locked player who didn't play, as in the total", async () => {
  const absent = player(10004, { points: 18.9, status: "started", note: "Already played" });
  const waiting = player(10005, { points: 17.4, status: "started", note: "Game has already started" });
  const over: Partial<Lineup> = {
    total: 39.7, bench: [], calls: [],
    starters: [
      { slot: "QB", player: player(10001, { points: 22.3 }), locked: false, absent: false },
      { slot: "WR", player: absent, locked: true, absent: true }, { slot: "WR", player: waiting, locked: true, absent: false },
    ],
  };
  lineup = () => json(makeLineup(over));
  open(`?roster=${FULL}&started=10004.10005`);
  await title();
  const rows = within(screen.getByRole("list", { name: "Starters" })).getAllByRole("listitem").map((li) => li.textContent);
  expect(rows[1]).toMatch(/0\.0didn't play18\.9 projected$/);
  expect(rows[1]).not.toContain("Already played");
  expect(rows[2]).toMatch(/17\.4projected$/);
});

it("says plainly who did better", () => {
  expect(reportHeadline(totals)).toBe(
    "Over 15 weeks this tool's lineups would have scored 42.3 points more than starting your highest season averages. It was ahead in 8 weeks, behind in 5 and level in 2.",
  );
  expect(reportHeadline({ ...totals, formula: 90, average: 101.5, weeks: 1, ahead: 0, behind: 1, level: 0 })).toBe(
    "Over 1 week this tool's lineups would have scored 11.5 points fewer than starting your highest season averages. It was ahead in 0 weeks and behind in 1.",
  );
  expect(reportHeadline({ ...totals, formula: 90, average: 90, weeks: 3, ahead: 0, behind: 0, level: 3 })).toBe(
    "Over 3 weeks this tool's lineups would have scored exactly as many points as starting your highest season averages. They were level every week.",
  );
});

it("explains an empty spot, a total and a call without a percentage", () => {
  const { starters } = makeLineup();
  expect(whyEmpty("TE", { starters, bench: [] })).toBe("Add a tight end to fill this spot.");
  expect(whyEmpty("FLEX", { starters, bench: [] })).toBe("Everyone who fits is starting already. Add a running back, a wide receiver or a tight end.");
  expect(totalLabel(makeLineup())).toBe("projected points");
  expect(totalLabel(makeLineup({ total: 34.3, starters: [starters[0]!, { slot: "WR", player: player(10004, { actual: 12 }), locked: true, absent: false }] }))).toBe("points, scored so far and projected");
  expect(totalLabel(makeLineup({ total: 12, starters: [{ slot: "WR", player: player(10004, { actual: 12 }), locked: true, absent: false }] }))).toBe("points scored");
  expect(sureness({ label: null, chance: null, gap: 0.4 })).toBe("0.4 points apart.");
});

it("has a weather symbol for each player still to play, which says more when tapped", async () => {
  weather = () => json({ games: [{ teams: ["DET", "MIN"], kind: "wind", text: "28°F, wind 18 mph, snow likely" }, { teams: ["CIN", "ATL"], kind: "fair", text: "50°F, wind 5 mph" }] });
  const user = open(`?roster=${FULL}&week=16`);
  await title();
  const list = screen.getByRole("list", { name: "Starters" });
  const symbol = await within(list).findByRole("button", { name: "Weather for Justin Jefferson" });
  expect(screen.queryByText(/wind 18 mph/)).toBeNull();
  // Chase has started already.
  expect(screen.queryByRole("button", { name: "Weather for Ja'Marr Chase" })).toBeNull();
  await user.click(symbol);
  expect(symbol.getAttribute("aria-expanded")).toBe("true");
  expect(within(list).getByText(/wind 18 mph, snow likely\. Wind like this has cost receivers and tight ends about 0\.7 points/)).toBeTruthy();
  await user.click(symbol);
  expect(screen.queryByText(/wind 18 mph/)).toBeNull();
});

it("has no weather symbols without an answer", async () => {
  weather = () => json({ detail: "no" }, 500);
  open(`?roster=${FULL}&week=16`);
  await title();
  expect(screen.queryByRole("button", { name: /^Weather for/ })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
