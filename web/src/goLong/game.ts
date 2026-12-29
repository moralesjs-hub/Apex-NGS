import about from "./data/about.json";

/** One of the ten questions in a game. Players are numbers: their place in the list of players. */
export interface Question {
  text: string;
  /** What the number counts, for one and for any other number. */
  unit: [string, string];
  ngs: boolean;
  since: number;
  last: number;
  /** Minimum regular-season games played required for rate or average answers. */
  minGames?: number;
  /** The best number of everyone who did it or came near, with its season. */
  best: Record<string, [number, number]>;
  /** The right answers, and which throw each is. */
  tiers: Record<string, number>;
}
export type Listed = [name: string, position: string];
export interface Answer { name: string | null; tier: number | null }

/** From the most obvious answers to the most forgotten. */
export const THROWS = [
  { name: "Checkdown", yards: 10 },
  { name: "Slant", yards: 30 },
  { name: "Seam route", yards: 50 },
  { name: "Deep post", yards: 75 },
  { name: "Hail Mary", yards: 100 },
] as const;

export const RANKS = [
  { min: 1000, name: "Icon", note: "A perfect 1,000-yard game." },
  { min: 800, name: "Hall of Fame", note: "Deep memory across eras." },
  { min: 600, name: "Pro Bowl", note: "Well beyond the obvious names." },
  { min: 350, name: "Starter", note: "Solid command of NFL history." },
  { min: 0, name: "Practice Squad", note: "Room to climb on the next drive." },
] as const;

export const rankFor = (score: number) => RANKS.find((r) => score >= r.min) ?? RANKS[RANKS.length - 1]!;

export const QUESTIONS = 10;
export const SECONDS = 30;
export const PERFECT = QUESTIONS * 100;
export const DAILY_LIMIT = 3;
export const DATA_THROUGH = `Stats through week ${about.week} of ${about.last}.`;

export const yards = (answer: Answer) => (answer.tier === null ? 0 : THROWS[answer.tier]!.yards);
export const total = (answers: Answer[]) => answers.reduce((sum, answer) => sum + yards(answer), 0);

const FIRST_DAY = Date.UTC(2026, 11, 26);
const newYork = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** Which game day it is. Everyone's day turns at midnight in New York. */
export function today(now = new Date()): number {
  const part = Object.fromEntries(newYork.formatToParts(now).map((p) => [p.type, Number(p.value)]));
  return Math.round((Date.UTC(part.year!, part.month! - 1, part.day!) - FIRST_DAY) / 86_400_000) + 1;
}

const files = import.meta.glob<Question[]>("./data/days/*.json", { import: "default" });
/** The sets go round again after the last one. */
export const setNumber = (day: number) => ((((day - 1) % about.days) + about.days) % about.days) + 1;
export const loadSet = (day: number): Promise<Question[]> => files[`./data/days/${setNumber(day)}.json`]!();
export const loadPlayers = async (): Promise<Listed[]> => (await import("./data/players.json")).default as Listed[];
/** Any set but today's. */
export const practiceDay = (day: number, roll = Math.random()) => day + 1 + Math.floor(roll * (about.days - 1));

/** Builds a fresh 10-question set (3 NGS + 7 All-time) avoiding questions already seen when possible. */
export async function loadUniqueSet(day: number, seen: string[], roll = Math.random): Promise<Question[]> {
  const seenSet = new Set(seen);
  const allSets = await Promise.all(Array.from({ length: about.days }, (_, i) => loadSet(i + 1)));
  const ngsMap = new Map<string, Question>();
  const allTimeMap = new Map<string, Question>();
  for (const list of allSets) {
    for (const q of list) {
      if (q.ngs) ngsMap.set(q.text, q);
      else allTimeMap.set(q.text, q);
    }
  }
  const shuffle = <T,>(items: T[]) => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(roll() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  const pick = (pool: Map<string, Question>, count: number): Question[] => {
    const values = [...pool.values()];
    const fresh = shuffle(values.filter((q) => !seenSet.has(q.text)));
    const repeats = shuffle(values.filter((q) => seenSet.has(q.text)));
    return [...fresh, ...repeats].slice(0, count);
  };
  const picked = [...pick(ngsMap, 3), ...pick(allTimeMap, 7)];
  if (picked.length < QUESTIONS) return loadSet(practiceDay(day, roll()));
  return shuffle(picked);
}

/** Label showing era and data type accurately for every question. */
export const eraLabel = (question: Question): string =>
  question.ngs ? `Next Gen Stats · Since ${question.since}` : `All time · Since ${question.since}`;

export function number(question: Question, player: number): string | null {
  const found = question.best[player];
  if (!found) return null;
  const unit = question.unit[found[0] === 1 ? 0 : 1];
  return `${found[0].toLocaleString("en-US")}${unit.startsWith("%") ? "" : " "}${unit} in ${found[1]}`;
}

const plain = (text: string) =>
  text.normalize("NFD").replace(/-/g, " ").replace(/[^a-zA-Z0-9 ]/g, "").toLowerCase().replace(/ +/g, " ").trim();

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length]!;
}

/** Up to five players that the typed letters could mean, best known first. Allows two typos when nothing fits. */
export function makeSearch(players: Listed[]): (typed: string) => number[] {
  const names = players.map(([name]) => plain(name));
  return (typed) => {
    const wanted = plain(typed);
    if (wanted.length < 2) return [];
    const fits = names.flatMap((name, i) => (name.startsWith(wanted) || name.includes(` ${wanted}`) ? [i] : []));
    if (fits.length || wanted.length < 5) return fits.slice(0, 5);
    return names
      .map((name, i) => ({ i, off: Math.min(editDistance(wanted, name), editDistance(wanted, name.slice(name.indexOf(" ") + 1))) }))
      .filter(({ off }) => off <= 2)
      .sort((a, b) => a.off - b.off || a.i - b.i)
      .slice(0, 5)
      .map(({ i }) => i);
  };
}

export interface CompletedGame {
  day: number;
  number: number;
  answers: Answer[];
  questions: string[];
  score: number;
  rank: string;
}

const KEY = "apex-ngs.go-long";
interface Saved {
  day: number;
  answers: Answer[];
  streak: number;
  finished: number | null;
  games?: CompletedGame[];
  bestScore?: number;
  seen?: string[];
}
const NOTHING: Saved = { day: 0, answers: [], streak: 0, finished: null, games: [], bestScore: 0, seen: [] };

const isAnswer = (a: unknown): a is Answer => {
  const { name, tier } = (a ?? {}) as Partial<Answer>;
  return (name === null || typeof name === "string") && (tier === null || (Number.isInteger(tier) && tier! >= 0 && tier! < THROWS.length));
};

function isCompletedGame(g: unknown): g is CompletedGame {
  const c = (g ?? {}) as Partial<CompletedGame>;
  return (
    Number.isInteger(c.day) &&
    Number.isInteger(c.number) &&
    Array.isArray(c.answers) &&
    c.answers.every(isAnswer) &&
    Array.isArray(c.questions) &&
    c.questions.every((q) => typeof q === "string") &&
    Number.isInteger(c.score) &&
    typeof c.rank === "string"
  );
}

function read(): Saved {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    if (!saved || !Number.isInteger(saved.day) || !Array.isArray(saved.answers) || !saved.answers.every(isAnswer)) return NOTHING;
    const games = Array.isArray(saved.games) ? saved.games.filter(isCompletedGame) : [];
    const seen = Array.isArray(saved.seen) ? saved.seen.filter((q): q is string => typeof q === "string") : [];
    const bestScore = Number.isInteger(saved.bestScore) ? saved.bestScore! : 0;
    return {
      day: saved.day!,
      answers: saved.answers.slice(0, QUESTIONS),
      streak: Number.isInteger(saved.streak) ? saved.streak! : 0,
      finished: Number.isInteger(saved.finished) ? saved.finished! : null,
      games,
      bestScore,
      seen,
    };
  } catch {
    return NOTHING;
  }
}

function write(saved: Saved): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Storage is full or blocked.
  }
}

/** Game 1's answers so far today, so closing the page in the middle doesn't start it over. */
export function savedAnswers(day: number): Answer[] {
  const saved = read();
  return saved.day === day ? saved.answers : [];
}

/** Completed games for the given New York day (up to DAILY_LIMIT = 3). */
export function todayGames(day: number): CompletedGame[] {
  const saved = read();
  const list = (saved.games ?? []).filter((g) => g.day === day);
  // Migrate legacy single-game saves cleanly without dropping today's result.
  if (list.length === 0 && saved.day === day && saved.answers.length >= QUESTIONS) {
    const score = total(saved.answers);
    return [{ day, number: 1, answers: saved.answers, questions: [], score, rank: rankFor(score).name }];
  }
  return list.slice(0, DAILY_LIMIT);
}

/** Highest score ever saved (across all days and games today). */
export function highestScore(day: number): number {
  const saved = read();
  const todayBest = Math.max(0, ...todayGames(day).map((g) => g.score));
  return Math.max(saved.bestScore ?? 0, todayBest);
}

/** Questions seen previously so subsequent games avoid repeats. */
export function seenQuestions(): string[] {
  return read().seen ?? [];
}

export const isFinished = (day: number) => savedAnswers(day).length >= QUESTIONS || todayGames(day).length > 0;
export const gamesLeftToday = (day: number) => Math.max(0, DAILY_LIMIT - todayGames(day).length);

/** Days in a row, up to today or yesterday. */
export function streak(day: number): number {
  const saved = read();
  return saved.finished !== null && saved.finished >= day - 1 ? saved.streak : 0;
}

/** Saves Game 1's in-progress answers (and records completion if all 10 are answered). */
export function saveAnswers(day: number, answers: Answer[], questions?: Question[]): void {
  const before = read();
  const done = answers.length >= QUESTIONS && before.finished !== day;
  const score = total(answers);
  const existing = (before.games ?? []).filter((g) => g.day === day);
  const games = [...(before.games ?? [])];
  let seen = before.seen ?? [];
  if (answers.length >= QUESTIONS && existing.length === 0) {
    const qTexts = questions ? questions.map((q) => q.text) : [];
    games.push({ day, number: 1, answers: answers.slice(0, QUESTIONS), questions: qTexts, score, rank: rankFor(score).name });
    seen = [...new Set([...seen, ...qTexts])].slice(-250);
  }
  write({
    day,
    answers: answers.slice(0, QUESTIONS),
    streak: done ? (before.finished === day - 1 ? before.streak + 1 : 1) : before.streak,
    finished: done ? day : before.finished,
    games,
    bestScore: Math.max(before.bestScore ?? 0, answers.length >= QUESTIONS ? score : 0),
    seen,
  });
}

/** Records a completed extra daily game (Game 2 or Game 3, capped at DAILY_LIMIT). */
export function saveDailyGame(day: number, answers: Answer[], questions: Question[]): CompletedGame | null {
  const before = read();
  const existingToday = (before.games ?? []).filter((g) => g.day === day);
  // Ensure legacy Game 1 counts against the 3-game cap.
  const baseCount = existingToday.length === 0 && before.day === day && before.answers.length >= QUESTIONS ? 1 : existingToday.length;
  if (baseCount >= DAILY_LIMIT) return null;
  const nextNumber = baseCount + 1;
  const score = total(answers);
  const qTexts = questions.map((q) => q.text);
  const game: CompletedGame = {
    day,
    number: nextNumber,
    answers: answers.slice(0, QUESTIONS),
    questions: qTexts,
    score,
    rank: rankFor(score).name,
  };
  const games = [...(before.games ?? [])];
  if (existingToday.length === 0 && before.day === day && before.answers.length >= QUESTIONS) {
    const g1Score = total(before.answers);
    games.push({ day, number: 1, answers: before.answers, questions: [], score: g1Score, rank: rankFor(g1Score).name });
  }
  games.push(game);
  const seen = [...new Set([...(before.seen ?? []), ...qTexts])].slice(-250);
  const recordGame1 = nextNumber === 1;
  const done = recordGame1 && answers.length >= QUESTIONS && before.finished !== day;
  write({
    ...before,
    ...(recordGame1
      ? {
          day,
          answers: answers.slice(0, QUESTIONS),
          streak: done ? (before.finished === day - 1 ? before.streak + 1 : 1) : before.streak,
          finished: done ? day : before.finished,
        }
      : {}),
    games,
    bestScore: Math.max(before.bestScore ?? 0, score),
    seen,
  });
  return game;
}

/** Without storage, every reload would ask for the whole game again. */
export function canSave(): boolean {
  try {
    window.localStorage.setItem(`${KEY}-test`, "1");
    window.localStorage.removeItem(`${KEY}-test`);
    return true;
  } catch {
    return false;
  }
}
