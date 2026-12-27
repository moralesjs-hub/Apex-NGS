import type { UseQueryResult } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { QuarterbackWeek, ReceiverWeek, Trend } from "../api";
import { MEASURES, signed } from "../measures";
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
  const id = useId();
  // Most players have several, so the page keeps their place and seldom jumps.
  if (query.isPending) return <div className={css.place} />;
  const seasons = query.data?.seasons ?? [];
  const [now, before] = seasons;
  if (!now || !before) return null;
  const moved = seasons.some((s) => s.team !== now.team);
  return (
    <section className={css.seasons} aria-labelledby={id}>
      <h3 id={id}>By season</h3>
      <table>
        <thead>
          <tr>
            <td />
            {seasons.map((s) => <th key={s.season} scope="col">{s.season}{moved && <small>{s.team}</small>}</th>)}
            <th scope="col">Since {before.season}</th>
          </tr>
        </thead>
        <tbody>
          {measures.map((m) => (
            <tr key={m.key}>
              <th scope="row">{m.label}</th>
              {seasons.map((s) => <td key={s.season}>{m.format(m.value(s))}</td>)}
              <td>{changeOf(m, now, before)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

interface WeeklyProps<W, T> {
  title: string;
  query: UseQueryResult<Trend<W, T>>;
  toPoint: (week: W) => TrendPoint;
  measure: Measure<T>;
  row: T;
  /** What a week needs enough of to be listed. */
  volume: string;
}

export function Weekly<W extends ReceiverWeek | QuarterbackWeek, T>({ title, query, toPoint, measure, row, volume }: WeeklyProps<W, T>) {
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
        <p className="muted">No single week had enough {volume} to be listed.</p>
      ) : (
        <>
          <TrendChart
            points={points}
            label={`${title}. Arrow keys move between weeks.`}
            format={(value) => measure.format(value) + (measure.unit ? ` ${measure.unit}` : "")}
            average={measure.value(row)}
          />
          <p className={css.note}>
            By week. The dashed line is the season average{playoffs && ", which leaves out the playoffs"}. Gaps are weeks not played or with too few {volume}.
          </p>
        </>
      )}
    </section>
  );
}
