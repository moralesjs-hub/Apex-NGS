import type { Quarterback, Receiver, Specialist, TeamStats } from "./api";
import type { ListKey } from "./positions";

/** One of the two dots: a figure, and how to say it to a fan. */
export interface Side<T> {
  value: (row: T) => number;
  say: (row: T) => string;
  /** A smaller number is the better one. */
  less?: boolean;
}

/** A stat every fan knows, beside what that stat misses about the same thing. */
export interface Lens<T> {
  known: Side<T>;
  missed: Side<T>;
  /** Only players with enough plays are ranked. */
  enough?: { value: (row: T) => number; share: number };
  /** Asked before the answer is shown. */
  question: string;
  /** Said when what the box score misses is much better, much worse, or about the same. */
  better: string;
  worse: string;
  same: string;
  /** What the ends of the line are called where the lowest isn't the worst. */
  ends?: [string, string];
}

export type Verdict = "better" | "worse" | "same";

/** Where someone is on both. `at` is the share of the others that he beats, from 0 to 1. */
export interface Reading {
  known: { at: number; rank: number; tied: boolean };
  missed: { at: number; rank: number; tied: boolean };
  of: number;
  /** How much better the missed side is. Below 0, it is worse. */
  gap: number;
  verdict: Verdict;
}

/** The two disagree when they are a fifth of the list apart, which is also far enough to see on the line. */
export const APART = 1 / 5;
/** With fewer, a place in the list says little. */
const FEWEST = 3;

function placer<T>(rows: T[], { value, less }: Side<T>) {
  const all = rows.map((row) => (less ? -value(row) : value(row)));
  return (row: T) => {
    const mine = less ? -value(row) : value(row);
    const above = all.filter((other) => other > mine).length;
    // Those who are level count half, and he is one of them.
    const level = all.filter((other) => other === mine).length - 1;
    const below = all.length - above - level - 1;
    return { rank: above + 1, at: (below + level / 2) / Math.max(1, all.length - 1), tied: level > 0 };
  };
}

/** A reading for everyone with enough plays. */
export function readAll<T>(lens: Lens<T>, rows: T[]): Map<T, Reading> {
  const most = lens.enough ? Math.max(...rows.map(lens.enough.value)) : 0;
  const ranked = rows.filter((row) =>
    (!lens.enough || lens.enough.value(row) >= lens.enough.share * most) && Number.isFinite(lens.known.value(row)) && Number.isFinite(lens.missed.value(row)));
  if (ranked.length < FEWEST) return new Map();
  const [known, missed] = [placer(ranked, lens.known), placer(ranked, lens.missed)];
  return new Map(ranked.map((row) => {
    const [a, b] = [known(row), missed(row)];
    const gap = b.at - a.at;
    return [row, { known: a, missed: b, of: ranked.length, gap, verdict: gap >= APART ? "better" : gap <= -APART ? "worse" : "same" }];
  }));
}

/** Those the box score is most wrong about, the biggest gap first. */
export function misses<T>(readings: Map<T, Reading>, verdict: "better" | "worse"): T[] {
  return [...readings].filter(([, r]) => r.verdict === verdict).sort(([, a], [, b]) => Math.abs(b.gap) - Math.abs(a.gap)).map(([row]) => row);
}

/** "0.4 more yards per run than the blocking gave". */
const than = (value: number, unit: string, others: string) => {
  const size = Math.abs(value).toFixed(1);
  return Number(size) === 0 ? `As many ${unit} as ${others}` : `${size} ${value > 0 ? "more" : "fewer"} ${unit} than ${others}`;
};
const count = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`;

export const PASSING: Lens<Quarterback> = {
  known: { value: (r) => r.completion_pct, say: (r) => `${r.completion_pct.toFixed(1)}% of passes completed` },
  missed: { value: (r) => r.cpoe, say: (r) => than(r.cpoe, "completions per 100 throws", "throws that hard usually get") },
  enough: { value: (r) => r.attempts, share: 0.35 },
  question: "Who is the more accurate passer?",
  better: "More accurate than the completion rate shows",
  worse: "Less accurate than the completion rate shows",
  same: "The completion rate has it about right",
};

/** `space` is worked out here, because the room a receiver gets depends on how deep he is thrown to. */
export type SpacedReceiver = Receiver & { space: number };

/** Adds how much more room each one gets than the others do at his depth: the distance to a straight line through all of them. */
export function addSpace(rows: Receiver[]): SpacedReceiver[] {
  const mean = (value: (r: Receiver) => number) => rows.reduce((sum, r) => sum + value(r), 0) / Math.max(1, rows.length);
  const [depth, room] = [mean((r) => r.air_yards), mean((r) => r.separation)];
  const spread = mean((r) => (r.air_yards - depth) ** 2);
  const slope = spread ? mean((r) => (r.air_yards - depth) * (r.separation - room)) / spread : 0;
  return rows.map((r) => ({ ...r, space: r.separation - room - slope * (r.air_yards - depth) }));
}

export const RECEIVING: Lens<SpacedReceiver> = {
  known: { value: (r) => r.yards, say: (r) => count(r.yards, "receiving yard") },
  missed: { value: (r) => r.space, say: (r) => than(r.space, "yards of room", "others get that deep") },
  enough: { value: (r) => r.targets, share: 0.25 },
  question: "Who gets more open?",
  better: "Gets open more than the yards show",
  worse: "Gets less open than the yards suggest",
  same: "The yards have it about right",
};

type Row = Specialist;
const rushing: Lens<Row> = {
  known: { value: (r) => r.sacks!, say: (r) => count(r.sacks!, "sack") },
  missed: { value: (r) => r.pressures!, say: (r) => `Hurried, hit or sacked the quarterback ${count(r.pressures!, "time")}` },
  question: "Who bothers the quarterback more?",
  better: "Gets to the quarterback more than the sacks show",
  worse: "Gets to the quarterback less than the sacks show",
  same: "The sacks have it about right",
};
const perThrow = (r: Row) => `${r.yards_per_target_allowed!.toFixed(1)} yards given up per throw`;

/** By the key of the list, see lists.ts. */
export const LENSES: Record<ListKey, Lens<Row>> = {
  qb: PASSING as unknown as Lens<Row>,
  wr: RECEIVING as unknown as Lens<Row>,
  te: RECEIVING as unknown as Lens<Row>,
  rb: {
    known: { value: (r) => r.rush_yards!, say: (r) => count(r.rush_yards!, "rushing yard") },
    missed: { value: (r) => r.over_expected_per_carry!, say: (r) => than(r.over_expected_per_carry!, "yards per run", "the blocking gave") },
    question: "Who does more with each run?",
    better: "Does more with each run than the yards show",
    worse: "Does less with each run than the yards show",
    same: "The yards have it about right",
  },
  edge: rushing,
  dt: rushing,
  lb: {
    known: { value: (r) => r.tackles!, say: (r) => count(r.tackles!, "tackle") },
    missed: { value: (r) => r.missed_tackle_pct!, say: (r) => `Misses ${r.missed_tackle_pct!.toFixed(1)}% of tackle tries`, less: true },
    question: "Who is the surer tackler?",
    better: "A surer tackler than the total shows",
    worse: "Misses more than the total shows",
    same: "The tackles have it about right",
  },
  cb: {
    known: { value: (r) => r.def_interceptions!, say: (r) => count(r.def_interceptions!, "interception") },
    missed: { value: (r) => r.yards_per_target_allowed!, say: perThrow, less: true },
    enough: { value: (r) => r.targets_allowed!, share: 0.25 },
    question: "Who is harder to throw at?",
    better: "Harder to throw at than the interceptions show",
    worse: "Gives up more than the interceptions show",
    same: "The interceptions have it about right",
  },
  s: {
    known: { value: (r) => r.def_interceptions!, say: (r) => count(r.def_interceptions!, "interception") },
    missed: { value: (r) => r.yards_per_target_allowed!, say: perThrow, less: true },
    enough: { value: (r) => r.targets_allowed!, share: 0.25 },
    question: "Who is harder to throw at?",
    better: "Harder to throw at than the interceptions show",
    worse: "Gives up more than the interceptions show",
    same: "The interceptions have it about right",
  },
  k: {
    known: { value: (r) => r.fg_pct!, say: (r) => `${r.fg_pct!.toFixed(1)}% of field goals made` },
    missed: { value: (r) => r.fg_distance!, say: (r) => `Tries from ${r.fg_distance!.toFixed(1)} yards on average` },
    enough: { value: (r) => r.fg_attempts!, share: 0.4 },
    question: "Who has the harder kicks?",
    better: "Has harder kicks than the accuracy shows",
    worse: "Has easier kicks than the accuracy shows",
    same: "The accuracy has it about right",
    ends: ["Lowest", "Highest"],
  },
  p: {
    known: { value: (r) => r.punt_average!, say: (r) => `${r.punt_average!.toFixed(1)} yards a punt` },
    missed: { value: (r) => r.punt_net_average!, say: (r) => `${r.punt_net_average!.toFixed(1)} yards after the return` },
    question: "Whose punts gain more?",
    better: "Gains more than the distance shows",
    worse: "Loses much of the distance on returns",
    same: "The distance has it about right",
  },
};

export const OFFENSE: Lens<TeamStats> = {
  known: { value: (t) => t.points, say: (t) => `${t.points.toFixed(1)} points a game` },
  missed: { value: (t) => t.offense.epa, say: (t) => than(t.offense.epa * 60, "points per 60 plays", "expected") },
  question: "Which offense is better, play by play?",
  better: "Better play by play than the points show",
  worse: "The points flatter this offense",
  same: "The points have it about right",
};

export const DEFENSE: Lens<TeamStats> = {
  known: { value: (t) => t.points_allowed, say: (t) => `${t.points_allowed.toFixed(1)} points given up a game`, less: true },
  missed: { value: (t) => t.defense.epa, say: (t) => than(-t.defense.epa * 60, "points given up per 60 plays", "expected") },
  question: "Which defense is better, play by play?",
  better: "Better play by play than the points show",
  worse: "The points flatter this defense",
  same: "The points have it about right",
};
