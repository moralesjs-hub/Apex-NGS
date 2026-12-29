import type { CatchLine, PassLine, RunLine } from "./api";
import { readAll, type Lens, type Reading } from "./perspective";
import { count, ordinal, rankOf } from "./words";

/** Plain-English summary for a season line: first the box score, then what Next Gen Stats adds, and the verdict. */
export interface View {
  known: string;
  adds: string | null;
  verdict: string | null;
}

const ENOUGH = 10;
const sentences = (...parts: (string | null)[]) => parts.filter((part) => part !== null).join(" ");
const inYards = (value: number, all: number[], noun: string) => `${ordinal(rankOf(value, all))} in yards among ${noun}.`;
const rankAmong = (value: number, all: number[], noun: string) => (all.length < ENOUGH ? null : `${ordinal(rankOf(value, all))} of ${all.length} ${noun}.`);

function against(value: number, all: number[], noun: string): string | null {
  if (all.length < ENOUGH) return null;
  const less = all.filter((other) => other < value).length / Math.max(1, all.length - 1);
  const more = all.filter((other) => other > value).length / Math.max(1, all.length - 1);
  if (more === 0) return `That is the most of all ${noun}.`;
  if (less === 0) return `That is the least of all ${noun}.`;
  if (less < 0.6 && more < 0.6) return `That is about average for ${noun}.`;
  return `${Math.floor(10 * Math.max(less, more) + 1e-9)} in 10 ${noun} ${less > more ? "get less" : "get more"}.`;
}

type Level = 1 | 0 | -1;
function level(value: number, all: number[]): Level {
  if (all.length < ENOUGH) return 0;
  if (all.filter((v) => v < value).length / (all.length - 1) >= 0.6) return 1;
  return all.filter((v) => v > value).length / (all.length - 1) >= 0.6 ? -1 : 0;
}
const side = (value: number, clear: number): Level => (value >= clear ? 1 : value <= -clear ? -1 : 0);
type Verdicts = Partial<Record<`${Level} ${Level}`, string>>;

const CATCHER: Verdicts = {
  "1 1": "He gets open, and it pays off.",
  "1 0": "Plenty of yards without getting more open than most.",
  "1 -1": "He makes his catches with a defender close by.",
  "-1 1": "He gets open more than his yards show.",
  "-1 -1": "Defenders stay close, and the yards are hard to come by.",
};

const PASSER: Verdicts = {
  "1 1": "Plenty of yards, and he hits throws that usually fall incomplete.",
  "1 0": "Plenty of yards, and about the completions his throws should bring.",
  "1 -1": "Plenty of yards, but fewer completions than his throws should bring.",
  "-1 1": "More accurate than his yards show.",
  "-1 -1": "Few yards, and fewer completions than his throws should bring.",
};

const RUNNER: Verdicts = {
  "1 1": "He runs a lot, and adds something of his own to each run.",
  "1 0": "He runs a lot, and gets about what the blocking gives.",
  "1 -1": "His yards come from running often more than from what he adds on each run.",
  "-1 1": "He does more with each run than his yards show.",
  "-1 -1": "Few yards, and he gains less than the blocking usually gives.",
};

export function catcherView(row: CatchLine, all: CatchLine[], noun: string): View {
  const known = sentences(`${count(row.yards, "yard")} and ${count(row.tds, "touchdown")}.`, inYards(row.yards, all.map((r) => r.yards), noun));
  if (row.separation === null) return { known, adds: null, verdict: null };
  const listed = all.filter((r) => r.separation !== null);
  const room = listed.map((r) => r.separation!);
  return {
    known,
    adds: sentences(`${row.separation.toFixed(1)} yards of room when the ball arrives.`, against(row.separation, room, noun)),
    verdict: CATCHER[`${level(row.yards, listed.map((r) => r.yards))} ${level(row.separation, room)}`] ?? null,
  };
}

export function passerView(row: PassLine, all: PassLine[], noun = "quarterbacks"): View {
  const known = sentences(
    `${count(row.yards, "yard")}, ${count(row.tds, "touchdown")} and ${count(row.interceptions, "interception")}.`,
    inYards(row.yards, all.map((r) => r.yards), noun),
  );
  if (row.cpoe === null) return { known, adds: null, verdict: null };
  const listed = all.filter((r) => r.cpoe !== null);
  const extra = Math.round(row.cpoe);
  return {
    known,
    adds: sentences(
      extra === 0 ? "Completes about as many passes as usual for throws that difficult."
        : `Completes ${Math.abs(extra)} ${extra > 0 ? "more" : "fewer"} of every 100 passes than usual for throws that difficult.`,
      rankAmong(row.cpoe, listed.map((r) => r.cpoe!), noun),
    ),
    verdict: PASSER[`${level(row.yards, listed.map((r) => r.yards))} ${side(row.cpoe, 1)}`] ?? null,
  };
}

export function runnerView(row: RunLine, all: RunLine[], noun = "running backs"): View {
  const known = sentences(`${count(row.yards, "rushing yard")} and ${count(row.tds, "touchdown")}.`, inYards(row.yards, all.map((r) => r.yards), noun));
  const over = row.over_expected_per_carry;
  if (over === null) return { known, adds: null, verdict: null };
  const listed = all.filter((r) => r.over_expected_per_carry !== null);
  const text = Math.abs(over).toFixed(1);
  return {
    known,
    adds: sentences(
      text === "0.0" ? "Gains about what the blocking usually gives."
        : `Gains ${text} yards ${over > 0 ? "more" : "less"} on each run than the blocking usually gives.`,
      rankAmong(over, listed.map((r) => r.over_expected_per_carry!), noun),
    ),
    verdict: RUNNER[`${level(row.yards, listed.map((r) => r.yards))} ${side(over, 0.2)}`] ?? null,
  };
}

/** Builds a TwoDots lens + reading for a player season using main's readAll. Returns null when Next Gen Stats is absent. */
export function historyDots<T extends { yards: number; tds: number }>(
  row: T,
  all: T[],
  lens: Lens<T>,
  tracked: (r: T) => number | null,
): { lens: Lens<T>; reading: Reading | undefined } | null {
  if (tracked(row) === null) return null;
  const listed = all.filter((r) => tracked(r) !== null);
  const reading = readAll(lens, listed).get(row);
  return { lens, reading };
}

export const HISTORY_PASSER_LENS: Lens<PassLine> = {
  known: { value: (r) => r.yards, say: (r) => `${count(r.yards, "yard")}, ${count(r.tds, "touchdown")}` },
  missed: {
    value: (r) => r.cpoe ?? Number.NaN,
    say: (r) => {
      const n = Math.round(r.cpoe ?? 0);
      return n === 0 ? "As many completions as expected" : `${Math.abs(n)} ${n > 0 ? "more" : "fewer"} completions per 100 throws than expected`;
    },
  },
  question: "Is he more accurate than his yards show?",
  better: "More accurate than his yards show",
  worse: "Less accurate than his yards show",
  same: "His yards have it about right",
};

export const HISTORY_RUNNER_LENS: Lens<RunLine> = {
  known: { value: (r) => r.yards, say: (r) => `${count(r.yards, "rushing yard")}, ${count(r.tds, "touchdown")}` },
  missed: {
    value: (r) => r.over_expected_per_carry ?? Number.NaN,
    say: (r) => {
      const v = r.over_expected_per_carry ?? 0;
      const t = Math.abs(v).toFixed(1);
      return t === "0.0" ? "Gains about what the blocking gives" : `${t} ${v > 0 ? "more" : "fewer"} yards a run than the blocking gives`;
    },
  },
  question: "Does he add more than his yards show?",
  better: "Does more with each run than his yards show",
  worse: "Does less with each run than his yards show",
  same: "His yards have it about right",
};

export const HISTORY_CATCHER_LENS: Lens<CatchLine> = {
  known: { value: (r) => r.yards, say: (r) => `${count(r.yards, "yard")}, ${count(r.tds, "touchdown")}` },
  missed: {
    value: (r) => r.separation ?? Number.NaN,
    say: (r) => `${(r.separation ?? 0).toFixed(1)} yards of room when the ball arrives`,
  },
  question: "Does he get open more than his yards show?",
  better: "Gets open more than his yards show",
  worse: "Gets less open than his yards show",
  same: "His yards have it about right",
};
