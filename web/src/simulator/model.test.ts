import { describe, expect, it } from "vitest";
import checks from "./data/checks.json";
import {
  ACCURACY, completionChance, COVERAGE_NAMES, depthRange, drivers, estimatedSeparation, fitSetup, isMan, loadPlays, realThrows, ROUTE_NAMES, SEASONS, similarPlays, zones,
} from "./model";
import { PLAY } from "./testing";
import { COVERAGES, HALF_WIDTH, type Man, type Play, ROUTES, SIDES, type Situation, type ThrowSetup } from "./types";

const PLAYS = (await Promise.all(SEASONS.map(loadPlays))).flat();
const change = (setup: Partial<ThrowSetup>): ThrowSetup => ({ ...PLAY.setup, ...setup });
/** First and ten with the whole field ahead. */
const PLAIN: Situation = { down: 1, toGo: 10, yardsToEndZone: 75, outOfPocket: false, playAction: false };
const chance = (setup: Partial<ThrowSetup>, situation = PLAIN) =>
  completionChance(change({ coverage: "COVER_3", rushers: 4, pressure: false, timeToThrow: 2.6, ...setup }), situation);

describe("the chance", () => {
  it("is the same as in the script that fitted it", () => {
    expect(checks.length).toBeGreaterThanOrEqual(60);
    const covered = new Set(checks.flatMap(({ setup }) => [setup.route, setup.coverage, setup.side]));
    expect([...ROUTES, ...COVERAGES, ...SIDES].filter((one) => !covered.has(one))).toEqual([]);
    for (const { setup, situation, chance: known } of checks) {
      expect(completionChance(setup as ThrowSetup, situation), JSON.stringify(setup)).toBeCloseTo(known, 5);
    }
  });

  it("never gets better the farther a route goes past the first few yards", () => {
    for (const route of ROUTES) {
      const [from, to] = depthRange(route);
      let lowest = 1;
      for (let airYards = Math.max(from, 5); airYards <= to; airYards++) {
        const now = chance({ route, airYards });
        expect(now, `${route} at ${airYards}`).toBeLessThan(lowest + 0.02);
        lowest = Math.min(lowest, now);
      }
    }
  });

  it("goes the way it should when one thing changes, wherever the throw goes", () => {
    for (const route of ROUTES) for (const airYards of depthRange(route)) {
      const at = (setup: Partial<ThrowSetup>) => chance({ route, airYards, side: "left", ...setup });
      const name = `${route} at ${airYards}`;
      expect(at({ pressure: true }), name).toBeLessThan(at({}) - 0.02);
      expect(at({ rushers: 6 }), name).toBeLessThan(at({ rushers: 4 }));
      expect(at({ coverage: "COVER_1" }), name).toBeLessThan(at({ coverage: "COVER_2" }) - 0.02);
      expect(at({ side: "middle" }), name).toBeGreaterThan(at({}));
      expect(at({ side: "right" }), name).toBe(at({}));
    }
    // Holding the ball hurts a short throw and gives a deep one time to come open.
    expect(chance({ route: "SCREEN", airYards: -3, timeToThrow: 4 })).toBeLessThan(chance({ route: "SCREEN", airYards: -3, timeToThrow: 1.5 }));
    expect(chance({ route: "GO", airYards: 30, timeToThrow: 3.5 })).toBeGreaterThan(chance({ route: "GO", airYards: 30, timeToThrow: 2 }));
  });

  it("falls at the goal line, and stays the same however deep in the end zone", () => {
    const close = { ...PLAIN, yardsToEndZone: 12 };
    expect(chance({ route: "SLANT", airYards: 12 }, close)).toBeLessThan(chance({ route: "SLANT", airYards: 11 }, close));
    expect(chance({ route: "SLANT", airYards: 15 }, close)).toBe(chance({ route: "SLANT", airYards: 12 }, close));
  });
});

describe("the drivers", () => {
  it("put the biggest first", () => {
    for (const { setup, situation } of PLAYS.slice(0, 200)) {
      const sizes = drivers(setup, situation).map((driver) => Math.abs(driver.points));
      expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
      expect(sizes.every((size) => size < 100)).toBe(true);
    }
  });

  it("point the way the setting pushes", () => {
    const points = (setup: Partial<ThrowSetup>, key: string) => drivers(change({ pressure: false, ...setup }), PLAIN).find((driver) => driver.key === key)!.points;
    expect(points({ route: "GO", airYards: 40 }, "depth")).toBeLessThan(-10);
    expect(points({ route: "SCREEN", airYards: -3 }, "depth")).toBeGreaterThan(3);
    expect(points({ side: "middle" }, "side")).toBeGreaterThan(0);
    expect(points({ side: "left" }, "side")).toBeLessThan(0);
    expect(points({ coverage: "COVER_1" }, "coverage")).toBeLessThan(0);
    expect(points({ coverage: "COVER_3" }, "coverage")).toBeGreaterThan(0);
    expect(points({ pressure: true }, "rush")).toBeLessThan(0);
    expect(points({}, "rush")).toBeGreaterThan(0);
  });
});

function by<T>(all: T[], key: (one: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) groups.set(key(one), [...(groups.get(key(one)) ?? []), one]);
  return groups;
}
const whole = (value: number) => Number.isInteger(value);
function problems(play: Play): string[] {
  const { setup, situation, result, receiver } = play;
  const [passer, target] = [play.attackers[play.passer], play.attackers[play.target]];
  const real = ({ name, pos, number }: Man) => name.length > 3 && /^[A-Z]{1,3}$/.test(pos) && (number === null || (whole(number) && number >= 0 && number < 100));
  const rules: [string, boolean][] = [
    ["id", new RegExp(`^${play.season}_\\d\\d_[A-Z]+_[A-Z]+-\\d+$`).test(play.id)],
    ["teams", play.offense !== play.defense && [play.offense, play.defense].includes(play.home)],
    ["moment", play.week >= 1 && play.week <= 22 && play.quarter >= 1 && play.quarter <= 6 && /^\d\d:\d\d$/.test(play.clock)],
    ["score", play.score.length === 2 && play.score.every(whole)],
    ["formation", ["SHOTGUN", "UNDER CENTER", "PISTOL"].includes(play.formation)],
    ["men", play.attackers.length === 11 && play.defenders.length === 11 && [...play.attackers, ...play.defenders].every(real)],
    ["nobody twice", new Set([...play.attackers, ...play.defenders].map((man) => `${man.name} ${man.number}`)).size === 22],
    ["passer and target", passer?.pos === "QB" && ["WR", "TE", "RB", "FB"].includes(target?.pos ?? "")],
    ["setup", ROUTES.includes(setup.route) && SIDES.includes(setup.side) && COVERAGES.includes(setup.coverage) && typeof setup.pressure === "boolean"],
    ["rushers", whole(setup.rushers) && setup.rushers >= 3 && setup.rushers <= 7],
    ["time", setup.timeToThrow >= 0.7 && setup.timeToThrow <= 8],
    ["situation", situation.down >= 1 && situation.down <= 4 && situation.toGo >= 1 && situation.toGo <= situation.yardsToEndZone && situation.yardsToEndZone < 100],
    ["result", whole(result.yards) && result.yards <= situation.yardsToEndZone && Math.abs(result.swing) <= 100 && !(result.complete && result.intercepted)],
    ["nothing gained if incomplete", result.complete || (result.yards === 0 && !result.touchdown)],
    ["interceptor", result.intercepted ? !!play.defenders[result.interceptor ?? -1] : result.interceptor === null && !result.returned],
    ["touchdown", !result.touchdown || result.yards === situation.yardsToEndZone],
    ["receiver", !receiver || (receiver.separation > 1 && receiver.separation < 7 && receiver.airYards > -8 && receiver.airYards < 30 && receiver.manShare >= 0 && receiver.manShare <= 1)],
  ];
  return rules.filter(([, holds]) => !holds).map(([name]) => `${play.id}: ${name}`);
}

describe("the plays", () => {
  it("fit the contract, each of them", () => expect(PLAYS.flatMap(problems)).toEqual([]));

  it("are about a dozen for each offense and season, and not only successes", () => {
    for (const season of SEASONS) {
      const plays = PLAYS.filter((play) => play.season === season);
      const offenses = by(plays, (play) => play.offense);
      expect(offenses.size).toBe(32);
      for (const [offense, own] of offenses) {
        expect(own.length, offense).toBeGreaterThanOrEqual(10);
        expect(own.filter((play) => !play.result.complete).length, offense).toBeGreaterThanOrEqual(3);
        expect(own.filter((play) => play.result.complete).length, offense).toBeGreaterThanOrEqual(3);
        for (const men of by(own, (play) => play.attackers[play.target]!.name).values()) expect(men.length, offense).toBeLessThanOrEqual(3);
      }
    }
    expect(new Set(PLAYS.map((play) => play.id)).size).toBe(PLAYS.length);
  });

  it("show their true setup when nothing is changed", () => {
    for (const { setup, situation } of PLAYS) expect(fitSetup(setup, situation)).toEqual(setup);
  });

  it("have a name for every route and coverage", () => {
    for (const route of ROUTES) expect(ROUTE_NAMES[route]).toMatch(/^[A-Z][a-z ]+$/);
    for (const coverage of COVERAGES) expect(COVERAGE_NAMES[coverage]).toMatch(isMan(coverage) ? /^Cover \d man$/ : /^Cover \d zone$/);
  });
});

describe("a changed setup", () => {
  it("keeps to the depths of its route and to the field", () => {
    expect(fitSetup(change({ route: "SCREEN", airYards: 33 }), PLAIN).airYards).toBe(depthRange("SCREEN")[1]);
    expect(fitSetup(change({ route: "GO", airYards: -3 }), PLAIN).airYards).toBe(depthRange("GO")[0]);
    expect(fitSetup(change({ route: "GO", airYards: 33 }), { ...PLAIN, yardsToEndZone: 20 }).airYards).toBe(20);
    expect(fitSetup(change({ route: "GO", airYards: 33 }), { ...PLAIN, yardsToEndZone: 2 }).airYards).toBe(2);
  });

  it("gets a map that lies on the field, without gaps or overlaps", () => {
    for (const yardsToEndZone of [1, 8, 20, 43, 90]) for (const route of ROUTES) {
      const map = zones(change({ route }), { ...PLAIN, yardsToEndZone });
      expect(map.length).toBeGreaterThan(0);
      for (const zone of map) {
        expect(zone.fromX).toBeLessThan(zone.toX);
        expect(zone.fromX >= yardsToEndZone || zone.toX <= yardsToEndZone).toBe(true);
        expect(zone.toX).toBeLessThanOrEqual(yardsToEndZone + 10);
        expect(Math.max(-zone.fromY, zone.toY)).toBeLessThanOrEqual(HALF_WIDTH);
        expect(zone.chance).toBeGreaterThan(0);
        expect(zone.chance).toBeLessThan(1);
      }
      const area = map.reduce((sum, zone) => sum + (zone.toX - zone.fromX) * (zone.toY - zone.fromY), 0);
      const [front, back] = [Math.min(...map.map((zone) => zone.fromX)), Math.max(...map.map((zone) => zone.toX))];
      expect(area).toBeCloseTo((back - front) * 2 * HALF_WIDTH);
    }
  });

  it("has the chance of the throw itself on the patch the ball goes to", () => {
    const own = (setup: ThrowSetup, situation: Situation) => {
      const map = zones(setup, situation).filter((_, i) => i % SIDES.length === SIDES.indexOf(setup.side));
      return (map.findLast((zone) => zone.fromX <= setup.airYards) ?? map[0]!).chance;
    };
    for (const { setup, situation, id } of PLAYS) {
      expect(own(setup, situation), id).toBe(completionChance(setup, situation));
      for (const airYards of [-3, 4, 11, 27]) {
        const moved = fitSetup({ ...setup, airYards }, situation);
        expect(own(moved, situation), `${id} at ${airYards}`).toBe(completionChance(moved, situation));
      }
    }
  });

  it("finds real plays like it, and never the play itself", () => {
    for (const play of PLAYS.slice(0, 40)) {
      const same = similarPlays(play, play.setup, PLAYS, 3);
      expect(same).toHaveLength(3);
      expect(same.map((other) => other.id)).not.toContain(play.id);
      expect(same[0]!.setup.route).toBe(play.setup.route);
    }
    const screens = similarPlays(PLAY, change({ route: "SCREEN", airYards: -4 }), PLAYS, 3);
    expect(screens.every((play) => play.setup.route === "SCREEN")).toBe(true);
    expect(similarPlays(PLAY, PLAY.setup, [PLAY], 3)).toEqual([]);
  });

  it("is compared with real throws, if there are enough", () => {
    const short = realThrows(change({ route: "HITCH/CURL", airYards: 3, side: "right", coverage: "COVER_3", pressure: false }), PLAIN)!;
    expect(short.throws).toBeGreaterThan(1000);
    expect(short.completed / short.throws).toBeGreaterThan(0.75);
    expect(short.gain).toBeGreaterThan(3);
    expect(short.gain).toBeLessThan(10);
    for (const airYards of [-5, 0, 5, 10, 15, 20, 30, 60]) for (const side of SIDES) for (const coverage of COVERAGES) for (const pressure of [true, false]) {
      for (const yardsToEndZone of [airYards, 75]) {
        const real = realThrows(change({ airYards, side, coverage, pressure }), { ...PLAIN, yardsToEndZone });
        if (real) expect(real.completed).toBeLessThanOrEqual(real.throws);
      }
    }
  });

  it("compares a throw into the end zone with others into the end zone only", () => {
    const setup = change({ route: "SLANT", airYards: 7, side: "right", coverage: "COVER_1", pressure: false });
    const [field, near] = [PLAIN, { ...PLAIN, yardsToEndZone: 7 }].map((situation) => realThrows(setup, situation)!);
    expect(near!.completed / near!.throws).toBeLessThan(field!.completed / field!.throws - 0.1);
    // A catch there gains what was left, which is less than 10 yards in this band.
    expect(near!.gain).toBeLessThan(10);
  });

  it("is seldom far from what the real throws say", () => {
    // They are alike in depth, side, coverage and pressure, but not in route, so some always are.
    const far = PLAYS.filter(({ setup, situation }) => {
      const real = realThrows(setup, situation);
      return real && Math.abs(real.completed / real.throws - completionChance(setup, situation)) >= 0.15;
    });
    expect(far.length / PLAYS.length).toBeLessThan(0.06);
  });

  it("changes the estimated space the way it should, within what a simulation can show", () => {
    const space = (setup: Partial<ThrowSetup>) => estimatedSeparation(PLAY, change(setup));
    expect(space({ airYards: 5 })).toBeGreaterThan(space({ airYards: 25 }));
    expect(space({ coverage: "COVER_1" })).toBeLessThan(space({ coverage: "COVER_3" }));
    for (const play of [...PLAYS, { ...PLAY, receiver: null }]) for (const airYards of [-8, 3, 50]) {
      const yards = estimatedSeparation(play, { ...play.setup, airYards });
      expect(yards).toBeGreaterThanOrEqual(0.5);
      expect(yards).toBeLessThanOrEqual(5);
    }
  });
});

it("says how well it did on seasons it had not seen", () => {
  expect(ACCURACY.throws).toBeGreaterThan(50_000);
  expect(ACCURACY.widest).toBeLessThan(3);
  expect(ACCURACY.right).toBeGreaterThan(ACCURACY.always + 3);
  for (const season of ACCURACY.seasons) {
    expect(season.logLoss).toBeLessThan(season.nflverse);
    expect(season.nflverse).toBeLessThan(season.plain);
  }
});
