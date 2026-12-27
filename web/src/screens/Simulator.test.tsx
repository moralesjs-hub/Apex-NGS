import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCURACY, completionChance, COVERAGE_NAMES, depthRange, estimatedSeparation, loadPlays, realThrows, SEASONS, similarPlays } from "../simulator/model";
import { simulate } from "../simulator/motion";
import { PLAY } from "../simulator/testing";
import { type Coverage, COVERAGES, type Play, ROUTES, spaceText, type ThrowSetup } from "../simulator/types";
import { COVERAGE_HINTS, ROUTE_HINTS } from "../simulator/words";
import { changedSetup, depthsOf, fromParams, opening, resultText, sameMoment, Simulator } from "./Simulator";

/** While `fails`, the plays don't load. While `breaks` names a play, it can't be simulated. */
const trouble = vi.hoisted(() => ({ fails: false, breaks: "" }));
vi.mock("../simulator/model", async (original) => {
  const real = await original<typeof import("../simulator/model")>();
  return { ...real, loadPlays: async (season: number) => { if (trouble.fails) throw new TypeError("Failed to fetch"); return real.loadPlays(season); } };
});
vi.mock("../simulator/motion", async (original) => {
  const real = await original<typeof import("../simulator/motion")>();
  return { ...real, simulate: (...given: Parameters<typeof real.simulate>) => { if (given[0].id === trouble.breaks) throw new RangeError("No such place"); return real.simulate(...given); } };
});

const [NEWEST, BEFORE] = SEASONS as [number, number];
const PLAYS = await loadPlays(NEWEST);
const FIRST = opening(PLAYS)!;

let still: boolean;
let trail: string[];
beforeEach(() => {
  still = true;
  trail = [];
  Object.assign(trouble, { fails: false, breaks: "" });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: still && query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => { trail.push(search); }, [search]);
  return <button type="button" onClick={() => navigate(-1)}>Back</button>;
}
async function show(search = "") {
  render(<MemoryRouter initialEntries={[`/simulator${search}`]}><Simulator /><Where /></MemoryRouter>);
  await screen.findByTestId("chance");
  await screen.findByRole("img");
}
const address = () => trail.at(-1);
const back = () => userEvent.click(screen.getByRole("button", { name: "Back" }));
const select = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name });
const slider = (name: string) => screen.getByRole<HTMLInputElement>("slider", { name });
const pressed = (group: string) => within(screen.getByRole("group", { name: group })).getAllByRole("button").find((b) => b.getAttribute("aria-pressed") === "true")?.textContent;
const pick = (group: string, name: string) => userEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));
const percent = (play: Play, setup: ThrowSetup = play.setup) => Math.round(completionChance(setup, play.situation) * 100);
const chance = () => screen.getByTestId("chance").textContent;
/** The figure, and that of the real play. */
function expected(play: Play, changes: Partial<ThrowSetup>): string {
  const [now, real] = [percent(play, { ...play.setup, ...changes }), percent(play)];
  return `${now}% ${now === real ? "Same as the real play" : `The real play: ${real}%`}`;
}
/** Stands in for the browser's, which jsdom can't reload. */
function watchReload() {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  return reload;
}

describe("picking a play", () => {
  it("opens on a deep completion of the newest season and leaves the address alone", async () => {
    await show();
    expect(FIRST.result.complete && FIRST.setup.airYards >= 20).toBe(true);
    expect([select("Season").value, select("Team").value, select("Play").value]).toEqual([String(NEWEST), FIRST.offense, FIRST.id]);
    expect(chance()).toBe(`${percent(FIRST)}% `);
    expect(screen.getByText(`What really happened: ${resultText(FIRST)}.`)).toBeTruthy();
    expect(screen.getByText(/^Pick a real pass, then change .*Who played, the call and the result are real\. Where everyone lines up and runs is simulated\.$/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    expect(address()).toBe("");
  });

  it("offers a team's plays by name, and every pick is a step to go back from", async () => {
    await show();
    const names = within(select("Play")).getAllByRole("option").map((o) => o.textContent);
    expect(names).toHaveLength(PLAYS.filter((p) => p.offense === FIRST.offense).length);
    for (const name of names) expect(name).toMatch(/^\S.* to \S.*, (\d+ yd )?[a-z ]+, .+ (vs|at) [A-Z]{2,3}, (touchdown|caught|incomplete|intercepted)$/);

    const other = PLAYS.find((p) => p.offense === FIRST.offense && p !== FIRST)!;
    await userEvent.selectOptions(select("Play"), other.id);
    await waitFor(() => expect(address()).toBe(`?play=${other.id}`));
    expect(chance()).toBe(`${percent(other)}% `);

    await userEvent.selectOptions(select("Team"), "DET");
    const detroit = opening(PLAYS, "DET")!;
    await waitFor(() => expect(select("Play").value).toBe(detroit.id));
    expect(detroit.offense).toBe("DET");

    // Another season is another download. The team stays.
    await userEvent.selectOptions(select("Season"), String(BEFORE));
    const older = opening(await loadPlays(BEFORE), "DET")!;
    await waitFor(() => expect(address()).toBe(`?play=${older.id}`));
    expect([select("Season").value, select("Team").value, select("Play").value]).toEqual([String(BEFORE), "DET", older.id]);

    for (const id of [detroit.id, other.id, FIRST.id]) {
      await back();
      await waitFor(() => expect(select("Play").value).toBe(id));
    }
    expect(address()).toBe("");
  });

  it("surprises with another play", async () => {
    await show(`?play=${FIRST.id}&side=left`);
    await userEvent.click(screen.getByRole("button", { name: "Surprise me" }));
    await waitFor(() => expect(address()).toMatch(/^\?play=[^&]+$/));
    expect(address()).not.toBe(`?play=${FIRST.id}`);
  });

  it("opens a similar play from below, without what was changed here", async () => {
    await show(`?play=${FIRST.id}&time=4.5`);
    const similar = similarPlays(FIRST, { ...FIRST.setup, timeToThrow: 4.5 }, PLAYS, 3);
    const buttons = within(screen.getByRole("region", { name: "Similar real plays" })).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.lastElementChild!.textContent!.toLowerCase())).toEqual(similar.map((p) => resultText(p).toLowerCase()));
    await userEvent.click(buttons[0]!);
    await waitFor(() => expect(address()).toBe(`?play=${similar[0]!.id}`));
    expect(chance()).toBe(`${percent(similar[0]!)}% `);
    // Whoever can't see the page scroll up is taken along.
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/, simulated$/);
    await back();
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&time=4.5`));
    expect(slider("Time to throw").value).toBe("4.5");
  });

  it("says when the plays don't load, and loads the page again", async () => {
    trouble.fails = true;
    const reload = watchReload();
    render(<MemoryRouter><Simulator /></MemoryRouter>);
    expect(await screen.findByText(`The ${NEWEST} plays didn't load`)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledOnce();
    cleanup();

    // The season on screen stays usable when another one fails.
    trouble.fails = false;
    await show();
    trouble.fails = true;
    await userEvent.selectOptions(select("Season"), String(BEFORE));
    expect(await screen.findByText(`The ${BEFORE} plays didn't load`)).toBeTruthy();
    trouble.fails = false;
    await userEvent.selectOptions(select("Season"), String(NEWEST));
    await waitFor(() => expect(select("Play").value).toBe(opening(PLAYS, FIRST.offense)!.id));
    expect(chance()).toBe(`${percent(FIRST)}% `);
  });

  it("keeps the page when a play can't be shown, and goes on with another one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = watchReload();
    trouble.breaks = FIRST.id;
    render(<MemoryRouter><Simulator /><Where /></MemoryRouter>);
    expect(await screen.findByText("This play can't be shown")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledOnce();

    const other = PLAYS.find((p) => p.offense === FIRST.offense && p !== FIRST)!;
    await userEvent.selectOptions(select("Play"), other.id);
    await waitFor(() => expect(chance()).toBe(`${percent(other)}% `));
    await back();
    expect(await screen.findByText("This play can't be shown")).toBeTruthy();
    vi.restoreAllMocks();
  });
});

describe("changing the play", () => {
  const coverage: Coverage = FIRST.setup.coverage === "COVER_0" ? "COVER_3" : "COVER_0";

  it("moves the chance at once and the address a moment later, until it is reset", async () => {
    await show(`?play=${FIRST.id}`);
    await userEvent.selectOptions(select("Coverage"), coverage);
    expect(chance()).toBe(expected(FIRST, { coverage }));
    expect(screen.getByText(`was ${COVERAGE_NAMES[FIRST.setup.coverage]}`)).toBeTruthy();
    expect(screen.getByText("Nobody can know how the changed play would have ended.").hasAttribute("data-hidden")).toBe(false);
    expect(address()).toBe(`?play=${FIRST.id}`);
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&cover=${coverage.toLowerCase().replace("_", "-")}`));

    const rushers = FIRST.setup.rushers === 7 ? 3 : 7;
    await pick("Pass rushers", String(rushers));
    await userEvent.click(screen.getByRole("switch", { name: "Passer under pressure" }));
    expect(chance()).toBe(expected(FIRST, { coverage, rushers, pressure: !FIRST.setup.pressure }));
    await waitFor(() => expect(address()).toContain(`&rush=${rushers}&pressure=${FIRST.setup.pressure ? "no" : "yes"}`));

    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(chance()).toBe(`${percent(FIRST)}% `);
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Change the play" }));
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}`));
    expect(screen.queryByText(/^was /)).toBeNull();
  });

  it("names the play in the address when the page opened without one", async () => {
    await show();
    const side = FIRST.setup.side === "left" ? "right" : "left";
    await pick("Side", side === "left" ? "Left" : "Right");
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&side=${side}`));
    // The other way round is the real play again.
    await pick("Side", FIRST.setup.side.replace(/^./, (letter) => letter.toUpperCase()));
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}`));
    expect(chance()).toBe(`${percent(FIRST)}% `);
  });

  it("follows every step of a slider, but only writes where it stops", async () => {
    await show(`?play=${FIRST.id}`);
    const [low, high] = depthsOf(FIRST, FIRST.setup.route);
    const depth = slider("Throw depth");
    expect([depth.min, depth.max]).toEqual([String(low), String(high)]);
    const steps = trail.length;
    const seen = new Set<string | null>();
    for (let yards = high; yards >= low; yards--) {
      fireEvent.change(depth, { target: { value: String(yards) } });
      seen.add(chance());
    }
    expect(chance()).toBe(expected(FIRST, { airYards: low }));
    expect(seen.size).toBeGreaterThan(10);
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&depth=${low}`));
    expect(trail.length - steps).toBe(1);
  });

  it("keeps the depth within what the route is thrown at, and finds it again", async () => {
    await show(`?play=${FIRST.id}`);
    await userEvent.selectOptions(select("Route"), "SCREEN");
    expect(slider("Throw depth").value).toBe(String(depthRange("SCREEN")[1]));
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&route=screen`));
    await userEvent.selectOptions(select("Route"), FIRST.setup.route);
    expect(slider("Throw depth").value).toBe(String(FIRST.setup.airYards));
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("says what a route and a coverage are, and what throws like this one came to", async () => {
    await show(`?play=${FIRST.id}`);
    for (const [name, all, hints] of [["Route", ROUTES, ROUTE_HINTS], ["Coverage", COVERAGES, COVERAGE_HINTS]] as const) {
      for (const value of all) {
        fireEvent.change(select(name), { target: { value } });
        const hint = screen.getByText((hints as Record<string, string>)[value]!);
        expect(select(name).getAttribute("aria-describedby")!.split(" ")).toContain(hint.id);
      }
    }
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    const { throws, completed, gain } = realThrows(FIRST.setup, FIRST.situation)!;
    expect(screen.getByText(`Real throws like this: ${throws}, ${Math.round((completed / throws) * 100)}% complete, ${Math.round(gain)} yards a catch`)).toBeTruthy();
    expect(screen.getByText(`Estimated separation when the ball arrives: ${spaceText(estimatedSeparation(FIRST, FIRST.setup))}`)).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain(`The nearest defender is ${spaceText(estimatedSeparation(FIRST, FIRST.setup))} away when the ball arrives.`);
  });

  it("goes as far as the real play did when that is out of the usual range", async () => {
    const slow = PLAYS.find((p) => p.setup.timeToThrow > 5)!;
    await show(`?play=${slow.id}`);
    expect(slider("Time to throw").max).toBe(String(slow.setup.timeToThrow));
    expect(slider("Time to throw").value).toBe(String(slow.setup.timeToThrow));
  });

  it("reads the chance out only where it comes to rest", async () => {
    await show(`?play=${FIRST.id}`);
    const said = () => document.querySelector('[role="status"]')!.textContent;
    const real = `${percent(FIRST)}% chance of a completion`;
    expect(said()).toBe(real);
    await userEvent.selectOptions(select("Coverage"), coverage);
    expect(said()).toBe(real);
    await waitFor(() => expect(said()).toBe(`${expected(FIRST, { coverage }).replace("% ", "% chance of a completion. ")}`), { timeout: 2000 });
  });
});

describe("the address", () => {
  it("brings back everything that was changed", async () => {
    await show(`?play=${PLAYS[0]!.id}&route=texas-angle&depth=6&side=middle&cover=2-man&rush=6&pressure=yes&time=3.1`);
    expect([select("Route").value, slider("Throw depth").value, pressed("Side"), select("Coverage").value, pressed("Pass rushers")]).toEqual(["TEXAS/ANGLE", "6", "Middle", "2_MAN", "6"]);
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Passer under pressure" }).checked).toBe(true);
    expect(slider("Time to throw").value).toBe("3.1");
  });

  it("shows another play of the season for one that isn't there, and doesn't mix up their settings", async () => {
    await show(`?play=${BEFORE}_99_NO_WHERE-1&side=left&depth=5`);
    const other = opening(await loadPlays(BEFORE))!;
    expect(screen.getByText("The play in the link isn't here, so this is another one.")).toBeTruthy();
    expect(select("Play").value).toBe(other.id);
    expect(chance()).toBe(`${percent(other)}% `);
    cleanup();
    await show("?play=%3Cscript%3E");
    expect(select("Play").value).toBe(FIRST.id);
  });

  it("ignores what isn't a setting, and pulls numbers into their range", () => {
    const read = (settings: string) => fromParams(`?play=${PLAY.id}&${settings}`, PLAY);
    expect(read("route=hook&depth=deep&side=up&cover=cover-5&rush=9&pressure=1&time=soon")).toEqual({});
    expect(read("depth=1e3&rush=4.4e9&time=NaN&depth=&side=LEFT")).toEqual({});
    expect(read("depth=999&time=99")).toEqual({ airYards: depthsOf(PLAY, PLAY.setup.route)[1] });
    expect(read("depth=-50&time=0")).toEqual({ airYards: depthsOf(PLAY, PLAY.setup.route)[0], timeToThrow: 1.5 });
    expect(read("route=slant&depth=40").airYards).toBe(depthRange("SLANT")[1]);
    // What the play had anyway is no change.
    expect(read("route=corner&depth=33&side=left&cover=cover-4&rush=5&pressure=yes&time=5.6")).toEqual({});
    expect(fromParams("?play=other&side=right", PLAY)).toEqual({});
  });
});

describe("the timeline", () => {
  const time = () => Number(slider("Time in the play").value);
  const mark = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}, `) });
  const at = (name: string) => Number(mark(name).getAttribute("aria-label")!.match(/[\d.]+/)![0]);
  const runs = () => screen.queryByRole("button", { name: "Pause" }) !== null;
  /** The browser draws only when it is told to, and then as if so many seconds had gone by. */
  function holdFrames() {
    let [now, waiting] = [0, [] as FrameRequestCallback[]];
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => waiting.push(draw));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    return (seconds: number) => act(() => {
      for (const until = now + seconds * 1000; now < until;) {
        now += 50;
        const due = waiting;
        waiting = [];
        for (const draw of due) draw(now);
      }
    });
  }

  it("goes to a moment, and stays there when the play changes", async () => {
    await show(`?play=${FIRST.id}`);
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    expect(time()).toBe(0);
    await userEvent.click(mark("Arrives"));
    const real = time();
    expect(real).toBeCloseTo(at("Arrives"), 1);
    expect(slider("Time in the play").getAttribute("aria-valuetext")).toBe(`${real.toFixed(1)} seconds, the ball has arrived`);
    expect(mark("Arrives").hasAttribute("data-before")).toBe(false);

    // Of a changed play nobody knows more, so that is its end. From there and back is the same moment, too.
    for (const value of ["4.4", "4.2"]) {
      fireEvent.change(slider("Time to throw"), { target: { value } });
      await waitFor(() => expect(at("Throw")).toBeCloseTo(Number(value), 1));
      expect(time()).toBeGreaterThan(real);
      expect(time()).toBeCloseTo(at("Arrives"), 1);
      expect(time()).toBeCloseTo(Number(slider("Time in the play").max), 6);
      expect(mark("Arrives").hasAttribute("data-before")).toBe(true);
      expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(time()).toBeCloseTo(real, 1));
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();

    fireEvent.change(slider("Time in the play"), { target: { value: "0.5" } });
    expect(slider("Time in the play").getAttribute("aria-valuetext")).toBe("0.5 seconds, before the throw");
  });

  it("can be stepped back from the end of a play, and on to it again", async () => {
    // What an arrow key does. The browser counts the steps from zero, so the last one ends just before the play does.
    const steps = (count: number) => {
      const { max, step } = slider("Time in the play");
      const each = Number(step);
      fireEvent.change(slider("Time in the play"), { target: { value: String((Math.floor(Number(max) / each) - count) * each) } });
    };
    for (const search of [`?play=${FIRST.id}`, `?play=${FIRST.id}&time=4.4`]) {
      await show(search);
      const end = Number(slider("Time in the play").max);
      steps(0);
      expect(time()).toBe(end);
      expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
      steps(1);
      expect(end - time()).toBeGreaterThan(0.04);
      expect(end - time()).toBeLessThan(0.06);
      expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
      steps(0);
      expect(time()).toBe(end);
      cleanup();
    }
  });

  it("starts by itself and again with a pick, but not once it was stopped", async () => {
    still = false;
    const pass = holdFrames();
    await show(`?play=${FIRST.id}`);
    expect(runs()).toBe(true);
    pass(2);
    expect(time()).toBeGreaterThan(1.5);
    await pick("Side", "Left");
    expect([runs(), time()]).toEqual([true, 0]);
    pass(20);
    expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    fireEvent.change(slider("Throw depth"), { target: { value: String(FIRST.setup.airYards - 3) } });
    expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    await pick("Side", "Right");
    expect([runs(), time()]).toEqual([true, 0]);

    // To compare the moment of the arrival.
    await userEvent.click(mark("Arrives"));
    await userEvent.selectOptions(select("Coverage"), FIRST.setup.coverage === "COVER_0" ? "COVER_3" : "COVER_0");
    expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    expect(time()).toBeCloseTo(at("Arrives"), 1);
    await userEvent.click(screen.getByRole("button", { name: "Play again" }));
    pass(1);
    await pick("Side", "Left");
    expect([runs(), time()]).toEqual([true, 0]);
  });

  it("shows the play from its start to someone who changes it further down", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await show(`?play=${FIRST.id}`);
    await userEvent.click(mark("Throw"));
    await userEvent.click(screen.getByRole("button", { name: "Watch the play" }));
    expect([runs(), Math.floor(time())]).toEqual([true, 0]);
    expect(document.activeElement!.getAttribute("aria-label")).toMatch(/, simulated$/);
    expect(scroll.mock.contexts).toEqual([document.activeElement]);
    act(() => screen.getByRole("button", { name: "Pause" }).click());
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("knows the same moment in another simulation", () => {
    const from = simulate(PLAY, PLAY.setup, 2);
    const setup = { ...PLAY.setup, airYards: 12, timeToThrow: 2 };
    const to = simulate(PLAY, setup, estimatedSeparation(PLAY, setup));
    expect(sameMoment(0, from, to)).toBe(0);
    expect(sameMoment(from.release, from, to)).toBeCloseTo(to.release, 6);
    expect(sameMoment((from.release + from.arrival) / 2, from, to)).toBeCloseTo((to.release + to.arrival) / 2, 6);
    expect(sameMoment(from.arrival, from, to)).toBeCloseTo(to.arrival, 6);
    expect(sameMoment(from.end, from, to)).toBeCloseTo(to.end, 6);
    expect(sameMoment(99, from, to)).toBeCloseTo(to.end, 6);
    // The other way round: a changed play has nothing after the arrival.
    expect(to.end).toBe(to.arrival);
    expect(sameMoment(to.end, to, from)).toBeCloseTo(from.arrival, 6);
    expect(sameMoment(to.end, to, to)).toBe(to.end);
  });
});

it("offers the depths of the route, the real one, and nothing past the goal line", () => {
  const far = { ...PLAY, setup: { ...PLAY.setup, airYards: 49 } };
  expect(depthsOf(far, "CORNER")).toEqual([depthRange("CORNER")[0], 49]);
  // Another coverage alone doesn't move a throw that was longer than usual.
  expect(changedSetup(far, { coverage: "COVER_1" }).airYards).toBe(49);
  expect(changedSetup(far, { route: "SLANT" }).airYards).toBe(depthRange("SLANT")[1]);
  const close = { ...PLAY, setup: { ...PLAY.setup, airYards: 3 }, situation: { ...PLAY.situation, yardsToEndZone: 3 } };
  expect(depthsOf(close, "GO")).toEqual([3, 3]);
  expect(depthsOf(close, "SCREEN")).toEqual(depthRange("SCREEN"));
});

it("says how a play ended", () => {
  const ended = (result: Partial<Play["result"]>) => resultText({ ...PLAY, result: { ...PLAY.result, ...result } });
  const stolen = { complete: false, yards: 0, intercepted: true };
  expect(ended({})).toBe("caught, 33 yards");
  expect(ended({ yards: 88, touchdown: true })).toBe("caught, 88 yards, touchdown");
  expect([ended({ yards: 1 }), ended({ yards: 0 }), ended({ yards: -2 })]).toEqual(["caught, 1 yard", "caught, no gain", "caught, lost 2 yards"]);
  expect([ended({ complete: false, yards: 0 }), ended(stolen)]).toEqual(["incomplete", "intercepted"]);
  expect(ended({ ...stolen, interceptor: 4 })).toBe("intercepted by Jevon Holland");
  expect(ended({ ...stolen, interceptor: 4, returned: true })).toBe("intercepted by Jevon Holland, returned for a touchdown");
});

it("tells the moment and who intercepted the ball, but only what became of the throw in the list", async () => {
  const play = PLAYS.find((p) => p.result.returned)!;
  await show(`?play=${play.id}`);
  const { defenders, offense, defense, score, result } = play;
  expect(screen.getByText(`What really happened: intercepted by ${defenders[result.interceptor!]!.name}, returned for a touchdown.`)).toBeTruthy();
  expect(screen.getByText(new RegExp(`, score ${offense} ${score[0]}, ${defense} ${score[1]}\\.$`))).toBeTruthy();
  expect(select("Play").selectedOptions[0]!.textContent).toMatch(/, intercepted$/);
});

it("explains the test, the limits and where the data is from", async () => {
  await show();
  const text = screen.getByText("How this works").closest("details")!;
  for (const part of [
    ACCURACY.throws.toLocaleString("en-US"), `${ACCURACY.widest} points`, "no proof", "How good the players are is not part of it", "no player tracking data", `The ${NEWEST + 1} season isn't here yet`,
    "the receiver's season average, or the league's", "More rushers barely move the chance", "The percentages on the field", "Real throws like this", "the NFL's Next Gen Stats",
  ]) {
    expect(text.textContent).toContain(part);
  }
  const links = within(text).getAllByRole("link", { hidden: true }).map((a) => a.textContent);
  expect(links).toEqual(["FTN Data via nflverse", "CC BY-SA 4.0", "nflverse play-by-play", "CC BY 4.0"]);
});
