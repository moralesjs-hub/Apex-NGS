import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SeasonContext } from "../state";
import { Search } from "./Search";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const match = (id: string, name: string, score: number) =>
  ({ player_id: id, player_name: name, season: 2026, dossier: `Report on ${name}`, similarity_score: score });

let gemini: boolean;
let indexed: Record<string, number>;
let search: () => Promise<Response>;
let index: () => Promise<Response>;
const fetchMock = vi.fn(async (url: string, _init: RequestInit = {}) => {
  if (url === "/api/system/status") return json({ seasons: [2026], indexed_dossiers: indexed, gemini_configured: gemini });
  if (url.startsWith("/api/analytics/receivers")) return json({ data: [{ player_id: "w", player_name: "Jakobi Meyers" }] });
  if (url.startsWith("/api/analytics/qbs")) return json({ data: [{ player_id: "q", player_name: "Jared Goff" }] });
  if (url.startsWith("/api/scout/batch-index")) return index();
  return search();
});
const searches = () =>
  fetchMock.mock.calls.filter(([url]) => url.endsWith("semantic-search")).map(([, init]) => JSON.parse(String(init?.body)) as unknown);

beforeEach(() => {
  gemini = true;
  indexed = { "2026": 10 };
  search = async () => json({ results: [], total_indexed: 10 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(url = "/search") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}><SeasonContext value={2026}><Search /></SeasonContext></MemoryRouter>
    </QueryClientProvider>,
  );
}

it("explains a missing key and disables every action", async () => {
  gemini = false;
  open("/search?q=burner");
  expect(await screen.findByText("Search needs a Gemini key")).toBeTruthy();
  for (const name of ["Search", "Vertical burner", "Index top players"])
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  expect(searches()).toEqual([]);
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
  expect(hrefs).toEqual(["/?wr=w", "/quarterbacks?wr=old&qb=q"]);
});

it("runs an example and shows it in the box", async () => {
  open();
  await screen.findByText(/ready to search/);
  await userEvent.click(screen.getByRole("button", { name: "Vertical burner" }));
  expect(await screen.findByText("No matches")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Kind of player").value).toBe("Explosive vertical burner who beats press coverage");
  expect(screen.getByRole("button", { name: "Vertical burner" }).getAttribute("aria-pressed")).toBe("true");
});

it("shows an API error with a retry that works", async () => {
  search = async () => json({ detail: "Failed to compute embedding for query." }, 400);
  open("/search?q=burner");
  expect(await screen.findByText("Failed to compute embedding for query.")).toBeTruthy();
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
  expect(await screen.findByText("No 2026 reports to search yet")).toBeTruthy();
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
  await screen.findByText("No 2026 reports to search yet");
  await userEvent.click(screen.getByRole("button", { name: "Index top players" }));
  expect(await screen.findByText(/too long to answer\. Players finished before then are kept\./)).toBeTruthy();
  expect(await screen.findByText("4 reports from 2026 ready to search.")).toBeTruthy();
});
