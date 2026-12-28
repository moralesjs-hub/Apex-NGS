import { beforeEach, expect, it } from "vitest";
import { loadPlace, moved, placeAt, savePlace, snapped, START } from "./place";

const area = { left: 20, top: 76, width: 1000, height: 600 };
const button = { width: 100, height: 50 };
beforeEach(() => window.localStorage.clear());

it("keeps the button inside the window wherever it is dragged", () => {
  expect(placeAt(20, 76, button, area)).toEqual({ x: 0, y: 0 });
  expect(placeAt(920, 626, button, area)).toEqual({ x: 1, y: 1 });
  expect(placeAt(470, 351, button, area)).toEqual({ x: 0.5, y: 0.5 });
  expect(placeAt(-500, 9999, button, area)).toEqual({ x: 0, y: 1 });
  // A window smaller than the button.
  expect(placeAt(50, 90, button, { ...area, width: 60, height: 40 })).toEqual({ x: 1, y: 1 });
});

it("goes to the nearer side", () => {
  expect(snapped({ x: 0.3, y: 0.4 })).toEqual({ x: 0, y: 0.4 });
  expect(snapped({ x: 0.7, y: 0.4 })).toEqual({ x: 1, y: 0.4 });
});

it("moves with the arrow keys and no others", () => {
  expect(moved(START, "ArrowLeft")).toEqual({ x: 0, y: 1 });
  expect(moved(START, "ArrowDown")).toEqual(START);
  expect(moved(START, "ArrowUp")!.y).toBeCloseTo(0.9);
  expect(moved(START, "Enter")).toBeNull();
});

it("remembers its place, and ignores a damaged one", () => {
  savePlace({ x: 0, y: 0.25 });
  expect(loadPlace()).toEqual({ x: 0, y: 0.25 });
  for (const text of ["{", "null", "[]", '{"x":0.5,"y":0.5}', '{"x":1,"y":7}', '{"x":1,"y":"0"}', '{"x":1}']) {
    window.localStorage.setItem("apex-ngs.blitz-button", text);
    expect(loadPlace(), text).toEqual(START);
  }
});
