import { Check, X } from "lucide-react";
import { Component, type MouseEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { PlayClock } from "../simulator/clock";
import model from "../simulator/data/model.json";
import { lastName } from "../simulator/field3d/names";
import { computerSays, ending, hasLanded, LAST, PLAYS, playsOf, type Progress, readState, roundFrom, save, seasonOf, shareText, type Side, START, step } from "../simulator/game";
import { guessing } from "../simulator/guess";
import { harderThan, loadPlays, odds, passerRecord } from "../simulator/model";
import { Modes, type ModesProps } from "../simulator/Modes";
import { OddsBar } from "../simulator/OddsBar";
import { Stage } from "../simulator/Stage";
import type { Play } from "../simulator/types";
import { count, gameText, HARD, winningText } from "../simulator/words";
import { screenLink, useUrlState } from "../state";
import { NICKNAMES } from "../teams";
import { Message } from "../ui/Message";
import css from "./CaughtOrPicked.module.css";

/** What the visitor did so far. The page keeps it, so that it is still there after a look at the other part, and the browser does until another visit. */
export function useGame() {
  const [state, move] = useReducer(step, null, readState);
  const [clock] = useState(() => new PlayClock());
  /** The play that the clock was last set for. */
  const onClock = useRef("");
  const kept = useRef(state);
  useEffect(() => {
    if (kept.current !== state) save(state);
    kept.current = state;
  }, [state]);
  return { /** The round to play next, from 1 on. */ next: state.saved.next ?? 1, ...state, move, clock, onClock };
}
export type Game = ReturnType<typeof useGame>;

/** Seconds. The clock only runs while the field is on screen and drawn. Without that, the ball lands this much later by itself. */
const GRACE = 1;
/** Milliseconds. What a button does changes in place, so after each change a tap does nothing for this long. Otherwise the second of a double tap would. */
const REST = 600;
const stillPreferred = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Asking again for a file that didn't load can get the same answer from the browser's memory, and after an update of the site the file is gone. */
const reload = () => window.location.reload();

/* What is said about a play. */
const passerOf = (play: Play) => play.attackers[play.passer]!.name;
const targetOf = (play: Play) => play.attackers[play.target]!.name;
const placeText = ({ setup: { airYards }, situation: { yardsToEndZone } }: Play) =>
  airYards >= yardsToEndZone ? "into the end zone" : airYards < 0 ? `${count(-airYards, "yard")} behind the line` : airYards === 0 ? "at the line" : `${count(airYards, "yard")} downfield`;
const ORDER = ["", "1st", "2nd", "3rd", "4th"];
function momentText({ quarter, clock, score: [own, other], offense, situation: { down, toGo, yardsToEndZone } }: Play) {
  const score = own === other ? `Tied ${own}-${other}` : `${NICKNAMES[offense]} ${own > other ? "lead" : "trail"} ${own}-${other}`;
  return `${ORDER[down]} and ${toGo >= yardsToEndZone ? "goal" : toGo}, ${quarter > 4 ? "overtime" : `${ORDER[quarter]} quarter`}, ${clock.replace(/^0(?=\d:)/, "")} left. ${score}.`;
}
/** How his other passes of about this depth went. With this one among them, "0 picked" would give it away. */
function recordText(play: Play) {
  const { depth, throws, caught, picked } = passerRecord(play, play.setup.airYards);
  const { complete, intercepted } = play.result;
  // The playoffs aren't counted in the first place.
  const own = Number(play.week <= 18);
  if (throws === own) return null;
  const name = lastName(passerOf(play));
  return `${name}'${name.endsWith("s") ? "" : "s"} other passes ${depth.startsWith("under") ? "" : "of "}${depth.replace("yd", "yards")} in ${play.season}: ` +
    `${caught - own * Number(complete)} of ${throws - own} caught, ${picked - own * Number(intercepted)} picked.`;
}
function endingText(play: Play) {
  const { interceptor, returned, yards, touchdown } = play.result;
  if (ending(play) === "picked") return `Picked${interceptor === null ? "" : ` by ${play.defenders[interceptor]!.name}`}${returned ? " for a touchdown" : ""}`;
  return `Caught by ${targetOf(play)}, ${yards === 0 ? "no gain" : yards < 0 ? `lost ${count(-yards, "yard")}` : count(yards, "yard")}${touchdown ? ", touchdown" : ""}`;
}
function shortEnding(play: Play) {
  const { interceptor, yards } = play.result;
  if (ending(play) === "caught") return `Caught, ${String(yards).replace("-", "−")} yd`;
  return interceptor === null ? "Picked" : `Picked by ${lastName(play.defenders[interceptor]!.name)}`;
}

/** The plays of a round. Undefined while they load, null if they didn't. */
function useRound(round: number): Play[] | null | undefined {
  const [loaded, setLoaded] = useState<{ round: number; plays: Play[] | null }>();
  useEffect(() => {
    let wanted = true;
    const show = (plays: Play[] | null) => { if (wanted) setLoaded({ round, plays }); };
    loadPlays(seasonOf(round)).then((all) => {
      const plays = playsOf(round).flatMap((id) => all.find((play) => play.id === id) ?? []);
      show(plays.length === PLAYS ? plays : null);
    }).catch(() => show(null));
    return () => { wanted = false; };
  }, [round]);
  return loaded?.round === round ? loaded.plays : undefined;
}

/** What the parts below share: whether a tap comes too soon after the last change, and whether a button has just led here, so that the focus follows. */
interface Shared { game: Game; round: number; progress: Progress; resting: () => boolean; led: RefObject<boolean> }

/** A real pass stops at the throw, and the visitor says how it ended. Five of them are a round. */
export function CaughtOrPicked({ game, modes }: { game: Game; modes: ModesProps }) {
  const { get, set } = useUrlState();
  const asked = get("round");
  const round = roundFrom(asked) ?? game.next;
  useEffect(() => { if (asked !== String(round)) set({ round }); }, [asked, round, set]);
  const progress = game.rounds[round] ?? START;
  const plays = useRound(round);
  // The 3D library doesn't have to wait for the plays.
  useEffect(() => { import("../simulator/Field3D").catch(() => {}); }, []);

  const resting = useRef(false);
  const screen = `${round} ${progress.at} ${hasLanded(progress)}`;
  const last = useRef(screen);
  useLayoutEffect(() => {
    if (last.current === screen) return;
    last.current = screen;
    resting.current = true;
    // Not by looking at the time of a tap: a phone that is busy with the change only passes it on when that is done.
    const timer = setTimeout(() => { resting.current = false; }, REST);
    return () => clearTimeout(timer);
  }, [screen]);
  const led = useRef(false);
  const shared: Shared = { game, round, progress, led, resting: () => resting.current };

  const start = () => {
    led.current = true;
    game.move({ does: "start", round: game.next });
    set({ round: game.next });
    window.scrollTo(0, 0);
  };
  const { streak } = game.saved;
  return (
    <div className={css.game}>
      <Modes {...modes}>
        <div className={css.round}>
          <h2>Round {round}</h2>
          <Dots progress={progress} />
          {streak > 1 && progress.at < PLAYS && <p>{streak} in a row</p>}
        </div>
      </Modes>
      {plays === null ? (
        <Message title={`Round ${round} didn't load`} onRetry={reload}>Check your connection.</Message>
      ) : plays && progress.at >= PLAYS ? (
        <Score {...shared} plays={plays} onStart={start} />
      ) : (
        <Ask {...shared} plays={plays} />
      )}
    </div>
  );
}

function Dots({ progress: { at, right } }: { progress: Progress }) {
  const said = `${at < PLAYS ? `Play ${at + 1} of ${PLAYS}` : "Finished"}, ${right.filter(Boolean).length} right`;
  return (
    <div className={css.dots} role="img" aria-label={said}>
      {Array.from({ length: PLAYS }, (_, i) => <i key={i} data-now={i === at || undefined} data-right={right[i] === undefined ? undefined : right[i] ? "yes" : "no"} />)}
    </div>
  );
}

type Moves = ReturnType<typeof guessing>;

/** What the field shows of a play. A phone takes longer than a frame to work that out, so the one after it is done while nothing moves. Null if it can't be. */
function useMoves(play: Play | undefined, after: Play | undefined, clock: PlayClock): Moves | null | undefined {
  const made = useRef(new Map<Play, Moves | null>());
  const make = (one: Play) => {
    if (!made.current.has(one)) {
      try { made.current.set(one, guessing(one)); } catch { made.current.set(one, null); }
    }
    return made.current.get(one)!;
  };
  useEffect(() => {
    if (!after) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      if (!clock.playing) timer = setTimeout(() => make(after), 200);
    };
    look();
    const stop = clock.subscribe(look);
    return () => { stop(); clearTimeout(timer); };
  }, [after, clock]);
  return play && make(play);
}

/** While the question is open the lines show no more than the throw itself. In the flight they would tell where everyone goes. */
const LINES = { asked: { zones: false, paths: true }, flying: { zones: false, paths: false } };

function Ask({ game, round, progress, plays, resting, led }: Shared & { plays: Play[] | undefined }) {
  const { move, clock, onClock } = game;
  const { at, guess } = progress;
  const landed = hasLanded(progress);
  const play = plays?.[at];
  const moves = useMoves(play, plays?.[at + 1], clock);

  // After a look at the other part the clock is still where it was. For another play it is set.
  useLayoutEffect(() => {
    const now = `${round} ${at}`;
    if (!moves || onClock.current === now) return;
    onClock.current = now;
    const { question, answer } = moves;
    clock.setEnd(guess ? answer.end : question.end);
    clock.seek(landed ? answer.end : guess || stillPreferred() ? question.end : 0);
    if (landed || (!guess && stillPreferred())) clock.pause(); else clock.play();
  }, [moves, round, at]);

  const flying = guess !== null && !landed;
  useEffect(() => {
    if (!flying || !play) return;
    const land = () => move({ does: "land", round, you: guess === ending(play), computer: computerSays(play) === ending(play) });
    if (!moves) return land();
    const { arrival } = moves.answer;
    let running = false;
    let late: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (clock.time >= arrival) return land();
      if (clock.playing === running) return;
      running = clock.playing;
      clearTimeout(late);
      // Whoever stops the ball has it stay there.
      if (running) late = setTimeout(() => clock.seek(arrival), (arrival - clock.time + GRACE) * 1000);
    };
    const stop = clock.subscribe(look);
    look();
    return () => { stop(); clearTimeout(late); };
  }, [flying, play, moves, round]);

  const box = useRef<HTMLDivElement>(null);
  // A small screen has room for all of it, but not with the menus above it.
  useEffect(() => { if (play) box.current!.scrollIntoView?.({ block: "nearest" }); }, [play, landed]);
  const question = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!play || !led.current) return;
    led.current = false;
    question.current?.focus({ preventScroll: true });
  }, [play]);
  const before = useRef(landed);
  useEffect(() => {
    if (landed && !before.current) next.current?.focus({ preventScroll: true });
    before.current = landed;
  }, [landed]);

  const say = (side: Side) => {
    if (guess || resting()) return;
    move({ does: "guess", round, side });
    if (!moves) return;
    clock.setEnd(moves.answer.end);
    if (stillPreferred()) { clock.pause(); clock.seek(moves.answer.arrival); } else clock.play();
  };
  const goOn = () => {
    if (resting()) return;
    led.current = true;
    move({ does: "go on", round });
  };

  const fresh = game.saved.plays === 0;
  const record = play && !fresh && recordText(play);
  return (
    <div className={css.ask} ref={box}>
      <div className={css.field}>
        {!play ? <Message title={`Loading round ${round}`} busy /> : !moves ? <Message title="This play can't be shown">You can still guess.</Message> : (
          <Picture of={play}>
            <Stage
              play={guess ? play : moves.asked} simulation={guess ? moves.answer : moves.question} clock={clock} zones={[]} layers={flying ? LINES.flying : LINES.asked} blind={!landed} close
              note="Real play, simulated movement"
              summary={`Simulated play on a football field. ${passerOf(play)} throws to ${targetOf(play)}, ${placeText(play)}, ${play.setup.side === "middle" ? "in" : "on"} the ${play.setup.side}.`}
            />
          </Picture>
        )}
      </div>
      <div className={css.facts}>
        {play && !landed && (
          <div ref={question} tabIndex={-1}>
            {fresh && <p className="muted">Real passes, stopped at the throw. Half were caught, half were picked. Can you beat the computer?</p>}
            <p className={css.throw}>{passerOf(play)} to {targetOf(play)}, {placeText(play)}{play.setup.pressure && ", under pressure"}</p>
            <p className="muted">{momentText(play)}</p>
            {record && <p className="muted">{record}</p>}
          </div>
        )}
        {/* Always there, so that a screen reader notices when it gets something to say. */}
        <div role="status">{play && landed && <Answer play={play} guess={guess!} />}</div>
      </div>
      {play && (
        <div className={css.buttons}>
          {landed ? (
            <>
              <OpenPlay play={play} resting={resting} className={css.change}>Change this play</OpenPlay>
              <button type="button" ref={next} className={css.next} onClick={goOn}>{at + 1 < PLAYS ? "Next play" : "See your score"}</button>
            </>
          ) : (
            <>
              <button type="button" data-side="caught" aria-disabled={flying} data-said={guess === "caught" || undefined} onClick={() => say("caught")}>Caught<span>{lastName(targetOf(play))} has it</span></button>
              <button type="button" data-side="picked" aria-disabled={flying} data-said={guess === "picked" || undefined} onClick={() => say("picked")}>Picked<span>the defense has it</span></button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** An error in the picture only takes the picture away, and the game goes on. The next play gets another try. */
class Picture extends Component<{ of: Play; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  componentDidUpdate(before: { of: Play }) { if (this.state.broken && before.of !== this.props.of) this.setState({ broken: false }); }
  render() { return this.state.broken ? <Message title="This play can't be shown">You can still guess.</Message> : this.props.children; }
}

function Answer({ play, guess }: { play: Play; guess: Side }) {
  const { setup, situation, season } = play;
  const side = ending(play);
  const harder = harderThan(setup, situation);
  const [you, computer] = [guess === side, computerSays(play) === side];
  const said = (right: boolean) => (right ? "right" : "wrong");
  return (
    <>
      <p className={css.ending} data-side={side}>
        {endingText(play)}<span className="sr-only">. You were {said(you)}, the computer was {said(computer)}.</span>
        <span aria-hidden="true"> <span><Mark right={you} />You</span> <span><Mark right={computer} />Computer</span></span>
      </p>
      <p className="muted">{season}, {gameText(play)}. {winningText(play)}.{side === "caught" && harder >= HARD && ` Harder than ${harder} of 100 catches.`}</p>
      <div className={css.odds}><p className="muted">In real games, throws like this are:</p><OddsBar odds={odds(setup, situation)} /></div>
    </>
  );
}
const Mark = ({ right }: { right: boolean }) => { const Sign = right ? Check : X; return <Sign size={18} strokeWidth={1.75} className={css.mark} aria-hidden="true" />; };

/** Into the simulator. This is a step in the history, and Back returns here. */
function OpenPlay({ play, resting, className, children }: { play: Play; resting: () => boolean; className?: string; children: ReactNode }) {
  const { search, pathname } = useLocation();
  const open = (event: MouseEvent) => { if (resting()) event.preventDefault(); else window.scrollTo(0, 0); };
  return <Link to={screenLink(search, pathname, { play: play.id })} className={className} preventScrollReset onClick={open}>{children}</Link>;
}

function Score({ game, round, progress: { right }, plays, resting, led, onStart }: Shared & { plays: Play[]; onStart: () => void }) {
  const [copied, setCopied] = useState("");
  const { next, saved } = game;
  const [mine, theirs] = [right.filter(Boolean).length, plays.filter((play) => computerSays(play) === ending(play)).length];
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (led.current) title.current?.focus({ preventScroll: true });
    led.current = false;
    window.scrollTo(0, 0);
  }, []);
  // The next round is from another season, and should open at once.
  useEffect(() => { loadPlays(seasonOf(next)).catch(() => {}); }, [next]);
  const copy = () => {
    // The clipboard is missing on pages without https.
    Promise.resolve().then(() => navigator.clipboard.writeText(shareText(round, right, theirs))).then(() => setCopied("Copied"), () => setCopied("Your browser blocked copying"));
  };
  return (
    <div className={css.score}>
      <div>
        <h2 ref={title} tabIndex={-1}>{mine} of {PLAYS}</h2>
        <p>{mine > theirs ? `You beat the computer, which got ${theirs}.` : `The computer got ${theirs}${mine === theirs ? " as well" : ""}.`}</p>
        {saved.plays > PLAYS && <p>So far you got {saved.you} of {saved.plays}, the computer {saved.computer}.</p>}
        {round === LAST && <p>That was the last round. They start again from 1.</p>}
      </div>
      <div className={css.buttons}>
        <button type="button" className={css.copy} onClick={() => { if (!resting()) copy(); }}>{copied || "Copy score to share"}</button>
        <button type="button" className={css.next} onClick={() => { if (!resting()) onStart(); }}>Play round {next}</button>
      </div>
      <p className="sr-only" role="status">{copied}</p>
      <ul>
        {plays.map((play, i) => (
          <li key={play.id}>
            <OpenPlay play={play} resting={resting}>
              <Mark right={right[i]!} /><span className="sr-only">{right[i] ? "Right:" : "Wrong:"}</span>
              <span>{lastName(passerOf(play))} to {lastName(targetOf(play))}</span>
              <b data-side={ending(play)}>{shortEnding(play)}</b>
            </OpenPlay>
          </li>
        ))}
      </ul>
      <p className="muted">The computer goes by the throw and doesn't know how it ended. Half of the passes here are picked, in real games about 1 in {Math.round(1 / model.rates.picked)}.</p>
    </div>
  );
}
