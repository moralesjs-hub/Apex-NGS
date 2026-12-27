import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { OddsBar } from "./OddsBar";
import { PLAY } from "./testing";
import type { Odds } from "./types";
import { oddsText, winningText } from "./words";

afterEach(cleanup);
const ODDS: Odds = { caught: 0.534, incomplete: 0.43, picked: 0.036 };

it("shows how a throw can end as parts of a bar and in words", () => {
  const { container } = render(<OddsBar odds={ODDS} />);
  expect([...container.querySelectorAll("i")].map((part) => Number(part.style.flexGrow))).toEqual([0.534, 0.43, 0.036]);
  expect(screen.getByText("53% caught").parentElement!.textContent).toBe("53% caught43% incomplete4% picked");
});

it("leaves out what is said above it", () => {
  const { container } = render(<OddsBar odds={ODDS} rest />);
  expect(container.querySelectorAll("i")).toHaveLength(3);
  expect(container.textContent).toBe("43% incomplete4% picked");
});

it("doesn't say more about a pick than is known", () => {
  const text = (caught: number, picked: number) => oddsText({ caught, incomplete: 1 - caught - picked, picked });
  expect(text(0.955, 0.004)).toEqual({ caught: "96%", incomplete: "4%", picked: "under 1%" });
  expect(text(0.3, 0.104)).toEqual({ caught: "30%", incomplete: "60%", picked: "10%" });
  expect(text(0.3, 0.17)).toEqual({ caught: "30%", incomplete: "53%", picked: "over 10%" });
});

it("says how far a play moved the chance to win, but never that a game was over", () => {
  const text = (before: number, swing: number) => winningText({ ...PLAY, result: { ...PLAY.result, before, swing } });
  expect(text(42, 21.6)).toBe("Packers' chance to win: 42% before, 64% after");
  expect(text(0.3, 1.1)).toBe("Packers' chance to win: under 1% before, 1% after");
  expect(text(63.1, 36.8)).toBe("Packers' chance to win: 63% before, over 99% after");
});
