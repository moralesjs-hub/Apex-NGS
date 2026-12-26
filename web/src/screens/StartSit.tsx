import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError } from "../api";
import {
  askQuestion, readScoring, rememberScoring, SCORINGS, useFantasyPlayers, useFantasyStatus, usePick, useQuestionsLeft,
  useTrackRecord, utc,
  type FantasyPlayer, type FantasyStatus, type Pick, type Scoring,
} from "../fantasy";
import { useUrlState } from "../state";
import { Message } from "../ui/Message";
import { PlayerPicker } from "../ui/PlayerPicker";
import { StartSitAsk, type Exchange } from "./StartSitAsk";
import { StartSitPick } from "./StartSitPick";
import { StartSitRecord } from "./StartSitRecord";
import css from "./StartSit.module.css";

const MIN = 2;
const MAX = 4;
/** The API refuses longer earlier answers. */
const HISTORY_LENGTH = 1500;
const ORDINALS = ["one", "two", "three", "four"];

/** Close questions at each position. The first two where both players are in the list are offered. */
const EXAMPLES: [position: string, one: string, two: string][] = [
  ["WR", "Ja'Marr Chase", "Justin Jefferson"],
  ["RB", "Bijan Robinson", "Jahmyr Gibbs"],
  ["TE", "Trey McBride", "Brock Bowers"],
  ["QB", "Josh Allen", "Lamar Jackson"],
  ["WR", "CeeDee Lamb", "Amon-Ra St. Brown"],
];

/** Picker values in order, where "" is an empty picker. There are always two to four. */
export function parseSlots(param: string | null): string[] {
  const seen = new Set<string>();
  const slots = (param ?? "").split(",").slice(0, MAX).map((part) => {
    const id = part.trim();
    if (seen.has(id)) return "";
    seen.add(id);
    return id;
  });
  while (slots.length < MIN) slots.push("");
  return slots;
}

const writeSlots = (slots: string[]) => (slots.some(Boolean) ? slots.join(",") : null);

/** Choosing a player who is already in another picker trades places, so nobody appears twice. */
export function choose(slots: string[], index: number, id: string): string[] {
  return slots.map((old, i) => (i === index ? id : old === id ? slots[index]! : old));
}

export function findExamples(players: FantasyPlayer[]) {
  const find = (name: string, position: string) => {
    const found = players.filter((p) => p.player_name === name && p.position === position);
    return found.length === 1 ? found[0] : undefined;
  };
  return EXAMPLES.flatMap(([position, one, two]) => {
    const [a, b] = [find(one, position), find(two, position)];
    return a && b ? [[a, b] as const] : [];
  }).slice(0, 2);
}

const isStatus = (error: unknown, status: number) => error instanceof ApiError && error.status === status;

export function StartSit() {
  const { get, set } = useUrlState();
  const status = useFantasyStatus();
  const players = useFantasyPlayers();
  const questionsLeft = useQuestionsLeft();

  const slots = parseSlots(get("p"));
  const chosen = slots.filter(Boolean);
  const scoring = readScoring(get("scoring"));
  const askedWeek = /^\d+$/.test(get("week") ?? "") ? Number(get("week")) : null;
  const weeks = status.data?.weeks;
  const unknownWeek = askedWeek !== null && weeks !== undefined && !weeks.some((w) => w.week === askedWeek);
  const week = unknownWeek ? null : askedWeek;

  const pick = usePick(chosen, week, scoring);
  const record = useTrackRecord(scoring);

  // Pins what the visitor sees to the URL, so a shared link shows the same pick to someone who uses another scoring.
  const fresh = pick.data && !pick.isPlaceholderData ? pick.data : null;
  const pinWeek = fresh && askedWeek === null ? fresh.week : null;
  const pinScoring = fresh !== null && get("scoring") !== scoring;
  useEffect(() => {
    if (chosen.length >= MIN && (pinWeek !== null || pinScoring)) set({ scoring, ...(pinWeek !== null && { week: pinWeek }) });
  }, [chosen.length, pinWeek, pinScoring, scoring, set]);

  // On a phone the pick can be below the screen. Whoever just chose a player should see it.
  const answer = useRef<HTMLDivElement>(null);
  const chose = useRef(false);
  useEffect(() => {
    if (fresh && chose.current) {
      chose.current = false;
      answer.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [fresh]);

  // One thread for each set of players, week and scoring. An answer that arrives late still lands in its own.
  const [threads, setThreads] = useState<Record<string, Exchange[]>>({});
  const [limitMessage, setLimitMessage] = useState<string | null>(null);

  async function ask(question: string, about: Pick, retried?: number) {
    const key = threadKey(about);
    const id = Date.now();
    const answered = (threads[key] ?? []).flatMap((e) => (e.answer?.answer ? [{ question: e.question, answer: e.answer.answer.slice(0, HISTORY_LENGTH) }] : []));
    const put = (exchange: Exchange) =>
      setThreads((all) => ({ ...all, [key]: [...(all[key] ?? []).filter((e) => e.id !== id && e.id !== retried), exchange] }));
    put({ id, question });
    try {
      const answer = await askQuestion({
        question, player_ids: about.players.map((p) => p.player_id), week: about.week, scoring: about.scoring, history: answered.slice(-3),
      });
      put({ id, question, answer });
      questionsLeft.set(answer.questions_left);
    } catch (error) {
      const failure = error instanceof ApiError ? error : new ApiError("The question didn't go through.", 0);
      put({ id, question, error: failure });
      if (failure.status === 429) setLimitMessage(failure.message);
      questionsLeft.refresh();
    }
  }

  const queries = [status, players, pick, record];
  const retry = () => queries.filter((q) => q.isError).forEach((q) => void q.refetch());
  if (status.data?.loaded === false || queries.some((q) => q.data === undefined && isStatus(q.error, 503))) {
    return (
      <>
        <h1>Who should I start?</h1>
        <Message title="Fantasy data isn't loaded yet" onRetry={() => queries.forEach((q) => q.isEnabled && void q.refetch())}>
          If you run this site, load it with <code>python -m src.fantasy.ingest</code>, then try again.
        </Message>
      </>
    );
  }

  const replay = (week === null ? null : weeks?.find((w) => w.week === week)?.upcoming === false) ?? false;
  const seasons = record.data?.accuracy.seasons;
  const ready = chosen.length >= MIN;

  const trackRecord = record.data && <StartSitRecord record={record.data} season={status.data?.season} week={status.data?.week} />;

  let result: ReactNode;
  if (!ready) {
    result = (
      <p className={`panel ${css.invite}`}>
        {chosen.length === 0 ? "Choose two players above and the pick appears here." : "Choose one more player and the pick appears here."}
      </p>
    );
  } else if (pick.data) {
    const about = pick.data;
    result = (
      <div className={css.layout} aria-busy={pick.isPlaceholderData}>
        <StartSitPick ref={answer} pick={about} slots={slots} seasons={seasons} />
        {/* While another pick loads this is still about the last one, so it can't be used. */}
        <div className={css.beside} inert={pick.isPlaceholderData}>
          <StartSitAsk
            key={threadKey(about)}
            pick={about}
            thread={threads[threadKey(about)] ?? []}
            questions={status.data?.questions}
            limitMessage={limitMessage}
            onAsk={(question, retried) => void ask(question, about, retried)}
          />
          {trackRecord}
        </div>
      </div>
    );
  } else if (pick.error) {
    const temporary = pick.error instanceof ApiError && (pick.error.status === 0 || pick.error.status >= 500);
    result = (
      <Message title={pick.error.message} onRetry={temporary ? () => void pick.refetch() : undefined}>
        {temporary ? "The pick didn't load. Your players are still chosen." : "Choose another player or week above."}
      </Message>
    );
  } else {
    result = (
      <div className={`panel ${css.waiting}`} role="status" aria-busy="true">
        <p className={css.headline}>Working it out</p>
      </div>
    );
  }

  return (
    <>
      <header className={css.top}>
        <h1>Who should I start?</h1>
        <Settings
          status={status.data}
          week={week}
          scoring={scoring}
          onWeek={(next) => set({ week: next })}
          onScoring={(next) => { rememberScoring(next); set({ scoring: next }); }}
        />
      </header>
      {(replay || unknownWeek) && (
        <div className={css.notice}>
          {unknownWeek ? (
            <p>Week {askedWeek} isn't available, so this shows week {fresh?.week ?? status.data?.week}.</p>
          ) : (
            <p>
              <strong>Replay of week {week}.</strong> Those games are over. The pick uses only what came before them, and you can see what
              each player scored.
            </p>
          )}
          {replay && status.data?.week && status.data.week !== week && (
            <button type="button" className="button" onClick={() => set({ week: status.data.week })}>Go to week {status.data.week}</button>
          )}
        </div>
      )}
      {players.data ? (
        <Pickers players={players.data} slots={slots} onChange={(next) => { chose.current = true; set({ p: writeSlots(next) }); }} />
      ) : players.error ? (
        <Message title={players.error.message} onRetry={retry}>The list of players didn't load.</Message>
      ) : (
        <LoadingPickers slots={slots} />
      )}
      {result}
      {!(ready && pick.data) && trackRecord}
      <footer className={css.footer}>
        <p>
          {status.data?.updated_at && <>Data updated <time dateTime={status.data.updated_at}>{updated(status.data.updated_at)}</time>. </>}
          Injury news isn't live, so check who is inactive before kickoff.
        </p>
        <p>
          Data: <a href="https://github.com/nflverse">nflverse</a> and{" "}
          <a href="https://github.com/ffverse/ffopportunity">ffopportunity</a>
        </p>
      </footer>
    </>
  );
}

const threadKey = (pick: Pick) => [...pick.players.map((p) => p.player_id).sort(), pick.season, pick.week, pick.scoring].join();

const updated = (time: string) =>
  utc(time).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

interface SettingsProps {
  status: FantasyStatus | undefined;
  week: number | null;
  scoring: Scoring;
  onWeek: (week: number) => void;
  onScoring: (scoring: Scoring) => void;
}

function Settings({ status, week, scoring, onWeek, onScoring }: SettingsProps) {
  const value = week ?? status?.week ?? "";
  const option = ({ week: n }: { week: number }) => <option key={n} value={n}>Week {n}</option>;
  const past = status?.weeks.filter((w) => !w.upcoming).sort((a, b) => b.week - a.week) ?? [];
  const next = status?.weeks.filter((w) => w.upcoming) ?? [];
  return (
    <div className={css.settings}>
      <select className={`input ${css.week}`} aria-label="Week" value={value} disabled={!status} onChange={(e) => onWeek(Number(e.target.value))}>
        {!status && <option value={value}>{week ? `Week ${week}` : "This week"}</option>}
        {next.length > 0 && <optgroup label="Games to come">{next.map(option)}</optgroup>}
        {past.length > 0 && <optgroup label="Replays of past weeks">{past.map(option)}</optgroup>}
      </select>
      <div className={`segmented ${css.scoring}`} role="group" aria-label="Scoring">
        {SCORINGS.map((s) => (
          <button key={s.value} type="button" aria-pressed={s.value === scoring} onClick={() => onScoring(s.value)}>{s.label}</button>
        ))}
      </div>
    </div>
  );
}

interface PickersProps { players: FantasyPlayer[]; slots: string[]; onChange: (slots: string[]) => void }

function Pickers({ players, slots, onChange }: PickersProps) {
  const root = useRef<HTMLElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const wanted = useRef<{ to: "last" | "add"; when: number } | null>(null);

  // After adding, go to the new picker. After removing, the button that was pressed is gone.
  const resize = (next: string[], to: "last" | "add") => {
    wanted.current = { to, when: next.length };
    onChange(next);
  };
  useEffect(() => {
    if (wanted.current?.when !== slots.length) return;
    if (wanted.current.to === "last") [...root.current!.querySelectorAll<HTMLElement>("[role=combobox]")].at(-1)?.focus();
    else add.current?.focus();
    wanted.current = null;
  }, [slots.length]);

  // The picker shows and searches the team text, so the position goes there too.
  const [listed, setListed] = useState<{ from?: FantasyPlayer[]; list: FantasyPlayer[] }>({ list: [] });
  if (listed.from !== players) {
    setListed({ from: players, list: players.map((p) => ({ ...p, team: `${p.position}, ${p.team}` })) });
  }

  const nameOf = (id: string) => players.find((p) => p.player_id === id)?.player_name;
  const examples = slots.some(Boolean) ? [] : findExamples(players);

  return (
    <section ref={root} className={css.choose} aria-label="Players">
      <div className={css.pickers}>
        {slots.map((id, i) => (
          <div key={i} className={css.slot}>
            <PlayerPicker
              label={`Player ${ORDINALS[i]}`}
              tone={i === 0 ? "offense" : i === 1 ? "defense" : undefined}
              players={listed.list}
              value={id || undefined}
              onChange={(next) => onChange(choose(slots, i, next))}
            />
            {slots.length > MIN && (
              <button
                type="button"
                className={`button ${css.remove}`}
                aria-label={`Remove ${nameOf(id) ?? `player ${ORDINALS[i]}`}`}
                onClick={() => resize(slots.filter((_, at) => at !== i), "add")}
              >
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M1.5 1.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
        ))}
        {slots.length < MAX && slots.some(Boolean) && (
          <button ref={add} type="button" className="button" onClick={() => resize([...slots, ""], "last")}>
            Add another player
          </button>
        )}
      </div>
      {examples.length > 0 && (
        <div className={css.examples} role="group" aria-label="Examples">
          <span className="muted">Or try</span>
          {examples.map(([a, b]) => (
            <button key={a.player_id} type="button" className="button" onClick={() => onChange([a.player_id, b.player_id])}>
              {a.player_name} or {b.player_name}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** Same size as the real pickers, so nothing moves when the names arrive. */
function LoadingPickers({ slots }: { slots: string[] }) {
  return (
    <div className={css.pickers} role="status" aria-label="Loading players">
      {slots.map((_, i) => (
        <div key={i} className={css.placeholder} aria-hidden="true">
          <span>{i < 2 && <i className={css.key} data-tone={i === 0 ? "offense" : "defense"} />}Player {ORDINALS[i]}</span>
          <div className="input">Loading players</div>
        </div>
      ))}
      {slots.length < MAX && slots.some(Boolean) && <button type="button" className="button" disabled>Add another player</button>}
    </div>
  );
}
