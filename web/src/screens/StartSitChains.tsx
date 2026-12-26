import { formatPoints, type Pick } from "../fantasy";
import { useTween } from "../ui/useTween";
import { useWidth } from "../ui/useWidth";
import { toneOf } from "./StartSitPick";
import css from "./StartSit.module.css";

const LANE = 50;
const TOP = 14;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** One scale for everyone, always including zero, so a small lead looks small. */
export function pointScale(width: number, values: number[]) {
  const from = Math.min(0, Math.floor(Math.min(...values) / 5) * 5);
  const to = Math.max(15, Math.ceil(Math.max(...values) / 5) * 5);
  // The right edge is kept free for the numbers.
  const scale = (width - 56) / (to - from);
  const lines: number[] = [];
  for (let n = from; n <= to; n += 5) lines.push(n);
  return { x: (points: number) => (points - from) * scale + 2, lines };
}

/** The gap between the top two, measured like a first down: two sticks and a chain, on a field marked in points. */
export function StartSitChains({ pick, slots }: { pick: Pick; slots: string[] }) {
  const [ref, width] = useWidth<HTMLDivElement>(320);
  const lanes = pick.players.filter((p) => p.status === "ok" && p.points !== null);
  const shown = useTween(lanes.map((p) => p.points!));
  const one = lanes.findIndex((p) => p.player_id === pick.pick);
  const two = lanes.findIndex((p) => p.player_id === pick.runner_up);
  if (one < 0 || two < 0) return null;

  const actuals = lanes.flatMap((p) => (p.actual === null ? [] : [p.actual]));
  const { x, lines } = pointScale(width, [...lanes.map((p) => p.points!), ...actuals]);
  const dotY = (lane: number) => TOP + lane * LANE + 28;
  const field = TOP + lanes.length * LANE;
  const chainY = field + 12;
  const height = chainY + 48;
  const gap = Math.abs(lanes[one]!.points! - lanes[two]!.points!);
  const label = `${formatPoints(gap)} ${formatPoints(gap) === "1.0" ? "point" : "points"} apart`;
  const [left, right] = [x(shown[one]!), x(shown[two]!)].sort((a, b) => a - b) as [number, number];

  const summary = lanes
    .map((p) => `${p.player_name} ${formatPoints(p.points!)}${p.actual === null ? "" : `, scored ${formatPoints(p.actual)}`}`)
    .join(". ");

  return (
    <figure className={css.chains}>
      <div ref={ref} className={css.strip}>
        <svg width={width} height={height} role="img" aria-label={`Projected points. ${summary}. The top two are ${label}.`}>
          {lines.map((n) => (
            <g key={n}>
              <line className={n === 0 ? css.goal : css.yard} x1={x(n)} x2={x(n)} y1={0} y2={height - 20} />
              <text className={css.mark} x={x(n)} y={height - 5} textAnchor={x(n) < 8 ? "start" : "middle"}>{n}</text>
            </g>
          ))}
          {lanes.map((p, i) => (
            <line key={p.player_id} className={css.run} data-tone={toneOf(p.player_id, slots)} x1={x(0)} x2={x(shown[i]!)} y1={dotY(i)} y2={dotY(i)} />
          ))}
          {[one, two].map((i) => (
            <line key={i} className={css.stick} x1={x(shown[i]!)} x2={x(shown[i]!)} y1={dotY(i)} y2={chainY + 5} />
          ))}
          <line className={css.chain} x1={left} x2={right} y1={chainY} y2={chainY} />
          <text className={css.gap} x={clamp((left + right) / 2, 56, width - 56)} y={chainY + 20} textAnchor="middle">{label}</text>
          {lanes.map((p, i) => {
            const at = x(shown[i]!);
            const actual = p.actual === null ? null : x(p.actual);
            return (
              <g key={p.player_id}>
                <text className={css.who} x={8} y={dotY(i) - 12}>{p.player_name}</text>
                {actual !== null && <circle className={css.ring} cx={actual} cy={dotY(i)} r={6} />}
                <circle className={css.dot} data-tone={toneOf(p.player_id, slots)} cx={at} cy={dotY(i)} r={7} />
                <text className={css.projected} x={width - 10} y={dotY(i) + 5} textAnchor="end">{formatPoints(p.points!)}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <figcaption>Projected points, to scale.{actuals.length > 0 && " Rings show what each player scored."}</figcaption>
    </figure>
  );
}
