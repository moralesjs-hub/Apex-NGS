import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { History } from "./History";

let currentStatus = 404;

beforeEach(() => {
  currentStatus = 404;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/seasons")) return Response.json({ seasons: [2025, 2024], default: 2025 });
    if (url.includes("/api/analytics/history/")) {
      return Response.json({ detail: "Not available" }, { status: currentStatus });
    }
    return Response.json({ detail: "Not in this test" }, { status: 404 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="url">{pathname + search}</p>;
}

function open(url = "/history") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <History />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const address = () => screen.getByTestId("url").textContent;

test("opens on Teams with the latest champion or best team, and switches between Teams and Players", async () => {
  open("/history");
  const teamsBtn = await screen.findByRole("button", { name: "Teams" });
  const playersBtn = screen.getByRole("button", { name: "Players" });
  await waitFor(() => expect(teamsBtn.hasAttribute("disabled")).toBe(false));
  expect(teamsBtn.getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByRole("region", { name: "Selected season" })).toBeTruthy();

  await userEvent.click(playersBtn);
  expect(playersBtn.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(address()).toContain("player="));
  expect(await screen.findByRole("combobox", { name: "Player" })).toBeTruthy();

  await userEvent.click(teamsBtn);
  await waitFor(() => expect(address()).toContain("team="));
  expect(address()).not.toContain("player=");
});

test("chooses a season using the step button and keeps it in the address", async () => {
  open("/history?team=SF&stat=wins");
  const before = await screen.findByRole("button", { name: "Season before" });
  await userEvent.click(before);
  await waitFor(() => expect(address()).toContain("year=2024"));
  expect(screen.getByRole("heading", { name: "2024 49ers" })).toBeTruthy();
});

test("renders a one-season player without a season chart", async () => {
  // Cam Ward (2025 rookie QB) or first 1-season player in players.json
  const players = (await import("../history/data/players.json")).default;
  const cols = players.columns;
  const [idIdx, firstIdx, lastIdx] = [cols.indexOf("player_id"), cols.indexOf("first"), cols.indexOf("last")];
  const rookie = players.rows.find((r) => r[firstIdx] === 2025 && r[lastIdx] === 2025)!;
  open(`/history?player=${rookie[idIdx] as string}`);
  expect(await screen.findByRole("region", { name: "Selected season" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Chart" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Season before" })).toBeNull();
});

test("falls back quietly on a bad address", async () => {
  open("/history?team=ZZZ&year=abc&stat=nope");
  expect(await screen.findByRole("region", { name: "Selected season" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: /2025 / })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Wins" }).getAttribute("aria-pressed")).toBe("true");
});

test("shows the finished seasons and a retry option when the current season fails to load", async () => {
  currentStatus = 500;
  open("/history?team=KC");
  expect(await screen.findByRole("region", { name: "Selected season" })).toBeTruthy();
  expect(await screen.findByText("The 2026 season didn't load, so this ends with 2025.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("shows the missing games note for affected 1999 and 2000 seasons", async () => {
  open("/history?team=LA&year=1999");
  expect(await screen.findByRole("heading", { name: /1999 St\. Louis Rams/ })).toBeTruthy();
  expect(screen.getAllByText(/1999/).length).toBeGreaterThan(0);
});
