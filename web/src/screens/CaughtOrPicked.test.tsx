import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Field3DProps } from "../simulator/Field3D";
import { computerSays, ending, LAST, PLAYS, playsOf, readState, save, type Saved, seasonOf, type Side, START, type State, step } from "../simulator/game";
import { harderThan, loadPlays, odds, SEASONS } from "../simulator/model";
import { turned } from "../simulator/testing";
import type { Play } from "../simulator/types";
import { gameText, oddsText, winningText } from "../simulator/words";
import { Simulator } from "./Simulator";

/** What goes wrong in a test, and how its plays differ from the real ones. */
interface Trouble { offline?: boolean; noField?: boolean; brokenField?: boolean; unplayable?: string; change?: (play: Play) => Play }
const { trouble, loads, field } = vi.hoisted(() => ({ trouble: {} as Trouble, loads: [] as number[], /** The field as it was last drawn, and how many there were. */ field: { made: 0 } as { made: number; props: Field3DProps } }));
vi.mock("../simulator/model", async (original) => {
  const real = await original<typeof import("../simulator/model")>();
  return {
    ...real,
    loadPlays: async (season: number) => {
      loads.push(season);
      if (trouble.offline) throw new TypeError("Failed to fetch");
      const plays = await real.loadPlays(season);
      return trouble.change ? plays.map(trouble.change) : plays;
    },
  };
});
vi.mock("../simulator/motion", async (original) => {
  const real = await original<typeof import("../simulator/motion")>();
  return { ...real, simulate: (...given: Parameters<typeof real.simulate>) => { if (given[0].id === trouble.unplayable) throw new RangeError("No such place"); return real.simulate(...given); } };
});
// The real one, which draws nothing here but runs the clock and has the names in it.
vi.mock("../simulator/Field3D", async (original) => {
  const { Field3D } = await original<typeof import("../simulator/Field3D")>();
  const Watched = (props: Field3DProps) => {
    useEffect(() => { field.made++; }, []);
    if (trouble.brokenField) throw new Error("No such thing");
    field.props = props;
    return <Field3D {...props} />;
  };
  return { get Field3D() { if (trouble.noField) throw new TypeError("Failed to fetch"); return Watched; } };
});

const KEY = "apex-ngs.caught-or-picked";
/** Seconds after which a tap counts again. */
const REST = 0.64;
/** What is kept of someone who has just started. */
const NEW: Saved = { next: null, streak: 0, plays: 0, you: 0, computer: 0 };
const keep = (saved: Partial<Saved>) => localStorage.setItem(KEY, JSON.stringify(saved));
/** Where the visitor was before the game. */
const BEFORE = "?play=2025_09_CHI_CIN-5069";
const { setTimeout: later } = globalThis;
let trail: string[];
let still: boolean;
beforeAll(async () => { for (const season of SEASONS) await loadPlays(season); });
beforeEach(() => {
  for (const key of Object.keys(trouble)) delete trouble[key as keyof Trouble];
  field.made = loads.length = 0;
  trail = [];
  still = false;
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: still && query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("scrollTo", vi.fn());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Lets the time run, in small steps, so that the page can answer to each moment as it does in a browser. */
function pass(seconds: number) {
  for (let left = Math.round(seconds * 1000); left > 0; left -= 40) act(() => void vi.advanceTimersByTime(Math.min(40, left)));
}
/** Waits for files. Meanwhile the time of the test stands still. */
async function until<T>(look: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const found = look();
    if (found) return found;
    await act(() => new Promise<void>((done) => void later(done, 4)));
  }
  throw new Error(`This never came: ${look}. There is: ${document.body.textContent}`);
}
function Where() {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => { trail.push(search); }, [search]);
  return <button type="button" onClick={() => navigate(-1)}>Back</button>;
}
const address = () => trail.at(-1);
const question = () => screen.queryByRole("button", { name: /^Picked/ });
const open = (search: string, Page = Simulator) => render(<MemoryRouter initialEntries={[`/simulator${BEFORE}`, `/simulator${search}`]} initialIndex={1}><Page /><Where /></MemoryRouter>);
async function show(search = "?round=1", Page = Simulator) {
  open(search, Page);
  await until(question);
  if (!trouble.noField && !trouble.brokenField && !trouble.unplayable) await until(() => screen.queryByRole("img", { name: /^Simulated play/ }));
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const link = (name: string | RegExp) => screen.getByRole("link", { name });
/** As the Enter key does it. A finger leaves the focus where it is on some phones. */
const press = (thing: HTMLElement) => { thing.focus(); fireEvent.click(thing); };
const say = (side: Side) => press(button(side === "caught" ? /^Caught/ : /^Picked/));
const goOn = () => screen.queryByRole("button", { name: /^(Next play|See your score)$/ });
/** Until the ball is there. */
function land() {
  for (let i = 0; i < 400 && !goOn(); i++) pass(0.04);
  expect(goOn()).toBeTruthy();
}
/** What came down, and how that went, as it is read out. */
const told = () => screen.getByRole("status").textContent;
const dots = () => screen.getByRole("img", { name: / right$/ }).getAttribute("aria-label");
const other = (side: Side): Side => (side === "caught" ? "picked" : "caught");
const playsIn = async (round: number) => { const all = await loadPlays(seasonOf(round)); return playsOf(round).map((id) => all.find((play) => play.id === id)!); };
/** Some plays of a round, right where `right` says so. It is the rest of the round, unless it starts `from` another one. */
async function playOn(round: number, right: readonly boolean[], from = PLAYS - right.length) {
  const plays = (await playsIn(round)).slice(from, from + right.length);
  for (const [i, play] of plays.entries()) {
    say(right[i] ? ending(play) : other(ending(play)));
    land();
    pass(REST);
    press(goOn()!);
    pass(REST);
  }
}
const surname = (name: string) => name.split(" ").slice(1).join(" ").replace(/ (Jr\.|Sr\.|I+|IV|V)$/, "");
const interceptor = (play: Play) => play.defenders[play.result.interceptor!]!.name;
const target = (play: Play) => play.attackers[play.target]!.name;
const passer = (play: Play) => play.attackers[play.passer]!.name;

describe("a round", () => {
  it("goes from the first throw to the score, and on to the next round without a step in the history", async () => {
    const plays = await playsIn(1);
    const right = [true, false, true, true, true];
    await show();
    for (const [i, play] of plays.entries()) {
      const real = ending(play);
      expect(dots()).toBe(`Play ${i + 1} of 5, ${right.slice(0, i).filter(Boolean).length} right`);
      expect(screen.getByText(new RegExp(`^${passer(play)} to ${target(play)}, `))).toBeTruthy();
      expect([/^Caught/, /^Picked/].map((name) => button(name).textContent)).toEqual([`Caught${surname(target(play))} has it`, "Pickedthe defense has it"]);
      expect(told()).toBe("");

      const said = right[i] ? real : other(real);
      say(said);
      land();
      expect(told()).toContain(real === "picked" ? `Picked by ${interceptor(play)}` : `Caught by ${target(play)}, `);
      expect(told()).toMatch(right[i] ? /\. You were right, the computer was (right|wrong)\. You Computer/ : /\. You were wrong, the computer was (right|wrong)\. You Computer/);
      expect(told()).toContain(`${play.season}, ${gameText(play)}. ${winningText(play)}.`);
      const harder = harderThan(play.setup, play.situation);
      expect(told()!.includes(`Harder than ${harder} of 100 catches.`)).toBe(real === "caught" && harder >= 75);
      const { caught, incomplete, picked } = oddsText(odds(play.setup, play.situation));
      expect(told()).toContain(`In real games, throws like this are:${caught} caught${incomplete} incomplete${picked} picked`);
      expect(question()).toBeNull();
      expect(link("Change this play").getAttribute("href")).toBe(`/simulator?play=${play.id}`);
      expect(goOn()!.textContent).toBe(i < 4 ? "Next play" : "See your score");
      pass(REST);
      press(goOn()!);
      pass(REST);
    }
    // One field for all of them.
    expect(field.made).toBe(1);

    expect(screen.getByRole("heading", { name: "4 of 5" })).toBeTruthy();
    // After one round that would be the same again.
    expect(screen.queryByText(/^So far/)).toBeNull();
    expect(dots()).toBe("Finished, 4 right");
    const list = within(screen.getByRole("list")).getAllByRole("link");
    expect(list.map((a) => a.getAttribute("href"))).toEqual(plays.map(({ id }) => `/simulator?play=${id}`));
    for (const [i, play] of plays.entries()) {
      const ended = ending(play) === "picked" ? `Picked by ${surname(interceptor(play))}` : `Caught, ${play.result.yards} yd`;
      expect(list[i]!.textContent).toBe(`${right[i] ? "Right:" : "Wrong:"}${surname(passer(play))} to ${surname(target(play))}${ended}`);
    }
    expect(screen.getByText("The computer goes by the throw and doesn't know how it ended. Half of the passes here are picked, in real games about 1 in 44.")).toBeTruthy();
    // The next one has to open at once.
    expect(loads.at(-1)).toBe(seasonOf(2));

    press(button("Play round 2"));
    await until(question);
    expect([address(), dots()]).toEqual(["?round=2", "Play 1 of 5, 0 right"]);
    expect(trail).toEqual(["?round=1", "?round=2"]);
    press(button("Back"));
    expect(address()).toBe(BEFORE);
  });

  it("is played against the computer", async () => {
    // Made so that it is right about the first three.
    const first = playsOf(1).slice(0, 3);
    trouble.change = (play) => ((computerSays(play) === ending(play)) === first.includes(play.id) ? play : turned(play));
    for (const [right, says] of [
      [[true, true, true, true, false], "You beat the computer, which got 3."],
      [[false, true, false, true, true], "The computer got 3 as well."],
      [[true, false, false, false, true], "The computer got 3."],
    ] as const) {
      localStorage.clear();
      await show();
      const plays = await playsIn(1);
      for (const [i, play] of plays.entries()) {
        const said = right[i] ? ending(play) : other(ending(play));
        say(said);
        land();
        expect(told()).toContain(`You were ${right[i] ? "right" : "wrong"}, the computer was ${i < 3 ? "right" : "wrong"}. You Computer`);
        expect([...document.querySelectorAll(".mark")].map((mark) => mark.classList.contains("lucide-check"))).toEqual([right[i], i < 3]);
        pass(REST);
        press(goOn()!);
        pass(REST);
      }
      expect(screen.getByRole("heading", { name: `${right.filter(Boolean).length} of 5` })).toBeTruthy();
      expect(screen.getByText(says)).toBeTruthy();
      cleanup();
    }
    // The next round counts on.
    await show("?round=2");
    await playOn(2, [true, true, true, true, true]);
    const theirs = (await playsIn(2)).filter((play) => computerSays(play) === ending(play)).length;
    expect(screen.getByText(`So far you got 7 of 10, the computer ${3 + theirs}.`)).toBeTruthy();
    expect(readState().saved).toMatchObject({ plays: 10, you: 7, computer: 3 + theirs });
  });

  it("goes on from the moment of the guess, before the throw or after it", async () => {
    await show();
    const { clock, simulation: { release } } = field.props;
    pass(0.8);
    const { time } = clock;
    expect(time).toBeGreaterThan(0.6);
    say("caught");
    expect([clock.time, clock.playing]).toEqual([time, true]);
    let last = time;
    while (!goOn()) { pass(0.08); expect(clock.time).toBeGreaterThan(last); last = clock.time; }
    expect(clock.time).toBeCloseTo(field.props.simulation.arrival, 0);
    pass(REST);
    press(goOn()!);

    // The next one runs to its throw and waits there.
    expect(clock.time).toBe(0);
    pass(8);
    const next = field.props.simulation;
    expect(next.release).not.toBe(release);
    expect([clock.time, clock.playing]).toEqual([next.release, false]);
    expect(goOn()).toBeNull();
    say("picked");
    expect([clock.time, clock.playing]).toEqual([next.release, true]);
    // The guess that counts is the first one.
    say("caught");
    pass(0.4);
    say("caught");
    land();
    const [, play] = await playsIn(1);
    expect(told()).toContain(ending(play!) === "picked" ? "You were right" : "You were wrong");
  });

  it("shows the throw again when asked to, and still takes the guess", async () => {
    await show();
    pass(8);
    press(button("Play again"));
    pass(0.4);
    expect(field.props.clock.time).toBeLessThan(0.6);
    say("caught");
    expect(field.props.clock.time).toBeGreaterThan(0.2);
    land();
  });
});

describe("a tap too many", () => {
  it("skips nothing: not the answer, not the next question and not the score", async () => {
    await show();
    for (let i = 0; i < PLAYS; i++) {
      say("caught");
      while (!goOn()) pass(0.04);
      // Meant for the button that was here before.
      fireEvent.click(goOn()!);
      fireEvent.click(link("Change this play"));
      expect(dots()).toMatch(new RegExp(`^Play ${i + 1} of 5`));
      expect(address()).toBe("?round=1");
      pass(0.52);
      // Nor on a phone that was busy for so long that it only now gets to a tap of before.
      const now = vi.spyOn(performance, "now").mockReturnValue(1e9);
      fireEvent.click(goOn()!);
      now.mockRestore();
      expect(goOn()).toBeTruthy();
      pass(0.12);
      fireEvent.click(goOn()!);
      if (i === PLAYS - 1) break;
      say("picked");
      say("caught");
      expect(button(/^Picked/).getAttribute("aria-disabled")).toBe("false");
      pass(REST);
    }
    const [again, first] = [button("Play round 2"), within(screen.getByRole("list")).getAllByRole("link")[0]!];
    fireEvent.click(again);
    fireEvent.click(first);
    expect(screen.getByRole("heading", { name: / of 5$/ })).toBeTruthy();
    expect(address()).toBe("?round=1");
    pass(REST);
    fireEvent.click(again);
    await until(question);
    say("picked");
    expect(button(/^Picked/).getAttribute("aria-disabled")).toBe("false");
    pass(REST);
    say("picked");
    expect(button(/^Picked/).getAttribute("aria-disabled")).toBe("true");
  });
});

describe("before the ball lands", () => {
  it.each([1, 2, 3, 4, 5])("nothing in the page of round %i tells how it ends: it would be the same if it ended the other way", async (round) => {
    /** All that is in the page, seen or not, at each moment up to the landing. And after it. */
    const watch = async (change?: (play: Play) => Play) => {
      trouble.change = change;
      // With all that is said about a throw, which newcomers don't get at once.
      keep({ plays: 5 });
      await show(`?round=${round}`);
      const pages: string[] = [];
      const look = () => pages.push(`${trail.join(" ")} ${document.title} ${document.body.innerHTML}`);
      look();
      for (let i = 0; i < 8; i++) { pass(0.6); look(); }
      say("caught");
      while (!goOn()) { look(); pass(0.12); }
      const [play] = await playsIn(round);
      const after = told();
      cleanup();
      trail = [];
      return { pages, after, play: play! };
    };
    const [one, two] = [await watch(), await watch(turned)];
    expect(one.pages[0]).toContain(" other passes ");
    expect(one.after).toContain("You");
    expect(one.after).not.toBe(two.after);
    expect([ending(one.play), ending(two.play)].sort()).toEqual(["caught", "picked"]);
    // More than the question and the start of the flight.
    expect(Math.min(one.pages.length, two.pages.length)).toBeGreaterThan(14);
    for (let i = 0; i < Math.min(one.pages.length, two.pages.length); i++) expect(one.pages[i]).toBe(two.pages[i]);
    // Nobody of the defense. The names of the other two go first, as "Lockett" has a "Locke" in it.
    const rest = one.pages.map((page) => page.replaceAll(surname(passer(one.play)), "").replaceAll(surname(target(one.play)), ""));
    for (const name of one.play.defenders.map((man) => surname(man.name))) expect(rest.some((page) => page.includes(name)), name).toBe(false);
  });

  it("the picture gets no more than the question, and in the flight no lines", async () => {
    await show();
    const [play] = await playsIn(1);
    const seen = () => { const { blind, layers, zones, summary } = field.props; return { blind, ...layers, areas: zones.length, summary }; };
    const { summary } = field.props;
    expect(summary).toMatch(new RegExp(`^Simulated play on a football field\\. ${passer(play!)} throws to ${target(play!)}, .+, (in|on) the (left|middle|right)\\.$`));
    expect(seen()).toEqual({ blind: true, zones: false, paths: true, areas: 0, summary });
    // Not even in what it is given: the play is one without a result, and its simulation ends at the throw.
    expect(field.props.play.result).toMatchObject({ complete: false, intercepted: false, interceptor: null, touchdown: false, yards: 0 });
    const { release, end } = field.props.simulation;
    expect([end, field.props.clock.end]).toEqual([release, release]);
    // The camera only goes up to whoever has the ball once it has come down, see Field3D.test.tsx.
    expect(field.props.close).toBe(true);
    expect(screen.queryByRole("slider")).toBeNull();
    say("picked");
    expect(seen()).toEqual({ blind: true, zones: false, paths: false, areas: 0, summary });
    expect(screen.queryByRole("slider")).toBeNull();
    land();
    expect(seen()).toEqual({ blind: false, zones: false, paths: true, areas: 0, summary });
    expect(screen.getByRole("slider", { name: "Time in the play" })).toBeTruthy();
  });
});

describe("the words about a play", () => {
  /** The first play of round 1 as `more` makes it, up to the answer. */
  async function read(more: { result?: Partial<Play["result"]>; setup?: Partial<Play["setup"]>; situation?: Partial<Play["situation"]> } & Partial<Pick<Play, "quarter" | "clock" | "score" | "week" | "home" | "passing" | "attackers">>) {
    const none = { complete: false, yards: 0, touchdown: false, intercepted: false, interceptor: null, returned: false, before: 50, swing: 4 };
    trouble.change = (play) => ({ ...play, ...more, result: { ...none, ...more.result }, setup: { ...play.setup, side: "left", pressure: false, ...more.setup }, situation: { ...play.situation, ...more.situation } });
    still = true;
    // The second visit, or there would be no record yet.
    keep({ plays: 5 });
    await show();
    const [throwing, moment, record] = [...document.querySelector(".facts > :first-child")!.children].map((line) => line.textContent!);
    say("caught");
    const answer = told()!;
    cleanup();
    return { throwing: throwing!.slice(throwing!.indexOf(", ") + 2), moment, record, answer };
  }

  it("say where it goes and when it was", async () => {
    const deep = await read({ setup: { airYards: 18, pressure: true }, situation: { down: 3, toGo: 8, yardsToEndZone: 60 }, quarter: 1, clock: "13:51", score: [0, 0], result: { complete: true, yards: 24 } });
    expect(deep.throwing).toBe("18 yards downfield, under pressure");
    expect(deep.moment).toBe("3rd and 8, 1st quarter, 13:51 left. Tied 0-0.");
    const home = await read({ setup: { airYards: 7 }, situation: { down: 1, toGo: 5, yardsToEndZone: 5 }, quarter: 5, clock: "02:07", score: [41, 42], result: { complete: true, yards: 5, touchdown: true } });
    expect(home.throwing).toBe("into the end zone");
    expect(home.moment).toMatch(/^1st and goal, overtime, 2:07 left\. \S.* trail 41-42\.$/);
    const short = await read({ setup: { airYards: -1, route: "SCREEN" }, situation: { yardsToEndZone: 40 }, quarter: 4, clock: "00:09", score: [7, 3], result: { complete: true, yards: 1 } });
    expect(short.throwing).toBe("1 yard behind the line");
    expect(short.moment).toMatch(/, 4th quarter, 0:09 left\. \S.* lead 7-3\.$/);
    expect((await read({ setup: { airYards: 0, route: "SWING" }, situation: { yardsToEndZone: 40 }, result: { complete: true, yards: 1 } })).throwing).toBe("at the line");
  });

  it("say how the passer's other throws of the depth went, but not that this one was picked", async () => {
    const passing: Play["passing"] = [[200, 150, 9, 2], [80, 45, 6, 4], [1, 0, 0, 1]];
    const [play] = await playsIn(1);
    const named = (name: string) => play!.attackers.map((man, i) => (i === play!.passer ? { ...man, name } : man));
    const record = async (airYards: number, result: Partial<Play["result"]>, more: Partial<Play> = {}) =>
      (await read({ passing, attackers: named("Drake Maye"), setup: { airYards }, situation: { yardsToEndZone: 70 }, result, ...more })).record?.replace(` in ${play!.season}: `, ": ");
    const [caught, picked] = [{ complete: true, yards: 30 }, { intercepted: true, interceptor: 3 }];
    expect(await record(16, caught)).toBe("Maye's other passes of 10 to 19 yards: 44 of 79 caught, 4 picked.");
    expect(await record(16, picked)).toBe("Maye's other passes of 10 to 19 yards: 45 of 79 caught, 3 picked.");
    expect(await record(-2, caught)).toBe("Maye's other passes under 10 yards: 149 of 199 caught, 2 picked.");
    // No other one.
    expect(await record(20, picked)).toBeUndefined();
    // His season doesn't count the playoffs.
    expect(await record(20, picked, { week: 20 })).toBe("Maye's other passes of 20+ yards: 0 of 1 caught, 1 picked.");
    expect(await record(20, picked, { week: 20, passing: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] })).toBeUndefined();
    expect(await record(16, picked, { attackers: named("Jayden Daniels") })).toMatch(/^Daniels' other passes/);
  });

  it("say which game it was once it is over", async () => {
    const [play] = await playsIn(1);
    const { offense, defense, season } = play!;
    const game = async (week: number, home: string) => /\d{4}, .+?\./.exec((await read({ week, home, result: { complete: true, yards: 9 } })).answer)![0];
    expect(await game(12, defense)).toBe(`${season}, week 12 at ${defense}.`);
    expect(await game(1, offense)).toBe(`${season}, week 1 vs ${defense}.`);
    expect(await game(19, offense)).toBe(`${season}, wild card round vs ${defense}.`);
    expect(await game(21, defense)).toBe(`${season}, conference championship at ${defense}.`);
    expect(await game(22, defense)).toBe(`${season}, Super Bowl vs ${defense}.`);
  });

  it("say how it ended", async () => {
    const caught = async (yards: number, touchdown = false) => (await read({ result: { complete: true, yards, touchdown } })).answer;
    expect(await caught(24, true)).toMatch(/^Caught by \S.*, 24 yards, touchdown\. You/);
    expect(await caught(1)).toMatch(/^Caught by \S.*, 1 yard\. You/);
    expect(await caught(0)).toMatch(/^Caught by \S.*, no gain\. You/);
    expect(await caught(-2)).toMatch(/^Caught by \S.*, lost 2 yards\. You/);
    const [play] = await playsIn(1);
    const taken = async (returned: boolean) => (await read({ result: { intercepted: true, interceptor: 3, returned, swing: -14 } })).answer;
    expect(await taken(false)).toContain(`Picked by ${play!.defenders[3]!.name}. You`);
    expect(await taken(true)).toContain(`Picked by ${play!.defenders[3]!.name} for a touchdown. You`);
    expect(await taken(true)).toContain("chance to win: 50% before, 36% after.");
    expect((await read({ result: { intercepted: true } })).answer).toMatch(/^Picked\. You/);
  });

  it("say so when a catch was harder than most, but not when it wasn't", async () => {
    const all = (await Promise.all(SEASONS.map(loadPlays))).flat();
    for (const [low, high, said] of [[50, 74, null], [75, 90, "Harder than"]] as const) {
      const { setup, situation } = all.find((play) => { const harder = harderThan(play.setup, play.situation); return harder >= low && harder <= high; })!;
      const { answer } = await read({ setup, situation, result: { complete: true, yards: 9 } });
      expect(/Harder than(?= \d+ of 100 catches\.)/.exec(answer)?.[0] ?? null).toBe(said);
      expect((await read({ setup, situation, result: { intercepted: true, interceptor: 3 } })).answer).not.toContain("Harder");
    }
  });
});

describe("the way to the simulator and back", () => {
  it("returns to the same moment of the round", async () => {
    const [play] = await playsIn(1);
    await show();
    say(ending(play!));
    land();
    pass(0.6);
    const before = { page: told(), dots: dots(), time: field.props.clock.time, end: field.props.clock.end };
    press(link("Change this play"));
    expect(address()).toBe(`?play=${play!.id}`);
    // The simulator has a clock of its own.
    await until(() => screen.queryByTestId("chance"));
    pass(3);
    press(button("Back"));
    await until(goOn);
    expect(address()).toBe("?round=1");
    await until(() => screen.queryByRole("img", { name: /^Simulated play/ }));
    expect({ page: told(), dots: dots(), time: field.props.clock.time, end: field.props.clock.end }).toEqual(before);
    // And goes on from there.
    pass(REST);
    press(goOn()!);
    pass(REST);
    await playOn(1, [true, true, true, false]);
    expect(screen.getByRole("heading", { name: "4 of 5" })).toBeTruthy();
  });

  it("returns to the score, whose plays are links too", async () => {
    await show();
    await playOn(1, [true, true, false, true, false]);
    const list = () => within(screen.getByRole("list")).getAllByRole("link");
    press(list()[3]!);
    expect(address()).toBe(`?play=${playsOf(1)[3]}`);
    await until(() => screen.queryByTestId("chance"));
    press(button("Back"));
    await until(() => screen.queryByRole("heading", { name: "3 of 5" }));
    expect(list()).toHaveLength(5);
    // It was counted once.
    expect(readState().saved).toMatchObject({ next: 2, streak: 0, plays: 5, you: 3 });
  });

  it("waits with a ball that is in the air", async () => {
    await show();
    pass(1);
    say("caught");
    pass(0.4);
    const { time } = field.props.clock;
    press(link("Change a play"));
    await until(() => screen.queryByTestId("chance"));
    pass(20);
    press(link("Caught or picked?"));
    await until(() => screen.queryByRole("img", { name: /^Simulated play on a football field\./ }));
    expect([address(), goOn(), field.props.clock.time]).toEqual(["?round=1", null, time]);
    expect(button(/^Caught/).dataset.said).toBe("true");
    land();
    expect(dots()).toMatch(/^Play 1 of 5/);
  });
});

describe("when the field doesn't move the clock", () => {
  /** Guesses, and measures how long the answer takes. */
  function wait() {
    say("caught");
    let seconds = 0;
    while (!goOn() && seconds < 60) { pass(0.04); seconds += 0.04; }
    return seconds;
  }

  it("the answer comes a second late, as when the field is out of sight or the page in the background", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    await show();
    const seconds = wait();
    const { simulation: { arrival }, clock } = field.props;
    expect(seconds).toBeCloseTo(arrival + 1, 1);
    expect(clock.time).toBe(arrival);
    // Again and again.
    pass(REST);
    press(goOn()!);
    pass(REST);
    expect(wait()).toBeLessThan(15);
    expect(dots()).toMatch(/^Play 2 of 5/);
  });

  it("a ball that the visitor stops in the air stays there, until it may go on", async () => {
    await show();
    pass(1);
    say("picked");
    pass(0.2);
    press(button("Pause"));
    const { clock } = field.props;
    const { time } = clock;
    pass(30);
    expect([goOn(), clock.time]).toEqual([null, time]);
    // Also where nothing moves the clock: then a second late, counted from here.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    press(button("Play"));
    const { arrival } = field.props.simulation;
    pass(arrival - time + 0.9);
    expect(goOn()).toBeNull();
    pass(0.2);
    expect(goOn()).toBeTruthy();
    expect(clock.time).toBe(arrival);
  });

  it("the game goes on without a field that can't be drawn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    trouble.brokenField = true;
    await show();
    await until(() => screen.queryByText("This play can't be shown"));
    expect(screen.getByText("You can still guess.")).toBeTruthy();
    expect(wait()).toBeLessThan(15);
    expect(told()).toMatch(/You were (right|wrong), /);
    // It is only this play.
    trouble.brokenField = false;
    pass(REST);
    press(goOn()!);
    expect(await until(() => screen.queryByRole("img", { name: /^Simulated play/ }))).toBeTruthy();
  });

  it("the game goes on without a play that can't be simulated", async () => {
    trouble.unplayable = playsOf(1)[0];
    await show();
    expect(screen.getByText("This play can't be shown")).toBeTruthy();
    say("caught");
    // There is nothing to wait for.
    expect(told()).toMatch(/You were (right|wrong), /);
    pass(REST);
    press(goOn()!);
    expect(await until(() => screen.queryByRole("img", { name: /^Simulated play/ }))).toBeTruthy();
    pass(REST);
    await playOn(1, [true, true, true, true]);
    expect(screen.getByRole("heading", { name: /^[45] of 5$/ })).toBeTruthy();
  });

  it("the game goes on when the 3D library doesn't load", async () => {
    trouble.noField = true;
    vi.resetModules();
    await show("?round=1", (await import("./Simulator")).Simulator);
    await until(() => screen.queryByText("The field didn't load"));
    expect(wait()).toBeLessThan(15);
    expect(told()).toMatch(/You were (right|wrong), /);
    vi.resetModules();
  });
});

describe("what is kept", () => {
  it("is each round as it was left, for another visit", async () => {
    const plays = await playsIn(1);
    const visit = async () => { cleanup(); open("?round=1"); await until(() => question() ?? goOn() ?? screen.queryByRole("heading", { name: / of 5$/ })); };
    await show();
    await playOn(1, [true, false], 0);
    await visit();
    expect(dots()).toBe("Play 3 of 5, 1 right");
    expect(screen.getByText(new RegExp(`^${passer(plays[2]!)} to ${target(plays[2]!)}, `))).toBeTruthy();

    // The ball flies again, but the guess stands.
    say("caught");
    pass(0.4);
    await visit();
    expect(button(/^Caught/).dataset.said).toBe("true");
    say("picked");
    land();
    const answer = told();
    expect(answer).toContain(ending(plays[2]!) === "caught" ? "You were right" : "You were wrong");

    // The same answer, and it counts once.
    const { saved } = readState();
    await visit();
    expect([told(), readState().saved]).toEqual([answer, saved]);
    expect(saved.plays).toBe(3);
    pass(REST);
    press(goOn()!);
    pass(REST);
    await playOn(1, [true, true]);
    const { textContent } = screen.getByRole("heading", { name: / of 5$/ });
    await visit();
    expect(screen.getByRole("heading", { name: / of 5$/ }).textContent).toBe(textContent);
    expect(button("Play round 2")).toBeTruthy();
    expect(readState().saved.plays).toBe(5);
  });

  it("is the next round, the streak and the count, and the first lines are only for the first play", async () => {
    const intro = () => screen.queryByText("Real passes, stopped at the throw. Half were caught, half were picked. Can you beat the computer?");
    const record = () => screen.queryByText(/ other passes /);
    const row = () => screen.queryByText(/ in a row$/)?.textContent;
    await show();
    expect([!!intro(), !!record()]).toEqual([true, false]);
    await playOn(1, [false, true], 0);
    // One is no row.
    expect([!!intro(), !!record(), row()]).toEqual([false, true, undefined]);
    await playOn(1, [true], 2);
    expect(row()).toBe("2 in a row");
    expect(readState().saved).toMatchObject({ next: null, streak: 2, plays: 3, you: 2 });
    cleanup();

    // A visit later.
    open("");
    press(link("Caught or picked?"));
    await until(question);
    expect([address(), dots(), row(), !!intro()]).toEqual(["?round=1", "Play 4 of 5, 2 right", "2 in a row", false]);
    pass(REST);
    await playOn(1, [false, true]);
    expect(readState().saved).toMatchObject({ next: 2, streak: 1, plays: 5, you: 3 });
    cleanup();

    await show("?round=");
    expect([address(), dots(), row()]).toEqual(["?round=2", "Play 1 of 5, 0 right", undefined]);
  });

  it.each(["0", "999", "abc", "-1", "1.5", "01", "1e1", "%20", "3%00"])("opens the next round to play for ?round=%s, which isn't one", async (text) => {
    keep({ next: 7, streak: 3, plays: 30 });
    await show(`?round=${text}`);
    expect(address()).toBe("?round=7");
    expect(screen.getByRole("heading", { name: "Round 7" })).toBeTruthy();
    press(button("Back"));
    expect(address()).toBe(BEFORE);
  });

  it.each([
    ["", NEW],
    ["{", NEW],
    ["null", NEW],
    ["7", NEW],
    ["[4,2]", NEW],
    ['{"next":{"next":2},"streak":"9","plays":[7]}', NEW],
    ['{"next":1000000,"streak":-4,"plays":1e999,"you":3}', NEW],
    ['{"next":3.5,"streak":2.5,"plays":4,"you":4.5,"computer":3}', { ...NEW, plays: 4, computer: 3 }],
    ['{"next":3,"streak":6,"plays":5,"you":7,"computer":9}', { next: 3, streak: 5, plays: 5, you: 5, computer: 5 }],
    ['{"next":"3","streak":1,"plays":1,"you":1,"more":"<b>","rounds":7}', { ...NEW, next: 3, streak: 1, plays: 1, you: 1 }],
  ])("is read with care: %s", async (text, saved) => {
    localStorage.setItem(KEY, text);
    expect(readState()).toEqual({ saved, rounds: {} });
    await show("?round=0");
    expect(address()).toBe(`?round=${saved.next ?? 1}`);
    await playOn(saved.next ?? 1, [true], 0);
    expect(readState().saved).toMatchObject({ ...saved, streak: saved.streak + 1, plays: saved.plays + 1, you: saved.you + 1, computer: expect.any(Number) });
  });

  it("is only a round that there can be", () => {
    const good = {
      1: START, 2: { at: 0, guess: "picked", right: [] }, 3: { at: 0, guess: "caught", right: [true] }, 4: { at: 4, guess: "picked", right: [true, false, true, true, false] },
      5: { at: 5, guess: null, right: [true, false, true, true, false] }, [LAST]: { at: 2, guess: null, right: [false, false] },
    } as State["rounds"];
    save({ saved: NEW, rounds: good });
    expect(readState().rounds).toEqual(good);
    const stored = JSON.parse(localStorage.getItem(KEY)!) as Record<string, unknown>;
    const put = (rounds: unknown, more = {}) => { localStorage.setItem(KEY, JSON.stringify({ ...stored, rounds, ...more })); return readState().rounds; };
    for (const bad of [
      null, 7, "at", [], {}, { at: 0, guess: null }, { at: 1, guess: null, right: [] }, { at: 0, guess: null, right: [true] }, { at: -1, guess: "caught", right: [] }, { at: 5, guess: "caught", right: Array(5).fill(true) },
      { at: 6, guess: null, right: Array(6).fill(true) }, { at: 0, guess: "both", right: [] }, { at: 1, guess: null, right: ["yes"] }, { at: "0", guess: null, right: [] }, { at: 0, guess: null, right: "" }, { at: 2, guess: "caught", right: [] },
    ]) expect(put({ 1: bad, 2: good[2] }), JSON.stringify(bad)).toEqual({ 2: good[2] });
    expect(put({ 0: START, [LAST + 1]: START, __proto__: START, "1.0": START, 6: START })).toEqual({ 6: START });
    // After another deal the numbers stand for other plays.
    expect(put(good, { deal: 1 })).toEqual({});
    expect(put(good, { deal: undefined })).toEqual({});
  });

  it("can be nothing at all", async () => {
    const none = () => { throw new DOMException("Not here", "SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: none, setItem: none, clear() {} });
    await show();
    await playOn(1, [true, true, true, true, true]);
    expect(screen.getByRole("heading", { name: "5 of 5" })).toBeTruthy();
    press(button("Play round 2"));
    await until(question);
    expect(address()).toBe("?round=2");
  });

  it("starts again after the last round, and says so", async () => {
    const over = { at: PLAYS, guess: null, right: [true, true, true, true, true] };
    save({ saved: { ...NEW, next: LAST, plays: 299 }, rounds: Object.fromEntries(Array.from({ length: LAST - 1 }, (_, i) => [i + 1, over])) });
    await show("?round=x");
    expect(address()).toBe(`?round=${LAST}`);
    await playOn(LAST, [true, true, true, true, false]);
    expect(screen.getByText("That was the last round. They start again from 1.")).toBeTruthy();
    expect(readState().saved.next).toBe(1);
    press(button("Play round 1"));
    await until(question);
    expect([address(), dots()]).toEqual(["?round=1", "Play 1 of 5, 0 right"]);
  });

  it("has one row of rounds: a round from a friend doesn't change the next one, but a newcomer goes on from it", () => {
    const finish = (state: State, round: number) => [...Array(PLAYS)].reduce<State>((now) => {
      const landed = step(step(now, { does: "guess", round, side: "caught" }), { does: "land", round, you: true, computer: false });
      return step(landed, { does: "go on", round });
    }, state);
    const saved = { ...NEW, next: 4 };
    const start: State = { saved, rounds: {} };
    expect(finish(start, 20).saved).toEqual({ next: 4, streak: 5, plays: 5, you: 5, computer: 0 });
    expect(finish(start, 4).saved.next).toBe(5);
    expect(finish({ saved: NEW, rounds: {} }, 20).saved.next).toBe(21);
    expect(finish({ saved: NEW, rounds: {} }, LAST).saved.next).toBe(1);
    // Nobody gets the friend's round again when it is the turn of it.
    expect(finish(finish(finish(start, 6), 5), 4).saved.next).toBe(7);
    // Everything only counts once, and in its turn.
    expect(step(start, { does: "land", round: 1, you: true, computer: true })).toBe(start);
    expect(step(start, { does: "go on", round: 1 })).toBe(start);
    const done = finish(start, 4);
    for (const move of [{ does: "guess", side: "caught" }, { does: "land", you: true, computer: true }, { does: "go on" }] as const) expect(step(done, { round: 4, ...move })).toBe(done);
    expect(step(done, { does: "start", round: 4 }).rounds[4]).toEqual(START);
    const half = step(start, { does: "guess", round: 4, side: "caught" });
    expect(step(half, { does: "guess", round: 4, side: "picked" })).toBe(half);
    expect(step(half, { does: "start", round: 4 })).toBe(half);
  });
});

describe("the score to share", () => {
  it("says how well it went but not how the plays ended", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    await show("?round=3");
    await playOn(3, [true, true, false, true, true]);
    expect(told()).toBe("");
    press(button("Copy score to share"));
    await until(() => screen.queryByRole("button", { name: "Copied" }));
    expect(told()).toBe("Copied");
    const theirs = (await playsIn(3)).filter((play) => computerSays(play) === ending(play)).length;
    expect(writeText.mock.calls).toEqual([[`Caught or picked? Round 3\nRight, right, wrong, right, right. 4 of 5, the computer got ${theirs}\n${window.location.origin}/simulator?round=3`]]);
  });

  it("says so when the browser doesn't copy", async () => {
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: undefined } }));
    await show();
    await playOn(1, [true, true, false, true, true]);
    press(button("Copy score to share"));
    expect(await until(() => screen.queryByRole("button", { name: "Your browser blocked copying" }))).toBeTruthy();
  });
});

describe("for everyone", () => {
  it("reads out the answer, and has the focus where it goes on", async () => {
    await show();
    const place = screen.getByRole("status");
    // Nobody is taken away from the top of the page by opening it.
    expect(document.activeElement).toBe(document.body);
    for (let i = 0; i < PLAYS; i++) {
      say("caught");
      land();
      // The same place as before, or it would not be read out.
      expect(screen.getByRole("status")).toBe(place);
      expect(place.textContent).not.toBe("");
      expect(document.activeElement).toBe(goOn());
      pass(REST);
      press(goOn()!);
      if (i < PLAYS - 1) expect(document.activeElement!.textContent).toMatch(/ to .+\. (Tied|.+ lead|.+ trail) \d+-\d+\..+ caught, \d+ picked\.$/);
      pass(REST);
    }
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: / of 5$/ }));
    press(button("Play round 2"));
    await until(question);
    expect(document.activeElement!.textContent).toMatch(/ caught, \d+ picked\.$/);
  });

  it("has the focus at the top after a link to the other part, which goes away with this one", async () => {
    await show();
    const title = () => screen.getByRole("heading", { level: 1 });
    for (const [name, says] of [["Change a play", "Play simulator: Change a play"], ["Caught or picked?", "Play simulator: Caught or picked?"]] as const) {
      press(link(name));
      await until(() => title().textContent === says);
      expect(document.activeElement).toBe(title());
    }
    // Nobody is taken away from where they are.
    press(button("Back"));
    await until(() => screen.queryByRole("link", { name: "Change a play", current: "page" }));
    expect(document.activeElement).toBe(button("Back"));
  });

  it("brings the whole play into view, where a small screen cuts it off", async () => {
    const seen: string[] = [];
    vi.stubGlobal("Element", Element);
    Element.prototype.scrollIntoView = function (this: Element, how) { seen.push(`${this.className} ${JSON.stringify(how)}`); };
    try {
      await show();
      const once = 'ask {"block":"nearest"}';
      expect(seen).toEqual([once]);
      say("caught");
      land();
      expect(seen).toEqual([once, once]);
      pass(REST);
      press(goOn()!);
      expect(seen).toEqual([once, once, once]);
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("goes without motion if asked to: from the throw straight to the answer", async () => {
    still = true;
    await show();
    const { clock, simulation } = field.props;
    expect([clock.time, clock.playing]).toEqual([simulation.release, false]);
    say("picked");
    expect(goOn()).toBeTruthy();
    expect([clock.time, clock.playing]).toEqual([field.props.simulation.arrival, false]);
    pass(REST);
    press(goOn()!);
    expect([clock.time, clock.playing]).toEqual([field.props.simulation.release, false]);
    pass(2);
    expect(clock.playing).toBe(false);
  });

  it("says when the plays don't load, and loads the page again", async () => {
    trouble.offline = true;
    open("?round=5");
    await until(() => screen.queryByText("Round 5 didn't load"));
    expect(question()).toBeNull();
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    press(button("Try again"));
    expect(reload).toHaveBeenCalledOnce();
  });
});
