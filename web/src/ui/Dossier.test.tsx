import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Dossier, type DossierProps } from "./Dossier";

const A = { player_id: "a", player_name: "Jakobi Meyers", team: "JAX" };
const B = { player_id: "b", player_name: "Emeka Egbuka", team: "TB" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let saved: Record<string, string>;
let gemini: boolean;
let mayRewrite: boolean;
let write: (url: string) => Promise<Response>;
const fetchMock = vi.fn((url: string, init: RequestInit = {}) => {
  if (init.method === "POST") return write(url);
  if (url === "/api/system/status") return Promise.resolve(json({ gemini_configured: gemini }));
  const id = /dossier\/(\w+)/.exec(url)![1]!;
  return Promise.resolve(json({ player_id: id, season: 2026, dossier: saved[id] ?? null, indexed: false, can_rewrite: !saved[id] || mayRewrite }));
});
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url);

beforeEach(() => {
  saved = {};
  gemini = false;
  mayRewrite = true;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(first: DossierProps) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const tree = (props: DossierProps) => <QueryClientProvider client={client}><Dossier {...props} /></QueryClientProvider>;
  const { rerender } = render(tree(first));
  return (props: DossierProps) => rerender(tree(props));
}
const written = (id: string, text: string, indexed = false) =>
  json({ player_id: id, player_name: id, position_type: "WR/TE", dossier: text, indexed, can_rewrite: mayRewrite });

it("loads the saved report and does not write one by itself", async () => {
  saved.a = "### Tactical Scouting Dossier: Jakobi Meyers\n\nSaved text";
  show({ player: A, kind: "receiver", season: 2026 });
  expect(await screen.findByText("Saved text")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 4 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Write again" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Export PDF report" }).getAttribute("href")).toBe("/api/scout/export-pdf/a?season=2026");
  expect(posts()).toEqual([]);
});

it("writes a report, then explains why it is not searchable", async () => {
  let finish!: (r: Response) => void;
  write = () => new Promise((resolve) => { finish = resolve; });
  show({ player: A, kind: "qb", season: 2026 });
  expect(screen.queryByRole("link", { name: /PDF/ })).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Write scouting report" }));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Writing" })).disabled).toBe(true);
  expect(posts()).toEqual(["/api/scout/qb/a?season=2026"]);
  await act(async () => finish(written("a", "New text")));
  expect(await screen.findByText("New text")).toBeTruthy();
  expect(await screen.findByText(/GEMINI_API_KEY is not set.*built-in rules/)).toBeTruthy();
});

it("offers no rewrite of a saved report to a visitor", async () => {
  mayRewrite = false;
  gemini = true;
  write = async () => written("a", "New text");
  show({ player: A, kind: "receiver", season: 2026 });
  await userEvent.click(await screen.findByRole("button", { name: "Write scouting report" }));
  expect(await screen.findByText("New text")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Write|Writing/ })).toBeNull();
  expect((await screen.findByText(/could not be added to the search index/)).textContent).not.toContain("Write it again");
  expect(screen.getByRole("link", { name: "Export PDF report" })).toBeTruthy();
});

it("says nothing about search when the report was indexed", async () => {
  gemini = true;
  write = async () => written("a", "New text", true);
  show({ player: A, kind: "receiver", season: 2026 });
  await userEvent.click(await screen.findByRole("button", { name: "Write scouting report" }));
  expect(await screen.findByText("New text")).toBeTruthy();
  expect(screen.queryByText(/not searchable/)).toBeNull();
});

it("keeps each player's report apart while one is being written", async () => {
  let finish!: (r: Response) => void;
  write = () => new Promise((resolve) => { finish = resolve; });
  saved.b = "Text about B";
  const change = show({ player: A, kind: "receiver", season: 2026 });
  await userEvent.click(await screen.findByRole("button", { name: "Write scouting report" }));

  change({ player: B, kind: "receiver", season: 2026 });
  expect(await screen.findByText("Text about B")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Write again" }).disabled).toBe(false);

  change({ player: A, kind: "receiver", season: 2026 });
  expect(await screen.findByRole("button", { name: "Writing" })).toBeTruthy();

  change({ player: B, kind: "receiver", season: 2026 });
  await act(async () => finish(written("a", "Text about A")));
  expect(screen.queryByText("Text about A")).toBeNull();
  expect(screen.getByText("Text about B")).toBeTruthy();

  change({ player: A, kind: "receiver", season: 2026 });
  expect(await screen.findByText("Text about A")).toBeTruthy();
});

it("keeps the old report when writing fails", async () => {
  saved.a = "Saved text";
  write = async () => json({ detail: "Receiver not found." }, 404);
  show({ player: A, kind: "receiver", season: 2026 });
  await userEvent.click(await screen.findByRole("button", { name: "Write again" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Receiver not found."));
  expect(screen.getByText("Saved text")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Write again" })).toBeTruthy();
});
