import { type Lens, readAll } from "./perspective";
import type { ListKey } from "./positions";

/** The positions that Home asks about, one after another. */
const TURNS: ListKey[] = ["qb", "wr", "rb", "cb", "edge"];
export const listFor = (turn: number): ListKey => TURNS[(((turn - 1) % TURNS.length) + TURNS.length) % TURNS.length]!;

/** How many of the box score's best a question picks its names from, so that people know them. */
const KNOWN = 14;
/** The share of the list that has to be between the two, so that the answer is clear. The next one is for a list where nobody is that far apart. */
const CLEAR = [0.4, 0.2];

/** Always the same number for the same turn, and no pattern from one turn to the next. */
function mixed(turn: number, salt: number): number {
  let n = Math.imul(turn * 31 + salt, 0x9e3779b1);
  n = Math.imul(n ^ (n >>> 15), 0x85ebca6b);
  return (n ^ (n >>> 13)) >>> 0;
}

/**
 * Two players for a question, and which one is right. Two times in three the box score points to the other one,
 * so going by it doesn't pay, and neither does always going against it. Null when nobody fits.
 */
export function questionFor<T>(lens: Lens<T>, rows: T[], turn: number): { pair: [T, T]; right: T } | null {
  const readings = readAll(lens, rows);
  const best = [...readings].sort(([, a], [, b]) => b.known.at - a.known.at).slice(0, KNOWN);
  const fitting = (trap: boolean, clear: number) =>
    best.flatMap(([top, a], i) =>
      best.slice(i + 1).flatMap(([other, b]) => {
        if (a.known.at <= b.known.at) return [];
        const lead = trap ? b.missed.at - a.missed.at : a.missed.at - b.missed.at;
        return lead >= clear ? [{ top, other }] : [];
      }));
  const trap = mixed(turn, 1) % 3 !== 0;
  const found = CLEAR.flatMap((clear) => [trap, !trap].map((trapped) => ({ trapped, pairs: fitting(trapped, clear) }))).find((f) => f.pairs.length > 0);
  if (!found) return null;
  const { pairs, trapped } = found;
  const { top, other } = pairs[mixed(turn, 2) % pairs.length]!;
  return { pair: mixed(turn, 3) % 2 ? [top, other] : [other, top], right: trapped ? other : top };
}

const KEY = "apex-ngs.question";
interface Saved { day: number; pair: [string, string]; pick: string }

/** What the visitor said to the day's question. */
export function savedPick(day: number): Saved | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    const fits = saved?.day === day && Array.isArray(saved.pair) && saved.pair.length === 2 && saved.pair.includes(saved.pick ?? "");
    return fits ? (saved as Saved) : null;
  } catch {
    return null;
  }
}
export function savePick(saved: Saved) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // The question is asked again on the next visit.
  }
}
