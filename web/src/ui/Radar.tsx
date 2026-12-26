import { useTween } from "./useTween";
import { useWidth } from "./useWidth";
import css from "./Radar.module.css";

export interface RadarAxis {
  key: string;
  label: string;
  /** Read out when the axis has focus. */
  description: string;
}
export interface RadarSeries {
  id: string;
  name: string;
  tone: "offense" | "defense";
  /** 0 to 100, in the order of `axes`. */
  values: number[];
}
export interface RadarProps {
  label: string;
  axes: RadarAxis[];
  series: RadarSeries[];
  activeKey: string | null;
  onActive: (key: string | null) => void;
}

const RINGS = [25, 50, 75, 100];
const LINE = 15;

/** Position of a value on an axis, from the centre. The first axis points up and the rest go clockwise. */
export function radarPoint(index: number, count: number, radius: number): [number, number] {
  const angle = (index / count) * 2 * Math.PI - Math.PI / 2;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

export function ordinal(value: number): string {
  const n = Math.round(value);
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
}

/** Splits a long label into two lines of similar length. */
function wrap(label: string): string[] {
  if (label.length <= 14) return [label];
  const middle = label.length / 2;
  const spaces = [...label.matchAll(/ /g)].map((m) => m.index);
  const cut = spaces.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0];
  return cut === undefined ? [label] : [label.slice(0, cut), label.slice(cut + 1)];
}

const path = (points: [number, number][]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

export function Radar({ label, axes, series, activeKey, onActive }: RadarProps) {
  const [ref, width] = useWidth<HTMLDivElement>(420);
  const count = axes.length;
  const shown = useTween(series.flatMap((s) => s.values));

  const radius = Math.max(60, Math.min(170, (width - 176) / 1.92));
  const top = LINE * 2 + 14;
  const height = top + radius * 1.81 + LINE * 2 + 18;
  const activeIndex = axes.findIndex((a) => a.key === activeKey);

  return (
    <div ref={ref} className={css.radar}>
      <svg width={width} height={height} role="group" aria-label={label} onPointerLeave={(e) => { if (e.pointerType !== "touch") onActive(null); }}>
        <g transform={`translate(${width / 2} ${top + radius})`}>
          {RINGS.map((ring) => (
            <polygon key={ring} className={css.ring} points={path(axes.map((_, i) => radarPoint(i, count, (radius * ring) / 100)))} />
          ))}
          {axes.map((axis, i) => {
            const [x, y] = radarPoint(i, count, radius);
            return <line key={axis.key} className={css.spoke} data-active={i === activeIndex || undefined} x2={x} y2={y} />;
          })}
          {series.map((s, si) => (
            <polygon
              key={s.id}
              className={css.shape}
              data-tone={s.tone}
              points={path(axes.map((_, i) => radarPoint(i, count, (radius * (shown[si * count + i] ?? 0)) / 100)))}
            />
          ))}
          {RINGS.map((ring) => (
            <text key={ring} className={css.tick} x={6} y={(-radius * ring) / 100 + 4}>{ring}</text>
          ))}
          {series.map((s, si) =>
            axes.map((axis, i) => {
              const [x, y] = radarPoint(i, count, (radius * (shown[si * count + i] ?? 0)) / 100);
              return <circle key={`${s.id}-${axis.key}`} className={css.dot} data-tone={s.tone} cx={x} cy={y} r={i === activeIndex ? 7 : 5} />;
            }),
          )}
          {axes.map((axis, i) => {
            const [x, y] = radarPoint(i, count, radius + 12);
            const lines = wrap(axis.label);
            const side = Math.abs(x) > radius * 0.8;
            const first = y < -radius * 0.8 ? y - (lines.length - 1) * LINE : side ? y + 4 - ((lines.length - 1) * LINE) / 2 : y + 10;
            const half = Math.PI / count;
            const [ax, ay] = radarPoint(i - 0.5, count, radius / Math.cos(half) + 10);
            const [bx, by] = radarPoint(i + 0.5, count, radius / Math.cos(half) + 10);
            return (
              <g
                key={axis.key}
                className={css.axis}
                data-active={i === activeIndex || undefined}
                role="img"
                aria-label={axis.description}
                tabIndex={0}
                onPointerEnter={() => onActive(axis.key)}
                onFocus={() => onActive(axis.key)}
                onBlur={() => onActive(null)}
              >
                <polygon className={css.hit} points={path([[0, 0], [ax, ay], [bx, by]])} />
                <text x={x} y={first} textAnchor={side ? (x > 0 ? "start" : "end") : "middle"}>
                  {lines.map((line, n) => <tspan key={line} x={x} dy={n ? LINE : 0}>{line}</tspan>)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      <ul className={css.legend} aria-hidden="true">
        {series.map((s) => (
          <li key={s.id}>
            <span className={css.key} data-tone={s.tone} />
            <span>{s.name}</span>
            <span className={css.rank}>{activeIndex >= 0 && ordinal(s.values[activeIndex] ?? 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
