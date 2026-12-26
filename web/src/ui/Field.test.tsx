import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Field, fieldLayout } from "./Field";

const play = { cushion: 8.1, separation: 3.2, airYards: 6.7, playerName: "Test Receiver" };
const cx = (id: string) => Number(screen.getByTestId(id).getAttribute("cx"));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("fieldLayout", () => {
  it.each([308, 900])("keeps every distance on one scale at %ipx wide", (width) => {
    const f = fieldLayout(width, { ...play, projected: 2.4 });
    expect((f.defender.snap.x - f.receiver.snap.x) / f.scale).toBeCloseTo(8.1);
    expect(Math.hypot(f.defender.target.x - f.receiver.target.x, f.defender.target.y - f.receiver.target.y) / f.scale).toBeCloseTo(2.4);
    expect((f.ghost!.x - f.receiver.target.x) / f.scale).toBeCloseTo(3.2);
    expect((f.receiver.target.x - f.receiver.snap.x) / f.scale).toBeCloseTo(6.7);
  });

  it("shows more field for deep and backward targets", () => {
    expect(fieldLayout(600, play).to).toBe(22);
    const deep = fieldLayout(600, { ...play, airYards: 21.5, separation: 3.4 });
    expect(deep.to).toBeGreaterThan(25);
    expect(deep.defender.target.x).toBeLessThan(600);
    expect(fieldLayout(600, { ...play, airYards: -3 }).receiver.target.x).toBeGreaterThan(0);
  });
});

describe("Field", () => {
  it("describes the play in words, with the projection when there is one", () => {
    const { rerender } = render(<Field {...play} />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("3.2 yards open");
    expect(screen.queryByTestId("ghost")).toBeNull();
    rerender(<Field {...play} projected={2.4} />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("projected to be 2.4 yards open, against a season average of 3.2");
    expect(screen.getByTestId("ghost")).toBeTruthy();
  });

  it("starts at the target, and plays from the snap on change and on replay", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Field {...play} />);
    const end = fieldLayout(640, play);
    expect(cx("receiver")).toBeCloseTo(end.receiver.target.x);

    rerender(<Field {...play} projected={2.4} />);
    expect(cx("receiver")).toBeCloseTo(end.receiver.snap.x);
    act(() => vi.advanceTimersByTime(1200));
    expect(cx("receiver")).toBeCloseTo(end.receiver.target.x);

    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(cx("defender")).toBeCloseTo(end.defender.snap.x);
    act(() => vi.advanceTimersByTime(1200));
    expect(cx("receiver")).toBeCloseTo(end.receiver.target.x);
  });

  it("stays on the end state with reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { rerender } = render(<Field {...play} />);
    rerender(<Field {...play} airYards={12} />);
    expect(cx("receiver")).toBeCloseTo(fieldLayout(640, { ...play, airYards: 12 }).receiver.target.x);
    expect(screen.queryByRole("button", { name: "Replay" })).toBeNull();
  });
});
