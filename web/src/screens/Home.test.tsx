import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { today } from "../goLong/goLong";
import { listFor, questionFor } from "../daily";
import { LENSES, readAll } from "../perspective";
import { Home } from "./Home";

// Every list has the figures of all positions, so the test works whatever today asks about.
const PLAYERS = Array.from({ length: 24 }, (_, i) => {
  const [known, missed] = [24 - i, (i * 7) % 24];
  return {
    player_id: `p${i}`, player_name: `Player ${i}`, team: "CIN", season: 2026, position: "WR",
    attempts: 300, completion_pct: 50 + known, cpoe: missed - 12, targets: 100, yards: known * 50, separation: 1 + missed / 10, air_yards: 9,
    rush_yards: known * 50, over_expected_per_carry: missed / 10, carries: 100, def_interceptions: known, yards_per_target_allowed: 24 - missed, targets_allowed: 50,
    sacks: known, pressures: missed,
  };
});
let failing = false;
beforeEach(() => {
  failing = false;
  window.localStorage.clear();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/seasons")) return Response.json({ seasons: [2026], default: 2026 });
    return failing ? new Response("no", { status: 500 }) : Response.json({ data: PLAYERS });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Home /></MemoryRouter>
    </QueryClientProvider>,
  );
}
const choices = () => within(screen.getByRole("region")).getAllByRole("button");

it("asks one question, shows what the box score misses after the answer, and keeps it for the day", async () => {
  const lens = LENSES[listFor(today())];
  const { right } = questionFor(lens, PLAYERS as never[], today()) as unknown as { right: { player_name: string } };
  open();
  await screen.findByRole("heading", { name: lens.question });
  expect(choices()).toHaveLength(2);
  expect(screen.queryByText("What it misses")).toBeNull();
  await userEvent.click(choices().find((b) => b.textContent!.includes(right.player_name))!);
  expect(screen.getByText("Right.")).toBeTruthy();
  expect(document.activeElement?.textContent).toBe(`Right. It's ${right.player_name}.`);
  expect(screen.getAllByText("What it misses")).toHaveLength(2);
  cleanup();

  open();
  expect(await screen.findByText("Right.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Another one" }));
  await screen.findByRole("heading", { name: LENSES[listFor(today() + 1)].question });
  expect(screen.queryByText("What it misses")).toBeNull();
  expect(readAll(lens, PLAYERS as never[]).size).toBe(24);
});

it("can load the question again when it didn't load, and the games are there all the same", async () => {
  failing = true;
  open();
  await screen.findByText("The question didn't load");
  expect(screen.getByRole("link", { name: "Simulator" }).getAttribute("href")).toBe("/simulator");
  failing = false;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region")).toBeTruthy();
});
