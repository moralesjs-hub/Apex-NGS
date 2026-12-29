import { useMemo, useRef, useState } from "react";
import { useTeams, type Player, type TeamSide, type TeamStats, type TeamWeek } from "../api";
import { useSeason, useUrlState } from "../state";
import { FULL_NAMES, NICKNAMES } from "../teams";
import { AskBlitz } from "../blitz/AskBlitz";
import { DEFENSE as ALLOWED, OFFENSE as SCORED, readAll } from "../perspective";
import layout from "../ui/Explorer.module.css";
import { Leaderboard, sortRows, type Sort } from "../ui/Leaderboard";
import { HistoryLink } from "../ui/links";
import { Message } from "../ui/Message";
import { ordinal } from "../ui/ordinal";
import { Scatter, type Measure } from "../ui/Scatter";
import { ScreenLink } from "../ui/ScreenLink";
import { LAST_REGULAR_WEEK, TrendChart } from "../ui/TrendChart";
import { TwoDots } from "../ui/TwoDots";
import css from "./Teams.module.css";

/** A team in the shape that the chart and table take: its code is the id, and its nickname the name. */
type Row = Player & TeamStats;

/** "+0.18". A value that rounds to nothing has no sign. */
export function signed(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(2)}`;
}

const record = (t: TeamStats) => `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ""}`;
const nickname = (code: string) => NICKNAMES[code] ?? code;
const overall = (t: TeamStats) => t.offense.epa + t.defense.epa;
const one = (value: number) => value.toFixed(1);

const OVERALL: Measure<Row> = {
  key: "overall", label: "Overall", name: "Overall", note: "Offense and defense added together",
  value: overall, format: signed,
};
const OFFENSE: Measure<Row> = {
  key: "offense", label: "Offense", name: "Offense", note: "Points added per play",
  value: (t) => t.offense.epa, format: signed,
};
const DEFENSE: Measure<Row> = {
  key: "defense", label: "Defense", name: "Defense", note: "Points taken away per play",
  value: (t) => t.defense.epa, format: signed,
};
const COLUMNS: Measure<Row>[] = [
  OVERALL, OFFENSE, DEFENSE,
  {
    key: "record", label: "Record", name: "Record", note: "Wins, losses and ties",
    value: (t) => (t.wins + t.ties / 2) / (t.wins + t.losses + t.ties || 1), format: String, cell: record,
  },
  { key: "points", label: "Scores", name: "Scores", note: "Points scored a game", value: (t) => t.points, format: one },
  { key: "allowed", label: "Gives up", name: "Gives up", note: "Points given up a game", value: (t) => t.points_allowed, format: one },
];

/** The rows of the panel's table. `less` names the side where a smaller number is the better one. */
const RANKED: { label: string; value: (side: TeamSide) => number; format: (value: number) => string; less?: "offense" | "defense" }[] = [
  { label: "Per play", value: (s) => s.epa, format: signed },
  { label: "Passing", value: (s) => s.pass, format: signed },
  { label: "Running", value: (s) => s.rush, format: signed },
  { label: "Yards a game", value: (s) => s.yards, format: (v) => v.toFixed(0), less: "defense" },
  { label: "Turnovers", value: (s) => s.turnovers, format: String, less: "offense" },
];

/** 1 is the best. Teams that are level share a rank. */
export const rankOf = (value: number, all: number[], lessIsBetter = false) =>
  1 + all.filter((other) => (lessIsBetter ? other < value : other > value)).length;

const chartText = (t: Row) => t.team;
const chartNote = (t: Row) => t.player_name;

const kickoff = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

function note(week: TeamWeek): string {
  const game = `${week.home ? "vs" : "at"} the ${nickname(week.opponent)}`;
  if (week.points === null || week.points_allowed === null) return game;
  const result = week.points > week.points_allowed ? "won" : week.points < week.points_allowed ? "lost" : "tied";
  return `${game}, ${result} ${week.points}-${week.points_allowed}`;
}

export function Teams() {
  const season = useSeason();
  const query = useTeams(season);
  const data = query.data?.data ?? [];
  const week = query.data?.through_week ?? null;
  return (
    <>
      <header>
        <h1>Teams</h1>
        <p className="lede">
          The score shows who won. Every pass and run shows who is good.
          {data.length > 0 && week !== null && week < LAST_REGULAR_WEEK && ` Through week ${week}.`}
        </p>
      </header>
      {query.isPending ? (
        <Message title="Loading teams" busy />
      ) : query.isError && !query.data ? (
        <Message title={query.error.message} onRetry={() => void query.refetch()}>
          The {season} teams could not be loaded.
        </Message>
      ) : data.length === 0 ? (
        <Message title={`No team figures for ${season} yet`}>They arrive with the next data update. Or pick another season above.</Message>
      ) : (
        <Loaded teams={data} stale={query.isPlaceholderData} />
      )}
    </>
  );
}

function Loaded({ teams, stale }: { teams: TeamStats[]; stale: boolean }) {
  const season = useSeason();
  const { get, set } = useUrlState();
  const panel = useRef<HTMLElement>(null);
  const rows = useMemo<Row[]>(() => teams.map((t) => ({ ...t, player_id: t.team, player_name: nickname(t.team) })), [teams]);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // The server lists the best first.
  const current = rows.find((r) => r.team === get("team")) ?? rows[0]!;
  const asked = get("sort");
  const sortKey = asked === "player_name" || COLUMNS.some((c) => c.key === asked) ? asked! : OVERALL.key;
  const sort: Sort = { key: sortKey, dir: get("dir") === "asc" ? "asc" : "desc" };

  function selectFromBelow(id: string) {
    // From the chart on a phone, or far down the table, the panel that just changed is off screen. Back returns to the place.
    const top = panel.current?.getBoundingClientRect().top ?? 0;
    const far = top < 0 || top > window.innerHeight * 0.7;
    set({ team: id }, { push: far || id !== current.team });
    if (far) {
      panel.current?.scrollIntoView({ block: "start" });
    }
  }

  return (
    <div className={layout.root} data-stale={stale || undefined}>
      <div className={layout.stage}>
        <section ref={panel} className={`panel ${layout.player}`} aria-label="Selected team" data-tour="team-panel">
          <TeamPanel team={current} all={rows} season={season} />
        </section>

        <div className={layout.all}>
          <section className={`panel ${layout.chart}`} aria-label="Chart">
            <h2>All teams</h2>
            <Scatter
              rows={rows} all={rows} x={OFFENSE} y={DEFENSE} text={chartText} describe={chartNote} labelAll
              xTitle="Offense: points added per play" yTitle="Defense: points taken away per play"
              label="Teams by offense and defense: arrow keys move between teams, Enter selects"
              selectedId={current.team} highlightId={highlightId} onHighlight={setHighlightId} onSelect={selectFromBelow}
            />
            <div className={layout.notes}>
              <p>Top right is good at both, bottom left is struggling at both. Tap a team for more.</p>
              <p>Every pass and run changes how many points a team can expect to score. This is the average change. A defense takes points away, so higher is better on both.</p>
            </div>
          </section>
          <section id="table" className={`panel ${layout.table}`} aria-label="All teams">
            <Leaderboard
              rows={sortRows(rows, COLUMNS, sort)} columns={COLUMNS} sort={sort}
              onSort={(next: Sort) => set({ sort: next.key, dir: next.dir })}
              caption="Teams, ranked" nameLabel="Team" teamColumn={false}
              selectedId={current.team} highlightId={highlightId} onHighlight={setHighlightId} onSelect={selectFromBelow}
            />
          </section>
        </div>
      </div>
    </div>
  );
}

function TeamPanel({ team, all, season }: { team: Row; all: Row[]; season: number }) {
  const { next, weeks } = team;
  const scored = useMemo(() => readAll<Row>(SCORED, all), [all]);
  const allowed = useMemo(() => readAll<Row>(ALLOWED, all), [all]);
  const points = (side: "offense" | "defense") => weeks.map((w) => ({ week: w.week, value: w[side], note: note(w) }));
  // One scale for both charts, so that they can be compared by eye.
  const both = weeks.flatMap((w) => [w.offense, w.defense]).filter((value) => value !== null);
  return (
    <>
      <div>
        <h2>{FULL_NAMES[team.team] ?? team.team}</h2>
        <p className={layout.standing}>
          {record(team)}. {ordinal(rankOf(overall(team), all.map(overall)))} of {all.length} overall.
        </p>
      </div>

      <div className={css.half}>
        <h3 className={css.offense}>Offense</h3>
        <TwoDots lens={SCORED} row={team} reading={scored.get(team)} />
      </div>
      <div className={css.half}>
        <h3 className={css.defense}>Defense</h3>
        <TwoDots lens={ALLOWED} row={team} reading={allowed.get(team)} tone="defense" />
      </div>
      <div className="row">
        <AskBlitz question={`How good are the ${FULL_NAMES[team.team] ?? team.team} on offense and defense in ${season}, and what does the box score miss about them?`}>Ask Blitz about this</AskBlitz>
        <HistoryLink team={team.team} className="button">Every season since 1999</HistoryLink>
      </div>
      {next && (
        <p>
          <span className="muted">Next:</span>{" "}
          <ScreenLink path="/this-week" extra={{ week: String(next.week), team: team.team }}>
            {next.home ? "vs" : "at"} the {nickname(next.opponent)}, {kickoff(next.kickoff)}
          </ScreenLink>
        </p>
      )}

      <table className={css.ranks}>
        <caption className="sr-only">Where the {team.player_name} rank among {all.length} teams</caption>
        <thead>
          <tr>
            <td />
            <th scope="col" className={css.offense}>Offense</th>
            <th scope="col" className={css.defense}>Defense</th>
          </tr>
        </thead>
        <tbody>
          {RANKED.map(({ label, value, format, less }) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {(["offense", "defense"] as const).map((side) => (
                <td key={side}>
                  {format(value(team[side]))} <small>{ordinal(rankOf(value(team[side]), all.map((t) => value(t[side])), less === side))}</small>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div className={css.week}>
        <h3 className={css.offense}>Offense by week</h3>
        <TrendChart key={team.team} points={points("offense")} label="Offense by week, points added per play" format={signed} average={team.offense.epa} include={both} />
      </div>
      <div className={css.week}>
        <h3 className={css.defense}>Defense by week</h3>
        <TrendChart key={team.team} side="defense" points={points("defense")} label="Defense by week, points taken away per play" format={signed} average={team.defense.epa} include={both} />
      </div>
    </>
  );
}
