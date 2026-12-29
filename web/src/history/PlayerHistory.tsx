import { useMemo } from "react";
import { useSeasons } from "../api";
import { catcherView, HISTORY_CATCHER_LENS, HISTORY_PASSER_LENS, HISTORY_RUNNER_LENS, historyDots, passerView, runnerView, type View } from "../playerViews";
import { useUrlState } from "../state";
import { mean } from "../ui/charting";
import { PlayerLink } from "../ui/links";
import { Message } from "../ui/Message";
import { PlayerPicker } from "../ui/PlayerPicker";
import { ScreenLink } from "../ui/ScreenLink";
import { Stat } from "../ui/Stat";
import { TwoDots } from "../ui/TwoDots";
import type { Lens, Reading } from "../perspective";
import { FULL_NAMES } from "../teams";
import { nickname, whole } from "../words";
import css from "./History.module.css";
import { useHistory, useSettled, type History } from "./load";
import { isGameShort, nameIn } from "./names";
import { Choice, Key, Says, SeasonHead } from "./parts";
import { SeasonChart, type Column } from "./SeasonChart";
import { CATCHER_STATS, NOUNS, PASSER_STATS, played, RUNNER_STATS, type PlayerStat } from "./stats";
import { isRunning, paceOf, playerHeadline, type Now } from "./story";
import type { CatcherSeason, PasserSeason, Person, PlayerSeason, RunnerSeason, TeamSeason } from "./types";

/** Next Gen Stats began in 2016. */
const NGS_START = 2016;

/** What one position has to show. */
interface Kind<T extends PlayerSeason> {
  stats: PlayerStat<T>[];
  view: (row: T, all: T[], noun: string) => View;
  dots: (row: T, all: T[]) => { lens: Lens<T>; reading: Reading | undefined } | null;
  /** The box score figures that the view leaves out. */
  figures: (row: T) => Figure[];
}
type Figure = [label: string, value: string];
const known = (value: number | null, figures: (value: number) => Figure[]) => (value === null ? [] : figures(value));
const per = (value: number, by: number) => (by > 0 ? (value / by).toFixed(1).replace("-", "−") : "0.0");
const share = (part: number, all: number) => `${Math.round((100 * part) / all)}%`;
const PASSER: Kind<PasserSeason> = {
  stats: PASSER_STATS, view: passerView,
  dots: (row, all) => historyDots(row, all, HISTORY_PASSER_LENS as Lens<PasserSeason>, (r) => r.cpoe),
  figures: (r) => [
    ["Passes", whole(r.attempts)], ...known(r.completions, (n) => [["Completed", share(n, r.attempts)]]),
    ["Rushing yards", whole(r.rush_yards)], ["Rushing touchdowns", whole(r.rush_tds)],
  ],
};
const RUNNER: Kind<RunnerSeason> = {
  stats: RUNNER_STATS, view: runnerView,
  dots: (row, all) => historyDots(row, all, HISTORY_RUNNER_LENS as Lens<RunnerSeason>, (r) => r.over_expected_per_carry),
  figures: (r) => [["Runs", whole(r.carries)], ["Yards a run", per(r.yards, r.carries)], ["Catches", whole(r.receptions)], ["Receiving yards", whole(r.rec_yards)]],
};
const CATCHER: Kind<CatcherSeason> = {
  stats: CATCHER_STATS, view: catcherView,
  dots: (row, all) => historyDots(row, all, HISTORY_CATCHER_LENS as Lens<CatcherSeason>, (r) => r.separation),
  figures: (r) => [
    ...known(r.targets, (n) => [["Passes to him", whole(n)], ["Caught", share(r.receptions, n)]]),
    ["Catches", whole(r.receptions)], ["Yards a catch", per(r.yards, r.receptions)],
  ],
};

interface CareerProps { person: Person; teams: TeamSeason[] }
/* Each position has a table of its own, and only the one that is needed is downloaded. */
const Passer = (props: CareerProps) => <Career {...props} kind={PASSER} history={useHistory("qb")} />;
const Runner = (props: CareerProps) => <Career {...props} kind={RUNNER} history={useHistory("rb")} />;
const Catcher = (props: CareerProps) => <Career {...props} kind={CATCHER} history={useHistory("wr")} />;
const CAREERS = { QB: Passer, RB: Runner, WR: Catcher, TE: Catcher };

const years = ({ first, last }: Person) => (first === last ? String(first) : `${first} to ${last}`);
const detail = (p: Person) => `${p.position}, ${years(p)}`;
const career = (p: Person) => p.last - p.first;

/** A team's quarterbacks: those of its latest season first, and of a season the one who threw the most. */
const passersOf = (team: string, rows: PasserSeason[]) =>
  rows.filter((r) => r.team === team).sort((a, b) => b.season - a.season || b.attempts - a.attempts).map((r) => r.player_id);

/** Until a player is picked, the address has a team in his place, and this opens on its quarterback. Both `team` and `teams` are empty while they load. */
export function PlayerHistory({ team, teams }: { team: string; teams: TeamSeason[] }) {
  const { get, set } = useUrlState();
  const people = useHistory("players");
  const list = useMemo(() => people.rows.map((p) => ({ ...p, player_name: p.name })), [people.rows]);
  const askedId = get("player");
  const isTeamPlaceholder = askedId !== null && askedId in FULL_NAMES;
  const asked = list.find((p) => p.player_id === askedId);
  const passers = useHistory("qb", { enabled: !people.isPending && !asked });
  // Someone new this season is only in the list from the API, so nobody takes his place before it has answered.
  const waiting = people.recent === "loading" || passers.recent === "loading";
  const first = waiting ? undefined : passersOf(team, passers.rows).find((id) => list.some((p) => p.player_id === id));
  const person = asked ?? list.find((p) => p.player_id === first);
  const missingPlayer = Boolean(askedId && !isTeamPlaceholder && !asked && !waiting);

  if (people.error ?? passers.error) return <Message title="The players didn't load" onRetry={() => { people.refetch(); passers.refetch(); }} />;
  if (!person) {
    return waiting || people.isPending || passers.isPending
      ? <Message title="Loading players" busy />
      : <Message title="Players didn't load" onRetry={() => { people.refetch(); passers.refetch(); }} />;
  }
  const Position = CAREERS[person.position];
  return (
    <>
      <div className={css.picker}>
        <PlayerPicker
          label="Player" players={list} value={person.player_id} detail={detail} weight={career} limit={30}
          onChange={(id) => set({ player: id, year: null }, { push: true })}
        />
      </div>
      {missingPlayer && <p className="muted">That player isn't in the history list, so this shows {person.name}.</p>}
      <Position person={person} teams={teams} />
    </>
  );
}

/** His whole career, or the part since there is such a figure. Seasons without one are gaps. */
function columnsOf<T extends PlayerSeason>(stat: PlayerStat<T>, own: T[], now: Now): Column[] {
  const known = own.filter((r) => stat.value(r) !== null);
  const [first, last] = [Math.max(own[0]!.season, stat.since ?? 0), own.at(-1)!.season];
  const finished = known.filter((r) => r.season !== now.season || now.games === null);
  const average = finished.length > 1 ? mean(finished.map((r) => stat.value(r)!)) : null;
  return Array.from({ length: last - first + 1 }, (_, i) => first + i).map((season) => {
    const row = known.find((r) => r.season === season);
    if (!row) return { season, value: null, pace: null, average, star: false, text: "no figure", detail: "" };
    const value = stat.value(row)!;
    const running = season === now.season && now.games !== null;
    const pace = stat.total && running ? paceOf(value, now.games!) : null;
    return {
      season, value, pace, average, star: false,
      text: `${stat.text(value)}${running ? " so far" : ""}${pace === null ? "" : `, on pace for ${whole(pace)}`}`,
      detail: nameIn(row.team, season),
    };
  });
}

function Career<T extends PlayerSeason>({ person, teams, kind, history }: CareerProps & { kind: Kind<T>; history: History<T> }) {
  const { get, set } = useUrlState();
  const settled = useSettled(history);
  // Wide receivers and tight ends share a table, but each is only compared with his own position.
  const everyone = useMemo(() => history.rows.filter((r) => !("position" in r) || r.position === person.position), [history.rows, person.position]);
  const own = useMemo(() => everyone.filter((r) => r.player_id === person.player_id), [everyone, person.player_id]);

  const latest = own.at(-1);
  const lost = !latest && !history.isPending && history.recent !== "loading";
  if (history.error || lost) return <Message title="His seasons didn't load" onRetry={history.refetch} />;
  if (!settled || !latest || teams.length === 0) return <Message title="Loading his seasons" busy />;

  const season = teams.at(-1)!.season;
  const his = teams.find((t) => t.season === season && t.team === latest.team);
  const now: Now = { season, games: latest.season === season && his && isRunning(his) ? played(his) : null };

  const stats = kind.stats.filter((s) => own.some((r) => s.value(r) !== null));
  const stat = stats.find((s) => s.key === get("stat")) ?? stats[0]!;
  const columns = columnsOf(stat, own, now);
  const headline = playerHeadline(stat, person, own, everyone, now);
  const chosen = own.find((r) => r.season === Number(get("year"))) ?? own.find((r) => r.season === headline.season)!;
  const choose = (year: number, byKey = false) => set({ year: year === headline.season ? null : year }, { push: !byKey });
  const pick = (key: string) => set({ stat: key }, { push: true });
  const average = columns[0]!.average;
  const gaps = columns.some((c) => c.value === null);
  const comparable = columns.filter((c) => c.value !== null).length > 1;

  return (
    <>
      <Says {...headline} />
      <div className={css.choices}>
        <Choice stats={stats.filter((s) => !s.since)} chosen={stat.key} label="What to look at" onChoose={pick} />
        {stats.some((s) => s.since) && (
          <div className={css.tracked}>
            <span>Next Gen Stats</span>
            <Choice stats={stats.filter((s) => s.since)} chosen={stat.key} label="Next Gen Stats" onChoose={pick} />
          </div>
        )}
      </div>
      <div className={comparable ? css.stage : css.alone}>
        {comparable ? (
          <section className={`panel ${css.chart}`} aria-label="Chart" data-tour="history-chart">
            <p className={css.note}>{stat.note}</p>
            <SeasonChart
              columns={columns} side={stat.side} selected={chosen.season} onSelect={choose}
              label={`${stat.label} of ${person.name} by season: arrow keys move between seasons`}
            />
            <p className={css.keys}>
              {average !== null && <Key mark="line">His average season: {stat.text(average)}</Key>}
              {columns.some((c) => c.pace !== null) && <Key mark="pace">On pace, if it goes on like this</Key>}
              {gaps && <span>A gap is a season he has no figure for.</span>}
            </p>
          </section>
        ) : (
          <p className={css.note}>{stat.note}</p>
        )}
        <section className={`panel ${css.season}`} aria-label="Selected season">
          <SeasonHead seasons={own.map((r) => r.season)} season={chosen.season} onSeason={choose}>
            {person.name} · {chosen.season} <ScreenLink path="/history" extra={{ team: chosen.team, year: String(chosen.season) }}>{nameIn(chosen.team, chosen.season)}</ScreenLink>
          </SeasonHead>
          <Season row={chosen} person={person} all={everyone} kind={kind} />
        </section>
      </div>
    </>
  );
}

function Season<T extends PlayerSeason>({ row, person, all, kind }: { row: T; person: Person; all: T[]; kind: Kind<T> }) {
  const pages = useSeasons().data?.seasons ?? [];
  const sameYear = all.filter((r) => r.season === row.season);
  // Everyone counts for the rank in yards. Next Gen Stats only lists players with enough plays, so what it adds is compared among those.
  const view = kind.view(row, sameYear, NOUNS[person.position][1]);
  const dots = kind.dots(row, sameYear);
  const missing = row.season < NGS_START ? "Next Gen Stats began in 2016."
    : person.position === "RB" && row.season < 2018 ? "Its figures for runs like his begin in 2018."
    : "Only lists players with enough plays.";
  return (
    <>
      {dots ? (
        <TwoDots lens={dots.lens} row={row} reading={dots.reading} />
      ) : (
        <>
          <p>{view.known}</p>
          <p className={css.note}>{missing}</p>
        </>
      )}
      <dl className={css.figures}>{kind.figures(row).map(([label, value]) => <Stat key={label} label={label} value={value} />)}</dl>
      {isGameShort(row.team, row.season) && <p className={css.note}>One game of the {nickname(row.team)} is missing from his {row.season} figures.</p>}
      {pages.includes(row.season) && <PlayerLink id={person.player_id} position={person.position} season={row.season} className={css.link}>More on his {row.season} season</PlayerLink>}
    </>
  );
}
