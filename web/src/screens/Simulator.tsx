import { Component, type CSSProperties, type ReactNode, type RefObject, lazy, Suspense, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import { PlayClock, useClockPlaying } from "../simulator/clock";
import {
  ACCURACY, completionChance, COVERAGE_NAMES, depthRange, drivers, estimatedSeparation, fitSetup, loadPlays, realThrows, ROUTE_NAMES, SEASONS, similarPlays, zones,
} from "../simulator/model";
import { simulate } from "../simulator/motion";
import { COVERAGES, type Driver, type Layers, type Play, ROUTES, SIDES, type Simulation, spaceText, type ThrowSetup, type View } from "../simulator/types";
import { COVERAGE_HINTS, ROUTE_HINTS } from "../simulator/words";
import { useAddressNow, useUrlState } from "../state";
import { Message } from "../ui/Message";
import css from "./Simulator.module.css";

/** Asking again for a file that didn't load can get the same answer from the browser's memory, and after an update of the site the file is gone. */
const reload = () => window.location.reload();

/** The 3D library is large, so the chance and the controls don't wait for it. */
const Field3D = lazy(async () => {
  try {
    return { default: (await import("../simulator/Field3D")).Field3D };
  } catch {
    return { default: () => <Message title="The field didn't load" onRetry={reload}>The chance and the controls still work.</Message> };
  }
});

type Changes = Partial<ThrowSetup>;

const RUSHERS = [3, 4, 5, 6, 7];
const VIEWS: View[] = ["broadcast", "sideline", "above"];
const DOWNS = ["", "1st", "2nd", "3rd", "4th"];
const PLAYOFFS: Record<number, string> = { 19: "wild card round", 20: "divisional round", 21: "conference championship", 22: "Super Bowl" };

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const surname = (name: string) => name.slice(name.indexOf(" ") + 1);
const count = (value: number, word: string) => `${value} ${word}${value === 1 ? "" : "s"}`;
const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0");
const stillPreferred = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* What a play is called. */
const between = (play: Play) => `${surname(play.attackers[play.passer]!.name)} to ${surname(play.attackers[play.target]!.name)}`;
const round = ({ week }: Play) => PLAYOFFS[week] ?? `week ${week}`;
const rival = ({ week, home, offense, defense }: Play) => `${home === offense || week === 22 ? "vs" : "at"} ${defense}`;
const routeText = ({ setup: { airYards, route } }: Play) => `${airYards > 0 ? `${airYards} yd ` : ""}${ROUTE_NAMES[route].toLowerCase()}`;
export function resultText({ result, defenders }: Play): string {
  if (result.intercepted) return `intercepted${result.interceptor === null ? "" : ` by ${defenders[result.interceptor]!.name}`}${result.returned ? ", returned for a touchdown" : ""}`;
  if (!result.complete) return "incomplete";
  const gain = result.yards === 0 ? "no gain" : result.yards < 0 ? `lost ${count(-result.yards, "yard")}` : count(result.yards, "yard");
  return `caught, ${gain}${result.touchdown ? ", touchdown" : ""}`;
}
const shortResult = ({ result }: Play) => (result.touchdown ? "touchdown" : result.complete ? "caught" : result.intercepted ? "intercepted" : "incomplete");
function momentText({ quarter, clock, score, offense, defense, situation: { down, toGo, yardsToEndZone } }: Play): string {
  const spot = yardsToEndZone === 50 ? "midfield" : yardsToEndZone > 50 ? `the ${offense} ${100 - yardsToEndZone}` : `the ${defense} ${yardsToEndZone}`;
  const time = `${clock.replace(/^0(?=\d:)/, "")} left in ${quarter > 4 ? "overtime" : `the ${DOWNS[quarter]} quarter`}`;
  return `${DOWNS[down]} and ${toGo >= yardsToEndZone ? "goal" : toGo} at ${spot}, ${time}, score ${offense} ${score[0]}, ${defense} ${score[1]}`;
}
const depthText = (yards: number) => (yards < 0 ? `${-yards} yd behind the line` : yards === 0 ? "at the line" : `${yards} yd`);
/** The data counts a throw into the end zone as one to the goal line, so that depth stands for all of it. */
const inEndZone = (setup: ThrowSetup, play: Play) => setup.airYards >= play.situation.yardsToEndZone;

/** The play to open on: the completed deep throw that did the most for the offense's chance to win. */
export function opening(plays: Play[], team?: string): Play | undefined {
  const own = plays.filter((p) => !team || p.offense === team);
  const caught = own.filter((p) => p.result.complete);
  const deep = caught.filter((p) => p.setup.airYards >= 20);
  const most = (list: Play[], value: (play: Play) => number) => list.reduce<Play | undefined>((best, p) => (!best || value(p) > value(best) ? p : best), undefined);
  return most(deep, (p) => p.result.swing + (p.result.touchdown ? 10 : 0)) ?? most(caught, (p) => p.result.yards) ?? own[0] ?? (team ? opening(plays) : undefined);
}

/** The same moment of a play in another simulation of it: at the throw, halfway through the flight, or when it is over. A changed play is over when the ball arrives. */
export function sameMoment(time: number, from: Simulation, to: Simulation): number {
  const [old, now] = [from, to].map((s) => [0, s.release, s.arrival, s.end]) as [number[], number[]];
  const next = [1, 2].find((i) => time < old[i]!) ?? 3;
  const whole = old[next]! - old[next - 1]!;
  return now[next - 1]! + (whole > 0 ? clamp((time - old[next - 1]!) / whole, 0, 1) : 0) * (now[next]! - now[next - 1]!);
}

/** The depths that can be picked. The real one always can, however rare. */
export function depthsOf(play: Play, route: ThrowSetup["route"]): [number, number] {
  const [from, to] = depthRange(route);
  const fit = (airYards: number) => fitSetup({ ...play.setup, route, airYards }, play.situation).airYards;
  const [low, high] = [fit(from), fit(to)];
  const real = play.setup.airYards;
  return route === play.setup.route ? [Math.min(low, real), Math.max(high, real)] : [low, high];
}
const timesOf = (play: Play): [number, number] => [Math.min(1.5, play.setup.timeToThrow), Math.max(5, play.setup.timeToThrow)];

export function changedSetup(play: Play, changes: Changes): ThrowSetup {
  const setup = { ...play.setup, ...changes };
  return { ...setup, airYards: clamp(setup.airYards, ...depthsOf(play, setup.route)) };
}

/* In the address: "TEXAS/ANGLE" is texas-angle. */
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const KEYS = { route: "route", airYards: "depth", side: "side", coverage: "cover", rushers: "rush", pressure: "pressure", timeToThrow: "time" } as const;
const SETTINGS = Object.keys(KEYS) as (keyof ThrowSetup)[];
const NO_CHANGES = Object.fromEntries(Object.values(KEYS).map((key) => [key, null]));

const toParams = (changes: Changes): Record<string, string | number | null> => ({
  ...NO_CHANGES,
  ...Object.fromEntries(Object.entries(changes).map(([name, value]) =>
    [KEYS[name as keyof ThrowSetup], typeof value === "boolean" ? (value ? "yes" : "no") : typeof value === "string" ? slug(value) : value])),
});

/**
 * Anyone can write anything in an address, so whatever isn't a setting is left out, and numbers are pulled into their range.
 * Settings go with the play that is named there. On the way to another play the address is still that of the last one.
 */
export function fromParams(search: string, play: Play): Changes {
  const params = new URLSearchParams(search);
  if (params.get("play") !== play.id) return {};
  const oneOf = <T extends string>(all: readonly T[], key: string) => all.find((value) => slug(value) === params.get(key));
  const number = (key: string, digits: number) => {
    const text = params.get(key) ?? "";
    return /^-?\d{1,3}(\.\d{1,3})?$/.test(text) ? Number(Number(text).toFixed(digits)) : undefined;
  };
  const [rushers, time, pressure] = [number(KEYS.rushers, 0), number(KEYS.timeToThrow, 1), params.get(KEYS.pressure)];
  const route = oneOf(ROUTES, KEYS.route);
  const depth = number(KEYS.airYards, 0);
  return onlyChanged(play, {
    route,
    airYards: depth === undefined ? undefined : clamp(depth, ...depthsOf(play, route ?? play.setup.route)),
    side: oneOf(SIDES, KEYS.side),
    coverage: oneOf(COVERAGES, KEYS.coverage),
    rushers: rushers !== undefined && RUSHERS.includes(rushers) ? rushers : undefined,
    pressure: pressure === "yes" ? true : pressure === "no" ? false : undefined,
    timeToThrow: time === undefined ? undefined : clamp(time, ...timesOf(play)),
  });
}
const onlyChanged = (play: Play, changes: Changes): Changes =>
  Object.fromEntries(Object.entries(changes).filter(([name, value]) => value !== undefined && value !== play.setup[name as keyof ThrowSetup]));

/** Undefined while they load, null if they didn't. */
function usePlays(season: number): Play[] | null | undefined {
  const [loaded, setLoaded] = useState<{ season: number; plays: Play[] | null }>();
  useEffect(() => {
    let wanted = true;
    loadPlays(season).then(
      (plays) => { if (wanted) setLoaded({ season, plays }); },
      () => { if (wanted) setLoaded({ season, plays: null }); },
    );
    return () => { wanted = false; };
  }, [season]);
  // The plays of another season are still here while the next ones load.
  return loaded?.season === season ? loaded.plays : undefined;
}

/**
 * What the visitor changed about a play. It is in the address, but a slider moves faster than browsers let a page write there,
 * so the page follows this at once and the address a moment later.
 */
function useChanges(play: Play | undefined) {
  const { search } = useLocation();
  const { set } = useUrlState();
  const addressNow = useAddressNow();
  const [draft, setDraft] = useState<{ id: string; changes: Changes } | null>(null);
  if (draft && play && draft.id !== play.id) setDraft(null);
  const linked = useMemo(() => (play ? fromParams(search, play) : {}), [search, play]);

  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; write: () => void } | null>(null);
  const flush = useCallback(() => {
    if (!waiting.current) return;
    clearTimeout(waiting.current.timer);
    waiting.current.write();
    waiting.current = null;
  }, []);
  useEffect(() => () => clearTimeout(waiting.current?.timer), []);

  const change = (changes: Changes) => {
    if (!play) return;
    const next = onlyChanged(play, changes);
    setDraft({ id: play.id, changes: next });
    clearTimeout(waiting.current?.timer);
    // Back within that moment leads to another step in the history, which has to stay as it is.
    const step = addressNow().key;
    waiting.current = { timer: setTimeout(flush, 300), write: () => { if (addressNow().key === step) set({ play: play.id, ...toParams(next) }); } };
  };
  return { changes: draft && draft.id === play?.id ? draft.changes : linked, change, flush };
}

export function Simulator() {
  const { get, set } = useUrlState();
  const asked = get("play");
  /** A season picked here, until its plays are in and one of them is open. */
  const [moving, setMoving] = useState<{ season: number; team: string; from: string | null } | null>(null);
  if (moving && moving.from !== asked) setMoving(null);
  const season = moving?.season ?? SEASONS.find((year) => asked?.startsWith(`${year}_`)) ?? SEASONS[0]!;
  const plays = usePlays(season);
  const found = moving ? undefined : plays?.find((p) => p.id === asked);
  const play = found ?? (plays ? opening(plays, moving?.team) : undefined);
  const { changes, change, flush } = useChanges(play);

  // While another season loads, the last play stays.
  const [shown, setShown] = useState<{ play: Play; plays: Play[]; changes: Changes }>();
  if (play && plays && (play !== shown?.play || changes !== shown.changes)) setShown({ play, plays, changes });

  const open = useCallback((next: Play) => {
    flush(); // So Back returns to the play as it was left.
    set({ play: next.id, ...NO_CHANGES }, { push: true });
  }, [flush, set]);
  useEffect(() => {
    if (moving && play) open(play);
    // Only when the season's plays are in: `open` also changes with the address.
  }, [moving, play]);

  const team = moving?.team ?? play?.offense ?? shown?.play.offense ?? "";
  const listed = plays ?? [];
  const surprise = () => {
    const others = listed.filter((p) => p !== play);
    if (others.length) open(others[Math.floor(Math.random() * others.length)]!);
  };

  return (
    <>
      <header>
        <h1>Play simulator</h1>
        <p className={`lede ${css.lede}`}>
          Pick a real pass, then change the throw or the defense and watch the chance move. Who played, the call and the result are real. Where everyone lines up and runs is simulated.
        </p>
      </header>
      <div className={css.pick} role="group" aria-label="Pick a play">
        <select
          className="input" aria-label="Season" value={season}
          onChange={(e) => setMoving(asked?.startsWith(`${e.target.value}_`) ? null : { season: Number(e.target.value), team, from: asked })}
        >
          {SEASONS.map((year) => <option key={year}>{year}</option>)}
        </select>
        <select className="input" aria-label="Team" value={team} disabled={!plays} onChange={(e) => open(opening(listed, e.target.value)!)}>
          {(plays ? [...new Set(plays.map((p) => p.offense))].sort() : [team]).map((code) => <option key={code}>{code}</option>)}
        </select>
        <PlaySelect plays={listed} team={team} play={play} onPick={open} />
        <button type="button" className="button" disabled={!plays} onClick={surprise}>Surprise me</button>
      </div>
      {asked && plays && !moving && !found && play && <p className="muted">The play in the link isn't here, so this is another one.</p>}
      {plays === null ? (
        <Message title={`The ${season} plays didn't load`} onRetry={reload}>Check your connection, or pick another season.</Message>
      ) : plays && !play ? (
        <Message title={`No plays for ${season}`}>Pick another season above.</Message>
      ) : shown ? (
        <Guard shown={shown}><Board {...shown} busy={!plays} onChange={change} onOpen={open} /></Guard>
      ) : (
        <Message title="Loading plays" busy />
      )}
    </>
  );
}

function PlaySelect({ plays, team, play, onPick }: { plays: Play[]; team: string; play: Play | undefined; onPick: (play: Play) => void }) {
  const own = useMemo(() => plays.filter((p) => p.offense === team).sort((a, b) => a.week - b.week), [plays, team]);
  return (
    <select
      className={`input ${css.play}`} aria-label="Play" value={play?.id ?? ""} disabled={!play}
      onChange={(e) => onPick(own.find((p) => p.id === e.target.value)!)}
    >
      {play
        ? own.map((p) => <option key={p.id} value={p.id}>{between(p)}, {routeText(p)}, {round(p)} {rival(p)}, {shortResult(p)}</option>)
        : <option value="">Loading plays</option>}
    </select>
  );
}

/** An error in the simulation or the picture would otherwise take the whole site off the screen. Another play gets another try. */
class Guard extends Component<{ shown: unknown; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  componentDidUpdate(before: { shown: unknown }, { broken }: { broken: boolean }) {
    if (broken && before.shown !== this.props.shown) this.setState({ broken: false });
  }
  render() {
    if (!this.state.broken) return this.props.children;
    return <Message title="This play can't be shown" onRetry={reload}>Something went wrong. Pick another play above, or load the page again.</Message>;
  }
}

interface BoardProps { play: Play; plays: Play[]; changes: Changes; busy: boolean; onChange: (changes: Changes) => void; onOpen: (play: Play) => void }

function Board({ play, plays, changes, busy, onChange, onOpen }: BoardProps) {
  const setup = useMemo(() => changedSetup(play, changes), [play, changes]);
  const isChanged = SETTINGS.some((name) => setup[name] !== play.setup[name]);

  // The simulation takes a phone longer than a frame. So the number and the sliders go first, and it follows when there is time.
  const now = useMemo(() => ({ play, plays, setup, separation: estimatedSeparation(play, setup) }), [play, plays, setup]);
  const scene = useDeferredValue(now);
  const simulation = useMemo(() => simulate(scene.play, scene.setup, scene.separation), [scene]);
  const patches = useMemo(() => zones(scene.setup, scene.play.situation), [scene]);
  const similar = useMemo(() => similarPlays(scene.play, scene.setup, scene.plays, 3), [scene]);

  const [clock] = useState(() => new PlayClock());
  const [view, setView] = useState<View>("broadcast");
  const [layers, setLayers] = useState<Layers>({ zones: true, paths: true });
  const watch = useRef<HTMLElement>(null);
  const fromBelow = useRef(false);
  const again = useRef(false);
  /** Whether the visitor stopped the play at a moment to look at. */
  const stopped = useRef(false);

  // Before the next picture, so the field never shows a play at the time of another one.
  const last = useRef(simulation);
  useLayoutEffect(() => {
    const time = again.current ? 0 : sameMoment(clock.time, last.current, simulation);
    last.current = simulation;
    clock.setEnd(simulation.end);
    clock.seek(time);
    if (again.current) clock.play();
    again.current = false;
  }, [clock, simulation]);
  /** Whoever can't see the page move is taken along. */
  const goToField = () => {
    watch.current?.focus({ preventScroll: true });
    watch.current?.scrollIntoView?.({ block: "start", behavior: stillPreferred() ? "auto" : "smooth" });
  };
  const run = () => {
    stopped.current = false;
    clock.seek(0);
    clock.play();
  };
  useLayoutEffect(() => {
    if (stillPreferred()) clock.seek(0); else run();
    if (fromBelow.current) goToField();
    fromBelow.current = false;
    return () => clock.pause();
  }, [clock, scene.play]);

  /** A pick runs the play again, unless it was stopped. A slider stays at the moment. */
  const change = (next: Changes, picked = false) => {
    again.current = picked && !stillPreferred() && !stopped.current;
    onChange(next);
  };

  return (
    <div className={css.board} aria-busy={busy} inert={busy}>
      <div className={css.stage}>
        <section className={css.watch} aria-label={`${between(play)}, simulated`} ref={watch} tabIndex={-1}>
          <div className={css.field}>
            <Suspense fallback={<div className={css.waiting}><Message title="Loading the field" busy /></div>}>
              <Field3D
                play={scene.play} simulation={simulation} clock={clock} zones={patches} layers={layers} view={view}
                summary={fieldSummary(scene.play, scene.setup, scene.separation)}
              />
            </Suspense>
          </div>
          <Timeline clock={clock} simulation={simulation} stopped={stopped} />
          <div className={css.look}>
            <Choice label="Camera" options={VIEWS} value={view} onChange={setView} />
            <Switch label="Paths" on={layers.paths} onChange={(paths) => setLayers({ ...layers, paths })} />
            <Switch label="Chance by area" on={layers.zones} onChange={(on) => setLayers({ ...layers, zones: on })} />
          </div>
          <div className={css.story}>
            <p><strong>What really happened: {resultText(play)}.</strong></p>
            <p className="muted">{capital(round(play))} {rival(play)}. {momentText(play)}.</p>
            <p className={`muted ${css.unknown}`} data-hidden={!isChanged || undefined}>Nobody can know how the changed play would have ended.</p>
          </div>
        </section>

        <div className={`panel ${css.side}`}>
          <Chance chance={percent(setup, play)} real={isChanged ? percent(play.setup, play) : null} onWatch={() => { goToField(); run(); }}>
            <p>{realText(setup, play)}</p>
            <p>Estimated separation when the ball arrives: {spaceText(now.separation)}</p>
          </Chance>
          <Controls play={play} setup={setup} changes={changes} isChanged={isChanged} onChange={change} />
          <Drivers list={drivers(setup, play.situation).slice(0, 4)} />
        </div>
      </div>

      {similar.length > 0 && <Similar plays={similar} onOpen={(next) => { fromBelow.current = true; onOpen(next); }} />}
      <About />
    </div>
  );
}

const percent = (setup: ThrowSetup, play: Play) => Math.round(completionChance(setup, play.situation) * 100);

function fieldSummary(play: Play, setup: ThrowSetup, separation: number): string {
  const { airYards, side, coverage, rushers } = setup;
  const where = inEndZone(setup, play) ? "into the end zone" : airYards < 0 ? `${count(-airYards, "yard")} behind the line` : airYards === 0 ? "at the line of scrimmage" : `${count(airYards, "yard")} downfield`;
  return `Simulated play on a football field. ${play.attackers[play.passer]!.name} throws to ${play.attackers[play.target]!.name}, ${where}, ${side === "middle" ? "in" : "on"} the ${side}, ` +
    `against ${COVERAGE_NAMES[coverage]} with ${rushers} pass rushers. The nearest defender is ${spaceText(separation)} away when the ball arrives. The chance of a completion is ${percent(setup, play)}%.`;
}

function realText(setup: ThrowSetup, play: Play): string {
  const real = realThrows(setup, play.situation);
  if (!real) return "Too few real throws like this to compare with";
  return `Real throws like this: ${real.throws.toLocaleString("en-US")}, ${Math.round((real.completed / real.throws) * 100)}% complete, ${count(Math.round(real.gain), "yard")} a catch`;
}

const STEP = 0.05;
const ICONS = {
  Play: "M7 3.5v17L21 12z",
  Pause: "M6 4h4.5v16H6zM13.5 4H18v16h-4.5z",
  "Play again": "M12 5V1L6.5 6 12 11V7.4a5.6 5.6 0 1 1-5.6 5.6H4a8 8 0 1 0 8-8z",
};

const Icon = ({ name, size }: { name: keyof typeof ICONS; size: number }) => <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"><path d={ICONS[name]} /></svg>;

function Timeline({ clock, simulation, stopped }: { clock: PlayClock; simulation: Simulation; stopped: RefObject<boolean> }) {
  const { release, arrival, end } = simulation;
  const playing = useClockPlaying(clock);
  const over = useSyncExternalStore(clock.subscribe, () => clock.time >= clock.end);
  const track = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const seconds = useRef<HTMLSpanElement>(null);
  const share = (at: number) => clamp(at / end, 0, 1);
  /** A little less than so many equal parts of the play, so that the knob gets to its very end. */
  const step = end / Math.ceil(end / STEP) - 1e-9;

  // Not with React: drawing every moment of a running play that way would keep it from ever getting to a new simulation.
  useLayoutEffect(() => {
    const show = () => {
      const { time } = clock;
      const phase = time < release ? "before the throw" : time < arrival ? "the ball is in the air" : "the ball has arrived";
      slider.current!.value = String(time);
      slider.current!.setAttribute("aria-valuetext", `${time.toFixed(1)} seconds, ${phase}`);
      track.current!.style.setProperty("--at", String(share(time)));
      seconds.current!.textContent = `${time.toFixed(1)} s`;
    };
    show();
    return clock.subscribe(show);
  }, [clock, simulation]);

  // The last step falls just short of the end. The one before it has to stay where it is, or the arrow keys could not leave the end.
  const jump = (at: number) => { stopped.current = true; clock.pause(); clock.seek(end - at < step / 2 ? end : at); };
  const toggle = () => { stopped.current = playing; if (playing) clock.pause(); else clock.play(); };
  const action = playing ? "Pause" : over ? "Play again" : "Play";
  const marks: [string, number][] = [["Snap", 0], ["Throw", release], ["Arrives", arrival]];
  /** Where a phone has no room for a name: after a quick throw and a long run for the first, and after a late throw of a changed play for the last. */
  const tight = share(release) < 0.32 ? "start" : arrival === end && share(release) > 0.72 ? "end" : undefined;
  return (
    <div className={css.timeline}>
      <button type="button" className={css.run} aria-label={action} onClick={toggle}>
        <Icon name={action} size={22} />
      </button>
      <div className={css.track} ref={track} data-tight={tight}>
        <input type="range" ref={slider} aria-label="Time in the play" min={0} max={end} step={step} defaultValue={0} onChange={(e) => jump(Number(e.target.value))} />
        {marks.map(([name, at]) => (
          <button
            key={name} type="button" className={css.mark} data-mark={name} data-before={name === "Throw" || at === end || undefined} style={{ "--at": share(at) } as CSSProperties}
            aria-label={`${name}, ${at.toFixed(1)} seconds`} onClick={() => jump(at)}
          >
            {name}
          </button>
        ))}
      </div>
      <span className={css.time} ref={seconds} aria-hidden="true" />
    </div>
  );
}

interface ChanceProps { chance: number; /** That of the real play, once something is changed. */ real: number | null; onWatch: () => void; children: ReactNode }

function Chance({ chance, real, onWatch, children }: ChanceProps) {
  const against = real === null ? "" : real === chance ? "Same as the real play" : `The real play: ${real}%`;
  const said = `${chance}% chance of a completion${against && `. ${against}`}`;
  // A slider changes the number many times a second. Only where it comes to rest is read out.
  const [spoken, setSpoken] = useState(said);
  useEffect(() => {
    const timer = setTimeout(() => setSpoken(said), 700);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <section className={css.chance} aria-labelledby="chance-title">
      <h2 id="chance-title">Chance of a completion</h2>
      <div className={css.big}>
        <p data-testid="chance"><strong>{chance}%</strong> <span>{against}</span></p>
        {/* Only on a phone, where the field is out of sight while the play is changed. */}
        <button type="button" className="button" aria-label="Watch the play" onClick={onWatch}><Icon name="Play" size={18} />Watch</button>
      </div>
      <p className="sr-only" role="status">{spoken}</p>
      <div className={`muted ${css.proof}`}>{children}</div>
    </section>
  );
}

/** Points that fill a side. More only when one needs it, so that a bar mostly moves when its number does. */
const FULL = 30;

function Drivers({ list }: { list: Driver[] }) {
  const full = Math.max(FULL, ...list.map(({ points }) => Math.abs(points)));
  return (
    <section aria-labelledby="drivers-title">
      <h2 id="drivers-title">What moves the chance</h2>
      <p className={`muted ${css.fine}`}>Percentage points, compared with an average throw</p>
      <ul className={css.drivers}>
        {list.map(({ key, label, points }) => (
          <li key={key}>
            <span>{label}</span>
            <span className={css.bar} aria-hidden="true"><i data-tone={points < 0 ? "defense" : "offense"} style={{ width: `${(Math.abs(points) / full) * 50}%` }} /></span>
            <strong>{signed(Math.round(points))}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface ControlsProps { play: Play; setup: ThrowSetup; changes: Changes; isChanged: boolean; onChange: (changes: Changes, picked?: boolean) => void }

function Controls({ play, setup, changes, isChanged, onChange }: ControlsProps) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const real = play.setup;
  const slide = (more: Changes) => onChange({ ...changes, ...more });
  const pick = (more: Changes) => onChange({ ...changes, ...more }, true);
  const [low, high] = depthsOf(play, setup.route);
  const [fast, slow] = timesOf(play);
  /** Beside the name of a control, which also points to it for those who don't see it there. */
  const was = (name: keyof ThrowSetup, text: string) => setup[name] !== real[name] && <small id={id + name}>was {text}</small>;
  return (
    <section className={css.controls} aria-labelledby={`${id}title`}>
      <div className={css.head}>
        <h2 id={`${id}title`} ref={title} tabIndex={-1}>Change the play</h2>
        {/* The button goes away once it has done its work, so the focus moves to the title. */}
        {isChanged && <button type="button" className="button" onClick={() => { onChange({}, true); title.current?.focus({ preventScroll: true }); }}>Reset</button>}
      </div>
      <Slider label="Throw depth" describedBy={`${id}airYards`} value={setup.airYards} min={low} max={high} step={1} text={depthText(setup.airYards) + (inEndZone(setup, play) ? ", end zone" : "")} onChange={(airYards) => slide({ airYards })}>
        {was("airYards", depthText(real.airYards))}
      </Slider>
      <div className={css.pair}>
        <Menu label="Route" describedBy={`${id}route`} options={ROUTES} names={ROUTE_NAMES} hints={ROUTE_HINTS} value={setup.route} onChange={(route) => pick({ route })}>
          {was("route", ROUTE_NAMES[real.route].toLowerCase())}
        </Menu>
        <Menu label="Coverage" describedBy={`${id}coverage`} options={COVERAGES} names={COVERAGE_NAMES} hints={COVERAGE_HINTS} value={setup.coverage} onChange={(coverage) => pick({ coverage })}>
          {was("coverage", COVERAGE_NAMES[real.coverage])}
        </Menu>
        <div>
          <span className={css.name} aria-hidden="true">Side {was("side", real.side)}</span>
          <Choice label="Side" describedBy={`${id}side`} options={SIDES} value={setup.side} onChange={(side) => pick({ side })} />
        </div>
        <div>
          <span className={css.name} aria-hidden="true">Pass rushers {was("rushers", String(real.rushers))}</span>
          <Choice label="Pass rushers" describedBy={`${id}rushers`} options={RUSHERS} value={setup.rushers} onChange={(rushers) => pick({ rushers })} />
        </div>
      </div>
      <Slider label="Time to throw" describedBy={`${id}timeToThrow`} value={setup.timeToThrow} min={fast} max={slow} step={0.1} text={`${setup.timeToThrow.toFixed(1)} s`} onChange={(timeToThrow) => slide({ timeToThrow })}>
        {was("timeToThrow", `${real.timeToThrow.toFixed(1)} s`)}
      </Slider>
      <Switch label="Passer under pressure" on={setup.pressure} onChange={(pressure) => pick({ pressure })} />
    </section>
  );
}

interface ChoiceProps<T> { label: string; describedBy?: string; options: readonly T[]; value: T; onChange: (value: T) => void }

const Choice = <T extends string | number>({ label, describedBy, options, value, onChange }: ChoiceProps<T>) => (
  <div className="segmented" role="group" aria-label={label} aria-describedby={describedBy}>
    {options.map((option) => (
      <button key={option} type="button" aria-pressed={option === value} onClick={() => { if (option !== value) onChange(option); }}>{capital(String(option))}</button>
    ))}
  </div>
);

interface MenuProps<T extends string> {
  label: string; describedBy: string; options: readonly T[]; names: Record<T, string>; /** What each one means. */ hints: Record<T, string>;
  value: T; onChange: (value: T) => void; children: ReactNode;
}

function Menu<T extends string>({ label, describedBy, options, names, hints, value, onChange, children }: MenuProps<T>) {
  const id = useId();
  return (
    <div>
      <label className={css.name} htmlFor={id}>{label} {children}</label>
      <select id={id} aria-label={label} aria-describedby={`${describedBy} ${id}hint`} className="input" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((option) => <option key={option} value={option}>{names[option]}</option>)}
      </select>
      <p id={`${id}hint`} className={`muted ${css.fine}`}>{hints[value]}</p>
    </div>
  );
}

interface SliderProps { label: string; describedBy: string; value: number; min: number; max: number; step: number; text: string; onChange: (value: number) => void; children: ReactNode }

function Slider({ label, describedBy, value, min, max, step, text, onChange, children }: SliderProps) {
  const id = useId();
  return (
    <div className={css.slider}>
      <label htmlFor={id}>{label}</label>
      <span>{children} <strong>{text}</strong></span>
      <input
        id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} aria-describedby={describedBy}
        disabled={min >= max} onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

const Switch = ({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) => (
  <label className={css.switch}><input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);

const Similar = ({ plays, onOpen }: { plays: Play[]; onOpen: (play: Play) => void }) => (
  <section className={css.similar} aria-labelledby="similar-title">
    <h2 id="similar-title">Similar real plays</h2>
    <div>
      {plays.map((p) => (
        <button key={p.id} type="button" onClick={() => onOpen(p)}>
          <strong>{between(p)}</strong>
          <span>{capital(routeText(p))}, {p.offense} {rival(p)}, {round(p)}</span>
          <span>{capital(resultText(p))}</span>
        </button>
      ))}
    </div>
  </section>
);

function About() {
  const { throws, right, always, widest } = ACCURACY;
  const [first, last] = [Math.min(...SEASONS), Math.max(...SEASONS)];
  return (
    <details className={css.about}>
      <summary>How this works</summary>
      <ul>
        <li>
          <strong>The chance</strong> comes from {throws.toLocaleString("en-US")} real throws, and was tested on seasons it had not seen. Sorted into ten groups from hard to easy, the share that was caught
          was never more than {widest} points from what it said. One throw stays hard to call: going by the chance you would be right {Math.round(right)}% of the time, and by always saying "caught" {Math.round(always)}%.
        </li>
        <li>
          It says what happened on throws like this one. That is no proof that changing one thing causes the difference, because teams pick a call for a reason. With a long time to throw, a deeper throw can even
          look easier. More rushers barely move the chance by themselves, because pressure and time are separate settings.
        </li>
        <li>How good the players are is not part of it. "Situation" is the down, the field position, play action and whether the passer left the pocket.</li>
        <li><strong>The percentages on the field</strong> are the chance of the same throw to that area instead.</li>
        <li>
          <strong>Real throws like this</strong> went about as deep and to the same side, against the same kind of coverage (man or zone), and with or without pressure, as here. Throws into the end zone are only compared
          with each other.
        </li>
        <li>
          <strong>The picture</strong> shows the men who really played, but uses no player tracking data. Where they line up and run is made up to fit the route, the coverage and the timing. The separation is a rough estimate.
          It starts from the receiver's season average, or the league's if he had too few targets, and plays no part in the chance.
        </li>
        <li>
          <strong>The plays</strong> are from {first} to {last}. Each season has a dozen for each team, out of those that moved its chance to win the most, up or down. The {last + 1} season isn't here yet, because its charting
          comes out after the season.
        </li>
        <li>
          <strong>The data</strong> is <a href="https://github.com/nflverse/nflverse-data">FTN Data via nflverse</a> (<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>)
          and <a href="https://github.com/nflverse/nflverse-data/releases">nflverse play-by-play</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>), joined and shortened here. The receivers' averages
          are the NFL's Next Gen Stats.
        </li>
      </ul>
    </details>
  );
}
