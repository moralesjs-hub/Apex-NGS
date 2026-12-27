import { beforeAll, describe, expect, it } from "vitest";
import { ending, LAST, playsOf } from "./game";
import { guessing } from "./guess";
import { estimatedSeparation, loadPlays, SEASONS } from "./model";
import { simulate } from "./motion";
import { turned } from "./testing";
import type { Frame, Play, Spot } from "./types";

/** The first plays of all rounds, with what the game shows of them. */
const some: { play: Play; made: ReturnType<typeof guessing> }[] = [];
beforeAll(async () => {
  const all = (await Promise.all(SEASONS.map(loadPlays))).flat();
  for (let round = 1; round <= LAST; round++) {
    const play = all.find(({ id }) => id === playsOf(round)[0])!;
    some.push({ play, made: guessing(play) });
  }
});

const everyone = ({ attackers, defenders }: Frame) => [...attackers, ...defenders];
const apart = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
const STEP = 1 / 60;

describe("the question", () => {
  it("looks the same however the play ended", () => {
    expect(new Set(some.map(({ play }) => ending(play)))).toEqual(new Set(["caught", "picked"]));
    // Who of the defense stands where may differ, but not where they stand.
    const places = ({ attackers, defenders, ball }: Frame) => JSON.stringify([attackers, defenders.map((man) => JSON.stringify(man)).sort(), ball]);
    for (const { play, made } of some) {
      const other = guessing(turned(play));
      // But for the passer's season, which counts this throw as well. The page leaves it out there, and the field shows nothing of it.
      expect({ ...other.asked, passing: [] }, play.id).toEqual({ ...made.asked, passing: [] });
      expect([other.question.end, other.question.spot], play.id).toEqual([made.question.end, made.question.spot]);
      for (let time = 0; time <= made.question.end; time += 0.25) expect(places(other.question.at(time)), play.id).toBe(places(made.question.at(time)));
    }
  });

  it("stops at the throw, and knows nothing of what came then", () => {
    for (const { play, made: { asked, question } } of some) {
      expect(question.end, play.id).toBe(question.release);
      expect(asked.result, play.id).toEqual({ complete: false, yards: 0, touchdown: false, intercepted: false, interceptor: null, returned: false, before: 0, swing: 0 });
      expect(asked, play.id).toEqual({ ...play, result: asked.result });
    }
  });
});

describe("the answer", () => {
  it("goes on from the question, without a jump at the throw, in the flight or when the ball lands", () => {
    for (const { play, made: { question, answer } } of some) {
      expect(answer.release, play.id).toBe(question.release);
      for (const time of [0, question.end / 2, question.end]) expect(answer.at(time), play.id).toEqual(question.at(time));
      let before = everyone(answer.at(answer.release - 0.1));
      for (let time = answer.release - 0.1 + STEP; time < answer.arrival + 0.2; time += STEP) {
        const now = everyone(answer.at(time));
        // Nobody can run faster than about 11 yards a second.
        for (const [i, man] of now.entries()) expect(apart(man, before[i]!) / STEP, `${play.id} ${time}`).toBeLessThan(11);
        before = now;
      }
    }
  });

  it("is what really happened from the moment the ball lands", () => {
    for (const { play, made: { answer } } of some) {
      const real = simulate(play, play.setup, estimatedSeparation(play, play.setup));
      expect([answer.arrival, answer.end, answer.spot, answer.nearest], play.id).toEqual([real.arrival, real.end, real.spot, real.nearest]);
      for (const time of [real.arrival, (real.arrival + real.end) / 2, real.end]) expect(answer.at(time), play.id).toEqual(real.at(time));
      // The man who has it is at the ball.
      const { attackers, defenders, ball } = answer.at(answer.arrival);
      const man = play.result.interceptor === null ? attackers[play.target]! : defenders[play.result.interceptor]!;
      expect(apart(man, ball), play.id).toBeLessThan(1.5);
    }
  });
});
