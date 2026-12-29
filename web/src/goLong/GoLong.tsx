import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Message } from "../ui/Message";
import css from "./GoLong.module.css";
import {
  type Answer, DATA_THROUGH, isFinished, type Listed, loadPlayers, loadSet, makeSearch, number, PERFECT, practiceDay, type Question,
  QUESTIONS, saveAnswers, savedAnswers, SECONDS, streak, THROWS, today, total, yards,
} from "./game";

interface Loaded { day: number; questions: Question[]; players: Listed[] }

/** Undefined while it loads, null if it didn't. */
function useGame(day: number): [Loaded | null | undefined, () => void] {
  const [game, setGame] = useState<Loaded | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let wanted = true;
    setGame(undefined);
    Promise.all([loadSet(day), loadPlayers()]).then(
      ([questions, players]) => { if (wanted) setGame({ day, questions, players }); },
      () => { if (wanted) setGame(null); },
    );
    return () => { wanted = false; };
  }, [day, attempt]);
  // The set of another day is still here while the next one loads.
  return [game && game.day !== day ? undefined : game, () => setAttempt((n) => n + 1)];
}

/** Stands in front of the whole site until today's game is done. Never locks anyone out over a failed download. */
export function GoLongGate({ onEnter }: { onEnter: () => void }) {
  const [day] = useState(() => today());
  const [answers, setAnswers] = useState(() => savedAnswers(day));
  const [playing, setPlaying] = useState(false);
  const [game, retry] = useGame(day);
  useEffect(() => { document.title = "Go Long | Apex"; }, []);

  const enter = <button type="button" className={`button primary ${css.main}`} onClick={onEnter}>Enter Apex</button>;
  let body: ReactNode;
  if (game === null) {
    body = <><Message title="Today's game didn't load" onRetry={retry}>You can go on without it.</Message>{enter}</>;
  } else if (answers.length >= QUESTIONS && !playing) {
    body = <Result answers={answers} questions={game?.questions} day={day}>{enter}</Result>;
  } else if (!playing) {
    body = (
      <Intro title={`${answers.length ? "Finish" : "Play"} today's Go Long to enter Apex`} started={answers.length} ready={!!game} onStart={() => setPlaying(true)} />
    );
  } else {
    body = game && (
      <Game
        game={game} from={answers}
        onAnswer={(all) => { saveAnswers(day, all); setAnswers(all); }}
        onDone={() => setPlaying(false)}
      />
    );
  }
  return (
    <main className={css.gate}>
      <div>
        <p className="brand"><img src="/favicon.svg" width="24" height="24" alt="" />Apex</p>
        <p className="muted">See what the box score misses in the NFL</p>
      </div>
      {body}
    </main>
  );
}

/** The page in the menu: today's result, and other sets for practice. Nothing here changes the day's score. */
export function GoLong() {
  const [day] = useState(() => today());
  const [practice, setPractice] = useState<number | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [playing, setPlaying] = useState(false);
  const [game, retry] = useGame(practice ?? day);
  const start = () => { setPractice((now) => { let next = practiceDay(day); while (next === now) next = practiceDay(day); return next; }); setAnswers([]); setPlaying(true); };

  let body: ReactNode;
  if (game === null) body = <Message title="The game didn't load" onRetry={retry} />;
  else if (playing) body = game ? <Game key={game.day} game={game} from={[]} onAnswer={setAnswers} onDone={() => setPlaying(false)} /> : <Message title="Loading" busy />;
  else {
    const again = <button type="button" className={`button primary ${css.main}`} onClick={start}>Practice with another set</button>;
    if (practice) body = <Result answers={answers} questions={game?.questions}>{again}</Result>;
    else if (isFinished(day)) body = <Result answers={savedAnswers(day)} questions={game?.questions} day={day}>{again}</Result>;
    else body = <Intro started={0} ready onStart={start}><p className="muted">This is a practice set.</p></Intro>;
  }
  return <div className={css.page} data-tour="go-long-game">{body}</div>;
}

const EXAMPLE = [["Ja'Marr Chase", "A star everyone names", 10], ["Diontae Johnson", "Out of the league", 100]] as const;

function Intro({ title = "Go Long", started, ready, onStart, children }: { title?: string; started: number; ready: boolean; onStart: () => void; children?: ReactNode }) {
  return (
    <>
      <h1 className={css.title}>{title}</h1>
      <p>Name NFL players. The less obvious your answer, the farther you throw.</p>
      {children}
      <p className={css.years}>Only seasons from 2016 on count.</p>
      <div className={css.example}>
        <p className="muted">For example</p>
        <p><strong>A player who caught 100 passes in a season</strong></p>
        {EXAMPLE.map(([name, why, far]) => (
          <div key={name}>
            <div className={css.thrown}><span><strong>{name}</strong><br /><span className="muted">{why}</span></span><b>{far} yards</b></div>
            <Bar part={far / 100} />
          </div>
        ))}
      </div>
      <ul className={css.rules}>
        <li>{QUESTIONS} questions, {SECONDS} seconds each. A wrong name costs only time.</li>
        <li>Only players out of the league can be a 100-yard Hail Mary.</li>
        <li>A perfect game is a 1,000-yard season.</li>
      </ul>
      <button type="button" className={`button primary ${css.main}`} disabled={!ready} onClick={onStart}>
        {!ready ? "Loading" : started ? `Go on with question ${started + 1}` : "Start"}
      </button>
    </>
  );
}

const Bar = ({ part }: { part: number }) => <div className={css.bar}><i style={{ width: `${part * 100}%` }} /></div>;

interface GameProps { game: Loaded; from: Answer[]; onAnswer: (all: Answer[]) => void; onDone: () => void }

function Game({ game, from, onAnswer, onDone }: GameProps) {
  const [answers, setAnswers] = useState(from);
  const [given, setGiven] = useState<{ player: number | null } | null>(null);
  const search = useMemo(() => makeSearch(game.players), [game.players]);
  const at = given ? answers.length - 1 : answers.length;
  const question = game.questions[at]!;
  useEffect(() => { window.scrollTo(0, 0); }, [at, given]);

  const answer = (player: number | null) => {
    const tier = player === null ? null : question.tiers[player]!;
    const all = [...answers, { name: player === null ? null : game.players[player]![0], tier }];
    setAnswers(all);
    setGiven({ player });
    onAnswer(all);
  };
  if (given) {
    return (
      <Reveal
        question={question} players={game.players} player={given.player} answer={answers[at]!} at={at} sum={total(answers)}
        onNext={() => (answers.length >= QUESTIONS ? onDone() : setGiven(null))}
      />
    );
  }
  return <Ask key={at} question={question} players={game.players} search={search} at={at} sum={total(answers)} onAnswer={answer} />;
}

interface AskProps {
  question: Question; players: Listed[]; search: (typed: string) => number[]; at: number; sum: number; onAnswer: (player: number | null) => void;
}

function Ask({ question, players, search, at, sum, onAnswer }: AskProps) {
  const [typed, setTyped] = useState("");
  const [miss, setMiss] = useState("");
  const [end] = useState(() => Date.now() + SECONDS * 1000);
  const [left, setLeft] = useState(SECONDS);
  const box = useRef<HTMLInputElement>(null);
  const latest = useRef(onAnswer);
  useEffect(() => { latest.current = onAnswer; });
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Math.max(0, (end - Date.now()) / 1000);
      setLeft(now);
      if (!now) { window.clearInterval(timer); latest.current(null); }
    }, 200);
    return () => window.clearInterval(timer);
  }, [end]);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);

  const found = useMemo(() => search(typed), [search, typed]);
  const guess = (player: number) => {
    if (question.tiers[player] !== undefined) return onAnswer(player);
    const close = number(question, player);
    setMiss(`Not ${players[player]![0]}. ${close ? `His best is ${close}. ` : ""}Try another.`);
    setTyped("");
    box.current?.focus();
  };
  return (
    <>
      <div className={css.top}><span>{at + 1} of {QUESTIONS}</span><span role="timer">{Math.ceil(left)} s</span><span>{sum} yards</span></div>
      <Bar part={left / SECONDS} />
      <h1>{question.text}</h1>
      <p className={css.years}>Only seasons from {question.since} to {question.last} count</p>
      <form onSubmit={(e) => { e.preventDefault(); if (found.length) guess(found[0]!); }}>
        <input
          ref={box} className={`input ${css.box}`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type a player's name"
          aria-label="Player's name" autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false} enterKeyHint="go"
        />
      </form>
      <p className={css.miss} role="status">{miss}</p>
      <div className={css.found}>
        {found.map((i) => (
          <button type="button" key={i} onClick={() => guess(i)}>{players[i]![0]}<span className="muted">{players[i]![1]}</span></button>
        ))}
        {!found.length && typed.trim().length > 3 && <p className="muted">No player by that name since 2016.</p>}
      </div>
      <button type="button" className={`button ${css.quiet}`} onClick={() => onAnswer(null)}>Skip</button>
      <p className="muted">{question.ngs && "This one uses Next Gen Stats, measured by chips in the pads and the ball. "}{DATA_THROUGH}</p>
    </>
  );
}

interface RevealProps { question: Question; players: Listed[]; player: number | null; answer: Answer; at: number; sum: number; onNext: () => void }

function Reveal({ question, players, player, answer, at, sum, onNext }: RevealProps) {
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus({ preventScroll: true }), []);
  // Longest throws first, and in each the least known first.
  const right = Object.keys(question.tiers).map(Number).sort((a, b) => question.tiers[b]! - question.tiers[a]! || b - a);
  const names = (list: number[]) => list.map((i) => players[i]![0]).join(", ");
  return (
    <>
      <div className={css.top}><span>{at + 1} of {QUESTIONS}</span><span>{sum} yards</span></div>
      <h1 className={answer.tier === null ? css.incomplete : css.throw}>{answer.tier === null ? "Incomplete" : THROWS[answer.tier]!.name}</h1>
      <p>{player === null ? "No answer this time." : <><strong>{answer.name}</strong>, {number(question, player)}. {yards(answer)} yards.</>}</p>
      <Throw far={yards(answer)} />
      <p><span className="muted">Deepest answers:</span> {names(right.slice(0, 3))}</p>
      <p><span className="muted">Too easy:</span> {names(right.slice(-3).reverse())}</p>
      <button type="button" ref={next} className={`button primary ${css.main}`} onClick={onNext}>{at + 1 < QUESTIONS ? "Next question" : "See your score"}</button>
      <details className={css.all}>
        <summary>All {right.length} right answers</summary>
        <ul>{right.map((i) => <li key={i}><span><strong>{players[i]![0]}</strong><br /><span className="muted">{number(question, i)}</span></span><b>{THROWS[question.tiers[i]!]!.yards}</b></li>)}</ul>
      </details>
    </>
  );
}

const x = (yard: number) => 30 + yard * 5.4;

/** The field, with the ball flying as far as the answer was worth. */
function Throw({ far }: { far: number }) {
  const path = useRef<SVGPathElement>(null);
  const ball = useRef<SVGEllipseElement>(null);
  useEffect(() => {
    // Test browsers can't measure a path.
    if (!far || !path.current?.getTotalLength || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const line = path.current;
    const length = line.getTotalLength();
    const begin = performance.now();
    let frame = requestAnimationFrame(function fly(now) {
      const done = Math.min(1, Math.max(0, (now - begin) / (500 + far * 9)));
      const to = line.getPointAtLength(length * done);
      const back = line.getPointAtLength(Math.max(0, length * done - 2));
      const turn = done > 0 && done < 1 ? (Math.atan2(to.y - back.y, to.x - back.x) * 180) / Math.PI : 0;
      ball.current?.setAttribute("transform", `translate(${to.x} ${to.y - 4}) rotate(${turn})`);
      if (done < 1) frame = requestAnimationFrame(fly);
    });
    return () => cancelAnimationFrame(frame);
  }, [far]);
  const high = Math.min(100, 22 + far * 0.8);
  return (
    <svg className={css.field} viewBox="0 0 600 170" role="img" aria-label={`The ball flies ${far} of 100 yards`}>
      <path className={css.ground} d={`${Array.from({ length: 11 }, (_, i) => `M${x(i * 10)} 128V${i % 5 ? 140 : 134}`).join("")}M30 134H570`} />
      {THROWS.map((t) => <text key={t.yards} x={x(t.yards)} y="160">{t.yards}</text>)}
      <path ref={path} className={css.arc} d={`M30 128Q${x(far / 2)} ${128 - high * 2} ${x(far)} 128`} />
      <ellipse ref={ball} className={css.ball} rx="11" ry="7" transform={`translate(${x(far)} 124)`} />
    </svg>
  );
}

/** The best answer to one of the questions about Next Gen Stats, which no box score has. */
function Closer({ questions }: { questions: Question[] }) {
  const [players, setPlayers] = useState<Listed[]>();
  useEffect(() => {
    let wanted = true;
    loadPlayers().then((list) => { if (wanted) setPlayers(list); }, () => {});
    return () => { wanted = false; };
  }, []);
  // In the others, a small number is the feat.
  const question = questions.find((q) => q.ngs && !q.text.includes(" under "));
  const best = question && Object.keys(question.best).map(Number).sort((a, b) => question.best[b]![0] - question.best[a]![0])[0];
  if (!players || !question || best === undefined) return null;
  return (
    <div className={css.closer}>
      <p className="muted">What the box score missed</p>
      <p><strong>{players[best]![0]}</strong>: {number(question, best)}. Nobody has had more since {question.since}.</p>
    </div>
  );
}

/** With a day, the score counts and can be shared. */
function Result({ answers, questions, day, children }: { answers: Answer[]; questions: Question[] | undefined; day?: number; children: ReactNode }) {
  const [copied, setCopied] = useState("");
  const sum = total(answers);
  const score = sum.toLocaleString("en-US");
  const days = day === undefined ? 0 : streak(day);
  const copy = () => {
    const text = `Go Long #${day}: ${score} of 1,000 yards\n${answers.map(yards).join(", ")}\n${window.location.origin}`;
    // The clipboard is missing on pages without https.
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setCopied("Copied"), () => setCopied("Your browser blocked copying"));
  };
  return (
    <>
      <p className="muted">{day === undefined ? "In practice, you threw for" : "Today you threw for"}</p>
      <h1 className={css.throw}>{score} yards</h1>
      <Bar part={sum / PERFECT} />
      <p className="muted">{sum >= PERFECT ? "A perfect 1,000-yard season." : `${(PERFECT - sum).toLocaleString("en-US")} short of a 1,000-yard season.`}{days > 1 && ` ${days} days in a row.`}</p>
      {/* The list below says the same in words. */}
      <p className={css.throws} aria-hidden="true">{answers.map((a, i) => <i key={i} style={{ height: `${yards(a)}%` }} />)}</p>
      {questions && <Closer questions={questions} />}
      {children}
      {day !== undefined && <button type="button" className={`button ${css.quiet}`} onClick={copy}><span aria-live="polite">{copied || "Copy score to share"}</span></button>}
      <ul className={css.list}>
        {answers.map((a, i) => (
          <li key={i}><span>{a.name ? <strong>{a.name}</strong> : <span className="muted">No answer</span>}<br /><span className="muted">{questions?.[i]?.text}</span></span><b>{yards(a)}</b></li>
        ))}
      </ul>
      {day !== undefined && <p className="muted">The next ten come at midnight New York time.</p>}
    </>
  );
}
