import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Player } from "../api";
import { mean, niceTicks, paddedExtent, placeLabels, scale, textWidth, type LabelTarget, type PlacedLabel } from "./charting";
import { teamText } from "../teams";
import css from "./Scatter.module.css";
import { useWidth } from "./useWidth";

export interface Measure<T> {
  key: string;
  /** Short name, for table headings and tooltips. */
  label: string;
  /** Spelled out, for people who don't know the short name. */
  name: string;
  /** One line that explains it. */
  note: string;
  value: (row: T) => number;
  format: (value: number) => string;
  unit?: string;
  /** For a table cell that one number can't say, such as a record of 9-7. */
  cell?: (row: T) => string;
}

interface Props<T> {
  /** The players on the chart. */
  rows: T[];
  /** Everyone in the season. Sets the scales, so filtering never moves a dot. */
  all: T[];
  x: Measure<T>;
  y: Measure<T>;
  /** Without these two, every dot is alike. */
  size?: Measure<T>;
  color?: Measure<T>;
  /** The label beside a dot, if not the name. */
  text?: (row: T) => string;
  /** Said after the label, in the tooltip. The team, unless given. */
  describe?: (row: T) => string;
  /** Labels every dot that has room, not only the far ones. */
  labelAll?: boolean;
  xTitle: string;
  yTitle: string;
  label: string;
  selectedId: string;
  highlightId: string | null;
  onHighlight: (id: string | null) => void;
  onSelect: (id: string) => void;
}

/** One hue, dark to light: on a dark panel, lighter reads as more. */
export const RAMP = ["#47725e", "#64967c", "#88b89c", "#b3d8c0", "#e4f5e9"];

/** How near a click has to be to a dot, in pixels. */
const REACH = 22;

/** The width of a capital at 12px. */
const CAPITAL = 8.6;

export const measured = <T,>(m: Measure<T>, row: T) => m.format(m.value(row)) + (m.unit ? ` ${m.unit}` : "");

function rampColor(t: number): string {
  const at = Math.min(Math.max(t, 0), 1) * (RAMP.length - 1);
  const i = Math.min(Math.floor(at), RAMP.length - 2);
  const channel = (hex: string, n: number) => parseInt(hex.slice(1 + n * 2, 3 + n * 2), 16);
  const mix = [0, 1, 2].map((n) => {
    const from = channel(RAMP[i]!, n);
    return Math.round(from + (channel(RAMP[i + 1]!, n) - from) * (at - i));
  });
  return `rgb(${mix.join(" ")})`;
}

function NameLabel({ label: l, strong }: { label: PlacedLabel; strong: boolean }) {
  const x = { start: l.x, middle: l.x + l.w / 2, end: l.x + l.w }[l.anchor];
  return <text x={x} y={l.y + 12} textAnchor={l.anchor} className={strong ? css.selectedLabel : css.label}>{l.text}</text>;
}

export function Scatter<T extends Player>(props: Props<T>) {
  const { rows, all, x, y, size, color, text, describe = teamText, labelAll, selectedId, highlightId, onHighlight, onSelect } = props;
  const facts = [x, y, size, color].filter((m) => m !== undefined);
  const [ref, width] = useWidth<HTMLDivElement>(900);
  const dotRefs = useRef(new Map<string, SVGGElement>());
  const [tipId, setTipId] = useState<string | null>(null);
  const [rovingId, setRovingId] = useState<string | null>(null);
  // Dots glide when the season changes, but not while the page is laying itself out.
  const [settledWidth, setSettledWidth] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setSettledWidth(width), 150);
    return () => clearTimeout(timer);
  }, [width]);

  const narrow = width < 500;
  const height = Math.round(Math.min(Math.max(width * 0.6, narrow ? 340 : 480), 580));
  const plot = { left: 34, right: width - 8, top: 46, bottom: height - 46 };

  const geometry = useMemo(() => {
    const sx = scale(paddedExtent(all.map(x.value), 0.06), plot.left, plot.right);
    const sy = scale(paddedExtent(all.map(y.value), 0.08), plot.bottom, plot.top);
    const maxSize = size ? Math.max(...all.map(size.value)) : 1;
    const shades = color ? all.map(color.value) : [];
    const [lowest, highest] = [Math.min(...shades), Math.max(...shades)];
    // One player, or identical values, has no range to place a shade in.
    const shade = lowest === highest ? () => 0.5 : scale([lowest, highest], 0, 1);
    const maxRadius = narrow ? 9 : 13;
    const radius = (value: number) => maxRadius * Math.sqrt(value / maxSize);
    const dots = rows
      .map((row) => ({
        row,
        id: row.player_id,
        text: text ? text(row) : row.player_name,
        // With a label on every dot, the labels are team codes, and capitals are wide.
        w: labelAll ? (text ? text(row) : row.player_name).length * CAPITAL : undefined,
        cx: sx(x.value(row)),
        cy: sy(y.value(row)),
        r: size ? radius(size.value(row)) : narrow ? 5 : 7,
        fill: color ? rampColor(shade(color.value(row))) : RAMP[2]!,
      }))
      .sort((a, b) => b.r - a.r);

    const avgX = mean(rows.map(x.value));
    const avgY = mean(rows.map(y.value));
    const [ax, ay] = [sx(avgX), sy(avgY)];
    const avgYText = `Average ${y.format(avgY)}`;
    // Labels keep clear of the average lines and their captions.
    const taken = rows.length < 2 ? [] : [
      { x: plot.right - textWidth(avgYText), y: ay - 20, w: textWidth(avgYText), h: 18 },
      { x: ax - 1, y: plot.top, w: 2, h: plot.bottom - plot.top },
      { x: plot.left, y: ay - 1, w: plot.right - plot.left, h: 2 },
    ];

    const distance = (d: LabelTarget) => Math.hypot((d.cx - ax) / (plot.right - plot.left), (d.cy - ay) / (plot.bottom - plot.top));
    const outliers = [...dots].sort((a, b) => distance(b) - distance(a)).slice(0, labelAll ? dots.length : narrow ? 3 : 8);
    const wanted = [...dots.filter((d) => d.id === selectedId), ...outliers.filter((d) => d.id !== selectedId)];
    const bounds = { x: plot.left, y: plot.top, w: plot.right - plot.left, h: plot.bottom - plot.top };
    return {
      sx, sy, dots, ax, ay, avgX, avgYText,
      radius,
      labels: placeLabels(wanted, dots, taken, bounds, selectedId),
    };
    // The plot edges all follow from width and height.
  }, [rows, all, x, y, size, color, text, labelAll, selectedId, width, height]);

  const { sx, sy, dots, ax, ay, avgX, avgYText, labels, radius } = geometry;
  const [xMin, xMax] = paddedExtent(all.map(x.value), 0.06);
  const [yMin, yMax] = paddedExtent(all.map(y.value), 0.08);
  const byX = [...dots].sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  const byY = [...dots].sort((a, b) => b.cy - a.cy || a.cx - b.cx);

  // One player has no average to compare with.
  const averaged = rows.length > 1;
  const has = (id: string | null) => dots.some((d) => d.id === id);
  const tabStop = has(rovingId) ? rovingId : has(selectedId) ? selectedId : byX[0]?.id;
  // The selected and highlighted dots go on top.
  const rank = (id: string) => (id === selectedId ? 2 : id === highlightId ? 1 : 0);
  const drawn = [...dots].sort((a, b) => rank(a.id) - rank(b.id));
  const tip = dots.find((d) => d.id === tipId);
  const pointed = highlightId !== null && highlightId !== tipId ? dots.find((d) => d.id === highlightId) : undefined;
  const pointedLabel = pointed && !labels.some((l) => l.id === pointed.id)
    ? placeLabels([pointed], [], labels.filter((l) => l.id === selectedId), { x: 0, y: 0, w: width, h: height }, pointed.id)[0]
    : undefined;

  function show(id: string | null) {
    setTipId(id);
    onHighlight(id);
  }

  function dotAt(event: MouseEvent<SVGSVGElement>): string | null {
    const direct = event.target instanceof Element ? event.target.closest("[data-id]")?.getAttribute("data-id") : null;
    if (direct) return direct;
    const box = event.currentTarget.getBoundingClientRect();
    const [px, py] = [event.clientX - box.left, event.clientY - box.top];
    let best: string | null = null;
    let nearest = REACH;
    for (const d of dots) {
      const gap = Math.hypot(d.cx - px, d.cy - py) - d.r;
      if (gap < nearest) [best, nearest] = [d.id, gap];
    }
    return best;
  }

  function onKeyDown(event: KeyboardEvent, id: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(id);
      return;
    }
    if (event.key === "Escape") return show(null);
    const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End";
    const order = horizontal ? byX : byY;
    const at = order.findIndex((d) => d.id === id);
    const to = { ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1, Home: 0, End: order.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = order[to];
    if (!next) return;
    setRovingId(next.id);
    dotRefs.current.get(next.id)?.focus();
  }

  const sizes = size ? all.map(size.value) : [];
  const shades = color ? all.map(color.value) : [];
  const keySizes = [Math.min(...sizes), Math.max(...sizes)];

  return (
    <div className={css.root}>
      {size && color && <div className={css.keys}>
        <span className={css.key}>
          {color.label} {color.format(Math.min(...shades))}
          <i className={css.ramp} style={{ backgroundImage: `linear-gradient(90deg, ${RAMP.join(", ")})` }} />
          {color.format(Math.max(...shades))}
        </span>
        <span className={css.key}>
          {keySizes.map((value) => (
            <span key={value} className={css.key}>
              <i className={css.bubble} style={{ width: radius(value) * 2, height: radius(value) * 2 }} />
              {value}
            </span>
          ))}
          {size.label.toLowerCase()}
        </span>
      </div>}
      <div ref={ref} className={css.plot}>
        <svg
          width={width}
          height={height}
          className={css.svg}
          onPointerMove={(e) => e.pointerType !== "touch" && show(dotAt(e))}
          onPointerLeave={() => show(null)}
          onClick={(e) => {
            const id = dotAt(e);
            if (id) onSelect(id);
          }}
        >
          <g aria-hidden="true">
            {niceTicks(xMin, xMax, narrow ? 5 : 8).map((t) => (
              <g key={t}>
                <line x1={sx(t)} x2={sx(t)} y1={plot.top} y2={plot.bottom} className={css.grid} />
                <text x={sx(t)} y={plot.bottom + 18} textAnchor="middle" className={css.tick}>{t}</text>
              </g>
            ))}
            {niceTicks(yMin, yMax, 6).map((t) => (
              <g key={t}>
                <line x1={plot.left} x2={plot.right} y1={sy(t)} y2={sy(t)} className={css.grid} />
                <text x={plot.left - 8} y={sy(t) + 4} textAnchor="end" className={css.tick}>{t}</text>
              </g>
            ))}
            <text x={0} y={13} className={css.title}>{props.yTitle}</text>
            <text x={plot.right} y={height - 6} textAnchor="end" className={css.title}>{props.xTitle}</text>
            {averaged && <line x1={ax} x2={ax} y1={plot.top} y2={plot.bottom} className={css.average} />}
            {averaged && <line x1={plot.left} x2={plot.right} y1={ay} y2={ay} className={css.average} />}
          </g>
          <g role="listbox" aria-label={props.label}>
            {drawn.map((d) => (
              <g
                key={d.id}
                ref={(el) => {
                  if (el) dotRefs.current.set(d.id, el);
                  return () => void dotRefs.current.delete(d.id);
                }}
                role="option"
                data-id={d.id}
                aria-selected={d.id === selectedId}
                aria-label={`${d.text}, ${describe(d.row)}. ${facts.map((m) => `${m.label} ${measured(m, d.row)}`).join(", ")}`}
                tabIndex={d.id === tabStop ? 0 : -1}
                className={settledWidth === width ? `${css.dot} ${css.glide}` : css.dot}
                style={{ transform: `translate(${d.cx}px, ${d.cy}px)` }}
                onKeyDown={(e) => onKeyDown(e, d.id)}
                onFocus={(e) => {
                  setRovingId(d.id);
                  if (e.currentTarget.matches(":focus-visible")) show(d.id);
                }}
                onBlur={() => show(null)}
              >
                {d.id === highlightId && <circle r={d.r + 4} className={css.halo} />}
                <circle r={d.r} className={d.id === selectedId ? css.selected : css.mark} style={d.id === selectedId ? undefined : { fill: d.fill }} />
              </g>
            ))}
          </g>
          <g aria-hidden="true" className={css.labels}>
            {averaged && <text x={Math.min(Math.max(ax, 60), width - 60)} y={plot.top - 8} textAnchor="middle" className={css.averageLabel}>Average {x.format(avgX)}</text>}
            {averaged && <text x={plot.right} y={ay - 6} textAnchor="end" className={css.averageLabel}>{avgYText}</text>}
            {labels.map((l) => (
              <NameLabel key={l.id} label={l} strong={l.id === selectedId} />
            ))}
            {pointedLabel && <NameLabel label={pointedLabel} strong />}
          </g>
        </svg>
        {tip && (
          <div
            className="tooltip"
            style={{
              ...(tip.cx > width / 2 ? { right: width - tip.cx + tip.r + 12 } : { left: tip.cx + tip.r + 12 }),
              ...(tip.cy > height / 2 ? { bottom: height - tip.cy - 10 } : { top: tip.cy - 10 }),
            }}
          >
            <strong>{tip.text}</strong> <span className="muted">{describe(tip.row)}</span>
            <dl className={css.facts}>
              {facts.map((m) => (
                <div key={m.key}><dt>{m.label}</dt><dd>{measured(m, tip.row)}</dd></div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
