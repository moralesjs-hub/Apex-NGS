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
