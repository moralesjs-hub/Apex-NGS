import { expect, it } from "vitest";
import { simulate } from "./motion";
import { PLAY } from "./testing";
import { COVERAGES, HALF_WIDTH, ROUTES, SIDES, type Coverage, type Frame, type Play, type Route, type Simulation, type Spot, type ThrowSetup } from "./types";

const STEP = 0.05;
const TARGET = PLAY.target;
const gap = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
const everyone = (frame: Frame) => [...frame.attackers, ...frame.defenders];
const change = (setup: Partial<ThrowSetup>): ThrowSetup => ({ ...PLAY.setup, ...setup });
/** The same men in another situation, with a setup that is then the real one. */
const play = (changes: Partial<Omit<Play, "setup" | "situation" | "result">> & {
  setup?: Partial<ThrowSetup>; situation?: Partial<Play["situation"]>; result?: Partial<Play["result"]>;
}): Play => ({
  ...PLAY, ...changes, setup: change(changes.setup ?? {}), situation: { ...PLAY.situation, ...changes.situation }, result: { ...PLAY.result, ...changes.result },
});

/** About how deep each route is thrown. */
const DEPTH: Record<Route, number> = {
  SCREEN: -4, SWING: -2, "QUICK OUT": 4, "TEXAS/ANGLE": 4, "SHALLOW CROSS/DRAG": 3, SLANT: 6, "HITCH/CURL": 8, "IN/DIG": 13, "DEEP OUT": 15, WHEEL: 18,
  CORNER: 22, POST: 28, GO: 36,
};
/** Found by trying many: these have the others crowd the target, and a man run along the sideline. */
const HARD = ([["GO", "2_MAN", "left", 3, 2, 6.5], ["WHEEL", "2_MAN", "middle", 3, 1, 2.8], ["CORNER", "COVER_4", "left", 4, 3, 4.5]] as const)
  .map(([route, coverage, side, rushers, timeToThrow, separation]) => {
    const setup = change({ route, coverage, airYards: DEPTH[route], side, rushers, timeToThrow });
    return { name: `hard ${route}`, play: PLAY, setup, separation, picture: simulate(PLAY, setup, separation) };
  });
/** Every route against every coverage, with everything else going round. */
const GRID = [...HARD, ...ROUTES.flatMap((route, i) => COVERAGES.map((coverage, j) => {
  const n = i * COVERAGES.length + j;
  const setup = change({
    route, coverage, airYards: DEPTH[route], side: SIDES[(i + j) % 3]!, rushers: 3 + (n % 5), pressure: n % 3 === 0, timeToThrow: 1.4 + (n % 7) * 0.7,
  });
  const separation = [2.8, 1.2, 0.6, 4.5][n % 4]!;
  const from = play({ formation: (["SHOTGUN", "UNDER CENTER", "PISTOL"] as const)[n % 3]!, situation: { outOfPocket: n % 5 === 0, playAction: n % 4 === 1 } });
  return { name: `${route} ${coverage} ${n}`, play: from, setup, separation, picture: simulate(from, setup, separation) };
}))];

/** The moments drawn, and what everybody did since the one before. */
function* frames(picture: Simulation) {
  let before = picture.at(0);
  for (let time = STEP; time <= picture.end + 1e-9; time += STEP) {
    const frame = picture.at(time);
    yield { time, before, frame };
    before = frame;
  }
}

it("has the ball and the target in the right place at the same time", () => {
  for (const { name, setup, picture } of GRID) {
    const { ball, attackers } = picture.at(picture.arrival);
    expect(gap(attackers[TARGET]!, picture.spot), name).toBeLessThan(0.01);
    expect(gap(ball, picture.spot), name).toBeLessThan(0.01);
    expect(picture.spot.x, name).toBeCloseTo(setup.airYards);
    if (setup.side === "middle") expect(Math.abs(picture.spot.y), name).toBeLessThanOrEqual(7);
    else expect(picture.spot.y * (setup.side === "left" ? -1 : 1), name).toBeGreaterThanOrEqual(10);
    expect(picture.release, name).toBeCloseTo(setup.timeToThrow);
    expect(picture.arrival - picture.release, name).toBeGreaterThan(0.34);
  }
});

it("leaves the target exactly the asked separation", () => {
  for (const { name, separation, picture } of GRID) {
    const { attackers, defenders } = picture.at(picture.arrival);
    const gaps = defenders.map((man) => gap(man, attackers[TARGET]!));
    expect(gaps[picture.nearest], name).toBeCloseTo(separation, 2);
    expect(Math.min(...gaps), name).toBe(gaps[picture.nearest]);
  }
});

it("rushes the asked number, and lets them close only with pressure", () => {
  for (const { name, setup, picture } of GRID) {
    expect(new Set(picture.rushing).size, name).toBe(setup.rushers);
    const { attackers, defenders } = picture.at(picture.release);
    const closest = Math.min(...picture.rushing.map((man) => gap(defenders[man]!, attackers[PLAY.passer]!)));
    if (!setup.pressure) expect(closest, name).toBeGreaterThan(2.9);
    else if (setup.timeToThrow > 2) expect(closest, name).toBeLessThan(1.6);
  }
  // The line comes first, and drops when fewer come than there are linemen.
  const rushers = (count: number) => simulate(PLAY, change({ rushers: count }), 2).rushing.map((man) => PLAY.defenders[man]!.pos).sort();
  expect(rushers(3)).toEqual(["DT", "NT", "OLB"]);
  expect(rushers(6)).toEqual(["DT", "ILB", "ILB", "NT", "OLB", "OLB"]);
});

it("moves everybody like a person, inside the field", () => {
  for (const { name, play: { situation }, picture } of GRID) {
    let [fastest, widest, deepest, hardest, spin, thrown] = [0, 0, 0, 0, 0, 0];
    for (const { before, frame } of frames(picture)) {
      const was = everyone(before);
      everyone(frame).forEach((man, i) => {
        fastest = Math.max(fastest, gap(man, was[i]!) / STEP);
        widest = Math.max(widest, Math.abs(man.y));
        deepest = Math.max(deepest, man.x);
        hardest = Math.max(hardest, Math.abs(man.speed - was[i]!.speed) / STEP);
        spin = Math.max(spin, Math.abs(man.heading - was[i]!.heading) / STEP);
      });
      thrown = Math.max(thrown, gap(frame.ball, before.ball) / STEP);
    }
    // Above the limits a man or the ball would have jumped.
    expect(fastest, name).toBeLessThan(10.2);
    expect(hardest, name).toBeLessThan(50);
    expect(spin, name).toBeLessThan(9);
    expect(thrown, name).toBeLessThan(35);
    expect(widest, name).toBeLessThan(HALF_WIDTH);
    expect(deepest, name).toBeLessThan(situation.yardsToEndZone + 10);
  }
});

it("is smooth between the steps it is made of", () => {
  const picture = simulate(PLAY, PLAY.setup, 2.8);
  for (let time = 0; time < picture.end; time += 0.0137) {
    const [now, next] = [picture.at(time), picture.at(time + 1e-4)];
    everyone(now).forEach((man, i) => expect(gap(man, everyone(next)[i]!)).toBeLessThan(0.002));
    expect(gap(now.ball, next.ball)).toBeLessThan(0.004);
  }
});

it("stays inside when there is little field left on either side", () => {
  for (const yardsToEndZone of [2, 6, 99]) for (const coverage of COVERAGES) {
    const from = play({ situation: { yardsToEndZone } });
    const setup = change({ coverage, route: yardsToEndZone > 50 ? "HITCH/CURL" : "CORNER", airYards: Math.min(8, yardsToEndZone + 4), timeToThrow: 3.2, rushers: 4 });
    const picture = simulate(from, setup, 1.5);
    for (const { frame } of frames(picture)) for (const man of everyone(frame)) {
      expect(man.x).toBeLessThan(yardsToEndZone + 10);
      expect(man.x).toBeGreaterThan(yardsToEndZone - 110);
    }
  }
});

it("lines up as the rules and the formation ask", () => {
  for (const { name, play: { formation }, picture } of GRID) {
    const { attackers, defenders } = picture.at(0);
    expect(attackers.filter((man) => man.x > -1.2).length, name).toBe(7);
    expect(attackers[PLAY.passer]!.x, name).toBeCloseTo({ SHOTGUN: -5, PISTOL: -4, "UNDER CENTER": -1.25 }[formation], 1);
    expect(Math.min(...defenders.map((man) => man.x)), name).toBeGreaterThan(0);
    const line = attackers.map((man, i) => ({ y: man.y, pos: PLAY.attackers[i]!.pos })).filter(({ pos }) => pos === "T" || pos === "G").sort((a, b) => a.y - b.y);
    expect([line[0]!.pos, line.at(-1)!.pos], name).toEqual(["T", "T"]);
  }
});

it("shows the coverage: who is deep before the snap, and who is when the ball is thrown", () => {
  const shell: Record<Coverage, [before: number, deep: number]> = {
    COVER_0: [0, 0], COVER_1: [1, 1], COVER_2: [2, 2], "2_MAN": [2, 2], COVER_3: [1, 3], COVER_4: [2, 4], COVER_6: [2, 3], COVER_9: [2, 3],
  };
  for (const coverage of COVERAGES) {
    const picture = simulate(PLAY, change({ coverage, route: "HITCH/CURL", airYards: 6, rushers: 4, pressure: false, timeToThrow: 2.8 }), 2);
    const count = (time: number, yards: number) => picture.at(time).defenders.filter((man) => man.x > yards).length;
    const [before, deep] = shell[coverage];
    expect(count(0, 10), coverage).toBe(before);
    expect(count(picture.release, 12), coverage).toBeGreaterThanOrEqual(deep);
  }
});

it("stops when the ball arrives if the setup was changed", () => {
  for (const { name, picture } of GRID) {
    expect(picture.end - picture.arrival, name).toBeCloseTo(0.4);
    const { ball, attackers } = picture.at(picture.end);
    expect(gap(ball, attackers[TARGET]!), name).toBeLessThan(1.5);
  }
});

it("shows what really happened if it wasn't", () => {
  const ending = (from: Play) => {
    const picture = simulate(from, { ...from.setup }, 2);
    return { picture, ...picture.at(picture.end) };
  };
  const caught = ending(play({ result: { yards: 41 } }));
  expect(caught.attackers[TARGET]!.x).toBeCloseTo(41, 1);
  expect(gap(caught.ball, caught.attackers[TARGET]!)).toBeLessThan(0.6);

  const touchdown = ending(play({ result: { yards: 53, touchdown: true } }));
  expect(touchdown.attackers[TARGET]!.x).toBeGreaterThan(53);
  expect(touchdown.attackers[TARGET]!.x).toBeLessThan(63);

  const dropped = ending(play({ result: { complete: false, yards: 0 } }));
  expect(dropped.ball.height).toBeLessThan(0.3);
  expect(gap(dropped.ball, dropped.picture.spot)).toBeGreaterThan(0.5);

  const stolen = ending(play({ result: { complete: false, yards: 0, intercepted: true } }));
  expect(gap(stolen.ball, stolen.defenders[stolen.picture.nearest]!)).toBeLessThan(0.6);
});

it("is the same every time", () => {
  const [one, two] = [simulate(PLAY, PLAY.setup, 2.8), simulate(PLAY, PLAY.setup, 2.8)];
  expect(one.at(2.345)).toEqual(two.at(2.345));
  // Asking for one moment doesn't change another.
  one.at(5);
  expect(one.at(2.345)).toEqual(two.at(2.345));
});
