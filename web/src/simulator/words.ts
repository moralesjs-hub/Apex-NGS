import type { Coverage, Route } from "./types";

/**
 * One line for each choice, for those who don't know the names. They describe what motion.ts draws. All of them take two lines beside each other
 * on a laptop, so that nothing below moves with a pick.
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
  COVER_2: "Two safeties split the deep field, the others guard short areas.",
  "2_MAN": "A defender for each receiver, and two safeties stay deep.",
  COVER_3: "Three split the deep field, the others guard short areas.",
  COVER_4: "Four split the deep field, the others guard short areas.",
  COVER_6: "One safety has the deep left half, two others share the right.",
  COVER_9: "One safety has the deep right half, two others share the left.",
};
