import dealt from "./data/rounds.json";
import { pickedOfHalf } from "./model";
import type { Play } from "./types";

/** How a throw in the game ended, and what the visitor says about it. */
export type Side = "caught" | "picked";
export const ending = ({ result }: Play): Side => (result.intercepted ? "picked" : "caught");
/** The computer's guess. It knows the throw and that half of them are picked, but not how this one ended. */
export const computerSays = ({ setup, situation }: Play): Side => (pickedOfHalf(setup, situation) >= 0.5 ? "picked" : "caught");

/** The same for everyone: five plays each, by their id. The first round is number 1. */
const ROUNDS: string[][] = dealt;
export const LAST = ROUNDS.length;
export const PLAYS = 5;
export const playsOf = (round: number) => ROUNDS[round - 1]!;
export const seasonOf = (round: number) => Number(playsOf(round)[0]!.slice(0, 4));
/** The number of a round from an address or from storage, where anything can stand. */
export const roundFrom = (text: string | null) => (/^[1-9]\d{0,3}$/.test(text ?? "") && Number(text) <= LAST ? Number(text) : null);

/** How far a round is. */
export interface Progress {
  /** The play on screen, from 0 on. After the last one it is the score. */
  at: number;
  /** What the visitor said about it. */
  guess: Side | null;
  /** For each ball that has come down, whether that was right. */
  right: boolean[];
}
export const START: Progress = { at: 0, guess: null, right: [] };
/** Whether the ball of the play on screen has come down. Before that nothing may tell how it ends. */
export const hasLanded = ({ at, right }: Progress) => right.length > at;

/** `next` is null until a round has been finished. The last three count every ball that has come down: how many, and how often each of the two was right. */
export interface Saved { next: number | null; streak: number; plays: number; you: number; computer: number }
/** Each round stays as it was left, so that Back or another visit returns to the same moment. */
export interface State { saved: Saved; rounds: Record<number, Progress> }
export type Move = { round: number } & ({ does: "guess"; side: Side } | { does: "land"; /** Who was right. */ you: boolean; computer: boolean } | { does: "go on" } | { does: "start" });

/** The next one in the row that isn't finished, as one from a friend may be. When all of them are, they start again. */
function after(round: number, rounds: State["rounds"]): number {
  const others = ROUNDS.map((_, i) => ((round + i) % LAST) + 1);
  return others.find((one) => (rounds[one]?.at ?? 0) < PLAYS) ?? others[0]!;
}

export function step(state: State, move: Move): State {
  const { saved, rounds } = state;
  const now = rounds[move.round] ?? START;
  const put = (progress: Progress): State => ({ saved, rounds: { ...rounds, [move.round]: progress } });
  switch (move.does) {
    case "guess": return now.guess || now.at >= PLAYS ? state : put({ ...now, guess: move.side });
    case "land": {
      if (!now.guess || hasLanded(now)) return state;
      const { plays, you, computer, streak } = saved;
      const landed = put({ ...now, right: [...now.right, move.you] });
      return { ...landed, saved: { ...saved, streak: move.you ? streak + 1 : 0, plays: plays + 1, you: you + Number(move.you), computer: computer + Number(move.computer) } };
    }
    case "go on": {
      if (!hasLanded(now)) return state;
      const on = put({ ...now, at: now.at + 1, guess: null });
      // A newcomer goes on from the round that he was sent. Anyone else stays where he was in the row.
      const goesOn = now.at + 1 === PLAYS && (saved.next === null || saved.next === move.round);
      return goesOn ? { ...on, saved: { ...saved, next: after(move.round, on.rounds) } } : on;
    }
    // One that isn't finished goes on where it was.
    case "start": return now.at < PLAYS ? state : put(START);
  }
}

const KEY = "apex-ngs.caught-or-picked";
/** Rounds that were dealt anew have other plays, and what was kept of the old ones is worth nothing. */
const DEAL = [...JSON.stringify(ROUNDS)].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) | 0, 0);

/* Anything can stand in the storage. What can't be is left out. */
const count = (value: unknown, most = Number.MAX_SAFE_INTEGER) => (Number.isSafeInteger(value) ? Math.min(most, Math.max(0, value as number)) : 0);
function progressFrom(value: unknown): Progress[] {
  const { at, guess, right } = (value ?? {}) as Record<string, unknown>;
  if (!Array.isArray(right) || right.length > PLAYS || !right.every((is) => typeof is === "boolean")) return [];
  const said = guess === "caught" || guess === "picked";
  // The question is open or the ball in the air, it is down, or the round is over.
  const fits = at === right.length ? guess === null || (said && at < PLAYS) : said && right.length > 0 && at === right.length - 1;
  return fits ? [{ at, guess, right } as Progress] : [];
}
export function readState(): State {
  try {
    const { next, streak, plays, you, computer, deal, rounds } = (JSON.parse(window.localStorage.getItem(KEY) ?? "null") ?? {}) as Record<string, unknown>;
    const all = count(plays);
    return {
      saved: { next: roundFrom(String(next)), streak: count(streak, all), plays: all, you: count(you, all), computer: count(computer, all) },
      rounds: deal === DEAL ? Object.fromEntries(Object.entries(rounds ?? {}).flatMap(([round, value]) => progressFrom(value).flatMap((progress) => (roundFrom(round) ? [[round, progress]] : [])))) : {},
    };
  } catch {
    return { saved: { next: null, streak: 0, plays: 0, you: 0, computer: 0 }, rounds: {} };
  }
}
export function save({ saved, rounds }: State) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...saved, deal: DEAL, rounds }));
  } catch {
    // Without storage the game is just forgotten.
  }
}

/** To send to others. It says how well it went, but not how the plays ended. */
export const shareText = (round: number, right: boolean[], computer: number) =>
  `Caught or picked? Round ${round}\n${right.map((is, i) => (is ? (i ? "right" : "Right") : i ? "wrong" : "Wrong")).join(", ")}. ${right.filter(Boolean).length} of ${PLAYS}, the computer got ${computer}\n${window.location.origin}/simulator?round=${round}`;
