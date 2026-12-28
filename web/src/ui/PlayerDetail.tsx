import type { UseQueryResult } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import type { Trend } from "../api";
import { MEASURES, signed } from "../measures";
import { useSeason } from "../state";
import css from "./PlayerDetail.module.css";
import type { Measure } from "./Scatter";
import { Stat } from "./Stat";
import { LAST_REGULAR_WEEK, TrendChart, type TrendPoint } from "./TrendChart";

/** A label that is tapped shows what it means in one line below the figures. */
export function Figures<T>({ row, measures }: { row: T; measures: Measure<T>[] }) {
  const id = useId();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = measures.find((m) => m.key === openKey);
  return (
    <div className={css.figures}>
      <dl className="stats">
        {measures.map((m) => (
          <Stat
            key={m.key}
            label={
              <button
                type="button"
                className={css.term}
                aria-expanded={m === open}
                aria-controls={m === open ? id : undefined}
                title={m.note}
                onClick={() => setOpenKey(m === open ? null : m.key)}
              >
                {m.label}
              </button>
            }
            value={m.format(m.value(row))}
            note={m.unit}
          />
        ))}
      </dl>
      {open && <p id={id} role="status" className={css.meaning}><b>{open.name}:</b> {open.note.charAt(0).toLowerCase() + open.note.slice(1)}.</p>}
    </div>
  );
}

interface Season { season: number; team: string }

/** The change between the figures as they are shown, so that it always adds up. A count has none, because a season may still be going on. */
function changeOf<T>(m: Measure<T>, now: T, before: T): string {
  const { kind, digits } = MEASURES[m.key]!;
  const shown = (row: T) => Number(m.value(row).toFixed(digits));
  return kind === "volume" ? "" : signed(shown(now) - shown(before), digits);
}

/** The same figures for every season he has. One season says nothing new, so it isn't shown. */
export function Seasons<W, T extends Season>({ query, measures }: { query: UseQueryResult<Trend<W, T>>; measures: Measure<T>[] }) {
  const shown = useSeason();
  // Stays open from one player to the next.
  const [open, setOpen] = useState(false);
  // Most players have several, so the page keeps their place and seldom jumps.
  if (query.isPending) return <div className={css.place} />;
  const seasons = query.data?.seasons ?? [];
  if (seasons.length < 2) return null;
  const at = seasons.findIndex((s) => s.season === shown);
  const [now, before] = [seasons[at], seasons[at + 1]];
  const moved = seasons.some((s) => s.team !== seasons[0]!.team);
  return (
    <details className={css.seasons} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Compare seasons</summary>
      <table>
        <thead>
          <tr>
            <td />
            {seasons.map((s) => <th key={s.season} scope="col" data-shown={s === now || undefined}>{s.season}{moved && <small>{s.team}</small>}</th>)}
            {now && before && <th scope="col">Since {before.season}</th>}
          </tr>
        </thead>
        <tbody>
          {measures.map((m) => (
            <tr key={m.key}>
              <th scope="row">{m.label}</th>
              {seasons.map((s) => <td key={s.season} data-shown={s === now || undefined}>{m.format(m.value(s))}</td>)}
              {now && before && <td>{changeOf(m, now, before)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

interface WeeklyProps<W, T> {
  title: string;
  query: UseQueryResult<Trend<W, T>>;
  toPoint: (week: W) => TrendPoint;
  measure: Measure<T>;
  row: T;
  /** What a week needs enough of to be listed. Without it, every game is. */
  volume?: string;
}

export function Weekly<W, T>({ title, query, toPoint, measure, row, volume }: WeeklyProps<W, T>) {
  const points = query.data?.weeks.map(toPoint) ?? [];
  const playoffs = points.some((p) => p.week > LAST_REGULAR_WEEK && p.value !== null);
  return (
    <section className={css.weekly}>
      <h3>{title}</h3>
      {query.isPending ? (
        <p className={css.wait} role="status">Loading weeks</p>
      ) : query.isError && !query.data ? (
        <div className="row" role="alert">
          <span className="muted">{query.error.message}</span>
          <button type="button" className="button" onClick={() => void query.refetch()}>Try again</button>
        </div>
      ) : points.every((p) => p.value === null) ? (
        <p className="muted">{volume ? `No single week had enough ${volume} to be listed.` : "No games to show yet."}</p>
      ) : (
        <>
          <TrendChart
            points={points}
            label={`${title}. Arrow keys move between weeks.`}
            format={(value) => measure.format(value) + (measure.unit ? ` ${measure.unit}` : "")}
            average={measure.value(row)}
          />
          <p className={css.note}>
            By week. The dashed line is the season average{playoffs && ", which leaves out the playoffs"}. Gaps are weeks not played{volume && ` or with too few ${volume}`}.
          </p>
        </>
      )}
    </section>
  );
}

/** The long report, for whoever wants to read on. It loads once it is opened. */
export function ReportFold({ children }: { children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
      <summary>Scouting report by Blitz</summary>
      {opened && children}
    </details>
  );
}
