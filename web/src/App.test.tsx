import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { finishToday } from "./goLong/testing";
import { loadPlays, SEASONS } from "./simulator/model";

/** Holds the Compare download back until a test lets it finish. */
const download = vi.hoisted(() => {
  const gate = { finish: () => {}, done: Promise.resolve() };
  gate.done = new Promise<void>((resolve) => { gate.finish = resolve; });
  return gate;
});
vi.mock("./screens/Compare", async () => {
  await download.done;
  return { Compare: () => <h1>Compare is here</h1> };
});

const PLAYERS = [["1", "Ja'Marr Chase"], ["2", "Justin Jefferson"]].map(([player_id, player_name]) => ({ player_id, player_name, team: "CIN" }));

let broken: boolean;
beforeEach(() => {
  finishToday();
  broken = false;
  vi.stubGlobal("fetch", async (url: string) => {
    if (broken) return new Response("Internal Server Error", { status: 500 });
    if (url.endsWith("/seasons")) return Response.json({ seasons: [2026, 2025], default: 2026 });
    if (url.includes("/analytics/receivers"))
      return Response.json({ data: PLAYERS.map((p) => ({ ...p, season: 2026, targets: 50, receptions: 30, cushion: 6, separation: 3, catch_pct: 60, air_yards: 9, route_separation_index: 1, cushion_delta: 0 })) });
    if (url.endsWith("/fantasy/players")) return Response.json({ players: PLAYERS.map((p) => ({ ...p, position: "WR" })) });
    if (url.includes("/player-trend/")) return Response.json({ weeks: [] });
    return Response.json({ detail: "Not in this test" }, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function open(url: string) {
  window.history.replaceState(null, "", url);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BrowserRouter><App /></BrowserRouter>
    </QueryClientProvider>,
  );
}
const menu = (name: string) => within(screen.getByRole("navigation", { name: "Screens" })).getByRole("link", { name });
const address = () => window.location.pathname + window.location.search;
const pause = (ms: number) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));

it("keeps a menu click while the next screen downloads, whatever the old screen still writes", async () => {
  open("/receivers");
  await userEvent.type(await screen.findByRole("searchbox"), "ch");
  await userEvent.click(menu("Compare"));
  await pause(400);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Wide receivers");
  expect(address()).toBe("/compare");

  // Turning back saves the filter that was dropped on the way out.
  await userEvent.click(menu("Players"));
  await waitFor(() => expect(address()).toBe("/receivers?q=ch"));
  await userEvent.click(menu("Compare"));

  // The season belongs to every screen, so the one on its way opens with it.
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Season" }), "2025");
  expect(address()).toBe("/compare?season=2025");

  await act(async () => download.finish());
  expect(await screen.findByRole("heading", { name: "Compare is here" })).toBeTruthy();
  await waitFor(() => expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Season" }).value).toBe("2025"));
  expect(address()).toBe("/compare?season=2025");
});

it("groups the screens into sections and reopens each where it was left", async () => {
  open("/start-sit?week=5");
  const section = (name: string) => within(screen.getByRole("navigation", { name: "Sections" })).getByRole("link", { name });
  const tabs = () => within(screen.getByRole("navigation", { name: "Screens" })).getAllByRole("link").map((a) => a.textContent);
  expect(within(screen.getByRole("navigation", { name: "Sections" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["Home", "Stats", "Play", "Fantasy Helper", "Blitz"]);
  expect(section("Fantasy Helper").getAttribute("aria-current")).toBe("true");
  expect(section("Stats").getAttribute("aria-current")).toBeNull();
  expect(tabs()).toEqual(["Start/Sit", "Lineup"]);

  await userEvent.click(section("Stats"));
  expect(address()).toBe("/quarterbacks");
  // The menu follows once the screen has downloaded.
  await waitFor(() => expect(tabs()).toEqual(["Players", "Teams", "Compare", "Coverage", "Search"]));
  await userEvent.click(menu("Coverage"));
  await waitFor(() => expect(menu("Coverage").getAttribute("aria-current")).toBe("page"));
  await userEvent.click(section("Fantasy Helper"));
  expect(address()).toBe("/start-sit?week=5");
  await userEvent.click(section("Play"));
  expect(address()).toBe("/go-long");
  expect(tabs()).toEqual(["Go Long", "Simulator"]);
  await userEvent.click(section("Stats"));
  expect(address()).toBe("/coverage");

  await userEvent.click(screen.getByRole("link", { name: "Data status" }));
  expect(address()).toBe("/status");
  await waitFor(() => expect(section("Stats").getAttribute("aria-current")).toBeNull());
  expect(screen.queryByRole("navigation", { name: "Screens" })).toBeNull();
});

it("opens the simulator without the stats, and brings its play back from another screen", async () => {
  broken = true;
  const play = `play=${(await loadPlays(SEASONS[0]!))[5]!.id}&route=slant`;
  open(`/simulator?season=2025&${play}`);
  expect(await screen.findByRole("heading", { name: "Play simulator: Change a play" })).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Reset" })).toBeTruthy();
  await waitFor(() => expect(document.title).toBe("Simulator | Apex-NGS"));
  const section = (name: string) => within(screen.getByRole("navigation", { name: "Sections" })).getByRole("link", { name });
  await userEvent.click(section("Stats"));
  expect(address()).toBe("/quarterbacks?season=2025");
  await waitFor(() => expect(menu("Players").getAttribute("aria-current")).toBe("page"));
  await userEvent.click(section("Play"));
  expect(address()).toBe(`/simulator?season=2025&${play}`);
});

it("keeps Blitz out of a game whose address is written with percent codes, and survives a broken code", async () => {
  for (const [address, title] of [["/%73imulator", "Simulator"], ["/go%2Dlong/", "Go Long"]] as const) {
    open(address);
    await waitFor(() => expect(document.title).toBe(`${title} | Apex-NGS`));
    expect(within(screen.getByRole("navigation", { name: "Sections" })).getByRole("link", { name: "Blitz" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("button", { name: /Blitz/ })).toBeNull();
    cleanup();
  }
  open("/%zz");
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
});

it("names the round of the guessing game in the title", async () => {
  open("/simulator?round=7");
  await waitFor(() => expect(document.title).toBe("Caught or picked? Round 7 | Apex-NGS"));
  await userEvent.click(await screen.findByRole("link", { name: "Change a play" }));
  await waitFor(() => expect(document.title).toBe("Simulator | Apex-NGS"));
});

it("leaves the address of the play before alone when Back comes right after a change", async () => {
  const [first, ...others] = await loadPlays(SEASONS[0]!);
  const second = others.find((p) => p.offense === first!.offense)!;
  open(`/simulator?play=${first!.id}`);
  await screen.findByTestId("chance");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Play" }), second.id);
  await waitFor(() => expect(address()).toBe(`/simulator?play=${second.id}`));
  const depth = await screen.findByRole<HTMLInputElement>("slider", { name: "Throw depth" });
  fireEvent.change(depth, { target: { value: depth.min } });
  act(() => window.history.back());
  await waitFor(() => expect(address()).toBe(`/simulator?play=${first!.id}`));
  await pause(400);
  expect(address()).toBe(`/simulator?play=${first!.id}`);
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
});

it("says when a season in the link isn't there, and puts the one it shows in the address", async () => {
  open("/receivers?season=2019&wr=2");
  const note = "The 2019 season isn't available, so this shows 2026.";
  expect(await screen.findByText(note)).toBeTruthy();
  await waitFor(() => expect(address()).toBe("/receivers?season=2026&wr=2"));
  expect(screen.getByText(note)).toBeTruthy();
  const season = screen.getByRole("combobox", { name: "Season" });
  await userEvent.selectOptions(season, "2025");
  expect(screen.queryByText(note)).toBeNull();
  await userEvent.selectOptions(season, "2026");
  expect(screen.queryByText(note)).toBeNull();
  cleanup();

  open("/receivers?season=last");
  expect(await screen.findByText("That season isn't available, so this shows 2026.")).toBeTruthy();
  cleanup();
  open("/receivers?season=2025");
  await screen.findByRole("searchbox");
  expect(screen.queryByText(/isn't available/)).toBeNull();
});

it("tells visitors that the stats didn't load, and only a developer how to start the API", async () => {
  broken = true;
  open("/receivers");
  expect(await screen.findByText(/uvicorn/)).toBeTruthy();
  cleanup();

  vi.stubEnv("DEV", false);
  open("/receivers");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("The stats didn't loadTry again in a minute.Try again");
  broken = false;
  await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("searchbox")).toBeTruthy();
});

it("opens on Home, and sends older links to Receivers there, without another step in the history", async () => {
  const steps = window.history.length;
  // Facebook adds this to every link.
  open("/?fbclid=abc");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("See what the box score misses");
  expect(document.title).toBe("Apex-NGS: Next Gen Stats for everyday fans");
  expect(screen.queryByRole("combobox", { name: "Season" })).toBeNull();
  // What didn't load is left out, and a name leads to its page.
  expect((await screen.findByRole("link", { name: /Most open receiver/ })).getAttribute("href")).toBe("/receivers?wr=1");
  expect(screen.queryByText("Best offense")).toBeNull();
  cleanup();

  open("/?season=2025&wr=2&q=jeff");
  expect(await screen.findByRole("heading", { name: "Wide receivers" })).toBeTruthy();
  expect(address()).toBe("/receivers?season=2025&wr=2&q=jeff");
  // With the season, the way back to Home would be such a link too.
  expect(screen.getByRole("link", { name: "Apex-NGS home" }).getAttribute("href")).toBe("/");
  expect(within(screen.getByRole("navigation", { name: "Sections" })).getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
  expect(window.history.length).toBe(steps);
});

it("takes a question from Home to Blitz", async () => {
  // jsdom has no way to open a dialog.
  HTMLDialogElement.prototype.show = HTMLDialogElement.prototype.close = () => {};
  open("/");
  await userEvent.type(screen.getByRole("textbox", { name: "Ask Blitz" }), "Who won?{Enter}");
  expect(address()).toBe("/blitz");
  expect(screen.getByTitle("Chat with Blitz")).toBeTruthy();
});

it("names the players of the page in the browser's title", async () => {
  open("/start-sit?p=1,2");
  await waitFor(() => expect(document.title).toBe("Ja'Marr Chase or Justin Jefferson | Apex-NGS"));
  cleanup();
  open("/start-sit?p=1,nobody");
  await screen.findByRole("heading", { name: "Who should I start?" });
  await pause(50);
  expect(document.title).toBe("Start/Sit | Apex-NGS");
  cleanup();
  open("/receivers?wr=2");
  await waitFor(() => expect(document.title).toBe("Justin Jefferson | Apex-NGS"));
  await userEvent.click(menu("Compare"));
  await waitFor(() => expect(document.title).toBe("Compare | Apex-NGS"));
  cleanup();
  open("/compare?a=2&b=1");
  await waitFor(() => expect(document.title).toBe("Justin Jefferson and Ja'Marr Chase compared | Apex-NGS"));
});
