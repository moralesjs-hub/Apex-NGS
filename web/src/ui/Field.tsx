import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useWidth } from "./useWidth";
import css from "./Field.module.css";

export interface FieldProps {
  /** Yards between receiver and defender at the snap. */
  cushion: number;
  /** Yards between them when the ball arrives. */
  separation: number;
  /** Yards downfield of the target. */
  airYards: number;
  /** Separation projected against a coverage. When set, `separation` is drawn as a ghost baseline. */
  projected?: number;
  playerName: string;
}

interface Point { x: number; y: number }

const PLAY_MS = 900;
const WIDE = 560;
const yd = (value: number) => value.toFixed(1);
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Everything in pixels, from one yards-to-pixels scale shared by both axes. */
export function fieldLayout(width: number, { cushion, separation, airYards, projected }: Omit<FieldProps, "playerName">) {
  const wide = width >= WIDE;
  const open = projected ?? separation;
  const from = Math.min(-3, Math.floor(airYards - 2));
  const to = Math.max(22, Math.ceil(Math.max(airYards + Math.max(open, separation), cushion) + 1));
  const scale = width / (to - from);
  const x = (yards: number) => (yards - from) * scale;
  const height = Math.round(clamp(width * 0.4, 200, 340));
  const targetY = wide ? 58 : 46;
  const snapY = height - (wide ? 78 : 64);
  const lines: number[] = [];
  for (let yards = Math.ceil(from / 5) * 5; yards < to; yards += 5) lines.push(yards);
  return {
    wide, from, to, scale, x, height, lines,
    receiver: { snap: { x: x(0), y: snapY }, target: { x: x(airYards), y: targetY } },
    defender: { snap: { x: x(cushion), y: snapY }, target: { x: x(airYards + open), y: targetY } },
    ghost: projected === undefined ? null : { x: x(airYards + separation), y: targetY },
  };
}

/** Leaves the snap running straight downfield, then breaks across to the target. */
const controls = (a: Point, b: Point): [Point, Point] => {
  const mid = a.x + (b.x - a.x) * 0.55;
  return [{ x: mid, y: a.y }, { x: mid, y: b.y }];
};

function routePath(a: Point, b: Point) {
  const [c, d] = controls(a, b);
  return `M${a.x},${a.y} C${c.x},${c.y} ${d.x},${d.y} ${b.x},${b.y}`;
}

function along(a: Point, b: Point, t: number): Point {
  const [c, d] = controls(a, b);
  const u = 1 - t;
  const mix = (p0: number, p1: number, p2: number, p3: number) =>
    u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  return { x: mix(a.x, c.x, d.x, b.x), y: mix(a.y, c.y, d.y, b.y) };
}

const REDUCED = "(prefers-reduced-motion: reduce)";
const motionQuery = () => (typeof window.matchMedia === "function" ? window.matchMedia(REDUCED) : null);
const watchMotion = (onChange: () => void) => {
  const query = motionQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
};

/** Progress from snap (0) to target (1). Plays when `key` changes, but not on first render. */
function usePlay(key: string, reduced: boolean) {
  const [progress, setProgress] = useState(1);
  const frame = useRef(0);
  const lastKey = useRef(key);

  const play = useCallback(() => {
    cancelAnimationFrame(frame.current);
    if (reduced) return setProgress(1);
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const t = clamp((now - start) / PLAY_MS, 0, 1);
      setProgress(t);
      if (t < 1) frame.current = requestAnimationFrame(tick);
    };
    setProgress(0);
    frame.current = requestAnimationFrame(tick);
  }, [reduced]);

  // Layout effect, so the new end state never flashes before the play starts.
  useLayoutEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    play();
  }, [key, play]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return { progress, play };
}

interface DimensionProps { a: number; b: number; y: number; dotY: number; label: string; labelY: number; size: number; minX: number; maxX: number }

/** A drafting-style dimension line: end ticks reach towards the two dots it measures. */
function Dimension({ a, b, y, dotY, label, labelY, size, minX, maxX }: DimensionProps) {
  const half = (label.length * size * 0.56) / 2 + 4;
  const reach = Math.sign(dotY - y) * 5;
  return (
    <>
      <path className={css.dimension} d={`M${a},${y - 5}V${y + 5 + reach} M${b},${y - 5}V${y + 5 + reach} M${a},${y}H${b}`} />
      <text className={css.label} x={clamp((a + b) / 2, minX + half, maxX - half)} y={labelY} textAnchor="middle" fontSize={size}>
        {label}
      </text>
    </>
  );
}

export function Field(props: FieldProps) {
  const { cushion, separation, airYards, projected, playerName } = props;
  const [ref, width] = useWidth<HTMLDivElement>();
  const reduced = useSyncExternalStore(watchMotion, () => motionQuery()?.matches ?? false);
  const { progress, play } = usePlay([playerName, cushion, separation, airYards, projected].join("|"), reduced);

  const { wide, from, to, x, height, lines, receiver, defender, ghost } = fieldLayout(width, props);
  const open = projected ?? separation;
  const radius = wide ? 9 : 6.5;
  const size = wide ? 14 : 12;
  const offset = wide ? 23 : 18;
  const eased = 1 - (1 - progress) ** 2.2;
  const receiverNow = along(receiver.snap, receiver.target, eased);
  const defenderNow = along(defender.snap, defender.target, eased);
  const yards = Array.from({ length: to - from - 1 }, (_, i) => from + i + 1).filter((n) => n % 5 !== 0);

  const summary =
    `${playerName}, average play. At the snap the defender is ${yd(cushion)} yards off. ` +
    `At the target, ${yd(airYards)} yards downfield, the receiver is ` +
    (projected === undefined
      ? `${yd(separation)} yards open.`
      : `projected to be ${yd(projected)} yards open, against a season average of ${yd(separation)}.`);

  return (
    <figure className={css.field}>
      <div className={css.top}>
        <ul className={css.legend}>
          <li><i className={css.offense} />{playerName}</li>
          <li><i className={css.defense} />Defender</li>
          {ghost && <li><i className={css.ghostKey} />Defender on season average</li>}
        </ul>
        {!reduced && <button type="button" className={`button ${css.replay}`} onClick={play}>Replay</button>}
      </div>
      <div ref={ref} className={css.strip}>
        <svg width={width} height={height} role="img" aria-label={summary}>
          {lines.map((n) => (
            <g key={n}>
              <line className={n === 0 ? css.scrimmage : css.yardLine} x1={x(n)} x2={x(n)} y1={0} y2={height - (wide ? 26 : 20)} />
              {x(n) > 12 && x(n) < width - 12 && (
                <text className={css.number} x={n === 0 ? Math.max(x(0), wide ? 62 : 36) : x(n)} y={height - (wide ? 8 : 6)} textAnchor="middle" fontSize={size - (wide ? 1 : 0)}>
                  {n === 0 ? (wide ? "Line of scrimmage" : "Scrimmage") : n}
                </text>
              )}
            </g>
          ))}
          <path
            className={css.hash}
            d={yards.map((n) => `M${x(n)},0v6` + (wide ? `M${x(n)},${height * 0.36}v7M${x(n)},${height * 0.58}v7` : "")).join("")}
          />

          <path className={css.offenseRoute} d={routePath(receiver.snap, receiver.target)} />
          <path className={css.defenseRoute} d={routePath(defender.snap, defender.target)} />
          <circle className={css.offenseStart} cx={receiver.snap.x} cy={receiver.snap.y} r={radius - 2} />
          <circle className={css.defenseStart} cx={defender.snap.x} cy={defender.snap.y} r={radius - 2} />

          <Dimension
            a={receiver.snap.x} b={defender.snap.x} y={receiver.snap.y + offset} dotY={receiver.snap.y}
            label={`${yd(cushion)} yd cushion${wide ? " at the snap" : ""}`}
            labelY={receiver.snap.y + offset + size + 4} size={size} minX={x(0) + 2} maxX={width}
          />
          <g className={css.arrival} data-shown={progress === 1}>
            <Dimension
              a={receiver.target.x} b={defender.target.x} y={receiver.target.y - offset} dotY={receiver.target.y}
              label={`${yd(open)} yd open${wide ? (projected === undefined ? " at the target" : " at the target, projected") : ""}`}
              labelY={receiver.target.y - offset - 9} size={size} minX={x(0) + 2} maxX={width}
            />
          </g>

          <circle className={css.defenseDot} data-testid="defender" cx={defenderNow.x} cy={defenderNow.y} r={radius} />
          {ghost && <circle className={css.ghost} data-testid="ghost" cx={ghost.x} cy={ghost.y} r={radius + 1} />}
          <circle className={css.offenseDot} data-testid="receiver" cx={receiverNow.x} cy={receiverNow.y} r={radius} />
        </svg>
      </div>
      <figcaption className={css.caption}>Distances are to scale, in yards. The route shape is illustrative.</figcaption>
    </figure>
  );
}
