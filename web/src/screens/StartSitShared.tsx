import { useState } from "react";
import { ApiError } from "../api";
import { localTime, SCORINGS, type FantasyPlayer, type FantasyStatus, type PickPlayer, type Scoring, type Weather } from "../fantasy";
import { Message } from "../ui/Message";
import css from "./StartSit.module.css";

/** What Start/Sit and Lineup have in common. */

export const isStatus = (error: unknown, status: number) => error instanceof ApiError && error.status === status;

/** The week in the URL. When the data doesn't have it, `week` is null, which means the current one. */
export function askedFor(param: string | null, status: FantasyStatus | undefined) {
  const askedWeek = /^\d+$/.test(param ?? "") ? Number(param) : null;
  const unknown = askedWeek !== null && status !== undefined && !status.weeks.some((w) => w.week === askedWeek);
  return { askedWeek, unknown, week: unknown ? null : askedWeek };
}

/** Pickers show and search the team text, so the position goes there too. */
export function useListed(players: FantasyPlayer[]): FantasyPlayer[] {
  const [listed, setListed] = useState<{ from?: FantasyPlayer[]; list: FantasyPlayer[] }>({ list: [] });
  if (listed.from !== players) {
    setListed({ from: players, list: players.map((p) => ({ ...p, team: `${p.position}, ${p.team}` })) });
  }
  return listed.list;
}

interface SettingsProps {
  status: FantasyStatus | undefined;
  week: number | null;
  scoring: Scoring;
  onWeek: (week: number) => void;
  onScoring: (scoring: Scoring) => void;
}

export function Settings({ status, week, scoring, onWeek, onScoring }: SettingsProps) {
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

interface WeekNoticeProps {
  status: FantasyStatus | undefined;
  week: number | null;
  /** The week from the URL, when there is no such week. */
  unknown: number | null;
  /** The week on screen instead of the unknown one. */
  shown: number | undefined;
  subject: "pick" | "lineup";
  onWeek: (week: number) => void;
}

/** Says when the page shows a week that is over, or another week than the URL asks for. */
export function WeekNotice({ status, week, unknown, shown, subject, onWeek }: WeekNoticeProps) {
  const replay = week !== null && status?.weeks.find((w) => w.week === week)?.upcoming === false;
  if (!replay && unknown === null) return null;
  return (
    <div className={css.notice}>
      {unknown !== null ? (
        <p>Week {unknown} isn't available, so this shows week {shown ?? status?.week}.</p>
      ) : (
        <p>
          <strong>Replay of week {week}.</strong> Those games are over. The {subject} uses only what came before them, and you can see what
          each player scored.
        </p>
      )}
      {replay && status?.week && status.week !== week && (
        <button type="button" className="button" onClick={() => { onWeek(status.week!); document.querySelector<HTMLElement>(`.${css.week}`)?.focus(); }}>Go to week {status.week}</button>
      )}
    </div>
  );
}

export function NotLoaded({ onRetry }: { onRetry: () => void }) {
  return (
    <Message title="Fantasy data isn't loaded yet" onRetry={onRetry}>
      If you run this site, load it with <code>python -m src.fantasy.ingest</code>, then try again.
    </Message>
  );
}

/** What the weather warnings on screen mean for the projections. */
export function WeatherNote({ players, weather }: { players: PickPlayer[]; weather: Weather }) {
  const known = players.map(weather.of).filter((game) => game !== undefined);
  const shown = known.filter((game) => game !== null);
  if (known.length === 0) return null;
  if (shown.length === 0) return <p className={css.weatherNote}>No strong wind, rain, snow or deep cold in the forecast for the outdoor games.</p>;
  return (
    <div className={css.weatherNote}>
      <p>The projections don't include the weather.</p>
      {shown.some((game) => game.windy) && (
        <details>
          <summary>What wind does to scoring</summary>
          <p>
            In games since 2012 with wind of 15 mph or more, quarterbacks scored about 1.8 points less than in calm ones, compared with their own
            averages. Receivers and tight ends scored about 0.7 less, and running backs about the same (half PPR). So it can settle a close call, but not much more.
          </p>
        </details>
      )}
    </div>
  );
}

export function DataFooter({ updatedAt }: { updatedAt: string | null | undefined }) {
  return (
    <footer className={css.footer}>
      <p>
        {updatedAt && <>Data updated <time dateTime={updatedAt}>{localTime(updatedAt)}</time>. </>}
        Injury news isn't live, so check who is inactive before kickoff.
      </p>
      <p>
        Data: <a href="https://github.com/nflverse">nflverse</a> and{" "}
        <a href="https://github.com/ffverse/ffopportunity">ffopportunity</a>. Weather: <a href="https://open-meteo.com/">Open-Meteo</a>
      </p>
    </footer>
  );
}

export const Cross = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M1.5 1.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
  </svg>
);
