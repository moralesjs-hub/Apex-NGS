import { useMemo } from "react";
import { useSeasons } from "../api";
import { nickname, ordinal, recordText, SEASON_LENGTH } from "../words";
import { useUrlState } from "../state";
import { FULL_NAMES } from "../teams";
import { mean } from "../ui/charting";
import { TeamLink } from "../ui/links";
import { GameByGame } from "./GameByGame";
import css from "./History.module.css";
import { nameIn } from "./names";
import { Choice, Key, Says, SeasonHead } from "./parts";
import { SeasonChart, type Column } from "./SeasonChart";
import { played, TEAM_STATS, type TeamStat } from "./stats";
import { ending, isRunning, paceOf, rankIn, teamHeadline } from "./story";
import type { Game, TeamSeason } from "./types";

const CODES = Object.keys(FULL_NAMES).sort((a, b) => FULL_NAMES[a]!.localeCompare(FULL_NAMES[b]!));

/** What the league did that season on average. For a total of a season being played, by its end. */
function averageOf(stat: TeamStat, season: TeamSeason[]): number {
  const average = mean(season.map((t) => stat.value(t)!));
  return stat.total && season.some(isRunning) ? (average / mean(season.map(played))) * SEASON_LENGTH : average;
}

function columnsOf(stat: TeamStat, own: TeamSeason[], teams: TeamSeason[]): Column[] {
  return own.map((t) => {
    const value = stat.value(t)!;
    const pace = stat.total && isRunning(t) ? paceOf(value, played(t)) : null;
    return {
      season: t.season, value, pace, average: averageOf(stat, teams.filter((other) => other.season === t.season)), star: t.finish === "champion",
      text: `${stat.text(value)}${isRunning(t) ? " so far" : ""}${pace === null ? "" : `, on pace for ${pace}`}`,
      detail: `${recordText(t)}, ${ending(t).toLowerCase()}`,
    };
  });
}

interface Props {
  /** The one to show. */
  team: string;
  /** Every season of every team. */
  teams: TeamSeason[];
  games: Game[];
}

export function TeamHistory({ team, teams, games }: Props) {
  const { get, set } = useUrlState();
  const own = useMemo(() => teams.filter((t) => t.team === team), [teams, team]);
  const stat = TEAM_STATS.find((s) => s.key === get("stat")) ?? TEAM_STATS[0]!;
  const latest = own.at(-1)!;
  const chosen = own.find((t) => t.season === Number(get("year"))) ?? latest;
  const columns = useMemo(() => columnsOf(stat, own, teams), [stat, own, teams]);
  // The latest season is the address without one, so a saved link stays current.
  const choose = (season: number, byKey = false) => set({ year: season === latest.season ? null : season }, { push: !byKey });

  return (
    <>
      <label className={css.picker}>
        <span>Team</span>
        <select className="input" value={team} onChange={(e) => set({ team: e.target.value, year: null, vs: null }, { push: true })}>
          {CODES.map((code) => <option key={code} value={code}>{FULL_NAMES[code]}</option>)}
        </select>
      </label>
      <Says {...teamHeadline(stat, team, teams, games)} />
      <Choice stats={TEAM_STATS} chosen={stat.key} label="What to look at" onChoose={(key) => set({ stat: key }, { push: true })} />
      <div className={css.stage}>
        <section className={`panel ${css.chart}`} aria-label="Chart" data-tour="history-chart">
          <p className={css.note}>{stat.note}</p>
          <SeasonChart
            columns={columns} side={stat.side} selected={chosen.season} onSelect={choose}
            label={`${stat.label} of the ${nickname(team)} by season: arrow keys move between seasons`}
          />
          <p className={css.keys}>
            {own.some((t) => t.finish === "champion") && <Key mark="star">Won the Super Bowl</Key>}
            <Key mark="line">League average</Key>
            {columns.some((c) => c.pace !== null) && <Key mark="pace">On pace, if it goes on like this</Key>}
          </p>
        </section>
        <section className={`panel ${css.season}`} aria-label="Selected season">
          <SeasonHead seasons={own.map((t) => t.season)} season={chosen.season} onSeason={choose}>{chosen.season} {nameIn(team, chosen.season)}</SeasonHead>
          <Season season={chosen} teams={teams} />
          <GameByGame season={chosen} own={own} games={games} />
        </section>
      </div>
    </>
  );
}

function Season({ season: t, teams }: { season: TeamSeason; teams: TeamSeason[] }) {
  const pages = useSeasons().data?.seasons ?? [];
  const size = teams.filter((other) => other.season === t.season).length;
  return (
    <>
      <p className={css.ending}><strong>{recordText(t)}.</strong> {ending(t)}.</p>
      <table className={css.ranks}>
        <caption className="sr-only">Where they ranked among {size} teams</caption>
        <tbody>
          {TEAM_STATS.map((stat) => (
            <tr key={stat.key}>
              <th scope="row">{stat.label}</th>
              <td>{stat.key === "wins" ? t.wins : stat.text(stat.value(t)!)}</td>
              <td>{ordinal(rankIn(stat, t, teams))} of {size}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={css.people}>{t.coach && <span>Coach: {t.coach}.</span>} {t.qb && <span>Quarterback: {t.qb}.</span>}</p>
      {pages.includes(t.season) && <TeamLink team={t.team} season={t.season} className={css.link}>The {t.season} {nickname(t.team)} on Teams</TeamLink>}
    </>
  );
}
