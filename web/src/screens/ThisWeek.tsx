import { useWeek, type Week, type WeekGame, type WeekTeam } from "../api";
import { useGameWeather, type GameWeather } from "../fantasy";
import { useUrlState } from "../state";
import { NICKNAMES } from "../teams";
import { ordinal } from "../ui/Explorer";
import { Message } from "../ui/Message";
import { ScreenLink } from "../ui/ScreenLink";
import css from "./ThisWeek.module.css";
import { SYMBOL } from "./Weather";

const nickname = (code: string) => NICKNAMES[code] ?? code;

const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "Chiefs by 2.5", from the points the home team is favored by. */
export function favorite(game: WeekGame): string | null {
  if (game.spread === null) return null;
  if (game.spread === 0) return "Even";
  return `${nickname((game.spread > 0 ? game.home : game.away).team)} by ${Math.abs(game.spread)}`;
}

const record = (t: WeekTeam) => `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ""}`;

const isFinal = (g: WeekGame) => g.home_score !== null && g.away_score !== null;

/** The games by day. While some are still to be decided, those come first and the finished ones are together at the end. */
export function groups(games: WeekGame[]): [string, WeekGame[]][] {
  const open = games.filter((g) => !isFinal(g));
  const days = new Map<string, WeekGame[]>();
  for (const game of open.length ? open : games) days.set(dayOf(game.kickoff), [...(days.get(dayOf(game.kickoff)) ?? []), game]);
  const finished = open.length ? games.filter(isFinal) : [];
  return finished.length ? [...days, ["Final scores", finished]] : [...days];
}

export function ThisWeek() {
  const { get, set } = useUrlState();
  const query = useWeek(get("week"));
  const data = query.data;
  const shown = data?.week ?? null;
  return (
    <>
      <header className={css.head}>
        <div>
          <h1>{data && shown !== data.current_week ? `Week ${shown}` : "This week"}</h1>
          <p className="lede">Every game: who is favored, how the teams match up and who may not play.</p>
        </div>
        {data && shown !== null && (
          <select
            className="input"
            aria-label="Week"
            value={shown}
            // The week now on is the address without one, so a saved link stays current.
            onChange={(e) => set({ week: Number(e.target.value) === data.current_week ? null : e.target.value }, { push: true })}
          >
            {data.weeks.map((w) => <option key={w} value={w}>Week {w}{w === data.current_week ? " (now)" : ""}</option>)}
          </select>
        )}
      </header>
      {query.isPending ? (
        <Message title="Loading games" busy />
      ) : query.isError && !data ? (
        <Message title={query.error.message} onRetry={() => void query.refetch()}>The games could not be loaded.</Message>
      ) : !data || data.games.length === 0 ? (
        <Message title="No games yet">The schedule arrives with the next data update.</Message>
      ) : (
        <Games data={data} stale={query.isPlaceholderData} />
      )}
    </>
  );
}

function Games({ data, stale }: { data: Week; stale: boolean }) {
  const now = Date.now();
  const weather = useGameWeather(data.week!, data.games.some((g) => Date.parse(g.kickoff) > now));
  return (
    <div className={css.days} data-stale={stale || undefined}>
      {groups(data.games).map(([day, games]) => (
        <section key={day} className={css.day} aria-label={day}>
          <h2>{day}</h2>
          <div className={css.games}>
            {games.map((game) => (
              <Game
                key={game.game_id}
                game={game}
                started={Date.parse(game.kickoff) <= now}
                weather={weather.find((w) => w.teams.includes(game.home.team))}
              />
            ))}
          </div>
        </section>
      ))}
      <div className={css.notes}>
        <p>Ranks are out of 32 teams, by the points an offense adds and a defense takes away on each play. <ScreenLink path="/teams">See the teams</ScreenLink>.</p>
        <p>Scores, lines and the injury report update at about 6 AM, noon and 6 PM Eastern. The line and total are what bookmakers expect, from nflverse.</p>
      </div>
    </div>
  );
}

function Game({ game, started, weather }: { game: WeekGame; started: boolean; weather?: GameWeather }) {
  const { home, away, home_score: homeScore, away_score: awayScore, total } = game;
  const final = isFinal(game);
  const favored = favorite(game);
  const hurt = [away, home].flatMap((t) => t.injured.map((player) => ({ ...player, team: t.team })));
  // A forecast that isn't out yet says nothing about the game.
  const sky = !started && weather && weather.kind !== "later" ? weather : undefined;
  return (
    <article className={`panel ${css.game}`} aria-label={`${nickname(away.team)} at ${nickname(home.team)}`}>
      <p className={css.when}>
        <span>{final ? `Final, ${dayOf(game.kickoff)}` : started ? `Started ${timeOf(game.kickoff)}, score not in yet` : timeOf(game.kickoff)}</span>
        {sky && (
          <span className={css.weather}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">{SYMBOL[sky.kind]}</svg>
            {sky.kind === "roof" ? "Roof may open or close" : sky.text}
          </span>
        )}
      </p>
      <Side team={away} score={awayScore} won={final && awayScore! > homeScore!} />
      <Side team={home} at score={homeScore} won={final && homeScore! > awayScore!} />
      {(favored || total !== null) && (
        <p className={css.line}>
          {favored && <><span className="muted">{final ? "Line was" : "Line"}</span> {favored}</>}
          {favored && total !== null && <span className="muted"> · </span>}
          {total !== null && <><span className="muted">Total</span> {total}{final && `, scored ${homeScore! + awayScore!}`}</>}
        </p>
      )}
      {/* Once a game is over, who was in doubt no longer matters. */}
      {!final && hurt.length > 0 && (
        <details className={css.hurt}>
          <summary>{hurt.length === 1 ? "1 player" : `${hurt.length} players`} out or in doubt</summary>
          <ul>
            {hurt.map((p) => (
              <li key={`${p.team} ${p.name}`}>
                {p.name} <span>{p.position}, {nickname(p.team)}.</span> {p.status}{p.injury && <span> ({p.injury})</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

function Side({ team, at, score, won }: { team: WeekTeam; at?: boolean; score: number | null; won: boolean }) {
  return (
    <div className={css.side}>
      <p className={css.name}>
        {at && <span>at</span>}
        <ScreenLink path="/teams" extra={{ team: team.team }}>{nickname(team.team)}</ScreenLink>
        <span>{record(team)}</span>
      </p>
      {score !== null && <span className={css.score} data-won={won || undefined}>{score}</span>}
      {score === null && team.offense_rank !== null && team.defense_rank !== null && (
        <p className={css.ranks}>
          <span className={css.offense}>Offense {ordinal(team.offense_rank)}</span>
          <span className={css.defense}>Defense {ordinal(team.defense_rank)}</span>
        </p>
      )}
    </div>
  );
}
