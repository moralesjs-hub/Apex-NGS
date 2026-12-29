import type { UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStatsWeek, type Player } from "../api";
import { useSeason, useUrlState } from "../state";
import { Fit, fitOf, teamText } from "../teams";
import css from "./Explorer.module.css";
import { Leaderboard, sortRows, type Sort } from "./Leaderboard";
import { Message } from "./Message";
import { misses, readAll, type Lens } from "../perspective";
import { Scatter, type Measure } from "./Scatter";
import { TwoDots, type Tone } from "./TwoDots";
import { LAST_REGULAR_WEEK } from "./TrendChart";

export type SeasonRow = Player & { season: number };

export interface ExplorerConfig<T> {
  title: string;
  lede: string;
  /** URL key that holds the selected player. */
  urlKey: "wr" | "qb" | "player";
  /** Plural, lower case. */
  noun: string;
  /** What the box score says, and what it misses. The page is built around it. */
  lens: Lens<T>;
  tone?: Tone;
  /** The box score's stat. The table is sorted by it at first. */
  x: Measure<T>;
  /** What it misses. */
  y: Measure<T>;
  /** What the slider goes by. */
  volume: Measure<T>;
  xTitle: string;
  yTitle: string;
  /** Table columns, in order. */
  columns: Measure<T>[];
  /** Plain explanations of the made-up measures. */
  notes: string[];
  /** Said when the season has nobody. */
  empty?: string;
}

/** Players who fit the search. "brown" is A.J. Brown and not every Brown, so a part of a team's name counts only when it is in nobody's name. */
export function search<T extends Player>(players: T[], query: string): T[] {
  const found = players.flatMap((player) => {
    const fit = fitOf(player, query);
    return fit === null ? [] : [{ player, fit }];
  });
  const named = found.some(({ fit }) => fit <= Fit.InName);
  return found.filter(({ fit }) => !named || fit < Fit.TeamPart).map(({ player }) => player);
}

/** What Blitz is asked about the player on screen. It looks the figures up itself. */
export const aboutPlayer = ({ player_name, season }: SeasonRow) => `What does the box score miss about ${player_name} in ${season}?`;

const leaderOf = <T,>(rows: T[], m: Measure<T>): T | undefined =>
  rows.reduce<T | undefined>((best, row) => (best === undefined || m.value(row) > m.value(best) ? row : best), undefined);

/** How many names each half of the list of misses has. */
const NAMED = 3;

const LIVE = ["q", "min"] as const;
type Drafts = Partial<Record<(typeof LIVE)[number], string>>;

/**
 * The search text and minimum. They answer at once, but reach the URL only after a pause,
 * because browsers limit how often a page may rewrite its address.
 */
function useLiveFilters() {
  const { get, set } = useUrlState();
  const [drafts, setDrafts] = useState<Drafts>({});
  const stored = { q: get("q") ?? "", min: get("min") ?? "" };
  const { q = stored.q, min = stored.min } = drafts;
  const unsaved = q !== stored.q || min !== stored.min;
  useEffect(() => {
    if (!unsaved) return setDrafts((d) => (LIVE.some((key) => key in d) ? {} : d));
    const timer = setTimeout(() => set({ q, min }), 250);
    return () => clearTimeout(timer);
    // `set` changes with the address, so a filter dropped on the way to another screen is saved when the visitor turns back.
  }, [q, min, unsaved, set]);
  const change = (next: Drafts) => setDrafts((d) => ({ ...d, ...next }));
  /** Saves at once, before a pick adds a history step, so Back finds the list as it was. */
  const save = useCallback(() => { if (unsaved) set({ q, min }); }, [q, min, unsaved, set]);
  return { q, min, change, save };
}

interface Props<T> {
  config: ExplorerConfig<T>;
  query: UseQueryResult<T[]>;
  children: (player: T) => ReactNode;
}

export function Explorer<T extends SeasonRow>({ config, query, children }: Props<T>) {
  const season = useSeason();
  return (
    <>
      <header>
        <h1>{config.title}</h1>
        <p className="lede">{config.lede}</p>
      </header>
      {query.isPending ? (
        <Message title={`Loading ${config.noun}`} busy />
      ) : query.isError && !query.data ? (
        <Message title={query.error.message} onRetry={() => void query.refetch()}>
          The {season} {config.noun} could not be loaded.
        </Message>
      ) : query.data.length === 0 ? (
        <Message title={`No ${config.noun} for ${season}`}>{config.empty ?? "Pick another season above."}</Message>
      ) : (
        <Loaded config={config} all={query.data} stale={query.isPlaceholderData}>{children}</Loaded>
      )}
    </>
  );
}

interface LoadedProps<T> {
  config: ExplorerConfig<T>;
  all: T[];
  /** The rows belong to the season before the switch. */
  stale: boolean;
  children: (player: T) => ReactNode;
}

function Loaded<T extends SeasonRow>({ config, all, stale, children }: LoadedProps<T>) {
  const { lens, tone = "offense", x, y, volume, columns, noun, urlKey } = config;
  const season = useSeason();
  const { get, set } = useUrlState();
  const { q, min: minText, change, save } = useLiveFilters();
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const week = useStatsWeek();
  // A finished season needs no week.
  const through = week !== null && week < LAST_REGULAR_WEEK ? ` through week ${week}` : "";
  const panelRef = useRef<HTMLElement>(null);

  const volumes = all.map(volume.value);
  const [lowest, highest] = [Math.min(...volumes), Math.max(...volumes)];
  const min = Math.min(Math.max(Number(minText) || lowest, lowest), highest);
  const teams = useMemo(() => [...new Set(all.flatMap((r) => (r.now_team ? [r.team, r.now_team] : [r.team])))].sort(), [all]);
  const askedTeam = get("team") ?? "";
  const team = teams.includes(askedTeam) ? askedTeam : "";

  const rows = useMemo(
    () => search(all, q).filter((r) => volume.value(r) >= min && (!team || r.team === team || r.now_team === team)),
    [all, volume, min, team, q],
  );
  // Everyone is judged against the whole season, whatever the filters show.
  const readings = useMemo(() => readAll(lens, all), [lens, all]);
  const wrong = useCallback((r: T) => (readings.get(r)?.verdict ?? "same") !== "same", [readings]);

  const asked = get("sort");
  const known = asked === "player_name" || asked === "team" || columns.some((c) => c.key === asked);
  const sortKey = known ? asked! : x.key;
  const dir = get("dir") === "asc" ? "asc" : "desc";
  const sorted = useMemo(() => sortRows(rows, columns, { key: sortKey, dir }), [rows, columns, sortKey, dir]);

  const askedId = get(urlKey);
  const found = all.find((r) => r.player_id === askedId);
  // Nobody picked: of those the box score is wrong about, the one with the most plays, whom most people know.
  const first = (list: T[]) => leaderOf(list.filter(wrong), volume) ?? leaderOf(list, x);
  const current = found ?? first(rows) ?? first(all)!;
  // The only match is shown without picking him, so the visitor's own player is back when the filters go.
  const filtered = q !== "" || team !== "" || min > lowest;
  const only = filtered && rows.length === 1 ? rows[0]! : undefined;
  const selected = only ?? current;
  const selectedId = selected.player_id;
  const visible = rows.some((r) => r.player_id === selectedId);

  const currentId = current.player_id;
  const pick = useCallback(
    (id: string, push: boolean) => {
      save();
      set({ [urlKey]: id }, { push });
    },
    [save, set, urlKey],
  );
  const selectFromBelow = useCallback(
    (id: string) => {
      // From the chart on a phone, or far down the table, the panel that just changed is off screen. Back returns to the place.
      const top = panelRef.current?.getBoundingClientRect().top ?? 0;
      const far = top < 0 || top > window.innerHeight * 0.7;
      pick(id, far || id !== currentId);
      if (far) {
        // At once, because a smooth one is cut short when the new player's chart loads.
        panelRef.current?.scrollIntoView({ block: "start" });
      }
    },
    [pick, currentId],
  );

  function clear() {
    change({ q: "", min: "" });
    set({ q: null, min: null, team: null });
  }

  const note = askedId && !found && !only
    ? `The player you had selected has no ${selected.season} figures.`
    : !visible && `${selected.player_name} doesn't match the filters, so the chart and table leave this player out.`;

  return (
    <div className={css.root} data-stale={stale || undefined}>
      <div className={css.filters}>
        <input className="input" type="search" aria-label="Search by name or team" placeholder="Name or team" value={q} onChange={(e) => change({ q: e.target.value })} />
        <select className="input" aria-label="Team" value={team} onChange={(e) => set({ team: e.target.value })}>
          <option value="">All teams</option>
          {teams.map((t) => <option key={t}>{t}</option>)}
        </select>
        {filtered && <button type="button" className="button" onClick={clear}>Clear filters</button>}
        <p className={css.count} role="status">
          {stale ? `Loading ${season}` : filtered ? `Showing ${rows.length} of ${all.length} ${noun}` : `${all.length} ${noun}${through}`}
        </p>
      </div>

      <div className={css.stage}>
        <section ref={panelRef} className={`panel ${css.player}`} aria-label="Selected player">
          <div>
            <h2>{selected.player_name} <span className={css.team}>{teamText(selected)}</span></h2>
            {note && <p className={css.standing}>{note}</p>}
          </div>
          <div data-tour="two-dots">
            <TwoDots lens={lens} row={selected} reading={readings.get(selected)} tone={tone} />
          </div>
          {children(selected)}
        </section>

        {rows.length > 0 ? (
          <div className={css.all} data-tour="player-table">
            <Misses config={config} rows={rows} readings={readings} selectedId={selectedId} onSelect={selectFromBelow} />
            <section className={`panel ${css.chart}`} aria-label="Chart">
              <h2>All {noun}</h2>
              <Scatter
                rows={rows} all={all} x={x} y={y} marked={wrong} side={tone === "defense" ? "defense" : "offense"}
                xTitle={config.xTitle} yTitle={config.yTitle}
                label={`${config.title}: arrow keys move between players, Enter selects`}
                selectedId={selectedId} highlightId={highlightId} onHighlight={setHighlightId} onSelect={selectFromBelow}
              />
              <p className={css.notes}>Coloured dots are players the box score misses. Upper left is better than it shows, lower right is worse.</p>
            </section>
            <section id="table" className={`panel ${css.table}`} aria-label="Leaderboard">
              <label className={css.slider}>
                <span>At least <b>{min}</b> {volume.label.toLowerCase()}</span>
                <input
                  type="range"
                  min={lowest}
                  max={highest}
                  value={min}
                  disabled={lowest === highest}
                  onChange={(e) => change({ min: Number(e.target.value) <= lowest ? "" : e.target.value })}
                />
              </label>
              <Leaderboard
                rows={sorted} columns={columns} sort={{ key: sortKey, dir }}
                onSort={(next: Sort) => set({ sort: next.key, dir: next.dir })}
                caption={`${config.title}, ${selected.season} season`}
                selectedId={selectedId} highlightId={highlightId} onHighlight={setHighlightId} onSelect={selectFromBelow}
              />
              <div className={css.notes}>{config.notes.map((text) => <p key={text}>{text}</p>)}</div>
            </section>
          </div>
        ) : (
          <Message title={`No ${noun} match these filters`}>
            Try a shorter search, a lower minimum or all teams.
          </Message>
        )}
      </div>
    </div>
  );
}

interface MissesProps<T> { config: ExplorerConfig<T>; rows: T[]; readings: ReturnType<typeof readAll<T>>; selectedId: string; onSelect: (id: string) => void }

/** Who is better and worse than the box score says, among those shown. */
function Misses<T extends SeasonRow>({ config, rows, readings, selectedId, onSelect }: MissesProps<T>) {
  const shown = new Map(rows.flatMap((row) => { const reading = readings.get(row); return reading ? [[row, reading] as const] : []; }));
  const halves = (["better", "worse"] as const).map((verdict) => ({ verdict, names: misses(shown, verdict).slice(0, NAMED) })).filter((h) => h.names.length > 0);
  if (halves.length === 0) return null;
  return (
    <section className={css.misses} aria-label="What the box score misses">
      {halves.map(({ verdict, names }) => (
        <div key={verdict}>
          <h2>{config.lens[verdict]}</h2>
          <ul>
            {names.map((row) => (
              <li key={row.player_id}>
                <button type="button" className="button" aria-pressed={row.player_id === selectedId} onClick={() => onSelect(row.player_id)}>{row.player_name}</button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
