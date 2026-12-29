import { expect, it } from "vitest";
import { count, nickname, ordinal, perPlay, rankOf, recordText, whole } from "./words";

it("writes ordinals", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 100, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "100th", "111th"]);
});

it("names teams and their records", () => {
  expect([nickname("CHI"), nickname("XYZ")]).toEqual(["Bears", "XYZ"]);
  expect(recordText({ wins: 13, losses: 1, ties: 0 })).toBe("13-1");
  expect(recordText({ wins: 8, losses: 5, ties: 1 })).toBe("8-5-1");
});

it("counts things", () => {
  expect([whole(-31), whole(-0.4)]).toEqual(["−31", "0"]);
  expect([whole(1733.6), count(1, "touchdown"), count(0, "touchdown"), count(1734, "yard")]).toEqual(["1,734", "1 touchdown", "0 touchdowns", "1,734 yards"]);
});

it("signs points per play, but not nothing", () => {
  expect([perPlay(0.182), perPlay(-0.04), perPlay(-0.001), perPlay(0)]).toEqual(["+0.18", "−0.04", "0.00", "0.00"]);
});

it("gives those that are level the same rank", () => {
  expect([rankOf(2, [3, 2, 2, 1]), rankOf(1, [3, 2, 2, 1]), rankOf(1, [3, 2, 2, 1], true)]).toEqual([2, 4, 1]);
});
