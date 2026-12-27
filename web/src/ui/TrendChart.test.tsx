import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TrendChart, weekRuns } from "./TrendChart";

afterEach(cleanup);

const point = (week: number, value: number | null) => ({ week, value, note: "7 targets" });
const points = [point(4, 5), point(5, 3), point(7, 4), point(8, null), point(9, 2), point(10, 3)];

test("a line only joins weeks that follow each other", () => {
  expect(weekRuns(points).map((run) => run.map((p) => p.week))).toEqual([[4, 5], [7], [9, 10]]);
  render(<TrendChart points={points} label="Trend" format={(v) => v.toFixed(1)} average={3} />);
  expect(screen.getAllByTestId("run")).toHaveLength(2);
  expect(screen.queryByRole("img", { name: /Week 8/ })).toBeNull();
});

test("one tab stop, and arrow keys show each week's figure", async () => {
  const user = userEvent.setup();
  render(<TrendChart points={points} label="Trend" format={(v) => v.toFixed(1)} average={3} />);
  await user.tab();
  expect(screen.getByText("Week 4, 7 targets")).toBeTruthy();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Week 7: 4.0, 7 targets");
  await user.tab();
  expect(document.activeElement).toBe(document.body);
});

test("playoff weeks are named, set apart and not joined to the regular season", () => {
  const { rerender } = render(<TrendChart points={[point(17, 3), point(18, 4), point(19, 5), point(20, 6)]} label="Trend" format={(v) => v.toFixed(1)} average={3} />);
  expect(screen.getByRole("img", { name: "Playoffs, week 19: 5.0, 7 targets" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Week 18: 4.0, 7 targets" })).toBeTruthy();
  expect(screen.getAllByTestId("run")).toHaveLength(2);
  expect(screen.getByText("Playoffs")).toBeTruthy();
  rerender(<TrendChart points={points} label="Trend" format={(v) => v.toFixed(1)} average={3} />);
  expect(screen.queryByText("Playoffs")).toBeNull();
});
