import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import type { Receiver } from "../api";
import { Receivers } from "../screens/Receivers";
import { SeasonContext } from "../state";
import { ordinal, search as find } from "./Explorer";

const player = (id: string, name: string, team: string, targets: number, separation: number, rsi: number): Receiver => ({
  player_id: id, player_name: name, team, season: 2025, targets, receptions: 30, cushion: 5 + separation / 10,
  separation, catch_pct: 60, air_yards: 9, route_separation_index: rsi, cushion_delta: 0,
});
const DATA = [
  player("1", "Ja'Marr Chase", "CIN", 150, 2.5, 0.9),
  player("2", "Tee Higgins", "CIN", 90, 2.3, 1.0),
  player("3", "Puka Nacua", "LA", 120, 3.5, 1.3),
  player("4", "Amon-Ra St. Brown", "DET", 45, 4.1, 0.8),
];

let status = 200;
let data = DATA;
let seasons: Receiver[] = [];
let lastWeek: Record<string, number> | undefined;
beforeEach(() => {
  status = 200;
  data = DATA;
  seasons = [];
  lastWeek = undefined;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.includes("/receivers")) return Response.json(status === 200 ? { data } : { detail: "Database is down" }, { status });
    if (path.includes("/player-trend/")) return Response.json({ weeks: [], seasons });
    if (path.endsWith("/seasons")) return Response.json({ seasons: [2025], default: 2025, last_week: lastWeek });
    return Response.json({ dossier: null, indexed: false });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let search = "";
let navigate: ReturnType<typeof useNavigate>;
function Spy() {
  navigate = useNavigate();
  search = useLocation().search;
  return null;
}
let client: QueryClient;
async function open(url = "/", ready = true) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <SeasonContext value={2025}><Receivers /><Spy /></SeasonContext>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  if (ready) await screen.findByRole("table");
}
const panel = () => within(screen.getByRole("region", { name: "Selected player" }));
const names = () => screen.getAllByRole("rowheader").map((th) => th.textContent);
// The team menu has options too.
const chart = () => within(screen.getByRole("listbox"));
const dots = () => chart().getAllByRole("option");

test("search ignores punctuation, needs every word, and knows team codes", () => {
  const found = (query: string) => find(DATA, query).map((r) => r.player_id);
  expect(found("jamarr")).toEqual(["1"]);
  expect(found("chase cin")).toEqual(["1"]);
  expect(found("amon ra")).toEqual(["4"]);
  expect(found("")).toEqual(["1", "2", "3", "4"]);
  expect(found("Bengals")).toEqual(["1", "2"]);
  expect(found("cinc")).toEqual(["1", "2"]);
  expect(found("LAR")).toEqual(["3"]);
});

test("a part of a team's name doesn't bury a player with that name, but the whole name finds both", () => {
  const some = [...DATA, player("5", "Jerry Jeudy", "CLE", 80, 2, 0.5), player("6", "Parker Washington", "JAX", 80, 2, 0.5), player("7", "Terry McLaurin", "WAS", 80, 2, 0.5)];
  const found = (query: string) => find(some, query).map((r) => r.player_id);
  expect(found("brown")).toEqual(["4"]);
  expect(found("browns")).toEqual(["5"]);
  expect(found("washington")).toEqual(["6", "7"]);
});

test("ordinals", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "111th"]);
});

test("starts on the RSI leader, and an unknown id falls back to that player with a reason", async () => {
  await open("/?wr=nobody&sort=nonsense");
  expect(panel().getByRole("heading", { level: 2 }).textContent).toContain("Puka Nacua");
  expect(panel().getByText(/has no 2025 figures/)).toBeTruthy();
  expect(names()[0]).toBe("Puka Nacua");
});

test("search filters chart and table at once, shows its best player, and keeps a picked player with a reason", async () => {
  await open();
  await userEvent.type(screen.getByRole("searchbox"), "cin");
  expect(dots()).toHaveLength(2);
  expect(names()).toEqual(["Tee Higgins", "Ja'Marr Chase"]);
  expect(screen.getByText("Showing 2 of 4 wide receivers")).toBeTruthy();
  expect(panel().getByRole("heading", { level: 2 }).textContent).toContain("Tee Higgins");
  // The average is of the two players left: (5.25 + 5.23) / 2.
  expect(screen.getByText("Average 5.24")).toBeTruthy();
  await waitFor(() => expect(search).toBe("?q=cin"));
  cleanup();
  await open("/?q=cin&wr=3");
  expect(panel().getByText(/Puka Nacua doesn't match the filters/)).toBeTruthy();
});

test("the slider spans the loaded volumes and writes `min`", async () => {
  await open();
  const slider = screen.getByRole("slider");
  expect([slider.getAttribute("min"), slider.getAttribute("max")]).toEqual(["45", "150"]);
  fireEvent.change(slider, { target: { value: "100" } });
  expect(names()).toEqual(["Puka Nacua", "Ja'Marr Chase"]);
  await waitFor(() => expect(search).toBe("?min=100"));
});

test("filters that match nobody say so and can be cleared", async () => {
  await open("/?q=zzz&team=CIN&min=60", false);
  expect(await screen.findByText("No wide receivers match these filters")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(dots()).toHaveLength(4);
  await waitFor(() => expect(search).toBe(""));
});

test("clicking a dot, a row or a leader selects that player", async () => {
  await open();
  await userEvent.click(chart().getByRole("option", { name: /Tee Higgins/ }));
  expect(search).toBe("?wr=2");
  expect(chart().getByRole("option", { selected: true }).getAttribute("data-id")).toBe("2");
  await userEvent.click(screen.getByRole("button", { name: "Ja'Marr Chase" }));
  expect(search).toBe("?wr=1");
  await userEvent.click(screen.getByRole("button", { name: /Most separation/ }));
  expect(search).toBe("?wr=4");
});

test("shows the only match, and the visitor's own player again when the search goes", async () => {
  await open("/?wr=2&q=nacua");
  expect(panel().getByRole("heading", { level: 2 }).textContent).toContain("Puka Nacua");
  expect(panel().getByText("The only one of 4 wide receivers that matches the filters.")).toBeTruthy();
  await userEvent.clear(screen.getByRole("searchbox"));
  expect(panel().getByRole("heading", { level: 2 }).textContent).toContain("Tee Higgins");
  await waitFor(() => expect(search).toBe("?wr=2"));
});

test("the highlights go away during a search and name the filters otherwise", async () => {
  await open("/?team=CIN");
  expect(screen.getByRole("button", { name: "Highest RSI for CIN Tee Higgins 1.00" })).toBeTruthy();
  fireEvent.change(screen.getByRole("slider"), { target: { value: "100" } });
  expect(screen.getByRole("button", { name: "Highest RSI for CIN with at least 100 targets Ja'Marr Chase 0.90" })).toBeTruthy();
  await userEvent.type(screen.getByRole("searchbox"), "c");
  expect(screen.queryByRole("button", { name: /Highest RSI/ })).toBeNull();
});

test("Back undoes a pick and keeps a search typed just before it, and nothing else adds a step", async () => {
  await open("/?wr=1");
  await userEvent.click(within(screen.getByRole("columnheader", { name: "Targets" })).getByRole("button"));
  await userEvent.type(screen.getByRole("searchbox"), "cin");
  await userEvent.click(screen.getByRole("button", { name: "Tee Higgins" }));
  expect(search).toBe("?wr=2&sort=targets&dir=desc&q=cin");
  await act(async () => navigate(-1));
  expect(search).toBe("?wr=1&sort=targets&dir=desc&q=cin");
  // This was the first step, so there is nothing further back.
  await act(async () => navigate(-1));
  expect(search).toBe("?wr=1&sort=targets&dir=desc&q=cin");
});

test("the chart is one tab stop, with arrow keys between dots", async () => {
  await open();
  expect(dots().filter((d) => d.tabIndex === 0).map((d) => d.dataset.id)).toEqual(["3"]);
  chart().getByRole("option", { name: /Puka/ }).focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement?.getAttribute("data-id")).toBe("4");
  expect(dots().filter((d) => d.tabIndex === 0)).toHaveLength(1);
  await userEvent.keyboard("{Enter}");
  expect(search).toBe("?wr=4");
});

test("columns sort both ways and say so", async () => {
  await open();
  const targets = screen.getByRole("columnheader", { name: "Targets" });
  await userEvent.click(within(targets).getByRole("button"));
  expect(targets.getAttribute("aria-sort")).toBe("descending");
  expect(names()[0]).toBe("Ja'Marr Chase");
  await userEvent.click(within(targets).getByRole("button"));
  expect(targets.getAttribute("aria-sort")).toBe("ascending");
  expect(names()[0]).toBe("Amon-Ra St. Brown");
  expect(search).toBe("?sort=targets&dir=asc");
});

test("the standing goes by the sorted column and its direction, and by RSI when that is a name or team", async () => {
  await open("/?wr=1");
  const standing = (text: string) => expect(panel().getByText(text)).toBeTruthy();
  const sortBy = (name: string) => userEvent.click(within(screen.getByRole("columnheader", { name })).getByRole("button"));
  standing("3rd of 4 shown by route separation index.");
  await sortBy("Targets");
  standing("1st of 4 shown by targets.");
  await sortBy("Targets");
  standing("4th of 4 shown by targets, lowest first.");
  await sortBy("Team");
  standing("3rd of 4 shown by route separation index.");
});

test("a traded player shows both teams, and search and the team filter find him by either", async () => {
  data = [...DATA, { ...player("5", "Josh Downs", "IND", 80, 3, 0.7), now_team: "KC" }];
  await open("/?team=KC");
  expect(names()).toEqual(["Josh Downs"]);
  expect(screen.getByRole("cell", { name: "IND, now\u00a0KC" })).toBeTruthy();
  expect(panel().getByRole("heading", { level: 2 }).textContent).toBe("Josh Downs IND, now\u00a0KC");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Team" }), "IND");
  expect(names()).toEqual(["Josh Downs"]);
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Team" }), "");
  await userEvent.type(screen.getByRole("searchbox"), "chiefs");
  expect(names()).toEqual(["Josh Downs"]);
});

test("the count says through which week, except once the season is over", async () => {
  lastWeek = { 2025: 16 };
  await open();
  expect(await screen.findByText("4 wide receivers through week 16")).toBeTruthy();
  cleanup();
  lastWeek = { 2025: 18 };
  await open();
  await waitFor(() => expect(client.getQueryState(["seasons"])?.status).toBe("success"));
  expect(screen.getByText("4 wide receivers")).toBeTruthy();
});

test("a link by the count leads to the table, and only Back puts the focus on the link again", async () => {
  await open("/?team=CIN");
  const link = screen.getByRole("link", { name: "See all 2" });
  const table = document.querySelector<HTMLElement>(link.getAttribute("href")!)!;
  expect(within(table).getByRole("table")).toBeTruthy();
  // The browser follows such a link itself, which this router doesn't see.
  await act(async () => navigate("/?team=CIN#table"));
  await userEvent.click(within(table).getByRole("button", { name: "Ja'Marr Chase" }));
  expect(search).toBe("?team=CIN&wr=1");
  expect(table.contains(document.activeElement)).toBe(true);
  await act(async () => navigate(-1));
  expect(table.contains(document.activeElement)).toBe(true);
  await act(async () => navigate(-1));
  expect(document.activeElement).toBe(link);
});

test("a figure's label says what it means, one at a time", async () => {
  await open();
  await userEvent.click(panel().getByRole("button", { name: "RSI" }));
  expect(panel().getByText(/separation won for the cushion given/).textContent).toMatch(/^Route separation index: separation won/);
  await userEvent.click(panel().getByRole("button", { name: "Cushion" }));
  expect(panel().queryByText(/separation won/)).toBeNull();
  expect(panel().getByRole("button", { name: "Cushion" }).getAttribute("aria-expanded")).toBe("true");
  await userEvent.click(panel().getByRole("button", { name: "Cushion" }));
  expect(panel().queryByText(/gives up at the snap/)).toBeNull();
});

test("earlier seasons sit beside this one with the change and the teams, and a single season doesn't show", async () => {
  const now = player("3", "Puka Nacua", "LA", 120, 3.5, 1.3);
  seasons = [now, { ...now, season: 2024, separation: 3.914, targets: 90, team: "SEA" }];
  await open();
  await userEvent.click(await panel().findByText("Compare seasons"));
  const table = await panel().findByRole("table");
  const cells = (name: string) => within(within(table).getByRole("rowheader", { name }).closest("tr")!).getAllByRole("cell").map((td) => td.textContent);
  expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["2025LA", "2024SEA", "Since 2024"]);
  expect(cells("Separation")).toEqual(["3.50", "3.91", "\u22120.41"]);
  expect(cells("RSI")).toEqual(["1.30", "1.30", "0.00"]);
  expect(cells("Targets")).toEqual(["120", "90", ""]);
  cleanup();
  // The season on screen counts, not the newest.
  seasons = [{ ...now, season: 2026 }, now, { ...now, season: 2024 }];
  await open();
  const header = (name: string) => panel().getByRole("columnheader", { name });
  await userEvent.click(await panel().findByText("Compare seasons"));
  expect(header("2025").dataset.shown).toBe("true");
  expect(header("2026").dataset.shown).toBeUndefined();
  expect(header("Since 2024")).toBeTruthy();
  cleanup();
  seasons = [now];
  await open();
  await panel().findByText(/No single week/);
  expect(panel().queryByText("Compare seasons")).toBeNull();
});

test("a failed load can be retried", async () => {
  status = 500;
  await open("/", false);
  await screen.findByText("Database is down");
  status = 200;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("table")).toBeTruthy();
});

test("a season without players says so", async () => {
  data = [];
  await open("/", false);
  expect(await screen.findByText("No wide receivers for 2025")).toBeTruthy();
});

test("keeps what is loaded when loading it again in the background fails", async () => {
  await open();
  await panel().findByText(/No single week/);
  await panel().findByText(/No report has been written/);
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  await act(async () => {
    await client.refetchQueries();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  });
  expect(client.getQueryCache().getAll().every((q) => q.isDisabled() || q.state.status === "error")).toBe(true);
  expect(screen.getByRole("table")).toBeTruthy();
  expect(panel().getByText(/No single week/)).toBeTruthy();
  expect(panel().getByText(/No report has been written/)).toBeTruthy();
  expect(screen.queryByText("This site can't be reached. Check your connection.")).toBeNull();
});
