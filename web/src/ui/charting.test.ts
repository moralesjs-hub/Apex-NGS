import { niceTicks, overlaps, paddedExtent, placeLabels } from "./charting";

test("ticks are round and stay inside the range", () => {
  expect(niceTicks(1.7, 4.8, 4)).toEqual([2, 3, 4]);
  expect(niceTicks(2.55, 3.05, 5)).toEqual([2.6, 2.7, 2.8, 2.9, 3]);
  expect(niceTicks(3, 3, 5)).toEqual([3]);
});

test("a single value still gets a range around it", () => {
  const [min, max] = paddedExtent([3], 0.1);
  expect(min).toBeLessThan(3);
  expect(max).toBeGreaterThan(3);
});

test("labels never overlap, and only the required one survives a crowd", () => {
  const dots = Array.from({ length: 12 }, (_, i) => ({ id: String(i), text: `Player number ${i}`, cx: 100 + (i % 4) * 8, cy: 100 + Math.floor(i / 4) * 8, r: 6 }));
  const alone = { id: "far", text: "Far Away", cx: 300, cy: 30, r: 6 };
  const labels = placeLabels([dots[5]!, alone, ...dots], [...dots, alone], [], { x: 0, y: 0, w: 400, h: 200 }, "5");
  const ids = labels.map((l) => l.id);
  expect(ids).toContain("5");
  expect(ids).toContain("far");
  for (const [i, a] of labels.entries()) for (const b of labels.slice(i + 1)) if (a.id !== "5") expect(overlaps(a, b)).toBe(false);
  expect(labels.length).toBeLessThan(dots.length);
});
