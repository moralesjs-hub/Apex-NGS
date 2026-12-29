import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import css from "./History.module.css";
import type { Headline } from "./story";

export const Says = ({ fact, says }: Headline) => (
  <p className={css.headline}><strong>{fact}<span className="sr-only">.</span></strong> {says}</p>
);

interface ChoiceProps { stats: { key: string; label: string }[]; chosen: string; label: string; onChoose: (key: string) => void }

export const Choice = ({ stats, chosen, label, onChoose }: ChoiceProps) => (
  <div className={`segmented ${css.choice}`} role="group" aria-label={label}>
    {stats.map((s) => <button key={s.key} type="button" aria-pressed={s.key === chosen} onClick={() => onChoose(s.key)}>{s.label}</button>)}
  </div>
);

interface HeadProps {
  children: ReactNode;
  /** The seasons there are, oldest first. */
  seasons: number[];
  season: number;
  onSeason: (season: number) => void;
}

/** The name of a season, and a step to the ones beside it. A column in the chart is narrow for a finger. */
export function SeasonHead({ children, seasons, season, onSeason }: HeadProps) {
  const at = seasons.indexOf(season);
  return (
    <div className={css.seasonHead}>
      <h2>{children}</h2>
      {seasons.length > 1 && ([-1, 1] as const).map((by) => (
        <button key={by} type="button" className={css.step} aria-label={by < 0 ? "Season before" : "Season after"} disabled={seasons[at + by] === undefined} onClick={() => onSeason(seasons[at + by]!)}>
          {by < 0 ? <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" /> : <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}

/** What the marks in a chart mean. */
export const Key = ({ mark, children }: { mark: "star" | "line" | "pace"; children: ReactNode }) => (
  <span className={css.key}>
    <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true" data-mark={mark}>
      {mark === "star" ? <path d="M8 1 9.8 4.9 14 5.3 10.8 8.1 11.8 12.3 8 10.1 4.2 12.3 5.2 8.1 2 5.3 6.2 4.9Z" /> : mark === "line" ? <path d="M0 7h16" /> : <path d="M3 13V3a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v10" />}
    </svg>
    {children}
  </span>
);
