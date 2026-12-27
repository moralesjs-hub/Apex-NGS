import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localTime } from "../fantasy";
import { SeasonContext } from "../state";
import { Status } from "./Status";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const UPDATED = "2026-12-26T23:17:37Z";
let healthy: boolean;
let statusOk: boolean;
let seasons: object;
beforeEach(() => {
  healthy = statusOk = true;
  seasons = { seasons: [2026, 2025], default: 2026, last_week: { "2026": 16, "2025": 18 }, in_progress: true, updated_at: UPDATED };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/health") {
      if (!healthy) throw new TypeError("refused");
      return json({ status: "online" });
    }
    if (url === "/api/system/status")
      return statusOk
        ? json({ seasons: [2026, 2025], indexed_dossiers: { "2026": 10 }, gemini_configured: false, primary_model: "model-a", fallback_model: "model-b" })
        : json({}, 500);
    if (url === "/api/fantasy/status") return json({ loaded: true, updated_at: "2026-12-26T12:00:00Z" });
    if (url.startsWith("/api/analytics/receivers")) return json({ data: [{}, {}, {}] });
    if (url.startsWith("/api/analytics/qbs")) return json({ data: [{}, {}] });
    return json(seasons);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(season = 2026) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><SeasonContext value={season}><Status /></SeasonContext></QueryClientProvider>);
}
const value = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;

it("leads with when the numbers were updated, in the visitor's time, and through which week", async () => {
  open();
  await waitFor(() => expect(value("Player stats")).toBe(`Updated ${localTime(UPDATED)}2026, through week 16. Some games of that week are still to come.`));
  expect(screen.getAllByRole("term")[0]!.textContent).toBe("Player stats");
  await waitFor(() => expect(value("Fantasy projections")).toBe(`Updated ${localTime("2026-12-26T12:00:00Z")}`));
  await waitFor(() => expect(value("Quarterbacks in 2026")).toBe("2"));
  expect(value("Receivers and tight ends in 2026")).toBe("3");
  expect(value("Seasons")).toBe("2026, 2025");
  cleanup();

  open(2025);
  await waitFor(() => expect(value("Player stats")).toBe(`Updated ${localTime(UPDATED)}2025, through week 18.`));
});

it("makes nothing up when the API doesn't say how current the stats are", async () => {
  seasons = { seasons: [2026], default: 2026 };
  open();
  await waitFor(() => expect(value("Seasons")).toBe("2026"));
  expect(value("Player stats")).toBe("Not known");
});

it("keeps models and keys in a closed section", async () => {
  open();
  await waitFor(() => expect(value("Writing model")).toBe("model-a"));
  const technical = screen.getByText("Technical details").closest("details")!;
  expect(technical.open).toBe(false);
  for (const label of ["API", "Gemini key", "Searchable reports", "Writing model", "Fallback writing model", "Embedding model"])
    expect(within(technical).getByText(label, { selector: "dt" })).toBeTruthy();
  expect(value("Searchable reports")).toBe("10 from 20260 from 2025");
  expect(value("Gemini key")).toContain("Not set");
});

it("notices on Check again that the API went away, and came back", async () => {
  open();
  await waitFor(() => expect(value("API")).toBe("Reachable"));
  await userEvent.click(screen.getByText("Technical details"));
  const again = screen.getByRole<HTMLButtonElement>("button", { name: "Check again" });
  await waitFor(() => expect(again.disabled).toBe(false));
  healthy = false;
  await userEvent.click(again);
  await waitFor(() => expect(value("API")).toContain("Not reachable"));
  expect(value("Receivers and tight ends in 2026")).toBe("3");
  healthy = true;
  await waitFor(() => expect(again.disabled).toBe(false));
  await userEvent.click(again);
  await waitFor(() => expect(value("API")).toBe("Reachable"));
});

it("still shows the rest when the status call fails", async () => {
  statusOk = false;
  open();
  await waitFor(() => expect(value("AI features")).toContain("Couldn't be loaded"));
  expect(value("API")).toBe("Reachable");
});
