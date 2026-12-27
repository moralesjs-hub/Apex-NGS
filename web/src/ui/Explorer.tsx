import type { UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigationType } from "react-router";
import { useStatsWeek, type Player } from "../api";
import { useSeason, useUrlState } from "../state";
import { Fit, fitOf, teamText } from "../teams";
import css from "./Explorer.module.css";
import { Leaderboard, sortRows, type Sort } from "./Leaderboard";
import { Message } from "./Message";
import { measured, Scatter, type Measure } from "./Scatter";
import { LAST_REGULAR_WEEK } from "./TrendChart";

export type SeasonRow = Player & { season: number };

export interface ExplorerConfig<T> {
  title: string;
  lede: string;
  /** URL key that holds the selected player. */
  urlKey: "wr" | "qb" | "player";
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
  /** Said when the season has nobody. */
  empty?: string;
}
/** `lowest`: the smallest number leads. Not for the first one, which also sets the order of the table. */
interface Leader<T> { label: string; measure: Measure<T>; lowest?: boolean }

/** Players who fit the search. "brown" is A.J. Brown and not every Brown, so a part of a team's name counts only when it is in nobody's name. */
export function search<T extends Player>(players: T[], query: string): T[] {
  const found = players.flatMap((player) => {
    const fit = fitOf(player, query);
    return fit === null ? [] : [{ player, fit }];
  });
  const named = found.some(({ fit }) => fit <= Fit.InName);
  return found.filter(({ fit }) => !named || fit < Fit.TeamPart).map(({ player }) => player);
}

const leaderOf = <T,>(rows: T[], m: Measure<T>, lowest = false): T | undefined =>
  rows.reduce<T | undefined>((best, row) => (best === undefined || (lowest ? m.value(row) < m.value(best) : m.value(row) > m.value(best)) ? row : best), undefined);

export function ordinal(n: number): string {
  const tail = n % 100 > 10 && n % 100 < 14 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${n}${tail}`;
}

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

/** For a link to a part of the page: Back from there puts the focus on the link again. */
function useReturnFocus(hash: string) {
  const link = useRef<HTMLAnchorElement>(null);
  const now = useLocation().hash;
  const type = useNavigationType();
  const before = useRef(now);
  useEffect(() => {
    if (type === "POP" && before.current === hash && now === "" && document.activeElement?.closest(hash)) link.current?.focus({ preventScroll: true });
    before.current = now;
  }, [now, hash, type]);
  return link;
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
  const { x, y, size, color, columns, noun, urlKey } = config;
  const season = useSeason();
  const { get, set } = useUrlState();
  const { q, min: minText, change, save } = useLiveFilters();
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const week = useStatsWeek();
  // A finished season needs no week.
  const through = week !== null && week < LAST_REGULAR_WEEK ? ` through week ${week}` : "";
  const toTable = useReturnFocus("#table");
  const panelRef = useRef<HTMLElement>(null);

  const volumes = all.map(size.value);
  const [lowest, highest] = [Math.min(...volumes), Math.max(...volumes)];
  const min = Math.min(Math.max(Number(minText) || lowest, lowest), highest);
  const teams = useMemo(() => [...new Set(all.flatMap((r) => (r.now_team ? [r.team, r.now_team] : [r.team])))].sort(), [all]);
  const askedTeam = get("team") ?? "";
  const team = teams.includes(askedTeam) ? askedTeam : "";

  const rows = useMemo(
    () => search(all, q).filter((r) => size.value(r) >= min && (!team || r.team === team || r.now_team === team)),
    [all, size, min, team, q],
  );

  const main = config.leaders[0].measure;
  const asked = get("sort");
  const known = asked === "player_name" || asked === "team" || columns.some((c) => c.key === asked);
  const sortKey = known ? asked! : main.key;
  const dir = get("dir") === "asc" ? "asc" : "desc";
  // Names and teams have no rank, so those sorts keep the main measure.
  const ranking = columns.find((c) => c.key === sortKey) ?? main;
  const lowestFirst = ranking.key === sortKey && dir === "asc";
  const sorted = useMemo(() => sortRows(rows, columns, { key: sortKey, dir }), [rows, columns, sortKey, dir]);

  const askedId = get(urlKey);
  const found = all.find((r) => r.player_id === askedId);
  // Nobody picked: the best of those shown, so a search for a team opens on one of its players.
  const current = found ?? leaderOf(rows, main) ?? leaderOf(all, main)!;
  // The only match is shown without picking him, so the visitor's own player is back when the filters go.
  const filtered = q !== "" || team !== "" || min > lowest;
  const only = filtered && rows.length === 1 ? rows[0]! : undefined;
  const selected = only ?? current;
  const selectedId = selected.player_id;
  const visible = rows.some((r) => r.player_id === selectedId);
  const rank = 1 + rows.filter((r) => (lowestFirst ? ranking.value(r) < ranking.value(selected) : ranking.value(r) > ranking.value(selected))).length;
  const among = (team && ` for ${team}`) + (min > lowest ? ` with at least ${min} ${size.label.toLowerCase()}` : "");

  const currentId = current.player_id;
  const pick = useCallback(
    (id: string, push: boolean) => {
      save();
      set({ [urlKey]: id }, { push });
    },
    [save, set, urlKey],
  );
  const select = useCallback((id: string) => pick(id, id !== currentId), [pick, currentId]);
  const selectFromTable = useCallback(
    (id: string) => {
      // From far down the table, the panel that just changed is off screen. Back returns to the row.
      const top = panelRef.current?.getBoundingClientRect().top ?? 0;
      const far = top < 0 || top > window.innerHeight * 0.7;
      pick(id, far || id !== currentId);
      if (far) {
        const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        panelRef.current?.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
      }
    },
    [pick, currentId],
  );

  function clear() {
    change({ q: "", min: "" });
    set({ q: null, min: null, team: null });
  }

  return (
    <div className={css.root} data-stale={stale || undefined}>
      <div className={css.filters}>
        <input className="input" type="search" aria-label="Search by name or team" placeholder="Name or team, such as Bengals" value={q} onChange={(e) => change({ q: e.target.value })} />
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
        {filtered && <button type="button" className="button" onClick={clear}>Clear filters</button>}
        <div className={css.count}>
          <p role="status">
            {stale ? `Loading ${season}` : filtered ? `Showing ${rows.length} of ${all.length} ${noun}` : `${all.length} ${noun}${through}`}
          </p>
          {rows.length > 1 && <a ref={toTable} className={css.toTable} href="#table">See all {rows.length}</a>}
        </div>
      </div>

      {/* Below the search box, which would jump if these went away above it. The best of a search is not the best of the season. */}
      {rows.length > 0 && !q.trim() && (
        <ul className={css.leaders} aria-label={`Leaders among the ${noun} shown`}>
          {config.leaders.map(({ label, measure, lowest }) => {
            const leader = leaderOf(rows, measure, lowest)!;
            return (
              <li key={label}>
                <button type="button" onClick={() => select(leader.player_id)}>
                  <span className="muted">{label}{among}</span> <strong>{leader.player_name}</strong> {measured(measure, leader)}
                </button>
              </li>
            );
          })}
        </ul>
      )}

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
            <h2>{selected.player_name} <span className={css.team}>{teamText(selected)}</span></h2>
            <p className={css.standing}>
              {askedId && !found && !only && `The player you had selected has no ${selected.season} figures, so this is the ${main.name.toLowerCase()} leader. `}
              {only
                ? `The only one of ${all.length} ${noun} that matches the filters.`
                : visible
                ? `${ordinal(rank)} of ${rows.length} shown by ${ranking.name.toLowerCase()}${lowestFirst ? ", lowest first" : ""}.`
                : `${selected.player_name} doesn't match the filters, so the chart and table leave this player out.`}
            </p>
          </div>
          {children(selected)}
        </section>
      </div>

      {rows.length > 0 && (
        <section id="table" tabIndex={-1} className={`panel ${css.table}`} aria-label="Leaderboard">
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
