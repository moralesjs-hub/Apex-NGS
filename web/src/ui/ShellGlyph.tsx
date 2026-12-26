import css from "./ShellGlyph.module.css";

/** Deep zones as shares of the field's width, left to right. */
const ZONES: Record<number, number[]> = {
  1: [1],
  2: [1 / 2, 1 / 2],
  3: [1 / 3, 1 / 3, 1 / 3],
  4: [1 / 4, 1 / 4, 1 / 4, 1 / 4],
  6: [1 / 2, 1 / 4, 1 / 4],
};

const WIDTH = 48;

/** How a coverage divides the deep field, one dot per deep defender. Decorative: the name sits beside it. */
export function ShellGlyph({ cover }: { cover: number }) {
  let left = 0;
  const zones = (ZONES[cover] ?? []).map((share) => {
    const zone = { x: left, width: share * WIDTH };
    left += zone.width;
    return zone;
  });
  return (
    <svg className={css.glyph} width={WIDTH} height={36} aria-hidden="true">
      {zones.map((zone) => (
        <g key={zone.x}>
          <rect className={css.zone} x={zone.x + 1} y={1} width={zone.width - 2} height={22} rx={2} />
          <circle className={css.defender} cx={zone.x + zone.width / 2} cy={12} r={2.5} />
        </g>
      ))}
      <line className={css.scrimmage} x1={0} x2={WIDTH} y1={34} y2={34} />
    </svg>
  );
}
