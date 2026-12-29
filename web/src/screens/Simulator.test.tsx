import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCURACY, completionChance, COVERAGE_NAMES, coverageHabit, depthRange, drivers, estimatedSeparation, harderThan, loadPlays, odds, passerRecord, realThrows, SEASONS, similarPlays, zones,
} from "../simulator/model";
import type { ModesProps } from "../simulator/Modes";
import { simulate } from "../simulator/motion";
import { PLAY } from "../simulator/testing";
import { type Coverage, COVERAGES, type Layers, type Play, ROUTES, SIDES, spaceText, type ThrowSetup, type Zone } from "../simulator/types";
import { COVERAGE_HINTS, gameText, oddsText, ROUTE_HINTS, winningText } from "../simulator/words";
import { changedSetup, depthsOf, fromParams, opening, percentWithArticle, resultText, sameMoment, Simulator } from "./Simulator";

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
/** What the field was last asked to draw. */
const drawn = vi.hoisted(() => ({}) as { layers: Layers; zones: Zone[] });
vi.mock("../simulator/Field3D", async (original) => {
  const { Field3D } = await original<typeof import("../simulator/Field3D")>();
  return { Field3D: (props: Parameters<typeof Field3D>[0]) => { Object.assign(drawn, props); return <Field3D {...props} />; } };
});
// The game has tests of its own.
vi.mock("./CaughtOrPicked", async () => {
  const { Modes } = await import("../simulator/Modes");
  return { useGame: () => ({ next: 4 }), CaughtOrPicked: ({ modes }: { modes: ModesProps }) => <Modes {...modes}>The game</Modes> };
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
const pick = (group: string, name: string | RegExp) => userEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));
const percent = (play: Play, setup: ThrowSetup = play.setup) => Math.round(completionChance(setup, play.situation) * 100);
const chance = () => screen.getByTestId("chance").textContent;
const asPlayed = (play: Play) => `${percent(play)}% chance of a catch as it was played`;
/** The figure, and that of the real play. */
const expected = (play: Play, changes: Partial<ThrowSetup>) => `${percent(play, { ...play.setup, ...changes })}% chance of a catch was ${percent(play)}%`;
/** What is said about a control, without what is only there to keep its place. */
function describing(control: HTMLElement): string {
  const parts = control.getAttribute("aria-describedby")!.split(" ").flatMap((id) => document.getElementById(id) ?? []);
  return parts.map((part) => { const seen = part.cloneNode(true) as HTMLElement; for (const hidden of seen.querySelectorAll("[hidden]")) hidden.remove(); return seen.textContent!.trim(); }).join(" | ");
}
const NOTES = { real: "Real play, simulated movement", changed: "Changed play, ending unknown" };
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
    expect(chance()).toBe(asPlayed(FIRST));
    expect(screen.getByText(`What really happened: ${resultText(FIRST)}.`)).toBeTruthy();
    // On the field, so that nobody takes the movement for real.
    expect(screen.getByText(NOTES.real)).toBeTruthy();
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
    expect(chance()).toBe(asPlayed(other));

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

  it("counts a run through the teams with the arrow keys as one step", async () => {
    await show();
    let time = 0;
    vi.spyOn(performance, "now").mockImplementation(() => time);
    const shows = (play: Play) => waitFor(() => expect(select("Play").value).toBe(play.id));
    for (const [team, wait] of [["CHI", 5000], ["CIN", 400], ["CLE", 400], ["DET", 1500]] as const) {
      time += wait;
      fireEvent.change(select("Team"), { target: { value: team } });
      await shows(opening(PLAYS, team)!);
    }
    await back();
    await shows(opening(PLAYS, "CLE")!);
    await back();
    await shows(FIRST);
    vi.restoreAllMocks();
  });

  it("names the play on the button that a phone has instead of the lists, and puts them away once one is picked", async () => {
    await show();
    const button = () => within(screen.getByRole("group", { name: "Pick a play" })).getAllByRole("button")[0]!;
    const lists = document.getElementById(button().getAttribute("aria-controls")!)!;
    const isOpen = () => [button().getAttribute("aria-expanded"), lists.hasAttribute("data-open")];
    expect(within(lists).getAllByRole("combobox")).toEqual([select("Season"), select("Team"), select("Play")]);
    // The same as in the list, but for the order.
    const words = (text: string) => text.toLowerCase().split(/, | (?=to )/).sort();
    const says = () => words(`${button().querySelector("span")!.firstChild!.textContent}, ${button().querySelector("small")!.textContent}`);
    expect(says()).toEqual(words(select("Play").selectedOptions[0]!.textContent!));
    expect(isOpen()).toEqual(["false", false]);

    await userEvent.click(button());
    expect(isOpen()).toEqual(["true", true]);
    // The team is only on the way to a play.
    await userEvent.selectOptions(select("Team"), "DET");
    await waitFor(() => expect(select("Play").value).toBe(opening(PLAYS, "DET")!.id));
    expect(isOpen()).toEqual(["true", true]);
    await userEvent.selectOptions(select("Play"), PLAYS.find((p) => p.offense === "DET" && p !== opening(PLAYS, "DET"))!.id);
    expect(isOpen()).toEqual(["false", false]);
    expect(document.activeElement).toBe(button());
    expect(says()).toEqual(words(select("Play").selectedOptions[0]!.textContent!));
  });

  it("surprises with another play", async () => {
    await show(`?play=${FIRST.id}&side=left`);
    await userEvent.click(screen.getByRole("button", { name: "Surprise me" }));
    await waitFor(() => expect(address()).toMatch(/^\?play=[^&]+$/));
    expect(address()).not.toBe(`?play=${FIRST.id}`);
  });

  it("opens a similar play from below, without what was changed here", async () => {
    await show(`?play=${FIRST.id}&depth=40&time=4.5`);
    // Similar to the throw as it was changed.
    const similar = similarPlays(FIRST, { ...FIRST.setup, airYards: 40, timeToThrow: 4.5 }, PLAYS, 3);
    const ends = (plays: Play[]) => plays.map((p) => resultText(p).toLowerCase());
    expect(ends(similar)).not.toEqual(ends(similarPlays(FIRST, FIRST.setup, PLAYS, 3)));
    const buttons = within(screen.getByRole("region", { name: "Similar plays that swung a game" })).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.lastElementChild!.textContent!.toLowerCase())).toEqual(ends(similar));

    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    still = false;
    await userEvent.click(buttons[0]!);
    await waitFor(() => expect(address()).toBe(`?play=${similar[0]!.id}`));
    expect(chance()).toBe(asPlayed(similar[0]!));
    // It runs from its start, in view. Whoever can't see the page scroll up is taken along.
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    const field = screen.getByRole("region", { name: /, simulated$/ });
    expect(document.activeElement).toBe(field);
    expect(scroll).toHaveBeenCalledOnce();
    expect((scroll.mock.contexts[0] as Element).contains(field)).toBe(true);
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");

    await back();
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&depth=40&time=4.5`));
    expect(slider("Time to throw").value).toBe("4.5");
  });

  it("says when the plays don't load, and loads the page again", async () => {
    trouble.fails = true;
    const reload = watchReload();
    render(<MemoryRouter><Simulator /></MemoryRouter>);
    expect(await screen.findByText(`The ${NEWEST} plays didn't load`)).toBeTruthy();
    // Nothing is on its way any more, and another season can be picked.
    expect(screen.queryByText("Loading plays")).toBeNull();
    expect([select("Season").disabled, select("Team").disabled, select("Play").disabled]).toEqual([false, true, true]);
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
    expect(chance()).toBe(asPlayed(FIRST));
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
    await waitFor(() => expect(chance()).toBe(asPlayed(other)));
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
    expect(screen.getByText(NOTES.changed)).toBeTruthy();
    expect(screen.queryByText(NOTES.real)).toBeNull();
    // That of the real play stays what it was.
    expect(screen.getByText(`What really happened: ${resultText(FIRST)}.`)).toBeTruthy();
    expect(address()).toBe(`?play=${FIRST.id}`);
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&cover=${coverage.toLowerCase().replace("_", "-")}`));

    const rushers = FIRST.setup.rushers === 7 ? 3 : 7;
    await pick("Rushers", String(rushers));
    await pick("Pressure", FIRST.setup.pressure ? /^No/ : /^Yes/);
    expect(chance()).toBe(expected(FIRST, { coverage, rushers, pressure: !FIRST.setup.pressure }));
    await waitFor(() => expect(address()).toContain(`&rush=${rushers}&pressure=${FIRST.setup.pressure ? "no" : "yes"}`));

    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(chance()).toBe(asPlayed(FIRST));
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Chance of a catch" }));
    expect(screen.getByText(NOTES.real)).toBeTruthy();
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}`));
    expect(screen.queryByText(/^was /)).toBeNull();
  });

  it("names the play in the address when the page opened without one", async () => {
    await show();
    const side = FIRST.setup.side === "left" ? "right" : "left";
    await pick("Side", new RegExp(`^${side}`, "i"));
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&side=${side}`));
    // The other way round is the real play again.
    await pick("Side", new RegExp(`^${FIRST.setup.side}`, "i"));
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}`));
    expect(chance()).toBe(asPlayed(FIRST));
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

  it("doesn't lose what was changed a moment ago when another play is opened, nor writes it where Back leads", async () => {
    await show(`?play=${FIRST.id}`);
    fireEvent.change(slider("Throw depth"), { target: { value: "30" } });
    const other = PLAYS.find((p) => p.offense === FIRST.offense && p !== FIRST)!;
    fireEvent.change(select("Play"), { target: { value: other.id } });
    await waitFor(() => expect(chance()).toBe(asPlayed(other)));
    fireEvent.click(within(screen.getByRole("group", { name: "Pressure" })).getByRole("button", { name: /\d+%$/ }));
    expect(chance()).toBe(expected(other, { pressure: !other.setup.pressure }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&depth=30`));
    await new Promise((later) => { setTimeout(later, 400); });
    expect(address()).toBe(`?play=${FIRST.id}&depth=30`);
    expect(chance()).toBe(expected(FIRST, { airYards: 30 }));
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

  it("shows how else the throw can end, in parts that make a hundred", async () => {
    await show(`?play=${FIRST.id}`);
    const region = screen.getByRole("region", { name: "Chance of a catch" });
    const parts = () => [within(region).getByText(/ incomplete$/).textContent, within(region).getByText(/ picked$/).textContent];
    const seen = new Set<string>();
    for (const yards of [12, 30]) {
      fireEvent.change(slider("Throw depth"), { target: { value: String(yards) } });
      const { incomplete, picked } = oddsText(odds({ ...FIRST.setup, airYards: yards }, FIRST.situation));
      expect(parts()).toEqual([`${incomplete} incomplete`, `${picked} picked`]);
      expect([chance(), ...parts()].map((text) => Number.parseInt(text!, 10)).reduce((sum, part) => sum + part)).toBe(100);
      seen.add(parts().join());
    }
    expect(seen.size).toBe(2);
  });

  it("says at every other choice what the chance would become, and is right about it", async () => {
    await show(`?play=${FIRST.id}&pressure=yes&depth=30`);
    for (const [name, all] of [["Route", ROUTES], ["Coverage", COVERAGES]] as const) {
      for (const value of all) {
        const option = within(select(name)).getAllByRole<HTMLOptionElement>("option").find((o) => o.value === value)!;
        const says = option.textContent!.match(/, (\d+%)$/)?.[1];
        // The chosen one is what the closed list shows, and its chance is the big number.
        expect(says === undefined).toBe(select(name).value === value);
        fireEvent.change(select(name), { target: { value } });
        if (says) expect(chance()).toMatch(new RegExp(`^${says} `));
        expect(option.textContent).not.toContain("%");
      }
    }
    for (const [name, all] of [["Side", SIDES], ["Pressure", ["no", "yes"]]] as const) {
      const group = within(screen.getByRole("group", { name }));
      for (const value of all) {
        const button = group.getByRole("button", { name: new RegExp(`^${value}`, "i") });
        const says = button.querySelector("small")?.textContent!.trim();
        expect(says === undefined).toBe(button.getAttribute("aria-pressed") === "true");
        fireEvent.click(button);
        if (says) expect(chance()).toMatch(new RegExp(`^${says} `));
        expect(button.textContent).not.toContain("%");
      }
    }
  });

  it("says what a route and a coverage are, and what throws like this one came to", async () => {
    await show(`?play=${FIRST.id}`);
    for (const [name, all, hints] of [["Route", ROUTES, ROUTE_HINTS], ["Coverage", COVERAGES, COVERAGE_HINTS]] as const) {
      for (const value of all) {
        fireEvent.change(select(name), { target: { value } });
        expect(describing(select(name))).toContain((hints as Record<string, string>)[value]!);
      }
    }
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    const cameTo = (setup: ThrowSetup) => {
      const { throws, completed, gain } = realThrows(setup, FIRST.situation)!;
      return `Real throws this deep to this side, on any route: ${throws.toLocaleString("en-US")}, ${Math.round((completed / throws) * 100)}% caught, ${Math.round(gain)} yards a catch.`;
    };
    expect(screen.getByText(cameTo(FIRST.setup))).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain(`The nearest defender is ${spaceText(estimatedSeparation(FIRST, FIRST.setup))} away when the ball arrives.`);
    // Like the throw as it is now.
    await pick("Pressure", FIRST.setup.pressure ? /^No/ : /^Yes/);
    const changed = cameTo({ ...FIRST.setup, pressure: !FIRST.setup.pressure });
    expect(changed).not.toBe(cameTo(FIRST.setup));
    expect(screen.getByText(changed)).toBeTruthy();
  });

  it("tells how the passer did at each depth, and leaves the place of that line where it is", async () => {
    await show(`?play=${FIRST.id}&route=go`);
    const name = FIRST.attackers[FIRST.passer]!.name.split(" ").slice(1).join(" ");
    const lines = () => document.getElementById(slider("Throw depth").getAttribute("aria-describedby")!.split(" ").find((id) => id.endsWith("notes"))!)!.children;
    expect(lines()).toHaveLength(3);
    const seen = new Set<string>();
    for (const yards of [8, 9, 10, 19, 20, 40]) {
      fireEvent.change(slider("Throw depth"), { target: { value: String(yards) } });
      const { depth, throws, caught, touchdowns, picked } = passerRecord(FIRST, yards);
      const text = `${name} in ${FIRST.season}, ${depth}: ${caught} of ${throws}, ${touchdowns} touchdown${touchdowns === 1 ? "" : "s"}, ${picked} picked`;
      expect(describing(slider("Throw depth"))).toContain(text);
      // The other two take up their room, but can't be seen.
      expect([...lines()].map((line) => line.textContent!.trim() === text)).toEqual([...lines()].map((line) => !line.hasAttribute("hidden")));
      seen.add(text);
    }
    expect(seen.size).toBe(3);
    cleanup();

    // Nothing is said about no throws.
    const all = (await Promise.all(SEASONS.map((season) => loadPlays(season)))).flat();
    const play = all.find((p) => p.passing.some(([throws]) => throws === 0))!;
    await show(`?play=${play.id}&route=go`);
    const none = play.passing.findIndex(([throws]) => throws === 0);
    fireEvent.change(slider("Throw depth"), { target: { value: String([9, 15, 25][none]) } });
    expect(lines()).toHaveLength(3);
    expect(lines()[none]!.hasAttribute("hidden")).toBe(false);
    expect(lines()[none]!.textContent).toBe("");
  });

  it("tells how often the defense played a coverage", async () => {
    await show(`?play=${FIRST.id}`);
    const texts = new Set<string>();
    for (const value of COVERAGES) {
      fireEvent.change(select("Coverage"), { target: { value } });
      const { team, league } = coverageHabit(FIRST, value);
      const share = (percent: number) => (percent < 1 ? "under 1%" : `${percent}%`);
      expect(describing(select("Coverage"))).toContain(`${FIRST.defense} played it on ${share(team)} of passes in ${FIRST.season}, the league on ${share(league)}.`);
      texts.add(`${team} ${league}`);
    }
    expect(texts.size).toBeGreaterThan(4);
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
    const real = `${percent(FIRST)}% chance of a catch, as it was played`;
    expect(said()).toBe(real);
    await userEvent.selectOptions(select("Coverage"), coverage);
    expect(said()).toBe(real);
    await waitFor(() => expect(said()).toBe(expected(FIRST, { coverage }).replace(" was", ", was")), { timeout: 2000 });
  });

  it("keeps the lesser settings behind a button on a phone, but not when a link changed one of them", async () => {
    const more = () => screen.getByRole("button", { name: "More settings" });
    const isOpen = () => [more().getAttribute("aria-expanded"), document.getElementById(more().getAttribute("aria-controls")!)!.hasAttribute("data-open")];
    await show(`?play=${FIRST.id}&depth=30`);
    expect(isOpen()).toEqual(["false", false]);
    const behind = within(document.getElementById(more().getAttribute("aria-controls")!)!);
    expect([behind.getByRole("group", { name: "Side" }), behind.getByRole("slider", { name: "Time to throw" }), behind.getByRole("group", { name: "Rushers" })]).toHaveLength(3);
    expect(behind.queryByRole("slider", { name: "Throw depth" })).toBeNull();
    await userEvent.click(more());
    expect(isOpen()).toEqual(["true", true]);
    // What is changed there can be put away again.
    await pick("Rushers", FIRST.setup.rushers === 7 ? "3" : "7");
    await userEvent.click(more());
    expect(isOpen()).toEqual(["false", false]);
    fireEvent.change(slider("Throw depth"), { target: { value: "31" } });
    expect(isOpen()).toEqual(["false", false]);
    for (const link of [`side=${FIRST.setup.side === "left" ? "right" : "left"}`, "time=4.4", `rush=${FIRST.setup.rushers === 7 ? 3 : 7}`]) {
      cleanup();
      await show(`?play=${FIRST.id}&${link}`);
      expect(isOpen()).toEqual(["true", true]);
    }
  });

  it("explains the number when asked, and only then puts the chance of each area on the field", async () => {
    await show(`?play=${FIRST.id}&cover=${coverage.toLowerCase().replace("_", "-")}`);
    const setup = { ...FIRST.setup, coverage };
    const why = screen.getByText(`Why ${percent(FIRST, setup)}%?`).closest("details")!;
    expect(why.open).toBe(false);
    const signed = (points: number) => (points > 0 ? `+${points}` : points < 0 ? `−${-points}` : "0");
    const list = () => within(why).getAllByRole("listitem", { hidden: true }).map((item) => [item.firstElementChild!.textContent, item.lastElementChild!.textContent]);
    expect(list()).toEqual(drivers(setup, FIRST.situation).slice(0, 4).map(({ label, points }) => [label, signed(Math.round(points))]));

    expect(drawn.layers).toEqual({ zones: false, paths: true });
    await userEvent.click(within(why).getByRole("switch", { name: "Show the chance by area on the field", hidden: true }));
    expect(drawn.layers).toEqual({ zones: true, paths: true });
    expect(drawn.zones).toEqual(zones(setup, FIRST.situation));
    await userEvent.click(within(why).getByRole("switch", { name: "Show the chance by area on the field", hidden: true }));
    expect(drawn.layers.zones).toBe(false);
  });
});

describe("the address", () => {
  it("brings back everything that was changed", async () => {
    await show(`?play=${PLAYS[0]!.id}&route=texas-angle&depth=6&side=middle&cover=2-man&rush=6&pressure=yes&time=3.1`);
    expect([select("Route").value, slider("Throw depth").value, pressed("Side"), select("Coverage").value, pressed("Rushers"), pressed("Pressure")]).toEqual(["TEXAS/ANGLE", "6", "Middle", "2_MAN", "6", "Yes"]);
    expect(slider("Time to throw").value).toBe("3.1");
  });

  it("shows another play of the season for one that isn't there, and doesn't mix up their settings", async () => {
    await show(`?play=${BEFORE}_99_NO_WHERE-1&side=left&depth=5`);
    const other = opening(await loadPlays(BEFORE))!;
    expect(screen.getByText("The play in the link isn't here, so this is another one.")).toBeTruthy();
    expect(select("Play").value).toBe(other.id);
    expect(chance()).toBe(asPlayed(other));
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
  const end = () => Number(slider("Time in the play").max);
  const go = (to: number) => fireEvent.change(slider("Time in the play"), { target: { value: String(to) } });
  const moments = (changes: Partial<ThrowSetup> = {}) => { const setup = { ...FIRST.setup, ...changes }; return simulate(FIRST, setup, estimatedSeparation(FIRST, setup)); };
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
    const { arrival } = moments();
    go(arrival);
    const real = time();
    expect(real).toBeCloseTo(arrival, 1);
    expect(slider("Time in the play").getAttribute("aria-valuetext")).toBe(`${real.toFixed(1)} seconds, the ball has arrived`);
    // The real play goes on after the catch.
    expect(end()).toBeCloseTo(moments().end, 6);
    expect(end()).toBeGreaterThan(arrival + 0.5);

    // Of a changed play nobody knows more, so that is its end. From there and back is the same moment, too.
    for (const timeToThrow of [4.4, 4.2]) {
      const other = moments({ timeToThrow });
      fireEvent.change(slider("Time to throw"), { target: { value: String(timeToThrow) } });
      await waitFor(() => expect(end()).toBeCloseTo(other.end, 6));
      expect(other.release).toBeCloseTo(timeToThrow, 1);
      expect(time()).toBeGreaterThan(real);
      expect(time()).toBeCloseTo(other.arrival, 6);
      expect(time()).toBeCloseTo(end(), 6);
      expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(time()).toBeCloseTo(real, 1));
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();

    go(0.5);
    expect(slider("Time in the play").getAttribute("aria-valuetext")).toBe("0.5 seconds, before the throw");
  });

  it("can be stepped back from the end of a play, and on to it again", async () => {
    // What an arrow key does. The browser counts the steps from zero, so the last one ends just before the play does.
    const steps = (count: number) => {
      const { max, step } = slider("Time in the play");
      const each = Number(step);
      go((Math.floor(Number(max) / each) - count) * each);
    };
    for (const search of [`?play=${FIRST.id}`, `?play=${FIRST.id}&time=4.4`]) {
      await show(search);
      steps(0);
      expect(time()).toBe(end());
      expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
      steps(1);
      expect(end() - time()).toBeGreaterThan(0.04);
      expect(end() - time()).toBeLessThan(0.06);
      expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
      steps(0);
      expect(time()).toBe(end());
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
    await pick("Side", /^Left/);
    expect([runs(), time()]).toEqual([true, 0]);
    pass(20);
    expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    fireEvent.change(slider("Throw depth"), { target: { value: String(FIRST.setup.airYards - 3) } });
    expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    await pick("Side", /^Right/);
    expect([runs(), time()]).toEqual([true, 0]);

    // To compare the moment of the arrival.
    go(end());
    await userEvent.selectOptions(select("Coverage"), FIRST.setup.coverage === "COVER_0" ? "COVER_3" : "COVER_0");
    expect(screen.getByRole("button", { name: "Play again" })).toBeTruthy();
    expect(time()).toBeCloseTo(end(), 6);
    await userEvent.click(screen.getByRole("button", { name: "Play again" }));
    pass(1);
    await pick("Side", /^Left/);
    expect([runs(), time()]).toEqual([true, 0]);
    // The button stops it, too.
    pass(1);
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    const there = time();
    await pick("Pressure", FIRST.setup.pressure ? /^No/ : /^Yes/);
    expect(runs()).toBe(false);
    expect(time()).toBeCloseTo(there, 1);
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
  const ended = (result: Partial<Play["result"]>, airYards = PLAY.setup.airYards) => resultText({ ...PLAY, setup: { ...PLAY.setup, airYards }, result: { ...PLAY.result, ...result } });
  const stolen = { complete: false, yards: 0, intercepted: true };
  expect(ended({})).toBe("caught, 33 yards");
  expect(ended({ yards: 88, touchdown: true }, 88)).toBe("caught, 88 yards, touchdown");
  expect(ended({ yards: 88, touchdown: true }, 5)).toBe("caught, 88 yards, 83 after the catch, touchdown");
  expect(ended({ yards: 4 }, -3)).toBe("caught, 4 yards, 7 after the catch");
  // All of them, or pushed back.
  expect([ended({ yards: 4 }, 0), ended({ yards: 4 }, 6)]).toEqual(["caught, 4 yards", "caught, 4 yards"]);
  expect([ended({ yards: 1 }), ended({ yards: 0 }), ended({ yards: -2 })]).toEqual(["caught, 1 yard", "caught, no gain", "caught, lost 2 yards"]);
  expect([ended({ complete: false, yards: 0 }), ended(stolen)]).toEqual(["incomplete", "intercepted"]);
  expect(ended({ ...stolen, interceptor: 4 })).toBe("intercepted by Jevon Holland");
  expect(ended({ ...stolen, interceptor: 4, returned: true })).toBe("intercepted by Jevon Holland, returned for a touchdown");
});

const missedOf = (play: Play) => `The box score leaves out that this pass had ${percentWithArticle(percent(play))} chance of being caught. ${winningText(play)}.`;

it("tells the moment, who intercepted the ball and what it was worth, but only what became of the throw in the list", async () => {
  const play = PLAYS.find((p) => p.result.returned)!;
  await show(`?play=${play.id}`);
  const { defenders, offense, defense, score, result } = play;
  expect(screen.getByText(`What really happened: intercepted by ${defenders[result.interceptor!]!.name}, returned for a touchdown.`)).toBeTruthy();
  expect(screen.getByText(new RegExp(`, score ${offense} ${score[0]}, ${defense} ${score[1]}\\.$`))).toBeTruthy();
  expect(select("Play").selectedOptions[0]!.textContent).toMatch(/, intercepted$/);
  const { picked } = oddsText(odds(play.setup, play.situation));
  expect(screen.getByText(`${picked} of throws like this are picked. ${missedOf(play)}`)).toBeTruthy();
  // As the bar has it.
  expect(screen.getByText(`${picked} picked`)).toBeTruthy();
  expect(screen.getByText(new RegExp(`^${play.season}, ${gameText(play)}\\. `))).toBeTruthy();
});

it("says how hard a catch was, but nothing like it of a ball that fell incomplete", async () => {
  await show(`?play=${FIRST.id}&pressure=yes&depth=30`);
  // Of the real play, whatever was changed.
  const hard = harderThan(FIRST.setup, FIRST.situation);
  expect(hard).toBeGreaterThan(75);
  expect(hard).not.toBe(harderThan({ ...FIRST.setup, airYards: 30, pressure: true }, FIRST.situation));
  expect(screen.getByText(`Harder than ${hard} of 100 catches. ${missedOf(FIRST)}`)).toBeTruthy();
  cleanup();
  const missed = PLAYS.find((p) => !p.result.complete && !p.result.intercepted)!;
  await show(`?play=${missed.id}`);
  expect(screen.getByText("What really happened: incomplete.")).toBeTruthy();
  expect(screen.getByText(missedOf(missed))).toBeTruthy();
  cleanup();
  // An easy one was nothing special.
  const easy = PLAYS.find((p) => p.result.complete && harderThan(p.setup, p.situation) < 75)!;
  await show(`?play=${easy.id}`);
  expect(screen.getByText(missedOf(easy))).toBeTruthy();
});

it("goes to the other part and back without losing anything", async () => {
  await show(`?play=${FIRST.id}&depth=30`);
  await userEvent.click(screen.getByRole("link", { name: "Caught or picked?" }));
  expect(screen.getByText("The game")).toBeTruthy();
  await waitFor(() => expect(address()).toBe("?round=4"));
  expect(screen.queryByTestId("chance")).toBeNull();
  await userEvent.click(screen.getByRole("link", { name: "Change a play" }));
  await waitFor(() => expect(address()).toBe(`?play=${FIRST.id}&depth=30`));
  await waitFor(() => expect(chance()).toBe(expected(FIRST, { airYards: 30 })));
  await back();
  expect(screen.getByText("The game")).toBeTruthy();
});

it("explains the test, the limits and where the data is from", async () => {
  await show();
  const text = screen.getByText("How this works").closest("details")!;
  for (const part of [
    ACCURACY.throws.toLocaleString("en-US"), `caught was never more than ${ACCURACY.widest} points`, "no proof", "How good the players are is not part of either chance", "no player tracking data", `The ${NEWEST + 1} season isn't here yet`,
    "the receiver's season average, or the league's", "More rushers barely move the chance", "Those on the field are the chance of the same throw to that area", "Real throws this deep to this side", "the NFL's Next Gen Stats",
    `picked was never more than ${ACCURACY.picked.widest} points`, `the picked one had the higher chance ${Math.round(100 * ACCURACY.picked.ranked)}% of the time`, "They count the regular season", "That chance is nflverse's estimate",
  ]) {
    expect(text.textContent).toContain(part);
  }
  const links = within(text).getAllByRole("link", { hidden: true }).map((a) => a.textContent);
  expect(links).toEqual(["FTN Data via nflverse", "CC BY-SA 4.0", "nflverse play-by-play", "CC BY 4.0"]);
});
