import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamSide, TeamStats } from "../api";
import { SeasonContext } from "../state";
import { rankOf, signed, Teams } from "./Teams";

const side = (epa: number, extra: Partial<TeamSide> = {}): TeamSide => ({ epa, pass: epa, rush: 0, yards: 300, turnovers: 5, ...extra });
const team = (code: string, offense: TeamSide, defense: TeamSide, extra: Partial<TeamStats> = {}): TeamStats => ({
  team: code, wins: 9, losses: 5, ties: 0, points: 24, points_allowed: 20, offense, defense, next: null,
  weeks: [{ week: 1, opponent: "DEN", home: true, points: 27, points_allowed: 10, offense: 0.2, defense: 0.1 }], ...extra,
});
// The server lists the best first.
const TEAMS = [
  team("SF", side(0.18, { yards: 390, turnovers: 12 }), side(0.03, { yards: 306, turnovers: 22 }), {
    wins: 13, losses: 1, next: { week: 16, home: false, opponent: "KC", kickoff: "2026-12-27T21:25:00Z" },
  }),
  team("JAX", side(0.05, { yards: 340, turnovers: 9 }), side(0.1, { yards: 290, turnovers: 18 }), { wins: 10, losses: 3, ties: 1 }),
];

let answer: () => Response;
beforeEach(() => {
  answer = () => Response.json({ season: 2026, through_week: 16, data: TEAMS });
  vi.stubGlobal("fetch", async () => answer());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  return <output data-testid="url">{useLocation().search}</output>;
}
const show = (url = "/teams") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <SeasonContext value={2026}><Teams /><Where /></SeasonContext>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const panel = () => within(screen.getByRole("region", { name: "Selected team" }));
const table = () => within(screen.getByRole("region", { name: "All teams" }));
const names = () => table().getAllByRole("rowheader").map((cell) => cell.textContent);
/** The offense and defense cells of one row of the panel's table. */
const ranks = (label: string) => within(panel().getByRole("rowheader", { name: label }).closest("tr")!).getAllByRole("cell").map((c) => c.textContent);

describe("Teams", () => {
  it("opens on the best team, with its record, next game and ranks", async () => {
    show();

    expect(await screen.findByRole("heading", { name: "San Francisco 49ers" })).toBeTruthy();
    expect(screen.getByText(/Through week 16\./)).toBeTruthy();
    expect(panel().getByText("13-1. 1st of 2 overall.")).toBeTruthy();
    expect(panel().getByText("Next:").parentElement!.textContent).toMatch(/^Next: at the Chiefs, /);
    expect(ranks("Per play")).toEqual(["+0.18 1st", "+0.03 2nd"]);
    // Fewer turnovers are better for an offense, more for a defense. Fewer yards are better for a defense.
    expect(ranks("Turnovers")).toEqual(["12 2nd", "22 1st"]);
    expect(ranks("Yards a game")).toEqual(["390 1st", "306 2nd"]);
  });

  it("shows the team that is picked in the table, and keeps it in the address", async () => {
    show();
    await screen.findByRole("heading", { name: "San Francisco 49ers" });

    await userEvent.click(table().getByRole("button", { name: "Jaguars" }));

    expect(panel().getByRole("heading", { name: "Jacksonville Jaguars" })).toBeTruthy();
    expect(panel().getByText("10-3-1. 2nd of 2 overall.")).toBeTruthy();
    expect(screen.getByTestId("url").textContent).toBe("?team=JAX");
  });

  it("opens on the team in the address", async () => {
    show("/teams?team=JAX");

    expect(await screen.findByRole("heading", { name: "Jacksonville Jaguars" })).toBeTruthy();
  });

  it("sorts the table by any column", async () => {
    show();
    await screen.findByRole("heading", { name: "San Francisco 49ers" });
    expect(names()).toEqual(["49ers", "Jaguars"]);

    await userEvent.click(table().getByRole("button", { name: "Defense" }));

    expect(names()).toEqual(["Jaguars", "49ers"]);
    expect(screen.getByTestId("url").textContent).toBe("?sort=defense&dir=desc");
  });

  it("labels the dots with team codes", async () => {
    show();

    const dots = await screen.findAllByRole("option");
    expect(dots.map((d) => d.getAttribute("aria-label"))).toContain("JAX, Jaguars. Offense +0.05, Defense +0.10");
  });

  it("says when a season has no figures yet", async () => {
    answer = () => Response.json({ season: 2026, through_week: null, data: [] });
    show();

    expect(await screen.findByText("No team figures for 2026 yet")).toBeTruthy();
  });

  it("offers another try when the figures don't load", async () => {
    answer = () => Response.json({ detail: "The database is asleep" }, { status: 500 });
    show();

    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("figures", () => {
  it("signs what isn't nothing", () => {
    expect([signed(0.182), signed(-0.04), signed(-0.001), signed(0)]).toEqual(["+0.18", "−0.04", "0.00", "0.00"]);
  });

  it("shares a rank between level teams", () => {
    expect([rankOf(2, [3, 2, 2, 1]), rankOf(1, [3, 2, 2, 1]), rankOf(1, [3, 2, 2, 1], true)]).toEqual([2, 4, 1]);
  });
});
