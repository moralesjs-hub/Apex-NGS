import { useEffect, useState } from "react";
import type { Lens, Reading } from "../perspective";
import { ordinal } from "./ordinal";
import css from "./TwoDots.module.css";
import { useTween } from "./useTween";

/** Yellow for offense, blue for defense and white for kickers, as everywhere on the site. On Compare, player one and two. */
export type Tone = "offense" | "defense" | "neutral";

interface Props<T> {
  lens: Lens<T>;
  row: T;
  /** Missing when there are too few plays to judge. */
  reading: Reading | undefined;
  tone?: Tone;
  /** The second dot starts on the first and slides to its place. */
  reveal?: boolean;
}

/** The line itself. Without the second dot, it is a question. */
export function Line({ known, missed }: { known: number; missed?: number }) {
  const x = (at: number) => `${at * 100}%`;
  // Dots that would cover each other part slightly, one up and one down.
  const part = missed === undefined ? 0 : 6 * Math.max(0, 1 - Math.abs(known - missed) / 0.06);
  return (
    <svg className={css.svg} height="28" aria-hidden="true">
      <line className={css.rail} x1="0%" x2="100%" y1="14" y2="14" />
      {missed !== undefined && <line className={css.join} x1={x(known)} x2={x(missed)} y1="14" y2="14" />}
      <circle className={css.known} cx={x(known)} cy={14 - part} r="7" />
      {missed !== undefined && <circle className={css.missed} cx={x(missed)} cy={14 + part} r="8" />}
    </svg>
  );
}

/** The site's own picture: the box score's dot and the dot it misses, on one line from worst to best. */
export function TwoDots<T>({ lens, row, reading, tone = "offense", reveal = false }: Props<T>) {
  const [out, setOut] = useState(!reveal);
  useEffect(() => setOut(true), []);
  const known = reading?.known.at ?? 0;
  const missed = out ? (reading?.missed.at ?? 0) : known;
  const [a, b] = useTween([known, missed], reveal ? 700 : 300) as [number, number];
  const lines = [
    { key: "known", label: "Box score", text: lens.known.say(row), spot: reading?.known },
    { key: "missed", label: "What it misses", text: lens.missed.say(row), spot: reading?.missed },
  ];
  return (
    <div className={css.root} data-tone={tone}>
      <p className={css.verdict}>{reading ? lens[reading.verdict] : "Too few plays to judge"}</p>
      {reading && (
        <div className={css.line} aria-hidden="true">
          <Line known={a} missed={b} />
          <p><span>{lens.ends?.[0] ?? "Worst"}</span><span>{lens.ends?.[1] ?? "Best"} of {reading.of}{lens.enough && " regulars"}</span></p>
        </div>
      )}
      <dl className={css.facts}>
        {lines.map(({ key, label, text, spot }) => (
          <div key={key}>
            <dt><i data-dot={key} aria-hidden="true" />{label}</dt>
            <dd>{text}</dd>
            {spot && <dd className={css.rank}>{spot.tied && "Tied "}{ordinal(spot.rank)}<span className="sr-only"> of {reading!.of}</span></dd>}
          </div>
        ))}
      </dl>
    </div>
  );
}
