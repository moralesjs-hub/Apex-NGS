import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ordinal, Radar, radarPoint } from "./Radar";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const axes = ["one", "two", "three", "four"].map((key) => ({ key, label: key, description: `About ${key}` }));
const chart = (values: number[], onActive = () => {}, activeKey: string | null = null) => (
  <Radar label="Ranks" axes={axes} series={[{ id: "a", name: "Ann", tone: "offense", values }]} activeKey={activeKey} onActive={onActive} />
);
const firstDot = (box: HTMLElement) => Number(box.querySelector("circle")!.getAttribute("cy"));

test("places values clockwise from the top", () => {
  const near = (point: [number, number]) => point.map((n) => Math.round(n) + 0);
  expect(near(radarPoint(0, 4, 50))).toEqual([0, -50]);
  expect(near(radarPoint(1, 4, 50))).toEqual([50, 0]);
});

test("writes ordinals", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 100, 47.4].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "100th", "47th"]);
});

test("reports the axis under focus and shows its rank by name", async () => {
  const user = userEvent.setup();
  const onActive = vi.fn();
  const { rerender } = render(chart([10, 20, 30, 40], onActive));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("img", { name: "About one" }));
  expect(onActive).toHaveBeenLastCalledWith("one");
  rerender(chart([10, 20, 30, 40], onActive, "three"));
  expect(screen.getByText("30th")).toBeTruthy();
});

test("moves dots gradually, or at once with reduced motion", async () => {
  const wait = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));
  const { container, rerender } = render(chart([0, 0, 0, 0]));
  rerender(chart([100, 0, 0, 0]));
  await wait(100);
  const midway = firstDot(container);
  await wait(400);
  const end = firstDot(container);
  expect(midway).toBeLessThan(0);
  expect(midway).toBeGreaterThan(end);

  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  rerender(chart([0, 0, 0, 0]));
  expect(firstDot(container)).toBeCloseTo(0);
});
