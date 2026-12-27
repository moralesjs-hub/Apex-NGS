import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SeasonContext } from "../state";
import { Search } from "./Search";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const match = (id: string, name: string, score: number) =>
  ({ player_id: id, player_name: name, season: 2026, dossier: `Report on ${name}`, similarity_score: score });

let gemini: boolean;
let canIndex: boolean | undefined;
let indexed: Record<string, number>;
let search: () => Promise<Response>;
let index: () => Promise<Response>;
const fetchMock = vi.fn(async (url: string, _init: RequestInit = {}) => {
  if (url === "/api/system/status") return json({ seasons: [2026], indexed_dossiers: indexed, gemini_configured: gemini, can_index: canIndex });
  if (url.startsWith("/api/analytics/receivers")) return json({ data: [{ player_id: "w", player_name: "Jakobi Meyers" }] });
  if (url.startsWith("/api/analytics/qbs")) return json({ data: [{ player_id: "q", player_name: "Jared Goff" }] });
  if (url.startsWith("/api/scout/batch-index")) return index();
  return search();
});
const searches = () =>
  fetchMock.mock.calls.filter(([url]) => url.endsWith("semantic-search")).map(([, init]) => JSON.parse(String(init?.body)) as unknown);

beforeEach(() => {
  gemini = true;
  canIndex = true;
  indexed = { "2026": 10 };
  search = async () => json({ results: [], total_indexed: 10 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function open(url = "/search") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}><SeasonContext value={2026}><Search /></SeasonContext></MemoryRouter>
    </QueryClientProvider>,
  );
}

it("says that search is off, without a form, and tells only a developer how to turn it on", async () => {
  gemini = false;
  open("/search?q=burner");
  expect(await screen.findByText("Search is off right now.")).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.getByText("GEMINI_API_KEY")).toBeTruthy();
  expect(searches()).toEqual([]);
  cleanup();

  vi.stubEnv("DEV", false);
  open("/search");
  await screen.findByText("Search is off right now.");
  expect(document.body.textContent).not.toMatch(/gemini|key|api/i);
});

it("searches what was typed and links each player to the right screen", async () => {
  search = async () =>
    json({ results: [match("w", "Jakobi Meyers", 0.742), match("q", "Jared Goff", 0.61), match("x", "Someone Else", 0.5)], total_indexed: 10 });
  open("/search?wr=old");
  await screen.findByText("10 reports from 2026 ready to search.");
  await userEvent.type(screen.getByLabelText("Kind of player"), "  slot receiver {Enter}");
  expect(await screen.findByText("0.74 match")).toBeTruthy();
  expect(searches()).toEqual([{ query: "slot receiver", limit: 6, season: 2026 }]);
  expect(screen.getByText(/^Searched 10 reports from 2026\./)).toBeTruthy();
  const hrefs = (await screen.findAllByRole("link")).map((a) => a.getAttribute("href"));
  expect(hrefs).toEqual(["/receivers?wr=w", "/quarterbacks?wr=old&qb=q"]);
});

it("runs an example and shows it in the box", async () => {
  open();
  await screen.findByText(/ready to search/);
  await userEvent.click(screen.getByRole("button", { name: "Vertical burner" }));
  expect(await screen.findByText("No matches")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Kind of player").value).toBe("Explosive vertical burner who beats press coverage");
  expect(screen.getByRole("button", { name: "Vertical burner" }).getAttribute("aria-pressed")).toBe("true");
});

it("shows an error for visitors, with a retry that works", async () => {
  vi.stubEnv("DEV", false);
  search = async () => json({ detail: "Failed to compute embedding for query." }, 400);
  open("/search?q=burner");
  expect((await screen.findByRole("alert")).textContent).toBe("The search didn't workTry again in a minute.Try again");
  search = async () => json({ results: [match("w", "Jakobi Meyers", 0.7)], total_indexed: 10 });
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("0.70 match")).toBeTruthy();
});

it("invites indexing, then runs the waiting search", async () => {
  indexed = {};
  index = async () => {
    indexed = { "2026": 10 };
    return json({ status: "complete", indexed_count: 10 });
  };
  search = async () => json({ results: [match("w", "Jakobi Meyers", 0.7)], total_indexed: 10 });
  open("/search?q=burner");
  expect(await screen.findByText("No reports to search yet")).toBeTruthy();
  expect(searches()).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Index top players" }));
  expect(await screen.findByText("Indexed 10 players for 2026.")).toBeTruthy();
  expect(await screen.findByText("0.70 match")).toBeTruthy();
});

it("says that finished players are kept when indexing times out", async () => {
  indexed = {};
  index = async () => {
    indexed = { "2026": 4 };
    throw new DOMException("timed out", "TimeoutError");
  };
  open();
  await screen.findByText("No reports to search yet");
  await userEvent.click(screen.getByRole("button", { name: "Index top players" }));
  expect(await screen.findByText(/took too long\. Try again in a moment\. Players finished before then are kept\./)).toBeTruthy();
  expect(await screen.findByText("4 reports from 2026 ready to search.")).toBeTruthy();
});

it("searches the newest season with reports when the one on screen has none, and links to it", async () => {
  indexed = { "2023": 5, "2024": 172, "2025": 0 };
  canIndex = undefined;
  search = async () => json({ results: [match("w", "Jakobi Meyers", 0.7), match("q", "Jared Goff", 0.6)], total_indexed: 172 });
  open("/search?season=2026&qb=old");
  const note = "No 2026 reports yet, so this searches the 172 from 2024.";
  expect(await screen.findByText(note)).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Kind of player"), "burner{Enter}");
  expect(await screen.findByText("0.70 match")).toBeTruthy();
  expect(searches()).toEqual([{ query: "burner", limit: 6, season: 2024 }]);
  expect(screen.getByText(note)).toBeTruthy();
  expect(screen.getByText(/^Searched 172 reports from 2024\./)).toBeTruthy();
  await waitFor(() => expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/receivers?season=2024&qb=old&wr=w", "/quarterbacks?season=2024&qb=q"]));
});

it("offers indexing only to someone who may do it", async () => {
  indexed = {};
  canIndex = undefined;
  open();
  const message = (await screen.findByText("No reports to search yet")).closest(".message")!;
  expect(message.textContent).toContain("on a player’s screen");
  expect(message.textContent).not.toContain("Index");
  expect(screen.queryByRole("button", { name: "Index top players" })).toBeNull();
  expect(screen.queryByText(/Indexing makes/)).toBeNull();
});

it("keeps the results beside the error when searching again fails", async () => {
  search = async () => json({ results: [match("w", "Jakobi Meyers", 0.7)], total_indexed: 10 });
  open("/search?q=burner");
  await screen.findByText("0.70 match");
  search = async () => json({ detail: "Too many searches." }, 429);
  await userEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(await screen.findByText("Too many searches.")).toBeTruthy();
  expect(screen.getByText("0.70 match")).toBeTruthy();
});
