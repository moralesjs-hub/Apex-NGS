import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NameBox } from "./NameBox";

const now = (player_id: string, player_name: string, position: string, team: string) => ({ player_id, player_name, position, team });
const PLAYING = [
  now("00-0036358", "CeeDee Lamb", "WR", "DAL"), now("00-0033040", "Tyreek Hill", "WR", "MIA"),
  now("00-0037834", "Brock Purdy", "QB", "SF"), now("ward", "Denzel Ward", "CB", "CLE"), now("burns", "Brian Burns", "EDGE", "NYG"),
];

let asked: string[];
let listed: boolean;
beforeEach(() => {
  asked = [];
  listed = true;
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url.endsWith("/seasons")) return Response.json({ seasons: [2026, 2025], default: 2026 });
    if (url.endsWith("/analytics/players") && listed) return Response.json({ data: PLAYING });
    return Response.json({ detail: "Not in this test" }, { status: 404 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="url">{pathname + search}</p>;
}
function open(url = "/teams") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}><NameBox /><Where /></MemoryRouter>
    </QueryClientProvider>,
  );
}
const box = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Find a player or team" });
const options = () => screen.getAllByRole("option").map((option) => option.textContent);
/** Types a text and waits for the names. */
async function type(text: string) {
  await userEvent.clear(box());
  await userEvent.type(box(), text);
  // The names since 1999 are a big file.
  await waitFor(() => expect(screen.queryByText("Loading names")).toBeNull(), { timeout: 5000 });
}
const address = () => screen.getByTestId("url").textContent;

test("downloads no names until someone uses it", async () => {
  open();
  await waitFor(() => expect(asked.some((url) => url.endsWith("/seasons"))).toBe(true));
  expect(asked.filter((url) => url.includes("players"))).toEqual([]);
  await userEvent.click(box());
  expect(asked.filter((url) => url.includes("players"))).toHaveLength(2);
  // Before a letter is typed there is nothing to choose from.
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("a team comes before its players and opens on Teams", async () => {
  open("/receivers?season=2025&wr=x");
  await type("49ers");
  expect(options()).toEqual(["San Francisco 49ersTeam", "Brock PurdyQB, 49ers"]);
  await userEvent.keyboard("{Enter}");
  expect(address()).toBe("/teams?season=2026&wr=x&team=SF");
  expect(document.activeElement).not.toBe(box());
});

test("someone with figures this season opens on his own page, whatever he plays", async () => {
  open("/compare?season=2024");
  await type("lamb");
  expect(options()[0]).toBe("CeeDee LambWR, Cowboys");
  await userEvent.click(screen.getByRole("option", { name: /CeeDee Lamb/ }));
  expect(address()).toBe("/receivers?season=2026&wr=00-0036358");
  await type("denzel ward");
  await userEvent.keyboard("{Enter}");
  expect(address()).toBe("/cornerbacks?season=2026&wr=00-0036358&player=ward");
  await type("brian burns");
  expect(options()[0]).toBe("Brian BurnsEdge, Giants");
});

test("someone from the past opens on History, with the years he played", async () => {
  open();
  await type("tom brady");
  expect(options()[0]).toBe("Tom BradyQB, 2000 to 2022");
  await userEvent.keyboard("{Enter}");
  expect(address()).toBe("/history?player=00-0019596");
});

test("who plays now comes first, letters inside a team's name don't count, and the list stays short", async () => {
  open();
  await type("hill");
  expect(options()[0]).toBe("Tyreek HillWR, Dolphins");
  expect(options().join()).not.toContain("Philadelphia");
  expect(options()).toHaveLength(8);
});

test("tells the visitor when nobody fits", async () => {
  open();
  await type("zzzz");
  expect(screen.getByRole("status").textContent).toBe('No player or team matches "zzzz". Defenders, kickers and punters are only here for 2026.');
  expect(screen.queryAllByRole("option")).toHaveLength(0);
});

test("without this season's list, everyone still opens on History", async () => {
  listed = false;
  open();
  await type("ceedee lamb");
  await userEvent.click(await screen.findByRole("option", { name: /CeeDee Lamb/ }));
  expect(address()).toBe("/history?player=00-0036358");
});
