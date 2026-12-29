import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { niceTicks, scale, textWidth } from "../ui/charting";
import { useWidth } from "../ui/useWidth";
import css from "./SeasonChart.module.css";

export interface Column {
  season: number;
  /** Null leaves a gap: he didn't play, or nobody has this figure for the season. */
  value: number | null;
  /** For a total of the season being played: where it ends if it goes on like this. */
  pace: number | null;
  /** Where the thin line runs at this season. */
  average: number | null;
  star: boolean;
  /** "13 wins", or "no figure" for a gap. */
  text: string;
  /** What a screen reader says after it, such as "13-3, lost the Super Bowl". */
  detail: string;
}

interface Props {
  columns: Column[];
  /** The color. Without it, neither yellow nor blue. */
  side?: "offense" | "defense";
  label: string;
  selected: number;
  /** `byKey` for the arrow keys, which go through many seasons. */
  onSelect: (season: number, byKey: boolean) => void;
}

const THICKEST = 26;
/** The room above the columns: a line of text, then the stars. */
const TOP = 46;
const STAR = "M0-6 1.8-2.1 6-1.7 2.8 1.1 3.8 5.3 0 3.1-3.8 5.3-2.8 1.1-6-1.7-1.8-2.1Z";
/** The width of a year under the axis, with some space around it. */
const YEAR = 36;

/** A bar from the zero line up or down to a value, with the corners at its end rounded. */
function bar(x: number, width: number, zero: number, end: number): string {
  const r = Math.min(3, width / 2, Math.abs(end - zero));
  const back = end < zero ? r : -r;
  return `M${x} ${zero}V${end + back}Q${x} ${end} ${x + r} ${end}H${x + width - r}Q${x + width} ${end} ${x + width} ${end + back}V${zero}Z`;
}

/** One column for each season. The season pointed at, or else the selected one, is written out above it. */
export function SeasonChart({ columns, side, label, selected, onSelect }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>(340);
  const marks = useRef(new Map<number, SVGGElement>());
  const [pointed, setPointed] = useState<number | null>(null);

  const height = width < 500 ? 250 : 320;
  const bottom = height - 24;
  const known = columns.filter((c) => c.value !== null);
  const reach = columns.flatMap((c) => (c.value === null ? [] : [c.value, c.pace ?? 0, c.average ?? 0]));
  const [min, max] = [Math.min(0, ...reach), Math.max(0, ...reach)];
  const ticks = niceTicks(min, max, 4);
  const tickText = (tick: number) => tick.toLocaleString("en-US").replace("-", "\u2212");
  const left = Math.max(...ticks.map((t) => textWidth(tickText(t)))) + 6;
  const band = (width - left) / columns.length;
  const thick = Math.min(band - 2, THICKEST);
  const sy = scale([min, max], bottom, TOP);
  const middle = (season: number) => left + band * (season - columns[0]!.season + 0.5);

  const chosen = known.find((c) => c.season === selected);
  const shown = known.find((c) => c.season === pointed) ?? columns.find((c) => c.season === selected);
  const stop = chosen ?? known.at(-1);
  const highest = (c: Column) => sy(Math.max(0, c.value!, c.pace ?? 0)) - (c.star ? 16 : 0);
  const step = [1, 2, 5, 10].find((n) => n * band >= YEAR) ?? 10;
  const years = columns.map((c) => c.season).filter((s) => s === shown?.season || (s % step === 0 && Math.abs(middle(s) - middle(shown?.season ?? 0)) >= YEAR));
  const line = columns.filter((c) => c.average !== null).map((c) => [middle(c.season), sy(c.average!)] as const);
  const inside = (x: number, text: string) => Math.min(Math.max(x, textWidth(text) / 2), width - textWidth(text) / 2);

  function seasonAt(event: MouseEvent<SVGSVGElement>): number | null {
    const at = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - left) / band);
    return known.find((c) => c.season === columns[at]?.season)?.season ?? null;
  }

  function onKeyDown(event: KeyboardEvent, season: number) {
    const at = known.findIndex((c) => c.season === season);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: known.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = known[to];
    if (!next) return;
    marks.current.get(next.season)?.focus();
    onSelect(next.season, true);
  }

  return (
    <div ref={ref} className={css.root} data-side={side}>
      <svg
        width={width}
        height={height}
        className={css.svg}
        onPointerMove={(e) => e.pointerType !== "touch" && setPointed(seasonAt(e))}
        onPointerLeave={() => setPointed(null)}
        onClick={(e) => {
          const season = seasonAt(e);
          if (season !== null) onSelect(season, false);
        }}
      >
        <g aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={width} y1={sy(t)} y2={sy(t)} className={t === 0 ? css.zero : css.grid} />
              <text x={left - 6} y={sy(t) + 4} textAnchor="end" className={css.tick}>{tickText(t)}</text>
            </g>
          ))}
          {years.map((s) => (
            <text key={s} x={inside(middle(s), "2026")} y={height - 6} textAnchor="middle" className={s === shown?.season ? css.year : css.tick}>{s}</text>
          ))}
          {shown && shown.value !== null && <line x1={middle(shown.season)} x2={middle(shown.season)} y1={20} y2={highest(shown) - 4} className={css.leader} />}
        </g>
        <g role="listbox" aria-label={label}>
          {known.map((c) => {
            const x = middle(c.season) - thick / 2;
            const end = sy(c.value!);
            return (
              <g
                key={c.season}
                ref={(el) => {
                  if (el) marks.current.set(c.season, el);
                  return () => void marks.current.delete(c.season);
                }}
                role="option"
                aria-selected={c === chosen}
                aria-label={`${c.season}: ${c.text}. ${c.detail}`}
                tabIndex={c === stop ? 0 : -1}
                className={css.column}
                data-pointed={c.season === pointed || undefined}
                onKeyDown={(e) => onKeyDown(e, c.season)}
                onFocus={() => setPointed(c.season)}
                onBlur={() => setPointed(null)}
              >
                <rect x={middle(c.season) - band / 2} y={22} width={band} height={bottom - 22} className={css.strip} />
                {c.pace !== null && <path d={bar(x + 0.75, thick - 1.5, sy(0), sy(c.pace))} className={css.pace} />}
                {/* A zero is a thin line, so that it isn't taken for a gap. */}
                {Math.abs(end - sy(0)) < 2 ? <rect x={x} y={sy(0) - 1} width={thick} height={2} className={css.bar} /> : <path d={bar(x, thick, sy(0), end)} className={css.bar} />}
                {c.star && <path d={STAR} transform={`translate(${middle(c.season)} ${highest(c) + 8})`} className={css.star} />}
              </g>
            );
          })}
        </g>
        <g aria-hidden="true" className={css.over}>
          {line.length > 1 && (
            <polyline points={[[line[0]![0] - band / 2, line[0]![1]], ...line, [line.at(-1)![0] + band / 2, line.at(-1)![1]]].map((p) => p.join()).join(" ")} className={css.average} />
          )}
          {shown && (
            <text x={inside(middle(shown.season), `${shown.season}: ${shown.text}`)} y={14} textAnchor="middle" className={css.readout}>
              <tspan>{shown.season}: </tspan>{shown.text}
            </text>
          )}
        </g>
      </svg>
    </div>
  );
}
