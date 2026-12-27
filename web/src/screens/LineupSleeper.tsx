import { useId, useRef, useState } from "react";
import { formatPoints, type PickPlayer } from "../fantasy";
import type { Lineup } from "../lineup";
import {
  describeLeague, findLeagues, findUser, gainOver, leagueLink, type Change, type SleeperLeague, type SleeperTeam, type SleeperUser, type Synced,
} from "../sleeper";
import { statusNote } from "./StartSitPick";
import css from "./LineupSleeper.module.css";

const sentence = (error: unknown) => (error instanceof Error ? error.message : "That didn't work. Try again.");

interface FormProps {
  season: number;
  synced: Synced | null;
  /** Whether there is no roster yet, so this is the first thing to do. */
  first: boolean;
  onImport: (user: SleeperUser, league: SleeperLeague, leagues: SleeperLeague[]) => Promise<void>;
}

/** Username, then league. With a single league the second step is skipped. */
export function SleeperForm({ season, synced, first, onImport }: FormProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(synced?.user.name ?? "");
  const [user, setUser] = useState<SleeperUser | null>(null);
  const [leagues, setLeagues] = useState<SleeperLeague[] | null>(null);
  /** What is loading: the leagues, or the league with this id. */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function run(what: string, work: () => Promise<void>) {
    if (busy !== null) return;
    setBusy(what);
    setError(null);
    try {
      await work();
    } catch (problem) {
      setError(sentence(problem));
    } finally {
      setBusy(null);
    }
  }

  const find = () => run("leagues", async () => {
    const found = await findUser(name);
    const list = await findLeagues(found, season);
    setUser(found);
    setLeagues(list);
    if (list.length === 1) await onImport(found, list[0]!, list);
  });

  if (!open) {
    return (
      <div className={css.start}>
        <button type="button" className={`button ${first ? "primary" : ""}`} onClick={() => { setOpen(true); }}>
          {synced && !first ? "Choose another Sleeper league" : "Get my team from Sleeper"}
        </button>
        {first && <p className="muted">You only need your username. No password.</p>}
      </div>
    );
  }
  return (
    <div className={css.form}>
      <form onSubmit={(e) => { e.preventDefault(); input.current?.focus(); void find(); }}>
        <label htmlFor={id}>Your Sleeper username</label>
        <div className={css.ask}>
          <input
            ref={input}
            id={id}
            className="input"
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={60}
            // Another name typed now would not be the one that is being looked up.
            readOnly={busy !== null}
            aria-invalid={error !== null || undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            value={name}
            onChange={(e) => { setName(e.target.value); setLeagues(null); setError(null); }}
          />
          <button type="submit" className={`button ${leagues ? "" : "primary"}`} aria-disabled={busy !== null || undefined}>{busy === "leagues" ? "Looking" : "Find my leagues"}</button>
        </div>
      </form>
      <p role="status" className="sr-only">
        {busy === "leagues" ? "Looking for your leagues." : busy ? "Loading your team." : leagues && leagues.length > 1 ? `${leagues.length} leagues found. Choose one.` : ""}
      </p>
      {error && <p id={`${id}-error`} role="alert" className={css.error}>{error}</p>}
      {leagues && user && (leagues.length > 1 || error) && (
        <div role="group" aria-labelledby={`${id}-pick`} className={css.leagues}>
          <p id={`${id}-pick`}><b>Which league?</b></p>
          {leagues.map((league) => (
            <button key={league.league_id} type="button" className={css.league} aria-disabled={busy !== null || undefined} onClick={() => void run(league.league_id, () => onImport(user, league, leagues))}>
              <span><b>{league.name}</b><span>{describeLeague(league)}</span></span>
              <span className={css.go}>{busy === league.league_id ? "Loading" : <Arrow />}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const Arrow = () => (
  <svg width="8" height="14" viewBox="0 0 8 14" aria-hidden="true">
    <path d="M1.5 1.5 6.5 7l-5 5.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

interface BarProps {
  synced: Synced;
  /** Every league of this visitor. */
  leagues: SleeperLeague[];
  inSync: boolean;
  checking: boolean;
  /** The id of the league that is on its way. */
  switching: string | null;
  error: string | null;
  onCheck: () => void;
  onSwitch: (league: SleeperLeague) => void;
  /** On a phone, where the roster is closed. */
  onEdit?: () => void;
}

/** Which team this is and how fresh, with a way to read it again. */
export function SleeperBar({ synced, leagues, inSync, checking, switching, error, onCheck, onSwitch, onEdit }: BarProps) {
  const time = new Date(synced.at);
  const today = time.toDateString() === new Date().toDateString();
  const when = time.toLocaleString(undefined, { ...(today ? {} : { weekday: "short" }), hour: "numeric", minute: "2-digit" });
  const notes = [...synced.league.notes, ...synced.notes];
  const options = leagues.some((l) => l.league_id === synced.league.league_id) ? leagues : [synced.league, ...leagues];
  return (
    <div className={css.bar}>
      <div className={css.barRow}>
        <div className={css.team}>
          {options.length > 1 ? (
            <select
              className={css.switch}
              aria-label="Sleeper league"
              value={switching ?? synced.league.league_id}
              onChange={(e) => onSwitch(options.find((l) => l.league_id === e.target.value)!)}
            >
              {options.map((l) => (
                <option key={l.league_id} value={l.league_id}>{options.some((o) => o !== l && o.name === l.name) ? `${l.name} (${describeLeague(l)})` : l.name}</option>
              ))}
            </select>
          ) : <b>{synced.league.name}</b>}
          <span>
            <span role="status">{switching ? "Loading your team" : checking ? "Checking Sleeper" : inSync ? `From Sleeper, checked ${when}` : "The roster or lineup spots here aren't the ones in Sleeper."}</span>{" "}
            {inSync && <button type="button" className={css.again} aria-disabled={checking || undefined} onClick={onCheck}>Check again</button>}
          </span>
        </div>
        {!inSync && <button type="button" className="button" aria-disabled={checking || undefined} onClick={onCheck}>Use my Sleeper team</button>}
        {inSync && onEdit && <button type="button" className="button" onClick={onEdit}>Edit roster</button>}
      </div>
      {error && <p role="alert" className={css.error}>{error}</p>}
      {inSync && notes.length > 0 && (
        <details>
          <summary>{notes.length === 1 ? "1 thing to know" : `${notes.length} things to know`} about this team</summary>
          <ul>{notes.map((note) => <li key={note}>{note}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

interface ChangesProps { lineup: Lineup; team: SleeperTeam & { league: SleeperLeague }; changes: Change[] }

/** The difference between the lineup in Sleeper and the best one, as a short list of things to do there. */
export function SleeperChanges({ lineup, team, changes }: ChangesProps) {
  const everyone = [...lineup.starters.flatMap((s) => s.player ?? []), ...lineup.bench];
  const find = (id: string) => everyone.find((p) => p.player_id === id)!;
  const gain = Math.round(gainOver(lineup, team) * 10) / 10;
  if (team.league.apart) return <p className={css.apart}>{team.league.apart}</p>;
  if (changes.length === 0) {
    return (
      <div className={css.changes} data-done>
        <p><Tick /> <b>Your Sleeper lineup is already the best one.</b></p>
        {team.unseen > 0 && <p className="muted">That leaves out {unseen(team.unseen)}, who {team.unseen === 1 ? "isn't" : "aren't"} in our data.</p>}
      </div>
    );
  }
  return (
    <section className={css.changes} aria-labelledby="changes-title">
      <h3 id="changes-title">
        {changes.length === 1 ? "1 change" : `${changes.length} changes`} to make in Sleeper
        {gain > 0 && team.unseen === 0 && <span className={css.gain}>+{formatPoints(gain)} projected</span>}
      </h3>
      <ul>
        {changes.map(({ start, bench }) => (
          <li key={start ?? bench}>
            {start ? <Side word="Start" player={find(start)} /> : <Side word="Bench" player={find(bench!)} />}
            {!start ? <p className="muted">{statusNote(find(bench!)) ?? "Can't start"}. Nobody else on your roster fits, so look for a replacement.</p>
              : bench ? <Side word="Bench" player={find(bench)} />
              : <p className="muted">{team.unseen > 0 ? "Check who has this spot in Sleeper. It can be someone who isn't in our data." : "An open spot, so nobody has to sit."}</p>}
            {start && team.reserve.includes(start) && <p className="muted">On injured reserve in Sleeper, so move {find(start).player_name} off it first.</p>}
          </li>
        ))}
      </ul>
      <a className="button" href={leagueLink(team.league.league_id)} target="_blank" rel="noreferrer">Open Sleeper<span className="sr-only"> in a new tab</span></a>
      <p className="muted">Make the changes there and come back. This list updates itself, though Sleeper can take a minute.</p>
    </section>
  );
}

const unseen = (n: number) => (n === 1 ? "one of your starters" : `${n} of your starters`);

function Side({ word, player }: { word: "Start" | "Bench"; player: PickPlayer }) {
  return (
    <p data-word={word}>
      <span className={css.word}>{word}</span>
      <b>{player.player_name}</b>
      <span className={css.worth}>{player.points === null ? "–" : formatPoints(player.points)}</span>
    </p>
  );
}

const Tick = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.5 8.5 6.5 12.5 13.5 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
