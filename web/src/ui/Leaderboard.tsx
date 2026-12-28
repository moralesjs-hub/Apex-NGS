import { ArrowDown, ArrowUp } from "lucide-react";
import { memo, useCallback, useState } from "react";
import type { Player } from "../api";
import { teamText } from "../teams";
import css from "./Leaderboard.module.css";
import type { Measure } from "./Scatter";

export interface Sort { key: string; dir: "asc" | "desc" }

export function sortRows<T extends Player>(rows: T[], columns: Measure<T>[], sort: Sort): T[] {
  const column = columns.find((c) => c.key === sort.key);
  const sign = sort.dir === "asc" ? 1 : -1;
  const byName = (a: T, b: T) => a.player_name.localeCompare(b.player_name);
  return [...rows].sort((a, b) =>
    column
      ? sign * (column.value(a) - column.value(b)) || byName(a, b)
      : sign * (sort.key === "team" ? a.team.localeCompare(b.team) : byName(a, b)) || byName(a, b),
  );
}

interface Props<T> {
  /** Already sorted. */
  rows: T[];
  columns: Measure<T>[];
  sort: Sort;
  onSort: (sort: Sort) => void;
  caption: string;
  /** Heading of the first column. */
  nameLabel?: string;
  /** False leaves out the team column, as when the rows are the teams. */
  teamColumn?: boolean;
  selectedId: string;
  highlightId: string | null;
  onHighlight: (id: string | null) => void;
  onSelect: (id: string) => void;
}

interface RowProps<T> {
  row: T;
  columns: Measure<T>[];
  selected: boolean;
  highlighted: boolean;
  teamColumn: boolean;
  onHighlight: (id: string | null) => void;
  onSelect: (id: string) => void;
}

function RowView<T extends Player>({ row, columns, selected, highlighted, teamColumn, onHighlight, onSelect }: RowProps<T>) {
  const id = row.player_id;
  return (
    <tr
      data-selected={selected || undefined}
      data-highlighted={highlighted || undefined}
      onPointerEnter={(e) => e.pointerType !== "touch" && onHighlight(id)}
      onPointerLeave={() => onHighlight(null)}
      onClick={() => onSelect(id)}
    >
      <th scope="row">
        <button type="button" aria-pressed={selected} onFocus={() => onHighlight(id)} onBlur={() => onHighlight(null)}>
          {row.player_name}
        </button>
      </th>
      {teamColumn && <td className={css.team}>{teamText(row)}</td>}
      {columns.map((c) => <td key={c.key}>{c.cell ? c.cell(row) : c.format(c.value(row))}</td>)}
    </tr>
  );
}
const Row = memo(RowView) as typeof RowView;

export function Leaderboard<T extends Player>({ rows, columns, sort, onSort, caption, nameLabel = "Player", teamColumn = true, ...rest }: Props<T>) {
  const { selectedId, highlightId, onHighlight, onSelect } = rest;
  const [fits, setFits] = useState(false);
  const scroller = useCallback((box: HTMLDivElement | null) => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const table = box.querySelector("table")!;
    const observer = new ResizeObserver(() => setFits(table.offsetWidth <= box.clientWidth));
    observer.observe(box);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);
  const header = (key: string, label: string, title: string | undefined, first: Sort["dir"]) => {
    const active = sort.key === key;
    const Arrow = active && sort.dir === "asc" ? ArrowUp : ArrowDown;
    const next = active ? (sort.dir === "asc" ? "desc" : "asc") : first;
    return (
      <th key={key} scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} className={key === "team" ? css.team : undefined}>
        <button type="button" title={title} onClick={() => onSort({ key, dir: next })}>
          {label}
          <Arrow size={14} strokeWidth={1.75} className={css.arrow} aria-hidden="true" />
        </button>
      </th>
    );
  };

  return (
    <div ref={scroller} className={css.scroller} data-fits={fits || undefined}>
      <table className={css.table}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {header("player_name", nameLabel, undefined, "asc")}
            {teamColumn && header("team", "Team", undefined, "asc")}
            {columns.map((c) => header(c.key, c.label, c.note, "desc"))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row
              key={row.player_id}
              row={row}
              columns={columns}
              selected={row.player_id === selectedId}
              highlighted={row.player_id === highlightId}
              teamColumn={teamColumn}
              onHighlight={onHighlight}
              onSelect={onSelect}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
