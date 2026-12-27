import { expect, it } from "vitest";
import { describeSlots, readRoster, readSlots, sameRoster, slotsParam, spotsFilled, USUAL_SLOTS, writeRoster, writeSlots } from "./lineup";

it("writes a short roster that reads back the same, and drops what can't be an id", () => {
  const ids = ["00-0036900", "00-0000042", "odd-id"];
  expect(writeRoster(ids)).toBe("36900.00042.odd-id");
  expect(readRoster(writeRoster(ids))).toEqual(ids);
  expect(readRoster("36900.36900..<b>.a b")).toEqual(["00-0036900"]);
  expect(readRoster(Array.from({ length: 40 }, (_, i) => 10000 + i).join("."))).toHaveLength(25);
  expect(readRoster(null)).toEqual([]);
  expect(writeRoster([])).toBeNull();
});

it("only reads spots that the API accepts", () => {
  expect(readSlots("1-2-3-1-2-1")).toEqual({ QB: 1, RB: 2, WR: 3, TE: 1, FLEX: 2, SUPERFLEX: 1 });
  for (const bad of ["0-0-0-0-0-0", "3-2-2-1-1-0", "1-2-2-1-1", "x", null, 5]) expect(readSlots(bad)).toBeNull();
  expect(slotsParam(USUAL_SLOTS)).toBeNull();
  expect(readSlots(writeSlots(USUAL_SLOTS))).toEqual(USUAL_SLOTS);
  expect(describeSlots(USUAL_SLOTS)).toBe("1 QB, 2 RB, 2 WR, 1 TE, 1 FLEX");
});

it("counts the spots a roster can fill", () => {
  expect(spotsFilled(["QB", "QB", "QB"], USUAL_SLOTS)).toBe(1);
  expect(spotsFilled(["TE", "TE", "WR", "RB"], USUAL_SLOTS)).toBe(4);
  expect(spotsFilled(["QB", "QB"], { ...USUAL_SLOTS, SUPERFLEX: 1 })).toBe(2);
});

it("compares rosters in any order", () => {
  expect(sameRoster(["a", "b"], ["b", "a"])).toBe(true);
  expect(sameRoster(["a"], ["a", "b"])).toBe(false);
});
