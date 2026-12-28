import { expect, it } from "vitest";
import { findTeams } from "./teams";

const first = (typed: string, without?: string[]) => findTeams(typed, without)[0]?.name;

it("finds a team by name, city, code and short form", () => {
  expect(first("chiefs")).toBe("Kansas City Chiefs");
  expect(first("KC")).toBe("Kansas City Chiefs");
  expect(first("niners")).toBe("San Francisco 49ers");
  expect(first("green b")).toBe("Green Bay Packers");
  expect(first("lakers")).toBe("Los Angeles Lakers");
  expect(first("giants")).toBe("New York Giants");
  expect(findTeams("giants").map((t) => t.league)).toEqual(["NFL", "MLB"]);
});

it("knows what fans call them", () => {
  for (const [typed, name] of [
    ["sixers", "Philadelphia 76ers"], ["dubs", "Golden State Warriors"], ["habs", "Montreal Canadiens"], ["pats", "New England Patriots"],
    ["bucs", "Tampa Bay Buccaneers"], ["cavs", "Cleveland Cavaliers"], ["mavs", "Dallas Mavericks"], ["wolves", "Minnesota Timberwolves"],
    ["yanks", "New York Yankees"], ["utah m", "Utah Mammoth"], ["tempo", "Toronto Tempo"], ["portland fire", "Portland Fire"],
  ] as const) expect(first(typed), typed).toBe(name);
  expect(findTeams("bolts").map((t) => t.name)).toEqual(["Los Angeles Chargers", "Tampa Bay Lightning"]);
  expect(findTeams("sox").map((t) => t.name)).toEqual(["Boston Red Sox", "Chicago White Sox"]);
});

it("sees through typing mistakes", () => {
  expect(first("Cheifs")).toBe("Kansas City Chiefs");
  expect(first("cheif")).toBe("Kansas City Chiefs");
  expect(first("Eagels")).toBe("Philadelphia Eagles");
  expect(first("jest")).toBe("New York Jets");
  expect(first("kansas cty cheifs")).toBe("Kansas City Chiefs");
  expect(first("stelers")).toBe("Pittsburgh Steelers");
});

it("finds nothing for nonsense, and never offers a team twice", () => {
  expect(findTeams("zzzzzz")).toEqual([]);
  expect(findTeams("  ")).toEqual([]);
  expect(first("chiefs", ["Kansas City Chiefs"])).not.toBe("Kansas City Chiefs");
  expect(findTeams("a").length).toBeLessThanOrEqual(6);
});
