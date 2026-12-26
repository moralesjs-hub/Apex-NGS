import type { UseQueryResult } from "@tanstack/react-query";
import type { QuarterbackWeek, ReceiverWeek } from "../api";
import css from "./PlayerDetail.module.css";
import type { Measure } from "./Scatter";
import { Stat } from "./Stat";
import { TrendChart, type TrendPoint } from "./TrendChart";

export function Figures<T>({ row, measures }: { row: T; measures: Measure<T>[] }) {
  return (
    <dl className="stats">
      {measures.map((m) => <Stat key={m.key} label={m.label} value={m.format(m.value(row))} note={m.unit} />)}
    </dl>
  );
}

interface WeeklyProps<W, T> {
  title: string;
  query: UseQueryResult<W[]>;
  toPoint: (week: W) => TrendPoint;
  measure: Measure<T>;
  row: T;
  /** What a week needs enough of to be listed. */
  volume: string;
}

export function Weekly<W extends ReceiverWeek | QuarterbackWeek, T>({ title, query, toPoint, measure, row, volume }: WeeklyProps<W, T>) {
  const points = query.data?.map(toPoint) ?? [];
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
          <p className={css.note}>By week. The dashed line is the season average. Gaps are weeks not played or with too few {volume}.</p>
        </>
      )}
    </section>
  );
}
