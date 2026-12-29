import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { useUrlState } from "../state";
import { useWidth } from "../ui/useWidth";
import { recordText } from "../words";
import css from "./GameByGame.module.css";
import { theTeam } from "./names";
import { winShare } from "./stats";
import { isRunning, resultsOf, tally, type Result } from "./story";
import type { Game, TeamSeason } from "./types";

const LABEL = 40;
const ROW = 38;
/** How high a win stands above the line of its row, and a loss hangs below it. */
const TALL = 12;

/** "beat the Rams 24-21". */
function told({ opponent, ours, theirs }: Result, season: number): string {
  const how = ours > theirs ? "beat" : ours < theirs ? "lost to" : "tied";
  return `${how} ${theTeam(opponent, season)} ${ours}-${theirs}`;
}

/** The other season to compare with, unless the fan picks one: the latest, or for the latest itself the best. */
function rival(season: TeamSeason, others: TeamSeason[]): TeamSeason {
  const latest = others.at(-1)!;
  return latest.season > season.season ? latest : others.reduce((best, t) => (winShare(t) >= winShare(best) ? t : best));
}

/** A season next to another one of the same team, win by win. `own` has every season of the team, oldest first. */
export function GameByGame({ season, own, games }: { season: TeamSeason; own: TeamSeason[]; games: Game[] }) {
  const { get, set } = useUrlState();
  const [ref, width] = useWidth<HTMLDivElement>(326);
  const [picked, setPicked] = useState({ pair: "", at: 0 });

  const others = own.filter((t) => t !== season);
  const other = others.find((t) => t.season === Number(get("vs"))) ?? rival(season, others);
  const rows = [season, other].map((t) => ({ season: t.season, results: resultsOf(games, t.team, t.season) }));
  const lengths = rows.map((r) => r.results.length);
  const [most, both] = [Math.max(...lengths), Math.min(...lengths)];
  if (both === 0) return null;

  // Two seasons start where the shorter one ends or, if it is being played, where it stands.
  const pair = `${season.team} ${season.season} ${other.season}`;
  const at = picked.pair === pair ? picked.at : both;
  const pick = (game: number) => setPicked({ pair, at: Math.min(most, Math.max(1, game)) });
  const record = (r: (typeof rows)[number], games = at) => recordText(tally(r.results.slice(0, games)));
  const past = [season, other].some(isRunning) ? rows[isRunning(season) ? 1 : 0] : undefined;
  const band = (width - LABEL) / most;
  const sentence = `After ${at} ${at === 1 ? "game" : "games"}: ${rows.map((r) => `${record(r)} in ${r.season}`).join(", ")}.`;
  const lines = rows.flatMap((r) => {
    const game = r.results[at - 1];
    return game ? [`${r.season}, week ${game.week}: ${told(game, r.season)}`] : [];
  });

  const pointAt = (event: PointerEvent<SVGSVGElement>) => pick(Math.ceil((event.clientX - event.currentTarget.getBoundingClientRect().left - LABEL) / band));
  function onKeyDown(event: KeyboardEvent) {
    const to = { ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1, Home: 1, End: most }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    pick(to);
  }

  return (
    <details className={css.root}>
      <summary>
        Game by game <span>{past ? `${record(past, both)} at this point in ${past.season}` : `next to ${other.season}`}</span>
      </summary>
      <label className={css.vs}>
        <span>Next to</span>
        <select className="input" value={other.season} onChange={(e) => set({ vs: e.target.value }, { push: true })}>
          {others.toReversed().map((t) => <option key={t.season} value={t.season}>{t.season}, {recordText(t)}</option>)}
        </select>
      </label>
      <div ref={ref}>
        <svg
          width={width}
          height={ROW * 2}
          className={css.strip}
          role="slider"
          tabIndex={0}
          aria-label="Games played"
          aria-valuemin={1}
          aria-valuemax={most}
          aria-valuenow={at}
          aria-valuetext={[sentence, ...lines].join(" ")}
          onKeyDown={onKeyDown}
          onPointerDown={pointAt}
          onPointerMove={(e) => { if (e.pointerType !== "touch" || e.buttons) pointAt(e); }}
        >
          <rect x={LABEL + band * (at - 1)} width={band} height={ROW * 2} rx={4} className={css.at} />
          {rows.map(({ season: year, results }, row) => {
            const y = ROW * (row + 0.5);
            return (
              <g key={year}>
                <text x={0} y={y + 4}>{year}</text>
                <line x1={LABEL} x2={LABEL + band * results.length} y1={y} y2={y} />
                {results.map(({ ours, theirs }, i) => (
                  <rect
                    key={i}
                    x={LABEL + band * i + 2}
                    y={ours > theirs ? y - TALL : ours < theirs ? y + 1 : y - 2}
                    width={band - 4}
                    height={ours === theirs ? 4 : TALL - 1}
                    rx={2}
                    className={ours > theirs ? css.win : css.loss}
                    data-later={i >= at || undefined}
                  />
                ))}
              </g>
            );
          })}
        </svg>
      </div>
      <p>{sentence}</p>
      <ul className={css.lines}>{lines.map((text) => <li key={text}>{text}</li>)}</ul>
      <p className={css.note}>Up is a win, down a loss. Slide along the games to see each one.</p>
    </details>
  );
}
