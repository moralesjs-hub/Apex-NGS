import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SeasonContext } from "../state";
import { Status } from "./Status";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let healthy: boolean;
let statusOk: boolean;
beforeEach(() => {
  healthy = statusOk = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/health") {
      if (!healthy) throw new TypeError("refused");
      return json({ status: "online" });
    }
    if (url === "/api/system/status")
      return statusOk
        ? json({ seasons: [2026, 2025], indexed_dossiers: { "2026": 10 }, gemini_configured: false, primary_model: "model-a", fallback_model: "model-b" })
        : json({}, 500);
    if (url.startsWith("/api/analytics/receivers")) return json({ data: [{}, {}, {}] });
    if (url.startsWith("/api/analytics/qbs")) return json({ data: [{}, {}] });
    return json({ seasons: [2026, 2025], default: 2026 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><SeasonContext value={2026}><Status /></SeasonContext></QueryClientProvider>);
}
const value = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;

it("lists what is running, loaded and configured", async () => {
  open();
  await waitFor(() => expect(value("Writing model")).toBe("model-a"));
  await waitFor(() => expect(value("Quarterbacks in 2026")).toBe("2"));
  expect(value("API")).toBe("Reachable");
  expect(value("Receivers in 2026")).toBe("3");
  expect(value("Loaded seasons")).toBe("2026, 2025");
  expect(value("Searchable reports")).toBe("10 from 20260 from 2025");
  expect(value("Gemini key")).toContain("Not set");
});

it("notices on Check again that the API went away, and came back", async () => {
  open();
  await waitFor(() => expect(value("API")).toBe("Reachable"));
  const again = screen.getByRole<HTMLButtonElement>("button", { name: "Check again" });
  await waitFor(() => expect(again.disabled).toBe(false));
  healthy = false;
  await userEvent.click(again);
  await waitFor(() => expect(value("API")).toContain("Not reachable"));
  healthy = true;
  await waitFor(() => expect(again.disabled).toBe(false));
  await userEvent.click(again);
  await waitFor(() => expect(value("API")).toBe("Reachable"));
});

it("keeps the counts it has when the API goes away", async () => {
  open();
  await waitFor(() => expect(value("Receivers in 2026")).toBe("3"));
  await waitFor(() => expect(value("Writing model")).toBe("model-a"));
  vi.stubGlobal("fetch", async () => { throw new TypeError("refused"); });
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(value("API")).toContain("Not reachable"));
  expect(value("Receivers in 2026")).toBe("3");
});

it("still shows the rest when the status call fails", async () => {
  statusOk = false;
  open();
  expect(await screen.findByText("Seasons, reports and models could not be loaded.")).toBeTruthy();
  expect(value("API")).toBe("Reachable");
});
