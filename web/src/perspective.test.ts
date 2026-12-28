import { expect, it } from "vitest";
import type { Receiver } from "./api";
import { listFor, questionFor, savedPick, savePick } from "./daily";
import { addSpace, misses, readAll, type Lens } from "./perspective";

type Row = { name: string; known: number; missed: number; plays: number };
const row = (name: string, known: number, missed: number, plays = 100): Row => ({ name, known, missed, plays });
const LENS: Lens<Row> = {
  known: { value: (r) => r.known, say: String }, missed: { value: (r) => r.missed, say: String, less: true },
  enough: { value: (r) => r.plays, share: 0.5 }, question: "", better: "", worse: "", same: "",
};

it("ranks both sides among those with enough plays, with the lower figure first where that is better", () => {
  const rows = [row("a", 9, 5), row("b", 5, 3), row("c", 1, 1), row("rare", 99, 0, 20)];
  const readings = readAll(LENS, rows);
  expect(readings.get(rows[0]!)).toMatchObject({ known: { at: 1, rank: 1, tied: false }, missed: { at: 0, rank: 3 }, of: 3, verdict: "worse" });
  expect(readings.get(rows[1]!)!.verdict).toBe("same");
  expect(readings.has(rows[3]!)).toBe(false);
  expect(misses(readings, "better").map((r) => r.name)).toEqual(["c"]);
  expect(misses(readings, "worse").map((r) => r.name)).toEqual(["a"]);
});

it("puts players who are level in the same place, and says nothing about a list of two", () => {
  const rows = [row("a", 5, 1), row("b", 5, 1), row("c", 1, 1)];
  const readings = readAll(LENS, rows);
  expect(readings.get(rows[0]!)!.known).toEqual(readings.get(rows[1]!)!.known);
  expect(readings.get(rows[2]!)!.missed).toEqual({ at: 0.5, rank: 1, tied: true });
  expect(readAll(LENS, rows.slice(0, 2)).size).toBe(0);
});

it("judges a receiver's room against others at his depth", () => {
  const receiver = (air_yards: number, separation: number) => ({ air_yards, separation }) as Receiver;
  // Deeper is tighter: 4, 3 and 2 yards are all just what the depth gives.
  expect(addSpace([receiver(5, 4), receiver(10, 3), receiver(15, 2)]).map((r) => Math.abs(r.space) < 1e-9)).toEqual([true, true, true]);
  const [, open, covered] = addSpace([receiver(5, 4), receiver(10, 4), receiver(10, 2), receiver(15, 2)]);
  expect([open!.space, covered!.space]).toEqual([1, -1]);
  expect(addSpace([receiver(8, 3), receiver(8, 5)]).map((r) => r.space)).toEqual([-1, 1]);
});

it("asks about two clear cases, the same ones for the same day, and the box score is right only some of the time", () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(`p${i}`, 100 - i, (i * 7) % 30));
  const readings = readAll(LENS, rows);
  const days = Array.from({ length: 60 }, (_, day) => questionFor(LENS, rows, day)!);
  expect(questionFor(LENS, rows, 5)).toEqual(days[5]);
  let trapped = 0;
  for (const { pair, right } of days) {
    const other = pair.find((p) => p !== right)!;
    expect(readings.get(right)!.missed.at - readings.get(other)!.missed.at).toBeGreaterThanOrEqual(0.4);
    if (other.known > right.known) trapped++;
  }
  expect(trapped).toBeGreaterThan(25);
  expect(trapped).toBeLessThan(55);
  expect(questionFor(LENS, rows.slice(0, 2), 1)).toBeNull();
  // Where both sides nearly agree, a smaller difference will do.
  const alike = Array.from({ length: 30 }, (_, i) => row(`p${i}`, 100 - i, i));
  expect(questionFor(LENS, alike, 1)).not.toBeNull();
  expect(new Set([1, 2, 3, 4, 5].map(listFor)).size).toBe(5);
});

it("keeps the day's answer for that day only, and ignores what it can't read", () => {
  savePick({ day: 3, pair: ["a", "b"], pick: "b" });
  expect(savedPick(3)?.pick).toBe("b");
  expect(savedPick(4)).toBeNull();
  window.localStorage.setItem("apex-ngs.question", "{");
  expect(savedPick(3)).toBeNull();
});
