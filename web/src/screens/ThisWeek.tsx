import { useEffect, useState } from "react";
import { useWeek, type Week, type WeekGame } from "../api";
import { localTime, useGameWeather } from "../fantasy";
import { useUrlState } from "../state";
import { NICKNAMES } from "../teams";
import { Message } from "../ui/Message";
import { ScreenLink } from "../ui/ScreenLink";
import { gameName, groups, isFinal, weekName } from "../week";
import { nickname, recordText } from "../words";
import css from "./ThisWeek.module.css";
import { GameCard } from "./ThisWeekGame";

/** The time, also after the page was open in the background. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const look = () => setNow(Date.now());
    const timer = window.setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return now;
}

/** `?week=17&team=SF` is a link to one game: its card is open and in view. */
export function ThisWeek() {
  const { get, set } = useUrlState();
  const asked = /^\d{1,2}$/.test(get("week") ?? "") ? Number(get("week")) : null;
  const query = useWeek(asked);
  const data = query.data;
  const shown = data?.weeks.find((w) => w.week === data.week);
  // The menu has the week that was chosen, also while its games are still loading.
  const chosen = data?.weeks.find((w) => w.week === asked)?.week ?? data?.current_week ?? undefined;
  return (
    <>
      <header className={css.head}>
        <h1>{data && shown && (shown.round || shown.week !== data.current_week) ? weekName(shown) : "This week"}</h1>
        {data && shown && (
          <select
            className="input"
            aria-label="Week"
            value={chosen}
            // The week now on is the address without one, so a saved link stays current.
            onChange={(e) => set({ week: Number(e.target.value) === data.current_week ? null : e.target.value, team: null }, { push: true })}
          >
            {data.weeks.map((w) => <option key={w.week} value={w.week}>{weekName(w)}{w.week === data.current_week ? " (now)" : ""}</option>)}
          </select>
        )}
        {data && <Lede data={data} />}
      </header>
      {query.isPending ? (
        <Message title="Loading games" busy />
      ) : query.isError && !data ? (
        <Message title={query.error.message} onRetry={() => void query.refetch()}>The games could not be loaded.</Message>
      ) : !data || data.games.length === 0 ? (
        <Message title="No games yet">The schedule arrives with the next data update.</Message>
      ) : (
        <Games key={data.week} data={data} stale={query.isPlaceholderData} />
      )}
    </>
  );
}

/** The one game to know about, and how fresh the scores are. */
function Lede({ data: { games, headline, updated_at } }: { data: Week }) {
  const game = games.find((g) => g.game_id === headline);
  return (
    <div className={css.top}>
      {game && <Headline game={game} />}
      {updated_at && games.some((g) => !isFinal(g)) && <p className="muted">Scores last updated {localTime(updated_at)}.</p>}
    </div>
  );
}

function Headline({ game }: { game: WeekGame }) {
  const { get } = useUrlState();
  const { away, home, away_score, home_score } = game;
  const week = get("week");
  const link = <ScreenLink path="/this-week" extra={{ ...(week && { week }), team: home.team }}>{gameName(game)}</ScreenLink>;
  return isFinal(game) ? (
    <p>Game of the week: {link}, {away_score}-{home_score}.</p>
  ) : (
    <p>One to watch: {link}, {recordText(away)} against {recordText(home)}.</p>
  );
}

function Games({ data, stale }: { data: Week; stale: boolean }) {
  const { get, set } = useUrlState();
  const now = useNow();
  const playoffs = data.weeks.some((w) => w.week === data.week && w.round);
  // There is no forecast for the playoffs.
  const weather = useGameWeather(data.week!, !playoffs && data.games.some((g) => Date.parse(g.kickoff) > now));
  // The address has the open card, so it can be sent, and Back finds it as it was.
  const team = get("team");
  const open = data.games.find((g) => g.home.team === team || g.away.team === team);
  const firstId = data.games[0]?.game_id;
  const ahead = data.games.find((g) => !isFinal(g));
  return (
    <div className={css.days} data-stale={stale || undefined}>
      {team && Object.hasOwn(NICKNAMES, team) && !open && <p className="muted">The {nickname(team)} have no game here.</p>}
      {groups(data.games).map(([day, games]) => (
        <section key={day} className={css.day} aria-label={day}>
          <h2>{day}</h2>
          <div className={css.games}>
            {games.map((game) => (
              <GameCard
                key={game.game_id}
                tourId={game.game_id === firstId ? "first-game" : undefined}
                game={game}
                day={day}
                data={data}
                playoffs={playoffs}
                now={now}
                weather={weather.find((w) => w.teams.includes(game.home.team))}
                open={game === open}
                onToggle={() => set({ team: game === open ? null : game.home.team })}
              />
            ))}
          </div>
        </section>
      ))}
      <div className={css.notes}>
        <p>
          {playoffs ? "Records are from the regular season." : "A record is what a team had won before the game, or after it once the score is in."}
          {ahead && ` Ranks are out of 32 teams, by the points an offense adds and a defense takes away on each play${ahead.home.offense_rank === null ? ", and start when every team has played three games" : ""}.`}
          {" "}<ScreenLink path="/teams" extra={{ season: String(data.season) }}>See the teams</ScreenLink>.
        </p>
        <p>{playoffs ? "Scores and lines" : "Scores, lines and the injury report"} update at about 6 AM, noon and 6 PM Eastern. Who is favored, and by how many points, is what bookmakers expect, from nflverse.</p>
      </div>
    </div>
  );
}
