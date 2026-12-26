import { useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../api";
import { formatPoints } from "../fantasy";
import type { HistoryTotals, HistoryWeek, LineupHistory } from "../lineup";
import { niceTicks, paddedExtent, scale } from "../ui/charting";
import { useWidth } from "../ui/useWidth";
import css from "./LineupHistory.module.css";

const weeks = (n: number) => `${n} week${n === 1 ? "" : "s"}`;

/** What the numbers say, whoever won. */
export function reportHeadline({ formula, average, weeks: n, ahead, behind, level }: HistoryTotals): string {
  const apart = formatPoints(Math.abs(formula - average));
  const result =
    apart === "0.0" ? "exactly as many points as starting"
    : `${apart} points ${formula > average ? "more" : "fewer"} than starting`;
  const record =
    ahead + behind === 0 ? "They were level every week."
    : `It was ahead in ${weeks(ahead)}${level > 0 ? `, behind in ${behind} and level in ${level}` : ` and behind in ${behind}`}.`;
  return `Over ${weeks(n)} this tool's lineups would have scored ${result} your highest season averages. ${record}`;
}

const signed = (value: number) => {
  const text = formatPoints(value);
  return value > 0 && text !== "0.0" ? `+${text}` : text;
};

const inFull = (total: number) => total.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const SERIES = [
  { key: "formula", label: "This tool" },
  { key: "average", label: "Highest averages" },
  { key: "best", label: "Best possible" },
] as const;

interface Props {
  history: LineupHistory | undefined;
  /** An older answer is on screen while a new one loads. */
  stale: boolean;
  error: Error | null;
  /** False until the roster can fill most of the lineup. */
  enough: boolean;
  onRetry: () => void;
}

export function LineupHistoryCard({ history, stale, error, enough, onRetry }: Props) {
  let body;
  if (!enough) {
    body = <p className="muted">Add enough players to fill most of your lineup, and this shows how the tool would have done in the weeks that are over.</p>;
  } else if (history) {
    const { totals } = history;
    body = (
      <div className={css.body} aria-busy={stale}>
        {totals && totals.weeks > 0 ? (
          <>
            <p className={css.headline}>{reportHeadline(totals)}</p>
            {history.weeks.length > 0 && <HistoryChart weeks={history.weeks} totals={totals} />}
          </>
        ) : (
          <p>No week of this season is over yet, so there is nothing to grade.</p>
        )}
        {history.notice && <p className={css.fine}>{history.notice}</p>}
        <p className={`muted ${css.fine}`}>
          This uses today's roster for every week, whoever you had at the time. "Best possible" picks with hindsight, which nobody can.
          Past results don't promise future ones.
        </p>
      </div>
    );
  } else if (error) {
    const temporary = error instanceof ApiError && (error.status === 0 || error.status >= 500);
    body = (
      <div className={css.failed}>
        <p>{error.message} {temporary ? "Your lineup above isn't affected." : ""}</p>
        {temporary && <button type="button" className="button" onClick={onRetry}>Try again</button>}
      </div>
    );
  } else {
    body = <p className={`muted ${css.waiting}`} role="status">Replaying the season with your roster</p>;
  }
  return (
    <section className={`panel ${css.card}`} aria-labelledby="history-title">
      <h2 id="history-title">How this would have done with your roster</h2>
      {body}
    </section>
  );
}

const HEIGHT = 210;

/** One column a week: a dot for each lineup, joined in the colour of the better one, under a mark for the best possible. */
function HistoryChart({ weeks: played, totals }: { weeks: HistoryWeek[]; totals: HistoryTotals }) {
  const [ref, width] = useWidth<HTMLDivElement>(600);
  const refs = useRef(new Map<number, SVGGElement>());
  const [active, setActive] = useState<number | null>(null);
  const [roving, setRoving] = useState<number | null>(null);

  const [left, right, top, bottom] = [34, width - 4, 10, HEIGHT - 26];
  const [first, last] = [played[0]!.week, played.at(-1)!.week];
  const column = Math.min(100, (right - left) / (last - first + 1));
  const sx = (week: number) => left + column * (week - first + 0.5);
  const domain = paddedExtent(played.flatMap((w) => [w.formula, w.average, w.best]), 0.08);
  const sy = scale(domain, bottom, top);
  const end = sx(last) + column / 2;
  const tip = played.find((w) => w.week === active);
  const stop = played.some((w) => w.week === roving) ? roving : played.at(-1)!.week;
  const every = column < 24 ? 2 : 1;

  function onKeyDown(event: KeyboardEvent, week: number) {
    const at = played.findIndex((w) => w.week === week);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: played.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = played[to];
    if (next) refs.current.get(next.week)?.focus();
  }

  return (
    <figure className={css.figure}>
      <figcaption>
        <span className={css.unit}>Points by week. Season totals are beside the names.</span>
        <ul className={css.legend}>
          {SERIES.map(({ key, label }) => (
            <li key={key}><i data-series={key} aria-hidden="true" />{label} <b>{inFull(totals[key])}</b></li>
          ))}
        </ul>
      </figcaption>
      <div ref={ref} className={css.chart}>
        <svg width={width} height={HEIGHT} role="group" aria-label="Points each lineup would have scored, by week" onPointerLeave={() => setActive(null)}>
          <g aria-hidden="true">
            {niceTicks(domain[0], domain[1], 4).map((t) => (
              <g key={t}>
                <line x1={left} x2={end} y1={sy(t)} y2={sy(t)} className={css.grid} />
                <text x={left - 8} y={sy(t) + 4} textAnchor="end" className={css.tick}>{t}</text>
              </g>
            ))}
            {played.filter((w) => (w.week - first) % every === 0).map((w) => (
              <text key={w.week} x={sx(w.week)} y={HEIGHT - 6} textAnchor="middle" className={css.tick}>{w.week}</text>
            ))}
          </g>
          {played.map((w) => (
            <g
              key={w.week}
              ref={(el) => {
                if (el) refs.current.set(w.week, el);
                return () => void refs.current.delete(w.week);
              }}
              role="img"
              aria-label={`Week ${w.week}: ${SERIES.map(({ key, label }) => `${label} ${formatPoints(w[key])}`).join(", ")}`}
              tabIndex={w.week === stop ? 0 : -1}
              className={css.week}
              onKeyDown={(e) => onKeyDown(e, w.week)}
              onFocus={() => { setRoving(w.week); setActive(w.week); }}
              onBlur={() => setActive(null)}
              onPointerEnter={() => setActive(w.week)}
            >
              <rect x={sx(w.week) - column / 2} y={0} width={column} height={bottom + 4} className={css.hit} data-active={w.week === active || undefined} />
              <line x1={sx(w.week) - 6} x2={sx(w.week) + 6} y1={sy(w.best)} y2={sy(w.best)} className={css.best} />
              {w.formula !== w.average && (
                <line
                  x1={sx(w.week)} x2={sx(w.week)} y1={sy(w.formula)} y2={sy(w.average)}
                  className={css.apart} data-series={w.formula > w.average ? "formula" : "average"}
                />
              )}
              {/* The smaller dot is on top, so both can be seen when the two are level. */}
              <circle cx={sx(w.week)} cy={sy(w.formula)} r={6.5} className={css.dot} data-series="formula" />
              <circle cx={sx(w.week)} cy={sy(w.average)} r={4} className={css.dot} data-series="average" />
            </g>
          ))}
        </svg>
        {tip && (
          <div
            className="tooltip"
            aria-hidden="true"
            style={sx(tip.week) > width / 2 ? { right: width - sx(tip.week) + 14, top: 0 } : { left: sx(tip.week) + 14, top: 0 }}
          >
            <div className="muted">Week {tip.week}</div>
            {SERIES.map(({ key, label }) => (
              <div key={key} className={css.tipRow}><i data-series={key} /><strong>{formatPoints(tip[key])}</strong><span className="muted">{label}</span></div>
            ))}
          </div>
        )}
      </div>
      <details className={css.numbers}>
        <summary>Show the numbers</summary>
        <div className={css.scroll}>
          <table>
            <caption className="sr-only">Points each lineup would have scored, by week</caption>
            <thead>
              <tr>
                <th scope="col">Week</th>
                {SERIES.map(({ key, label }) => <th key={key} scope="col">{label}</th>)}
                <th scope="col">Difference</th>
              </tr>
            </thead>
            <tbody>
              {played.map((w) => (
                <tr key={w.week}>
                  <th scope="row">{w.week}</th>
                  {SERIES.map(({ key }) => <td key={key}>{formatPoints(w[key])}</td>)}
                  <td>{signed(w.formula - w.average)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">All</th>
                {SERIES.map(({ key }) => <td key={key}>{inFull(totals[key])}</td>)}
                <td>{signed(totals.formula - totals.average)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </details>
    </figure>
  );
}
