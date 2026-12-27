import { QUESTIONS, saveAnswers, today } from "./goLong";

/** For tests of the site behind the game. */
export function finishToday() {
  saveAnswers(today(), Array.from({ length: QUESTIONS }, () => ({ name: null, tier: null })));
}
