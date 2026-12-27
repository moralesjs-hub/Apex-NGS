import { NICKNAMES } from "../teams";
import type { Coverage, Odds, Play, Route } from "./types";

/** Whole percents that add up to 100. The chance of a pick is nearly always small, and above a tenth it was tested on too few throws to be exact. */
export function oddsText(odds: Odds): Record<keyof Odds, string> {
  const [caught, picked] = [Math.round(100 * odds.caught), Math.round(100 * odds.picked)];
  return { caught: `${caught}%`, incomplete: `${100 - caught - picked}%`, picked: picked < 1 ? "under 1%" : picked > 10 ? "over 10%" : `${picked}%` };
}

export const count = (value: number, word: string) => `${value} ${word}${value === 1 ? "" : "s"}`;
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const PLAYOFFS: Record<number, string> = { 19: "wild card round", 20: "divisional round", 21: "conference championship", 22: "Super Bowl" };
/** The game a play is from, as the offense would say it: "week 9 at CIN". Nobody is at home in the Super Bowl. */
export const gameText = ({ week, home, offense, defense }: Play) => `${PLAYOFFS[week] ?? `week ${week}`} ${home === offense || week === 22 ? "vs" : "at"} ${defense}`;

/** A catch is called hard from here on: harder than this many of a hundred. */
export const HARD = 75;
const winText = (percent: number) => (percent < 0.5 ? "under 1%" : percent >= 99.5 ? "over 99%" : `${Math.round(percent)}%`);
export const winningText = ({ offense, result: { before, swing } }: Play) => `${NICKNAMES[offense]}' chance to win: ${winText(before)} before, ${winText(before + swing)} after`;

/**
 * One line for each choice, for those who don't know the names. They describe what motion.ts draws. All of them fit on one line of a phone,
 * so that nothing below moves with a pick.
 */

export const ROUTE_HINTS: Record<Route, string> = {
  "SCREEN": "Waits behind the line while others block for him.",
  "SWING": "Curves out to the sideline, behind the line.",
  "QUICK OUT": "Takes a few steps, then cuts to the sideline.",
  "TEXAS/ANGLE": "Starts to the sideline, then cuts back inside.",
  "SHALLOW CROSS/DRAG": "Runs across the field, a few yards past the line.",
  "SLANT": "Takes a few steps, then cuts inside at an angle.",
  "HITCH/CURL": "Runs downfield, then turns back to the passer.",
  "IN/DIG": "Runs downfield, then cuts across the middle.",
  "DEEP OUT": "Runs downfield, then cuts to the sideline.",
  "WHEEL": "Runs to the sideline, then turns downfield along it.",
  "CORNER": "Runs downfield, then angles out to the sideline.",
  "POST": "Runs downfield, then angles in to the goalposts.",
  "GO": "Runs straight downfield at full speed.",
};

/** Left and right are the offense's, as for the side of a throw. */
export const COVERAGE_HINTS: Record<Coverage, string> = {
  COVER_0: "A defender for each receiver, and nobody stays deep.",
  COVER_1: "A defender for each receiver, and one safety stays deep.",
  COVER_2: "Two safeties split the deep field, the others stay short.",
  "2_MAN": "A defender for each receiver, and two safeties stay deep.",
  COVER_3: "Three split the deep field, the others stay short.",
  COVER_4: "Four split the deep field, the others stay short.",
  COVER_6: "One has the deep left half, two others share the right.",
  COVER_9: "One has the deep right half, two others share the left.",
};
