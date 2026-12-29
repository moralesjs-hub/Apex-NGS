import { NICKNAMES } from "./teams";

/* The same words and numbers on every page. Next to these: measures.ts for what each stat means, perspective.ts for how a player compares. */

export function ordinal(n: number): string {
  const tail = n % 100 > 10 && n % 100 < 14 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${n}${tail}`;
}

/** "Bears" for CHI. */
export const nickname = (code: string): string => NICKNAMES[code] ?? code;

/** "13-1", or "8-5-1" with a tie. */
export const recordText = ({ wins, losses, ties }: { wins: number; losses: number; ties: number }) => `${wins}-${losses}${ties ? `-${ties}` : ""}`;

/** "1,734", with a real minus sign below zero. */
export const whole = (value: number) => (Math.round(value) || 0).toLocaleString("en-US").replace("-", "−");

/** "1 touchdown", "16 touchdowns". */
export const count = (value: number, one: string) => `${whole(value)} ${one}${Math.round(value) === 1 ? "" : "s"}`;

/** Points added or taken away per play: "+0.18". A value that rounds to nothing has no sign. */
export function perPlay(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(2)}`;
}

/** 1 is the best. Those that are level share a rank. */
export const rankOf = (value: number, all: number[], lessIsBetter = false) =>
  1 + all.filter((other) => (lessIsBetter ? other < value : other > value)).length;

/** Regular season games per team since 2021. */
export const SEASON_LENGTH = 17;

/** Where a total ends that stands at `total` after `games`, if it goes on like this. An estimate, so the page has to say so. */
export const pace = (total: number, games: number, length = SEASON_LENGTH) => (games > 0 ? Math.round((total / games) * length) : 0);

/** The same as text: "1,700". */
export const onPace = (total: number, games: number, length = SEASON_LENGTH) => whole(pace(total, games, length));
