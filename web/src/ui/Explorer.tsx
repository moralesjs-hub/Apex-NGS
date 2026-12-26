import type { UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Player } from "../api";
import { useSeason, useUrlState } from "../state";
import css from "./Explorer.module.css";
import { Leaderboard, sortRows, type Sort } from "./Leaderboard";
import { Message } from "./Message";
import { measured, Scatter, type Measure } from "./Scatter";

export type SeasonRow = Player & { season: number };

export interface ExplorerConfig<T> {
  title: string;
  lede: string;
  /** URL key that holds the selected player. */
  urlKey: "wr" | "qb";
  /** Plural, lower case. */
  noun: string;
  x: Measure<T>;
  y: Measure<T>;
  size: Measure<T>;
  color: Measure<T>;
  xTitle: string;
  yTitle: string;
  /** Table columns, in order. */
  columns: Measure<T>[];
  /** Whoever tops the first one is selected until the person picks someone. It is also the first sort. */
  leaders: [Leader<T>, ...Leader<T>[]];
  /** Plain explanations of the made-up measures. */
  notes: string[];
}
interface Leader<T> { label: string; measure: Measure<T> }

const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f.'’]/g, "").replace(/-/g, " ").toLowerCase().trim();

/** Every word typed has to appear in the name or start the team code. */
export function matches(player: Player, query: string): boolean {
  const name = plain(player.player_name);
  const team = plain(player.team);
  return plain(query).split(/\s+/).every((word) => name.includes(word) || team.startsWith(word));
}

const leaderOf = <T,>(rows: T[], m: Measure<T>): T | undefined =>
  rows.reduce<T | undefined>((best, row) => (best === undefined || m.value(row) > m.value(best) ? row : best), undefined);

export function ordinal(n: number): string {
  const tail = n % 100 > 10 && n % 100 < 14 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${n}${tail}`;
}

const LIVE = ["q", "min"] as const;
type Drafts = Partial<Record<(typeof LIVE)[number], string>>;

/**
 * The search text and minimum. They answer at once, but reach the URL only after a pause,
 * because browsers limit how often a page may rewrite its address. One timer writes both,
 * since two URL writes in the same tick would undo each other.
 */
function useLiveFilters() {
  const { get, set } = useUrlState();
  const [drafts, setDrafts] = useState<Drafts>({});
  const latestSet = useRef(set);
  useEffect(() => {
    latestSet.current = set;
  }, [set]);
  const stored = { q: get("q") ?? "", min: get("min") ?? "" };
  const { q = stored.q, min = stored.min } = drafts;
  const unsaved = q !== stored.q || min !== stored.min;
  useEffect(() => {
    if (!unsaved) return setDrafts((d) => (LIVE.some((key) => key in d) ? {} : d));
    const timer = setTimeout(() => latestSet.current({ q, min }), 250);
    return () => clearTimeout(timer);
  }, [q, min, unsaved]);
  const change = (next: Drafts) => setDrafts((d) => ({ ...d, ...next }));
  return { q, min, change };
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
      ) : query.isError ? (
        <Message title={query.error.message} onRetry={() => void query.refetch()}>
          The {season} {config.noun} could not be loaded.
        </Message>
      ) : query.data.length === 0 ? (
        <Message title={`No ${config.noun} for ${season}`}>Pick another season above.</Message>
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
  const { x, y, size, color, columns, noun, urlKey } = config;
  const season = useSeason();
  const { get, set } = useUrlState();
  const { q, min: minText, change } = useLiveFilters();
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const volumes = all.map(size.value);
  const [lowest, highest] = [Math.min(...volumes), Math.max(...volumes)];
  const min = Math.min(Math.max(Number(minText) || lowest, lowest), highest);
  const teams = useMemo(() => [...new Set(all.map((r) => r.team))].sort(), [all]);
  const askedTeam = get("team") ?? "";
  const team = teams.includes(askedTeam) ? askedTeam : "";

  const rows = useMemo(
    () => all.filter((r) => size.value(r) >= min && (!team || r.team === team) && matches(r, q)),
    [all, size, min, team, q],
  );

  const main = config.leaders[0].measure;
  const asked = get("sort");
  const known = asked === "player_name" || asked === "team" || columns.some((c) => c.key === asked);
  const sortKey = known ? asked! : main.key;
  const dir = get("dir") === "asc" ? "asc" : "desc";
  const sorted = useMemo(() => sortRows(rows, columns, { key: sortKey, dir }), [rows, columns, sortKey, dir]);

  const askedId = get(urlKey);
  const found = all.find((r) => r.player_id === askedId);
  const selected = found ?? leaderOf(all, main)!;
  const selectedId = selected.player_id;
  const visible = rows.some((r) => r.player_id === selectedId);
  const rank = 1 + rows.filter((r) => main.value(r) > main.value(selected)).length;
  const filtered = q !== "" || team !== "" || min > lowest;

  const select = useCallback((id: string) => set({ [urlKey]: id }), [set, urlKey]);
  const selectFromTable = useCallback(
    (id: string) => {
      select(id);
      // From far down the table, the panel that just changed is off screen.
      const top = panelRef.current?.getBoundingClientRect().top ?? 0;
      if (top < 0 || top > window.innerHeight * 0.7) {
        const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        panelRef.current?.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
      }
    },
    [select],
  );

  function clear() {
    change({ q: "", min: "" });
    set({ q: null, min: null, team: null });
  }

  return (
    <div className={css.root} data-stale={stale || undefined}>
      {rows.length > 0 && (
        <ul className={css.leaders} aria-label={`Leaders among the ${noun} shown`}>
          {config.leaders.map(({ label, measure }) => {
            const leader = leaderOf(rows, measure)!;
            return (
              <li key={label}>
                <button type="button" onClick={() => select(leader.player_id)}>
                  <span className="muted">{label}</span> <strong>{leader.player_name}</strong> {measured(measure, leader)}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className={css.filters}>
        <input className="input" type="search" aria-label="Search by name or team" placeholder="Name or team, such as CIN" value={q} onChange={(e) => change({ q: e.target.value })} />
        <label className={css.slider}>
          <span>At least <b>{min}</b> {size.label.toLowerCase()}</span>
          <input
            type="range"
            min={lowest}
            max={highest}
            value={min}
            disabled={lowest === highest}
            onChange={(e) => change({ min: Number(e.target.value) <= lowest ? "" : e.target.value })}
          />
        </label>
        <select className="input" aria-label="Team" value={team} onChange={(e) => set({ team: e.target.value })}>
          <option value="">All teams</option>
          {teams.map((t) => <option key={t}>{t}</option>)}
        </select>
        <p className={css.count} role="status">
          {stale ? `Loading ${season}` : filtered ? `Showing ${rows.length} of ${all.length} ${noun}` : `Showing all ${all.length} ${noun}`}
        </p>
        {filtered && <button type="button" className="button" onClick={clear}>Clear filters</button>}
      </div>

      <div className={css.stage}>
        {rows.length > 0 ? (
          <section className={`panel ${css.chart}`} aria-label="Chart">
            <Scatter
              rows={rows} all={all} x={x} y={y} size={size} color={color}
              xTitle={config.xTitle} yTitle={config.yTitle}
              label={`${config.title}: arrow keys move between players, Enter selects`}
              selectedId={selectedId} highlightId={highlightId} onHighlight={setHighlightId} onSelect={select}
            />
            <div className={css.notes}>
              {config.notes.map((note) => <p key={note}>{note}</p>)}
            </div>
          </section>
        ) : (
          <Message title={`No ${noun} match these filters`}>
            Try a shorter search, a lower minimum or all teams.
          </Message>
        )}

        <section ref={panelRef} className={`panel ${css.player}`} aria-label="Selected player">
          <div>
            <h2>{selected.player_name} <span className={css.team}>{selected.team}</span></h2>
            <p className={css.standing}>
              {askedId && !found && `The player you had selected has no ${selected.season} figures, so this is the ${main.label} leader. `}
              {visible
                ? `${ordinal(rank)} of ${rows.length} shown by ${main.title ?? main.label}.`
                : `${selected.player_name} doesn't match the filters, so the chart and table leave this player out.`}
            </p>
          </div>
          {children(selected)}
        </section>
      </div>

      {rows.length > 0 && (
        <section className="panel" aria-label="Leaderboard">
          <Leaderboard
            rows={sorted} columns={columns} sort={{ key: sortKey, dir }}
            onSort={(next: Sort) => set({ sort: next.key, dir: next.dir })}
            caption={`${config.title}, ${selected.season} season`}
            selectedId={selectedId} highlightId={highlightId} onHighlight={setHighlightId} onSelect={selectFromTable}
          />
        </section>
      )}
    </div>
  );
}
