import { useRef, useState, type KeyboardEvent } from "react";
import { niceTicks, paddedExtent, scale } from "./charting";
import css from "./TrendChart.module.css";
import { useWidth } from "./useWidth";

export interface TrendPoint {
  week: number;
  value: number | null;
  /** Said under the value in the tooltip, such as "7 targets". */
  note: string;
}

interface Props {
  points: TrendPoint[];
  label: string;
  format: (value: number) => string;
  /** Drawn as a dashed line. */
  average: number;
  /** Colours the line blue. It is yellow without. */
  side?: "defense";
  /** Values that the scale takes in too, so that two charts can share one. */
  include?: number[];
}

interface Known { week: number; value: number; note: string }

/** Later weeks are the playoffs, which the season figures leave out. */
export const LAST_REGULAR_WEEK = 18;
const HEIGHT = 150;

/** Runs of back-to-back weeks. A line may only join weeks inside one run, and never the regular season to the playoffs. */
export function weekRuns(points: TrendPoint[]): Known[][] {
  const runs: Known[][] = [];
  for (const { week, value, note } of [...points].sort((a, b) => a.week - b.week)) {
    if (value === null) continue;
    const run = runs.at(-1);
    if (run && run.at(-1)!.week === week - 1 && week !== LAST_REGULAR_WEEK + 1) run.push({ week, value, note });
    else runs.push([{ week, value, note }]);
  }
  return runs;
}

export function TrendChart({ points, label, format, average, side, include = [] }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>(340);
  const refs = useRef(new Map<number, SVGGElement>());
  const [active, setActive] = useState<number | null>(null);
  const [roving, setRoving] = useState<number | null>(null);

  const runs = weekRuns(points);
  const known = runs.flat();
  if (known.length === 0) return null;

  const lastWeek = Math.max(LAST_REGULAR_WEEK, known.at(-1)!.week);
  const playoffs = lastWeek > LAST_REGULAR_WEEK;
  // The word "Playoffs" goes above the marks.
  const [left, right, top, bottom] = [32, width - 10, playoffs ? 26 : 10, HEIGHT - 26];
  const domain = paddedExtent([...known.map((p) => p.value), average, ...include], 0.12);
  const few = niceTicks(domain[0], domain[1], 3);
  // A lone line would not say how big anything is.
  const ticks = few.length > 1 ? few : niceTicks(domain[0], domain[1], 5);
  const sx = scale([1, lastWeek], left + 6, right);
  const sy = scale(domain, bottom, top);
  const column = (right - left) / (lastWeek - 1);
  const seasonEnd = playoffs ? sx(LAST_REGULAR_WEEK + 0.5) : right;
  const named = (week: number) => (week > LAST_REGULAR_WEEK ? `Playoffs, week ${week}` : `Week ${week}`);
  const stop = known.some((p) => p.week === roving) ? roving : known[0]!.week;
  const tip = known.find((p) => p.week === active);
  const weekTicks = Array.from({ length: lastWeek }, (_, i) => i + 1).filter((w) => w % 3 === 1);

  function onKeyDown(event: KeyboardEvent, week: number) {
    const at = known.findIndex((p) => p.week === week);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: known.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = known[to];
    if (next) refs.current.get(next.week)?.focus();
  }

  return (
    <div ref={ref} className={css.root} data-side={side}>
      <svg width={width} height={HEIGHT} role="group" aria-label={label} className={css.svg} onPointerLeave={() => setActive(null)}>
        <g aria-hidden="true">
          {playoffs && <rect x={seasonEnd} y={0} width={width - seasonEnd} height={bottom + 4} rx={4} className={css.playoffs} />}
          {playoffs && <text x={width - 4} y={14} textAnchor="end" className={css.tick}>Playoffs</text>}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={right} y1={sy(t)} y2={sy(t)} className={css.grid} />
              <text x={left - 8} y={sy(t) + 4} textAnchor="end" className={css.tick}>{t}</text>
            </g>
          ))}
          {weekTicks.map((w) => (
            <text key={w} x={sx(w)} y={HEIGHT - 6} textAnchor="middle" className={css.tick}>{w}</text>
          ))}
          <line x1={left} x2={seasonEnd} y1={sy(average)} y2={sy(average)} className={css.average} />
          {tip && <line x1={sx(tip.week)} x2={sx(tip.week)} y1={top} y2={bottom} className={css.cursor} />}
          {runs.filter((run) => run.length > 1).map((run) => (
            <polyline key={run[0]!.week} data-testid="run" points={run.map((p) => `${sx(p.week)},${sy(p.value)}`).join(" ")} className={css.line} />
          ))}
        </g>
        {known.map((p) => (
          <g
            key={p.week}
            ref={(el) => {
              if (el) refs.current.set(p.week, el);
              return () => void refs.current.delete(p.week);
            }}
            role="img"
            aria-label={`${named(p.week)}: ${format(p.value)}, ${p.note}`}
            tabIndex={p.week === stop ? 0 : -1}
            className={css.point}
            onKeyDown={(e) => onKeyDown(e, p.week)}
            onFocus={() => {
              setRoving(p.week);
              setActive(p.week);
            }}
            onBlur={() => setActive(null)}
            onPointerEnter={() => setActive(p.week)}
          >
            <rect x={sx(p.week) - column / 2} y={0} width={column} height={bottom} fill="transparent" />
            <circle cx={sx(p.week)} cy={sy(p.value)} r={p.week === active ? 7 : 5} className={css.mark} data-playoffs={p.week > LAST_REGULAR_WEEK || undefined} />
          </g>
        ))}
      </svg>
      {tip && (
        <div
          className="tooltip"
          style={sx(tip.week) > width / 2 ? { right: width - sx(tip.week) + 14, top: 0 } : { left: sx(tip.week) + 14, top: 0 }}
        >
          <strong>{format(tip.value)}</strong>
          <div className="muted">{named(tip.week)}, {tip.note}</div>
        </div>
      )}
    </div>
  );
}
