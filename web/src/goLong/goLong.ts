import about from "./data/about.json";

/** One of the day's ten. Players are numbers: their place in the list of players. */
export interface Question {
  text: string;
  /** What the number counts, for one and for any other number. */
  unit: [string, string];
  ngs: boolean;
  since: number;
  last: number;
  /** The best number of everyone who did it or came near, with its season. */
  best: Record<string, [number, number]>;
  /** The right answers, and which throw each is. */
  tiers: Record<string, number>;
}
export type Listed = [name: string, position: string];
export interface Answer { name: string | null; tier: number | null }

/** From the most obvious answers to the most forgotten. */
export const THROWS = [
  { name: "Checkdown", yards: 10, mark: "🟫" },
  { name: "Slant", yards: 30, mark: "🟦" },
  { name: "Seam route", yards: 50, mark: "🟩" },
  { name: "Deep post", yards: 75, mark: "🟨" },
  { name: "Hail Mary", yards: 100, mark: "🏈" },
] as const;
export const QUESTIONS = 10;
export const SECONDS = 30;
export const PERFECT = QUESTIONS * 100;
export const DATA_THROUGH = `Stats through week ${about.week} of ${about.last}.`;

export const yards = (answer: Answer) => (answer.tier === null ? 0 : THROWS[answer.tier]!.yards);
export const total = (answers: Answer[]) => answers.reduce((sum, answer) => sum + yards(answer), 0);
export const marks = (answers: Answer[]) => answers.map((a) => (a.tier === null ? "⬛" : THROWS[a.tier]!.mark)).join("");

const FIRST_DAY = Date.UTC(2026, 11, 26);
const newYork = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** Which game it is. Everyone's day turns at midnight in New York, so friends always have the same ten. */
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

const KEY = "apex-ngs.go-long";
interface Saved { day: number; answers: Answer[]; streak: number; finished: number | null }
const NOTHING: Saved = { day: 0, answers: [], streak: 0, finished: null };

const isAnswer = (a: unknown): a is Answer => {
  const { name, tier } = (a ?? {}) as Partial<Answer>;
  return (name === null || typeof name === "string") && (tier === null || (Number.isInteger(tier) && tier! >= 0 && tier! < THROWS.length));
};
function read(): Saved {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    if (!saved || !Number.isInteger(saved.day) || !Array.isArray(saved.answers) || !saved.answers.every(isAnswer)) return NOTHING;
    return {
      day: saved.day!,
      answers: saved.answers.slice(0, QUESTIONS),
      streak: Number.isInteger(saved.streak) ? saved.streak! : 0,
      finished: Number.isInteger(saved.finished) ? saved.finished! : null,
    };
  } catch {
    return NOTHING;
  }
}

/** The day's answers so far, so closing the page in the middle doesn't start it over. */
export function savedAnswers(day: number): Answer[] {
  const saved = read();
  return saved.day === day ? saved.answers : [];
}
export const isFinished = (day: number) => savedAnswers(day).length >= QUESTIONS;
/** Days in a row, up to today or yesterday. */
export function streak(day: number): number {
  const saved = read();
  return saved.finished !== null && saved.finished >= day - 1 ? saved.streak : 0;
}

export function saveAnswers(day: number, answers: Answer[]): void {
  const before = read();
  const done = answers.length >= QUESTIONS && before.finished !== day;
  const saved: Saved = {
    day, answers,
    streak: done ? (before.finished === day - 1 ? before.streak + 1 : 1) : before.streak,
    finished: done ? day : before.finished,
  };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Storage is full. The game still opens the app, but asks again on the next visit.
  }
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
