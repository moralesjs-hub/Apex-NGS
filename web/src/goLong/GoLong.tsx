import { Gamepad2, Lock, LockOpen, X, Zap } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { loadHistoryTable, THROUGH } from "../history/load";
import { NICKNAMES } from "../teams";
import { Message } from "../ui/Message";
import css from "./GoLong.module.css";
import {
  type Answer, canSave, type CompletedGame, DAILY_LIMIT, DATA_THROUGH, eraLabel, gamesLeftToday, highestScore, isFinished, type Listed,
  loadPlayers, loadSet, loadUniqueSet, makeSearch, number, PERFECT, type Question, QUESTIONS, rankFor, saveAnswers, savedAnswers,
  saveDailyGame, SECONDS, seenQuestions, streak, THROWS, today, todayGames, total, yards,
} from "./game";
import { bonusSince, buildTeamDrive, readBlitzNflTeams } from "./teamBonus";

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
  return [game && game.day !== day ? undefined : game, () => setAttempt((n) => n + 1)];
}

const WELCOME_KEY = "apex-ngs.welcome-seen";
const WELCOME_STEPS = [
  {
    icon: Zap,
    title: "Welcome to Apex",
    text: "See what the box score misses across every NFL player, team, and season since 1999.",
  },
  {
    icon: Lock,
    title: "Play Go Long to unlock Apex",
    text: "Finish today's 10-question game first to open the whole site. The less obvious your answer, the farther you throw.",
  },
  {
    icon: Gamepad2,
    title: "Stats, fantasy, and Blitz inside",
    text: "Once unlocked, explore player stats, History, This week, Start/Sit, the 3D Simulator, and Blitz chat.",
  },
] as const;

function hasSeenWelcome(): boolean {
  try {
    return !canSave() || window.localStorage.getItem(WELCOME_KEY) === "1";
  } catch {
    return true;
  }
}

function markWelcomeSeen(): void {
  try {
    window.localStorage.setItem(WELCOME_KEY, "1");
  } catch {
    // Storage unavailable.
  }
}

/** First-visit interactive introduction modal shown over the Go Long gate. */
function WelcomeDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = WELCOME_STEPS[step]!;
  const Icon = current.icon;
  const last = step === WELCOME_STEPS.length - 1;

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    return () => { if (el.open && typeof el.close === "function") el.close(); };
  }, []);

  const done = () => {
    markWelcomeSeen();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      className={css.welcome}
      aria-labelledby="welcome-title"
      onCancel={(e) => { e.preventDefault(); done(); }}
    >
      <div className={css.welcomeTop}>
        <span className="muted">{step + 1} of {WELCOME_STEPS.length}</span>
        <button type="button" className={css.welcomeClose} aria-label="Close introduction" onClick={done}>
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className={css.welcomeIcon}>
        <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
      </div>
      <h2 id="welcome-title">{current.title}</h2>
      <p className="muted">{current.text}</p>
      <div className={css.dots} role="tablist" aria-label="Introduction steps">
        {WELCOME_STEPS.map((item, i) => (
          <button
            key={item.title}
            type="button"
            role="tab"
            aria-selected={i === step}
            aria-label={`Step ${i + 1}: ${item.title}`}
            data-active={i === step || undefined}
            onClick={() => setStep(i)}
          />
        ))}
      </div>
      <div className={css.welcomeActions}>
        <button type="button" className="button" onClick={step === 0 ? done : () => setStep(step - 1)}>
          {step === 0 ? "Skip intro" : "Back"}
        </button>
        <button type="button" className="button primary" onClick={last ? done : () => setStep(step + 1)}>
          {last ? "Got it, let's play" : "Next"}
        </button>
      </div>
    </dialog>
  );
}

/** Stands in front of the whole site until today's first game is done. Never locks anyone out over a failed download. */
export function GoLongGate({ onEnter }: { onEnter: () => void }) {
  const [day] = useState(() => today());
  const [answers, setAnswers] = useState(() => savedAnswers(day));
  const [playing, setPlaying] = useState(false);
  const [showWelcome, setShowWelcome] = useState(() => savedAnswers(day).length === 0 && !hasSeenWelcome());
  const [game, retry] = useGame(day);
  useEffect(() => { document.title = "Go Long | Apex"; }, []);

  const unlocked = answers.length >= QUESTIONS && !playing;
  const enter = <button type="button" className={`button primary ${css.main}`} onClick={onEnter}>Enter Apex</button>;
  let body: ReactNode;
  if (game === null) {
    body = <><Message title="Today's game didn't load" onRetry={retry}>You can go on without it.</Message>{enter}</>;
  } else if (unlocked) {
    body = (
      <>
        <div className={css.lockCard} data-unlocked="true" role="status">
          <LockOpen size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>
            <strong>Apex is unlocked.</strong>{" "}
            <span className="muted">Enter now to explore every stat, fantasy tool, and Blitz.</span>
          </span>
        </div>
        <Result answers={answers} questions={game?.questions} day={day} gameNumber={1}>{enter}</Result>
      </>
    );
  } else if (!playing) {
    body = (
      <Intro title={`${answers.length ? "Finish" : "Play"} today's Go Long to enter Apex`} started={answers.length} ready={!!game} onStart={() => setPlaying(true)}>
        <div className={css.lockCard} role="note">
          <Lock size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>
            <strong>Apex is locked until you finish today's Go Long.</strong>{" "}
            <span className="muted">Complete all {QUESTIONS} questions to unlock the app.</span>
          </span>
        </div>
      </Intro>
    );
  } else {
    body = game && (
      <Game
        game={game} from={answers}
        onAnswer={(all) => { saveAnswers(day, all, game.questions); setAnswers(all); }}
        onDone={() => setPlaying(false)}
      />
    );
  }
  return (
    <main className={css.gate}>
      <div className={css.gateHead}>
        <div>
          <p className="brand"><img src="/favicon.svg" width="24" height="24" alt="" />Apex</p>
          <p className="muted">See what the box score misses in the NFL</p>
        </div>
        {game !== null && (
          <span className={css.lockBadge} data-unlocked={unlocked || undefined} aria-label={unlocked ? "Apex unlocked" : "Apex locked"}>
            {unlocked ? <LockOpen size={16} strokeWidth={1.75} aria-hidden="true" /> : <Lock size={16} strokeWidth={1.75} aria-hidden="true" />}
            <span>{unlocked ? "Unlocked" : "Locked"}</span>
          </span>
        )}
      </div>
      {body}
      {showWelcome && game !== null && !playing && answers.length === 0 && (
        <WelcomeDialog onClose={() => setShowWelcome(false)} />
      )}
    </main>
  );
}

/** The page in the menu: up to 3 daily games with no repeat questions, saved results, rankings, highest score, and Blitz team bonus drives. */
export function GoLong() {
  const [day] = useState(() => today());
  const [storageOn] = useState(() => canSave());
  const [games, setGames] = useState<CompletedGame[]>(() => todayGames(day));
  const [sessionSeen, setSessionSeen] = useState<string[]>([]);
  const [active, setActive] = useState<Loaded | null>(null);
  const [activeBonus, setActiveBonus] = useState<string | null>(null);
  const [bonusRun, setBonusRun] = useState(0);
  const [loadingExtra, setLoadingExtra] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingTeam, setLoadingTeam] = useState<string | null>(null);
  const [bonusError, setBonusError] = useState<string | null>(null);
  const [blitzTeams, setBlitzTeams] = useState<string[]>(() => readBlitzNflTeams());
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [latest, setLatest] = useState<{ answers: Answer[]; questions: Question[]; number: number; bonus?: string } | null>(null);
  const [defaultGame, retry] = useGame(day);
  const left = storageOn ? gamesLeftToday(day) : Math.max(0, DAILY_LIMIT - games.length);
  const best = Math.max(highestScore(day), ...games.map((g) => g.score));

  useEffect(() => {
    const sync = () => setBlitzTeams(readBlitzNflTeams());
    window.addEventListener("focus", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const startNext = async () => {
    if (left <= 0) return;
    setLoadError(null);
    setBonusError(null);
    setLoadingExtra(true);
    try {
      const [players, questions] = await Promise.all([loadPlayers(), loadUniqueSet(day, storageOn ? seenQuestions() : sessionSeen)]);
      setAnswers([]);
      setLatest(null);
      setActiveBonus(null);
      setActive({ day, questions, players });
    } catch {
      setLoadError("The next game didn't load. Try again.");
    } finally {
      setLoadingExtra(false);
    }
  };

  const startBonus = async (teamCode: string) => {
    setLoadError(null);
    setBonusError(null);
    setLoadingTeam(teamCode);
    try {
      const [goPlayers, players, qb, rb, wr] = await Promise.all([
        loadPlayers(),
        loadHistoryTable("players"),
        loadHistoryTable("qb"),
        loadHistoryTable("rb"),
        loadHistoryTable("wr"),
      ]);
      const questions = buildTeamDrive(teamCode, goPlayers, { players, qb, rb, wr });
      if (questions.length < QUESTIONS) {
        setBonusError(`Could not build a full 10-question bonus drive for the ${NICKNAMES[teamCode]}.`);
        return;
      }
      setAnswers([]);
      setLatest(null);
      setActiveBonus(teamCode);
      setBonusRun((n) => n + 1);
      setActive({ day, questions, players: goPlayers });
    } catch {
      setBonusError("The franchise bonus data did not load. Try again.");
    } finally {
      setLoadingTeam(null);
    }
  };

  const bonusPanel = (
    <section className={css.bonus} aria-label="Franchise bonus">
      <h2>Franchise bonus</h2>
      {blitzTeams.length > 0 ? (
        <>
          <p className="muted">Challenge yourself on your My teams list from Blitz. Bonus drives do not count toward your {DAILY_LIMIT} daily games.</p>
          <div className={css.bonusList}>
            {blitzTeams.map((code) => {
              const since = bonusSince(code);
              const busy = loadingTeam === code;
              return (
                <button
                  key={code}
                  type="button"
                  className={`button ${css.quiet}`}
                  disabled={loadingTeam !== null || loadingExtra}
                  onClick={() => void startBonus(code)}
                >
                  {busy ? `Loading ${NICKNAMES[code]} bonus` : `Play ${NICKNAMES[code]} bonus (${since} to ${THROUGH})`}
                </button>
              );
            })}
          </div>
          {bonusError && <p className={css.miss} role="alert">{bonusError}</p>}
        </>
      ) : (
        <p className="muted">
          Want a bonus game for your team? Save an NFL team in <Link to="/blitz">My teams inside Blitz</Link>.
        </p>
      )}
    </section>
  );

  let body: ReactNode;
  if (defaultGame === null) {
    body = <Message title="The game didn't load" onRetry={retry} />;
  } else if (active) {
    const gameNum = games.length + 1;
    body = (
      <Game
        key={activeBonus ? `bonus-${activeBonus}-${bonusRun}` : `daily-${day}-${gameNum}`}
        game={active}
        from={[]}
        label={activeBonus ? `${NICKNAMES[activeBonus]} bonus` : undefined}
        onAnswer={setAnswers}
        onDone={() => {
          if (activeBonus) {
            setLatest({ answers, questions: active.questions, number: 0, bonus: activeBonus });
            setActiveBonus(null);
            setActive(null);
            return;
          }
          const nextNum = games.length + 1;
          const score = total(answers);
          const qTexts = active.questions.map((q) => q.text);
          const localGame: CompletedGame = {
            day,
            number: nextNum,
            answers: answers.slice(0, QUESTIONS),
            questions: qTexts,
            score,
            rank: rankFor(score).name,
          };
          const saved = storageOn ? saveDailyGame(day, answers, active.questions) : null;
          const refreshed = storageOn ? todayGames(day) : [...games, localGame].slice(0, DAILY_LIMIT);
          setGames(refreshed);
          if (!storageOn) setSessionSeen((prev) => [...new Set([...prev, ...qTexts])].slice(-250));
          setLatest({ answers, questions: active.questions, number: saved?.number ?? localGame.number });
          setActive(null);
        }}
      />
    );
  } else {
    const shownAnswers = latest?.answers ?? (isFinished(day) ? savedAnswers(day) : null);
    const shownQuestions = latest?.questions ?? defaultGame?.questions;
    const shownNumber = latest?.number ?? (games.length > 0 ? games[0]!.number : 1);
    const action = (
      <>
        {left > 0 ? (
          <button type="button" className={`button primary ${css.main}`} disabled={loadingExtra || loadingTeam !== null} onClick={() => void startNext()}>
            {loadingExtra ? "Loading game" : games.length === 0 ? "Play game 1 of 3" : `Play game ${games.length + 1} of ${DAILY_LIMIT}`}
          </button>
        ) : (
          <p className={css.capNote}>You played all {DAILY_LIMIT} games today. The next {DAILY_LIMIT} arrive at midnight New York time.</p>
        )}
        {loadError && <p className={css.miss} role="alert">{loadError}</p>}
      </>
    );

    if (latest?.bonus && shownAnswers && shownAnswers.length >= QUESTIONS) {
      const code = latest.bonus;
      body = (
        <>
          <Result
            answers={shownAnswers}
            questions={shownQuestions}
            bonus={{ teamCode: code, since: bonusSince(code), last: THROUGH }}
          >
            <button type="button" className={`button primary ${css.main}`} disabled={loadingTeam !== null} onClick={() => void startBonus(code)}>
              {loadingTeam === code ? `Loading ${NICKNAMES[code]} bonus` : `Play ${NICKNAMES[code]} bonus again`}
            </button>
            <button type="button" className={`button ${css.quiet}`} onClick={() => setLatest(null)}>Back to daily Go Long</button>
          </Result>
          <SavedGames games={games} best={best} />
          {bonusPanel}
        </>
      );
    } else if (shownAnswers && shownAnswers.length >= QUESTIONS) {
      body = (
        <>
          <Result answers={shownAnswers} questions={shownQuestions} day={day} gameNumber={shownNumber} best={best} gamesCount={games.length} gamesLeft={left}>
            {action}
          </Result>
          <SavedGames games={games} best={best} />
          {bonusPanel}
        </>
      );
    } else {
      body = (
        <>
          <Intro started={0} ready={!loadingExtra && loadingTeam === null} onStart={() => void startNext()}>
            <p className="muted">{games.length} of {DAILY_LIMIT} daily games played.</p>
          </Intro>
          {loadError && <p className={css.miss} role="alert">{loadError}</p>}
          <SavedGames games={games} best={best} />
          {bonusPanel}
        </>
      );
    }
  }
  return (
    <div className={css.page} data-tour="go-long-game">
      {!storageOn && <p className={css.saveNote}>Saving is off in this browser, so progress only lasts for this visit.</p>}
      {body}
    </div>
  );
}

function SavedGames({ games, best }: { games: CompletedGame[]; best: number }) {
  if (games.length === 0) return null;
  const bestRank = rankFor(best);
  return (
    <section className={css.history} aria-label="Today's games">
      <div className={css.historyHead}>
        <h2>Today's games ({games.length} of {DAILY_LIMIT})</h2>
        <p className={css.best}>Highest score: <strong>{best.toLocaleString("en-US")} yards</strong> ({bestRank.name})</p>
      </div>
      <div className={css.savedList}>
        {games.map((g) => (
          <details key={`${g.day}-${g.number}`} className={css.savedCard} open={games.length === DAILY_LIMIT && g.number === games[games.length - 1]!.number}>
            <summary className={css.savedSummary}>
              <span><strong>Game {g.number}</strong> · {g.rank}</span>
              <b>{g.score.toLocaleString("en-US")} yd</b>
            </summary>
            <ul className={css.list}>
              {g.answers.map((a, i) => (
                <li key={i}>
                  <span>
                    {a.name ? <strong>{a.name}</strong> : <span className="muted">No answer</span>}
                    {g.questions[i] && <><br /><span className="muted">{g.questions[i]}</span></>}
                  </span>
                  <b>{yards(a)} yd</b>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

const EXAMPLE = [["Ja'Marr Chase", "A star everyone names", 10], ["Diontae Johnson", "Out of the league", 100]] as const;

function Intro({ title = "Go Long", started, ready, onStart, children }: { title?: string; started: number; ready: boolean; onStart: () => void; children?: ReactNode }) {
  return (
    <>
      <h1 className={css.title}>{title}</h1>
      <p>Name NFL players. The less obvious your answer, the farther you throw.</p>
      {children}
      <p className={css.years}>Mix of Next Gen Stats (since 2016) and All-time (since 1999) questions.</p>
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
        <li>Play up to {DAILY_LIMIT} games per day with no repeat questions.</li>
        <li>Only players out of the league can be a 100-yard Hail Mary.</li>
        <li>1,000 yards earns Icon status.</li>
      </ul>
      <button type="button" className={`button primary ${css.main}`} disabled={!ready} onClick={onStart}>
        {!ready ? "Loading" : started ? `Go on with question ${started + 1}` : "Start"}
      </button>
    </>
  );
}

const Bar = ({ part }: { part: number }) => (
  <div className={css.bar}><i style={{ transform: `scaleX(${Math.max(0, Math.min(1, part))})` }} /></div>
);

interface GameProps { game: Loaded; from: Answer[]; label?: string; onAnswer: (all: Answer[]) => void; onDone: () => void }

function Game({ game, from, label, onAnswer, onDone }: GameProps) {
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
        question={question} players={game.players} player={given.player} answer={answers[at]!} at={at} sum={total(answers)} label={label}
        onNext={() => (answers.length >= QUESTIONS ? onDone() : setGiven(null))}
      />
    );
  }
  return <Ask key={at} question={question} players={game.players} search={search} at={at} sum={total(answers)} label={label} onAnswer={answer} />;
}

interface AskProps {
  question: Question; players: Listed[]; search: (typed: string) => number[]; at: number; sum: number; label?: string; onAnswer: (player: number | null) => void;
}

function Ask({ question, players, search, at, sum, label, onAnswer }: AskProps) {
  const listId = useId();
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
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
  const activeIndex = found.length > 0 ? Math.min(active, found.length - 1) : -1;
  const guess = (player: number) => {
    if (question.tiers[player] !== undefined) return onAnswer(player);
    const close = number(question, player);
    setMiss(`Not ${players[player]![0]}. ${close ? `His best is ${close}. ` : ""}Try another.`);
    setTyped("");
    setActive(0);
    box.current?.focus();
  };

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (found.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % found.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + found.length) % found.length);
    } else if (e.key === "Escape") {
      setTyped("");
      setActive(0);
    }
  }

  return (
    <>
      <div className={css.top}><span>{at + 1} of {QUESTIONS}</span><span role="timer">{Math.ceil(left)} s</span><span>{sum} yards</span></div>
      <Bar part={left / SECONDS} />
      <p className={css.badge} data-ngs={question.ngs || undefined}>{label ? `${label} · ${eraLabel(question)}` : eraLabel(question)}</p>
      <h1>{question.text}</h1>
      <p className={css.years}>Only seasons from {question.since} to {question.last} count{question.minGames ? `. At least ${question.minGames} games played.` : ""}</p>
      <form onSubmit={(e) => { e.preventDefault(); if (activeIndex >= 0) guess(found[activeIndex]!); }}>
        <input
          ref={box}
          className={`input ${css.box}`}
          value={typed}
          onChange={(e) => { setTyped(e.target.value); setActive(0); }}
          onKeyDown={onKeyDown}
          placeholder="Type a player's name"
          aria-label="Player's name"
          aria-controls={found.length > 0 ? listId : undefined}
          aria-activedescendant={activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          aria-autocomplete="list"
          role="combobox"
          aria-expanded={found.length > 0}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="words"
          spellCheck={false}
          enterKeyHint="go"
        />
      </form>
      <p className={css.miss} role="status">{miss}</p>
      {found.length > 0 && (
        <div id={listId} role="listbox" aria-label="Matching players" className={css.found}>
          {found.map((i, idx) => (
            <button
              id={`${listId}-${idx}`}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              data-active={idx === activeIndex || undefined}
              key={i}
              onMouseEnter={() => setActive(idx)}
              onClick={() => guess(i)}
            >
              {players[i]![0]}<span className="muted">{players[i]![1]}</span>
            </button>
          ))}
        </div>
      )}
      {!found.length && typed.trim().length > 3 && <p className="muted" role="status">No player by that name since 1999.</p>}
      <button type="button" className={`button ${css.quiet}`} onClick={() => onAnswer(null)}>Skip</button>
      <p className="muted">{question.ngs && "Measured by chips in the pads and the ball. "}{label ? `Stats through ${question.last}.` : DATA_THROUGH}</p>
    </>
  );
}

interface RevealProps { question: Question; players: Listed[]; player: number | null; answer: Answer; at: number; sum: number; label?: string; onNext: () => void }

function Reveal({ question, players, player, answer, at, sum, label, onNext }: RevealProps) {
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus({ preventScroll: true }), []);
  const right = Object.keys(question.tiers).map(Number).sort((a, b) => question.tiers[b]! - question.tiers[a]! || b - a);
  const names = (list: number[]) => list.map((i) => players[i]![0]).join(", ");
  return (
    <>
      <div className={css.top}><span>{at + 1} of {QUESTIONS}</span><span>{sum} yards</span></div>
      <p className={css.badge} data-ngs={question.ngs || undefined}>{label ? `${label} · ${eraLabel(question)}` : eraLabel(question)}</p>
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

/** With a day, the score counts and can be shared. Bonus drives share cleanly without affecting daily play. */
function Result({ answers, questions, day, gameNumber = 1, best, gamesCount, gamesLeft, bonus, children }: {
  answers: Answer[]; questions: Question[] | undefined; day?: number; gameNumber?: number; best?: number; gamesCount?: number;
  gamesLeft?: number; bonus?: { teamCode: string; since: number; last: number }; children: ReactNode;
}) {
  const [copied, setCopied] = useState("");
  const sum = total(answers);
  const score = sum.toLocaleString("en-US");
  const rank = rankFor(sum);
  const days = day === undefined ? 0 : streak(day);
  const remaining = gamesLeft ?? (day === undefined ? 0 : gamesLeftToday(day));
  const teamName = bonus ? NICKNAMES[bonus.teamCode] : undefined;
  const copy = () => {
    const header = bonus
      ? `Go Long (${teamName} bonus, ${bonus.since} to ${bonus.last}): ${score} of 1,000 yards · ${rank.name}`
      : `Go Long #${day} (Game ${gameNumber}): ${score} of 1,000 yards · ${rank.name}`;
    const text = `${header}\n${answers.map(yards).join(", ")}\n${window.location.origin}`;
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setCopied("Copied"), () => setCopied("Your browser blocked copying"));
  };
  return (
    <>
      <p className="muted">{bonus ? `${teamName} bonus (${bonus.since} to ${bonus.last}) · You threw for` : day === undefined ? "In practice, you threw for" : `Game ${gameNumber} · Today you threw for`}</p>
      <h1 className={css.throw}>{score} yards</h1>
      <div className={css.rankBox}>
        <p className={css.rankName}>Rank: <strong>{rank.name}</strong></p>
        <p className="muted">{rank.note}</p>
      </div>
      <Bar part={sum / PERFECT} />
      <p className="muted">
        {sum >= PERFECT ? "A perfect 1,000-yard season." : `${(PERFECT - sum).toLocaleString("en-US")} short of Icon (1,000 yards).`}
        {bonus && ` Does not count toward your ${DAILY_LIMIT} daily games.`}
        {days > 1 && ` ${days} days in a row.`}
        {best !== undefined && best > sum && ` Highest score: ${best.toLocaleString("en-US")} yards.`}
        {gamesCount !== undefined && gamesCount > 0 && ` ${gamesCount} of ${DAILY_LIMIT} games played today.`}
      </p>
      <p className={css.throws} aria-hidden="true">{answers.map((a, i) => <i key={i} data-zero={yards(a) === 0 || undefined} style={{ height: `${yards(a)}%` }} />)}</p>
      {questions && !bonus && <Closer questions={questions} />}
      {children}
      {(day !== undefined || bonus) && <button type="button" className={`button ${css.quiet}`} onClick={copy}><span aria-live="polite">{copied || "Copy score to share"}</span></button>}
      <ul className={css.list}>
        {answers.map((a, i) => (
          <li key={i}>
            <span>
              {a.name ? <strong>{a.name}</strong> : <span className="muted">No answer</span>}
              <br />
              <span className="muted">{questions?.[i] ? `${eraLabel(questions[i]!)} · ${questions[i]!.text}` : ""}</span>
            </span>
            <b>{yards(a)} yd</b>
          </li>
        ))}
      </ul>
      {day !== undefined && !bonus && (
        <p className="muted">
          {remaining > 0
            ? remaining === 1
              ? `You can play game ${DAILY_LIMIT} today (plus a team bonus) on Go Long. The next ${DAILY_LIMIT} arrive at midnight New York time.`
              : `You can play games ${DAILY_LIMIT - remaining + 1} and ${DAILY_LIMIT} today (plus a team bonus) on Go Long. The next ${DAILY_LIMIT} arrive at midnight New York time.`
            : `The next ${DAILY_LIMIT} daily games arrive at midnight New York time.`}
        </p>
      )}
    </>
  );
}
