import { ChevronDown, ChevronRight } from "lucide-react";
import { Component, type ReactNode, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { PlayClock } from "../simulator/clock";
import {
  ACCURACY, completionChance, COVERAGE_NAMES, coverageHabit, depthRange, drivers, estimatedSeparation, fitSetup, harderThan, loadPlays, odds, passerRecord, realThrows, ROUTE_NAMES, SEASONS,
  similarPlays, zones,
} from "../simulator/model";
import { type Mode, type ModeLinks, Modes, type ModesProps } from "../simulator/Modes";
import { simulate } from "../simulator/motion";
import { OddsBar } from "../simulator/OddsBar";
import { Stage } from "../simulator/Stage";
import { type Coverage, COVERAGES, type Driver, type Play, ROUTES, SIDES, type Simulation, spaceText, type ThrowSetup } from "../simulator/types";
import { capital, count, COVERAGE_HINTS, gameText, HARD, oddsText, ROUTE_HINTS, winningText } from "../simulator/words";
import { useAddressNow, useUrlState } from "../state";
import { Message } from "../ui/Message";
import { CaughtOrPicked, useGame } from "./CaughtOrPicked";
import css from "./Simulator.module.css";

/** Asking again for a file that didn't load can get the same answer from the browser's memory, and after an update of the site the file is gone. */
const reload = () => window.location.reload();

/** Milliseconds. The arrow keys open every play that a list passes on the way to another. Back returns to the one before them all. */
const PASSING = 1000;

type Changes = Partial<ThrowSetup>;

const RUSHERS = [3, 4, 5, 6, 7];
const DOWNS = ["", "1st", "2nd", "3rd", "4th"];

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const surname = (name: string) => name.slice(name.indexOf(" ") + 1);
const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0");
const stillPreferred = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* What a play is called. */
const between = (play: Play) => `${surname(play.attackers[play.passer]!.name)} to ${surname(play.attackers[play.target]!.name)}`;
const routeText = ({ setup: { airYards, route } }: Play) => `${airYards > 0 ? `${airYards} yd ` : ""}${ROUTE_NAMES[route].toLowerCase()}`;
export function resultText({ result, defenders, setup }: Play): string {
  if (result.intercepted) return `intercepted${result.interceptor === null ? "" : ` by ${defenders[result.interceptor]!.name}`}${result.returned ? ", returned for a touchdown" : ""}`;
  if (!result.complete) return "incomplete";
  const { yards, touchdown } = result;
  const ran = yards - setup.airYards;
  const gain = yards === 0 ? "no gain" : yards < 0 ? `lost ${count(-yards, "yard")}` : `${count(yards, "yard")}${ran > 0 && setup.airYards !== 0 ? `, ${ran} after the catch` : ""}`;
  return `caught, ${gain}${touchdown ? ", touchdown" : ""}`;
}
const shortResult = ({ result }: Play) => (result.touchdown ? "touchdown" : result.complete ? "caught" : result.intercepted ? "intercepted" : "incomplete");
function momentText({ quarter, clock, score, offense, defense, situation: { down, toGo, yardsToEndZone } }: Play): string {
  const spot = yardsToEndZone === 50 ? "midfield" : yardsToEndZone > 50 ? `the ${offense} ${100 - yardsToEndZone}` : `the ${defense} ${yardsToEndZone}`;
  const time = `${clock.replace(/^0(?=\d:)/, "")} left in ${quarter > 4 ? "overtime" : `the ${DOWNS[quarter]} quarter`}`;
  return `${DOWNS[down]} and ${toGo >= yardsToEndZone ? "goal" : toGo} at ${spot}, ${time}, score ${offense} ${score[0]}, ${defense} ${score[1]}`;
}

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

const OWN = ["play", ...Object.values(KEYS), "round"];

/** Two parts on one page: change a real play, or guess how one ended. The address says which, and going from one to the other loses nothing. */
export function Simulator() {
  const { get } = useUrlState();
  const now: Mode = get("round") === null ? "change" : "guess";
  const game = useGame();
  const address = Object.fromEntries(OWN.flatMap((key) => (get(key) === null ? [] : [[key, get(key)!]])));
  const [links, setLinks] = useState<ModeLinks>({ change: {}, guess: { round: String(game.next) } });
  if (JSON.stringify(address) !== JSON.stringify(links[now])) setLinks({ ...links, [now]: address });

  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(now);
  useEffect(() => {
    // The link that led here went away with the other part. Whoever was on it goes on from the top.
    if (shown.current !== now && document.activeElement === document.body) title.current!.focus({ preventScroll: true });
    shown.current = now;
  }, [now]);
  const modes = { now, links, title };
  return now === "guess" ? <CaughtOrPicked game={game} modes={modes} /> : <ChangePlay modes={modes} />;
}

function ChangePlay({ modes }: { modes: ModesProps }) {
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

  const last = useRef({ list: "", at: 0 });
  const open = useCallback((next: Play, list = "") => {
    flush(); // So Back returns to the play as it was left.
    const now = performance.now();
    const passing = list !== "" && list === last.current.list && now - last.current.at < PASSING;
    last.current = { list, at: now };
    set({ play: next.id, ...NO_CHANGES }, { push: !passing });
  }, [flush, set]);
  useEffect(() => {
    if (moving && play) open(play);
    // Only when the season's plays are in: `open` also changes with the address.
  }, [moving, play]);

  const team = moving?.team ?? play?.offense ?? shown?.play.offense ?? "";
  return (
    <>
      <Modes {...modes}>
        <Picker
          season={season} team={team} plays={plays} play={play} onOpen={open}
          onSeason={(year) => setMoving(asked?.startsWith(`${year}_`) ? null : { season: year, team, from: asked })}
        />
      </Modes>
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

interface PickerProps {
  season: number; team: string; /** Undefined while they load, null if they didn't. */ plays: Play[] | null | undefined; play: Play | undefined;
  onSeason: (season: number) => void; onOpen: (play: Play, /** Where it was picked. */ list?: string) => void;
}

/** Which play to look at. On a phone the lists are behind a button that says which one it is. */
function Picker({ season, team, plays, play, onSeason, onOpen }: PickerProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const listed = plays ?? [];
  const own = useMemo(() => (plays ?? []).filter((p) => p.offense === team).sort((a, b) => a.week - b.week), [plays, team]);
  const surprise = () => {
    const others = listed.filter((p) => p !== play);
    if (others.length) onOpen(others[Math.floor(Math.random() * others.length)]!);
  };
  return (
    <div className={css.pick} role="group" aria-label="Pick a play">
      <button type="button" ref={button} className={`button ${css.picked}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span>{play ? <>{between(play)}<small>{capital(routeText(play))}, {shortResult(play)}, {gameText(play)}</small></> : plays === undefined ? "Loading plays" : "Pick a play"}</span>
        <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <div id={id} className={css.lists} data-open={open || undefined}>
        <select className="input" aria-label="Season" value={season} onChange={(e) => onSeason(Number(e.target.value))}>
          {SEASONS.map((year) => <option key={year}>{year}</option>)}
        </select>
        <select className="input" aria-label="Team" value={team} disabled={!plays} onChange={(e) => onOpen(opening(listed, e.target.value)!, "team")}>
          {(plays ? [...new Set(plays.map((p) => p.offense))].sort() : [team]).map((code) => <option key={code} value={code}>{code || "Team"}</option>)}
        </select>
        <select
          className="input" aria-label="Play" value={play?.id ?? ""} disabled={!play}
          onChange={(e) => {
            onOpen(own.find((p) => p.id === e.target.value)!, "play");
            // This list goes away with the others, so the focus moves to what brings it back.
            if (open) { setOpen(false); button.current!.focus({ preventScroll: true }); }
          }}
        >
          {play
            ? own.map((p) => <option key={p.id} value={p.id}>{between(p)}, {routeText(p)}, {gameText(p)}, {shortResult(p)}</option>)
            : <option value="">{plays === undefined ? "Loading plays" : "No plays"}</option>}
        </select>
      </div>
      <button type="button" className="button" disabled={!plays} onClick={surprise}>Surprise me</button>
    </div>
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
  const [areas, setAreas] = useState(false);
  const layers = useMemo(() => ({ zones: areas, paths: true }), [areas]);
  const top = useRef<HTMLDivElement>(null);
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
  useLayoutEffect(() => {
    stopped.current = false;
    clock.seek(0);
    if (!stillPreferred()) clock.play();
    if (fromBelow.current) {
      // Whoever can't see the page move is taken along.
      watch.current?.focus({ preventScroll: true });
      // Not to the field itself: on a phone it sticks to where the settings end.
      top.current?.scrollIntoView?.({ block: "start", behavior: stillPreferred() ? "auto" : "smooth" });
    }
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
      <div className={css.main} ref={top} data-tour="simulator-stage">
        <div className={css.left}>
          <section className={css.watch} aria-label={`${between(play)}, simulated`} ref={watch} tabIndex={-1}>
            <Stage
              play={scene.play} simulation={simulation} clock={clock} zones={patches} layers={layers} summary={fieldSummary(scene.play, scene.setup, scene.separation)}
              note={isChanged ? "Changed play, ending unknown" : "Real play, simulated movement"} onStop={(stop) => { stopped.current = stop; }}
            />
          </section>
          <Story play={play} />
        </div>
        <div className={css.right}>
          <Numbers play={play} setup={setup} isChanged={isChanged} onReset={() => change({}, true)} />
          <Settings play={play} setup={setup} changes={changes} onChange={change} />
          <Why play={play} setup={setup} areas={areas} onAreas={setAreas} />
        </div>
      </div>
      {similar.length > 0 && <Similar plays={similar} onOpen={(next) => { fromBelow.current = true; onOpen(next); }} />}
      <About />
    </div>
  );
}

/** "an 84%", but "a 74%". */
export const percentWithArticle = (value: number) => `${/^(8|11$|18$)/.test(String(value)) ? "an" : "a"} ${value}%`;
const percent = (setup: ThrowSetup, play: Play) => Math.round(completionChance(setup, play.situation) * 100);

function fieldSummary(play: Play, setup: ThrowSetup, separation: number): string {
  const { side, coverage, rushers } = setup;
  return `Simulated play on a football field. ${play.attackers[play.passer]!.name} throws to ${play.attackers[play.target]!.name}, ${whereText(setup, play)}, ${side === "middle" ? "in" : "on"} the ${side}, ` +
    `against ${COVERAGE_NAMES[coverage]} with ${rushers} pass rushers. The nearest defender is ${spaceText(separation)} away when the ball arrives. The chance of a completion is ${percent(setup, play)}%.`;
}

/** What became of the real play, what that is worth, and when it was. */
function Story({ play }: { play: Play }) {
  const { setup, situation, result } = play;
  const harder = harderThan(setup, situation);
  const rare = result.intercepted ? `${capital(oddsText(odds(setup, situation)).picked)} of throws like this are picked. ` : result.complete && harder >= HARD ? `Harder than ${harder} of 100 catches. ` : "";
  return (
    <div className={css.story}>
      <p><strong>What really happened: {resultText(play)}.</strong></p>
      <p className="muted">{rare}The box score leaves out that this pass had {percentWithArticle(percent(setup, play))} chance of being caught. {winningText(play)}.</p>
      <p className="muted">{play.season}, {gameText(play)}. {momentText(play)}.</p>
    </div>
  );
}

interface NumbersProps { play: Play; setup: ThrowSetup; isChanged: boolean; onReset: () => void }

function Numbers({ play, setup, isChanged, onReset }: NumbersProps) {
  const section = useRef<HTMLElement>(null);
  const against = isChanged ? `was ${percent(play.setup, play)}%` : "as it was played";
  const said = `${percent(setup, play)}% chance of a catch, ${against}`;
  // A slider changes the number many times a second. Only where it comes to rest is read out.
  const [spoken, setSpoken] = useState(said);
  useEffect(() => {
    const timer = setTimeout(() => setSpoken(said), 700);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <section className={css.numbers} aria-labelledby="chance-title" ref={section} tabIndex={-1}>
      <h2 id="chance-title" className="sr-only">Chance of a catch</h2>
      <div className={css.big}>
        <p data-testid="chance"><strong>{percent(setup, play)}%</strong> <span>chance of a catch <small>{against}</small></span></p>
        {/* The button goes away once it has done its work, so the focus moves to what it changed. */}
        {isChanged && <button type="button" className="button" onClick={() => { onReset(); section.current!.focus({ preventScroll: true }); }}>Reset</button>}
      </div>
      <OddsBar odds={odds(setup, play.situation)} rest />
      <p className="sr-only" role="status">{spoken}</p>
    </section>
  );
}

const minus = (value: number) => String(value).replace("-", "−");
function whereText({ airYards }: ThrowSetup, play: Play): string {
  if (airYards >= play.situation.yardsToEndZone) return "into the end zone";
  return airYards < 0 ? `${count(-airYards, "yard")} behind the line` : airYards === 0 ? "at the line of scrimmage" : `${count(airYards, "yard")} downfield`;
}
/** The passer's throws of about this depth. Nothing if he had none. */
function recordText(play: Play, airYards: number): string[] {
  const { depth, throws, caught, touchdowns, picked } = passerRecord(play, airYards);
  return throws ? [`${surname(play.attackers[play.passer]!.name)} in ${play.season}, ${depth}:`, `${caught} of ${throws}, ${count(touchdowns, "touchdown")}, ${picked} picked`] : [];
}
const shareText = (percent: number) => (percent < 1 ? "under 1%" : `${percent}%`);
function habitText(play: Play, coverage: Coverage): string[] {
  const { team, league } = coverageHabit(play, coverage);
  return [`${play.defense} played it on ${shareText(team)} of passes in ${play.season},`, `the league on ${shareText(league)}.`];
}

/** Those that a phone shows only when asked to. */
const BEHIND = ["side", "timeToThrow", "rushers"] as const;

interface SettingsProps { play: Play; setup: ThrowSetup; changes: Changes; onChange: (changes: Changes, picked?: boolean) => void }

function Settings({ play, setup, changes, onChange }: SettingsProps) {
  const id = useId();
  const real = play.setup;
  const slide = (more: Changes) => onChange({ ...changes, ...more });
  const pick = (more: Changes) => onChange({ ...changes, ...more }, true);
  /** The number that another choice would give, so that nobody has to try them all. */
  const chanceWith = (more: Changes) => `${percent(changedSetup(play, { ...changes, ...more }), play)}%`;
  const was = (name: keyof ThrowSetup, text: string) => (setup[name] === real[name] ? null : text);
  const [low, high] = depthsOf(play, setup.route);
  const [fast, slow] = timesOf(play);

  // A link may have changed one of them.
  const [more, setMore] = useState(false);
  const [opened, setOpened] = useState<Play>();
  if (opened !== play) {
    setOpened(play);
    if (BEHIND.some((name) => setup[name] !== real[name])) setMore(true);
  }
  return (
    <section className={css.settings} aria-labelledby={`${id}title`}>
      <h2 id={`${id}title`} className="sr-only">Change the play</h2>
      <Slider
        label="Throw depth" was={was("airYards", `${minus(real.airYards)} yd`)} value={setup.airYards} min={low} max={high} step={1}
        text={`${minus(setup.airYards)} yd`} more={setup.airYards >= play.situation.yardsToEndZone ? "end zone" : ""} says={whereText(setup, play)}
        notes={[0, 10, 20].map((deep) => recordText(play, deep))} now={Number(setup.airYards >= 10) + Number(setup.airYards >= 20)} onChange={(airYards) => slide({ airYards })}
      />
      <Menu
        label="Route" was={was("route", ROUTE_NAMES[real.route].toLowerCase())} options={ROUTES} names={ROUTE_NAMES} value={setup.route}
        chance={(route) => chanceWith({ route })} notes={[[ROUTE_HINTS[setup.route]]]} onChange={(route) => pick({ route })}
      />
      <Menu
        label="Coverage" was={was("coverage", COVERAGE_NAMES[real.coverage])} options={COVERAGES} names={COVERAGE_NAMES} value={setup.coverage}
        chance={(coverage) => chanceWith({ coverage })} notes={[[COVERAGE_HINTS[setup.coverage]], habitText(play, setup.coverage)]} onChange={(coverage) => pick({ coverage })}
      />
      <Choice
        label="Pressure" was={was("pressure", real.pressure ? "yes" : "no")} options={["no", "yes"]} value={setup.pressure ? "yes" : "no"}
        chance={(option) => chanceWith({ pressure: option === "yes" })} onChange={(option) => pick({ pressure: option === "yes" })}
      />
      <button type="button" className={css.more} aria-expanded={more} aria-controls={id} onClick={() => setMore(!more)}><ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />More settings</button>
      <div id={id} className={css.behind} data-open={more || undefined}>
        <Choice label="Side" was={was("side", real.side)} options={SIDES} value={setup.side} chance={(side) => chanceWith({ side })} onChange={(side) => pick({ side })} />
        <Slider
          label="Time to throw" was={was("timeToThrow", `${real.timeToThrow.toFixed(1)} s`)} value={setup.timeToThrow} min={fast} max={slow} step={0.1}
          text={`${setup.timeToThrow.toFixed(1)} s`} says={`${setup.timeToThrow.toFixed(1)} seconds`} onChange={(timeToThrow) => slide({ timeToThrow })}
        />
        <Choice label="Rushers" was={was("rushers", String(real.rushers))} options={RUSHERS} value={setup.rushers} onChange={(rushers) => pick({ rushers })} />
      </div>
    </section>
  );
}

interface SettingProps {
  id: string; label: string; was: string | null;
  /** What goes with the choice, line by line. A line has one or two parts, and breaks between them if it has to. */
  notes?: string[][];
  /** Shows only this one of the lines, in a place high enough for any of them, so that nothing moves under a finger on a slider. */
  now?: number;
  /** Of buttons, which have the name already. */
  group?: boolean;
  children: ReactNode;
}

/** The name on the left, with what the setting was in the real play, the control on the right, and the notes below. */
function Setting({ id, label, was, notes = [], now, group = false, children }: SettingProps) {
  const name = <>{label}{was !== null && <small id={`${id}was`}>was {was}</small>}</>;
  return (
    <div className={css.setting}>
      {group ? <span className={css.name} aria-hidden="true">{name}</span> : <label className={css.name} htmlFor={id}>{name}</label>}
      {children}
      {notes.length > 0 && (
        <div id={`${id}notes`} className={`muted ${css.notes}`} data-one={now !== undefined || undefined}>
          {notes.map((parts, i) => <p key={i} hidden={now !== undefined && now !== i}>{parts.map((part) => <span key={part}>{part} </span>)}</p>)}
        </div>
      )}
    </div>
  );
}

interface ChoiceProps<T> { label: string; was: string | null; options: readonly T[]; value: T; /** That of an option which isn't chosen. */ chance?: (option: T) => string; onChange: (value: T) => void }

const describedBy = (...ids: (string | false)[]) => ids.filter(Boolean).join(" ") || undefined;

function Choice<T extends string | number>({ label, was, options, value, chance, onChange }: ChoiceProps<T>) {
  const id = useId();
  return (
    <Setting id={id} label={label} was={was} group>
      <div className="segmented" role="group" aria-label={label} aria-describedby={describedBy(was !== null && `${id}was`)}>
        {options.map((option) => (
          <button key={option} type="button" aria-pressed={option === value} onClick={() => { if (option !== value) onChange(option); }}>
            {capital(String(option))}{chance && option !== value && <small> {chance(option)}</small>}
          </button>
        ))}
      </div>
    </Setting>
  );
}

interface MenuProps<T extends string> {
  label: string; was: string | null; options: readonly T[]; names: Record<T, string>; value: T; chance: (option: T) => string; notes: string[][]; onChange: (value: T) => void;
}

function Menu<T extends string>({ label, was, options, names, value, chance, notes, onChange }: MenuProps<T>) {
  const id = useId();
  return (
    <Setting id={id} label={label} was={was} notes={notes}>
      <select id={id} aria-label={label} aria-describedby={describedBy(was !== null && `${id}was`, notes.length > 0 && `${id}notes`)} className="input" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {/* The chosen one is also what a closed list shows, and its chance is the number above. */}
        {options.map((option) => <option key={option} value={option}>{names[option]}{option !== value && `, ${chance(option)}`}</option>)}
      </select>
    </Setting>
  );
}

interface SliderProps {
  label: string; was: string | null; value: number; min: number; max: number; step: number; text: string; /** A word under the value. */ more?: string; /** The value in words. */ says: string; notes?: string[][]; now?: number;
  onChange: (value: number) => void;
}

function Slider({ label, was, value, min, max, step, text, more, says, notes, now, onChange }: SliderProps) {
  const id = useId();
  return (
    <Setting id={id} label={label} was={was} notes={notes} now={now}>
      <div className={css.slider}>
        <input
          id={id} type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={says} aria-describedby={describedBy(was !== null && `${id}was`, notes !== undefined && notes.length > 0 && `${id}notes`)}
          disabled={min >= max} onChange={(e) => onChange(Number(e.target.value))}
        />
        <strong aria-hidden="true">{text}{more && <small>{more}</small>}</strong>
      </div>
    </Setting>
  );
}

/** Points that fill a side. More only when one needs it, so that a bar mostly moves when its number does. */
const FULL = 30;

interface WhyProps { play: Play; setup: ThrowSetup; areas: boolean; onAreas: (on: boolean) => void }

/** What is behind the number, for those who ask. */
function Why({ play, setup, areas, onAreas }: WhyProps) {
  const list: Driver[] = drivers(setup, play.situation).slice(0, 4);
  const full = Math.max(FULL, ...list.map(({ points }) => Math.abs(points)));
  return (
    <details className={css.why}>
      <summary>Why {percent(setup, play)}%?</summary>
      <p className="muted">Points compared with an average throw</p>
      <ul className={css.drivers}>
        {list.map(({ key, label, points }) => (
          <li key={key}>
            <span>{label}</span>
            <span className={css.bar} aria-hidden="true"><i data-tone={points < 0 ? "defense" : "offense"} style={{ width: `${(Math.abs(points) / full) * 50}%` }} /></span>
            <strong>{signed(Math.round(points))}</strong>
          </li>
        ))}
      </ul>
      <p className="muted">{realText(setup, play)}</p>
      <label className={css.switch}><input type="checkbox" role="switch" checked={areas} onChange={(e) => onAreas(e.target.checked)} />Show the chance by area on the field</label>
    </details>
  );
}

function realText(setup: ThrowSetup, play: Play): string {
  const real = realThrows(setup, play.situation);
  if (!real) return "Too few real throws this deep to this side to compare with.";
  return `Real throws this deep to this side, on any route: ${real.throws.toLocaleString("en-US")}, ${Math.round((real.completed / real.throws) * 100)}% caught, ${count(Math.round(real.gain), "yard")} a catch.`;
}

const Similar = ({ plays, onOpen }: { plays: Play[]; onOpen: (play: Play) => void }) => (
  <section className={css.similar} aria-labelledby="similar-title">
    <h2 id="similar-title">Similar plays that swung a game</h2>
    <div>
      {plays.map((p) => (
        <button key={p.id} type="button" onClick={() => onOpen(p)}>
          <strong>{between(p)}</strong>
          <span>{capital(routeText(p))}, {p.offense}, {gameText(p)}</span>
          <span>{capital(resultText(p))}</span>
        </button>
      ))}
    </div>
  </section>
);

function About() {
  const { throws, right, always, widest, picked } = ACCURACY;
  const [first, last] = [Math.min(...SEASONS), Math.max(...SEASONS)];
  return (
    <details className={css.about}>
      <summary>How this works</summary>
      <ul>
        <li>
          <strong>The chance of a catch</strong> comes from {throws.toLocaleString("en-US")} real throws, and was tested on seasons it had not seen. Sorted into ten groups from hard to easy, the share that was
          caught was never more than {widest} points from what it said. One throw stays hard to call: going by the chance you would be right {Math.round(right)}% of the time, and by always saying "caught" {Math.round(always)}%.
        </li>
        <li>
          <strong>The chance of a pick</strong> comes from the same throws and was tested the same way. The share that was picked was never more than {picked.widest} points from what it said. Of two throws, one picked and one
          not, the picked one had the higher chance {Math.round(100 * picked.ranked)}% of the time. Few throws get above 10%, too few to test, so the page doesn't say how far.
        </li>
        <li>
          Both say what happened on throws like this one. That is no proof that changing one thing causes the difference, because teams pick a call for a reason. With a long time to throw, a deeper throw can even
          look easier. More rushers barely move the chance by themselves, because pressure and time are separate settings.
        </li>
        <li>
          <strong>How good the players are</strong> is not part of either chance. The passer's numbers and how often the defense played a coverage are there to compare. They count the regular season. "Situation" is the down,
          the field position, play action and whether the passer left the pocket.
        </li>
        <li><strong>The percentages beside the other choices</strong> are what the chance of a catch would become. Those on the field are the chance of the same throw to that area instead.</li>
        <li>
          <strong>Real throws this deep to this side</strong> are those of about the same depth, against the same kind of coverage (man or zone), and with or without pressure, as here. Throws into the end
          zone are only compared with each other.
        </li>
        <li>
          <strong>The picture</strong> shows the men who really played, each in the position he had in that game, such as left tackle or slot corner. It uses no player tracking data: the exact spots and the runs are made up to
          fit the route, the coverage and the timing. The separation is a rough estimate. It starts from the receiver's season average, or the league's if he had too few targets, and plays no part in the chance.
        </li>
        <li>
          <strong>The plays</strong> are from {first} to {last}. Each season has a dozen for each team, out of those that moved its chance to win the most, up or down. That chance is nflverse's estimate. The {last + 1} season
          isn't here yet, because its charting comes out after the season.
        </li>
        <li>
          <strong>The data</strong> is <a href="https://github.com/nflverse/nflverse-data">FTN Data via nflverse</a> (<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>)
          and <a href="https://github.com/nflverse/nflverse-data/releases">nflverse play-by-play</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>), joined and shortened here. The receivers' averages
          and the positions are the NFL's Next Gen Stats, and who plays on the left or the right is from depth charts.
        </li>
      </ul>
    </details>
  );
}
