import { useId, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";
import type { Injured, Leaders, Watched, Week, WeekGame, WeekTeam } from "../api";
import type { GameWeather } from "../fantasy";
import { useHistory } from "../history/load";
import { catcherView, passerView, runnerView, type View } from "../playerViews";
import { HistoryLink, PlayerLink, TeamLink } from "../ui/links";
import { dayOf, favorite, gameName, isFinal, matchup, meetings, outcome, result, series } from "../week";
import { count, nickname, ordinal, recordText } from "../words";
import css from "./ThisWeek.module.css";
import { SYMBOL } from "./Weather";

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const shortDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

/** A game has surely ended this long after its kickoff. */
const LASTS = 4 * 60 * 60_000;

function when(game: WeekGame, day: string, now: number): string {
  if (isFinal(game)) return day === dayOf(game.kickoff) ? "Final" : `Final, ${shortDay(game.kickoff)}`;
  const since = now - Date.parse(game.kickoff);
  if (since < 0) return timeOf(game.kickoff);
  return `${since < LASTS ? "Underway" : "Played"}, score to come`;
}

interface Props {
  tourId?: string;
  game: WeekGame;
  /** The heading it stands under. */
  day: string;
  data: Week;
  playoffs: boolean;
  now: number;
  weather?: GameWeather;
  open: boolean;
  onToggle: () => void;
}

/** Closed, a card has what a fan checks first. The rest is one tap away. */
export function GameCard({ tourId, game, day, data, playoffs, now, weather, open, onToggle }: Props) {
  const { away, home, away_score: awayScore, home_score: homeScore } = game;
  const final = isFinal(game);
  const id = useId();
  const root = useRef<HTMLElement>(null);
  const top = () => root.current!.getBoundingClientRect().top;
  /** Where the card was on screen when it was tapped. */
  const tapped = useRef<number | null>(null);

  // A link brings its card into view, and on the way back the browser remembers the place.
  // A card that was tapped stays where it is, whatever closes above it.
  const { key } = useLocation();
  const back = useNavigationType() === "POP" && key !== "default";
  useLayoutEffect(() => {
    if (tapped.current !== null) window.scrollBy(0, top() - tapped.current);
    else if (open && !back) root.current!.scrollIntoView();
    tapped.current = null;
  }, [open, back, key]);

  function toggle() {
    tapped.current = top();
    onToggle();
  }

  const story = final ? null : matchup(away, home);
  const line = final ? outcome(game) : favorite(game);
  const word = open ? "Less" : "More";
  return (
    <article ref={root} className={`panel ${css.game}`} data-open={open || undefined} data-tour={tourId} aria-label={gameName(game)}>
      <div className={css.closed}>
        <p className={css.when}>
          <span>{when(game, day, now)}</span>
          {game.neutral && <span>Neutral field</span>}
        </p>
        <Side team={away} score={awayScore} won={final && awayScore! > homeScore!} />
        <Side team={home} word={game.neutral ? "vs" : "at"} score={homeScore} won={final && homeScore! > awayScore!} />
        {story && <p className={css.story}>{story}</p>}
        <div className={css.line}>
          <p>{line}</p>
          <button type="button" aria-label={`${word} about ${gameName(game)}`} aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
            <span aria-hidden="true">{open ? "−" : "+"}</span>{word}
          </button>
        </div>
      </div>
      {open && (
        <div id={id} className={css.open}>
          {final ? <Finished game={game} season={data.season!} /> : (
            <Ahead game={game} data={data} playoffs={playoffs} weather={Date.parse(game.kickoff) > now ? weather : undefined} />
          )}
          <Meetings game={game} season={data.season!} week={data.week!} />
          <ul className={css.links}>
            {[away, home].map(({ team }) => (
              <li key={team}>
                <TeamLink team={team} season={data.season!}>{nickname(team)} this season</TeamLink>
                <HistoryLink team={team}>{nickname(team)} since 1999</HistoryLink>
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

function Side({ team, word, score, won }: { team: WeekTeam; word?: string; score: number | null; won: boolean }) {
  return (
    <div className={css.side}>
      <p className={css.name}>
        {word && <span>{word}</span>}
        <strong>{nickname(team.team)}</strong>
        <span>{recordText(team)}</span>
      </p>
      {score !== null && <span className={css.score} data-won={won || undefined}>{score}</span>}
    </div>
  );
}

function Ahead({ game: { away, home, total }, data, playoffs, weather }: { game: WeekGame; data: Week; playoffs: boolean; weather?: GameWeather }) {
  const hurt = [away, home].flatMap(({ team, injured }) => injured.map((player) => ({ ...player, team })));
  const reported = data.games.some((g) => g.away.injured.length + g.home.injured.length > 0);
  // A forecast that isn't out yet says nothing about the game.
  const sky = weather && weather.kind !== "later" ? weather : undefined;
  const WeatherIcon = sky ? SYMBOL[sky.kind] : null;
  return (
    <>
      {(total !== null || sky) && (
        <div className={css.facts}>
          {total !== null && <p>Expected points, both teams: {total}</p>}
          {sky && WeatherIcon && (
            <p className={css.weather}>
              <WeatherIcon size={16} strokeWidth={1.75} aria-hidden="true" />
              {sky.kind === "roof" ? "The roof may open or close" : sky.text}
            </p>
          )}
        </div>
      )}
      {away.offense_rank !== null && (
        <section>
          <h3>How they match up</h3>
          <Drive attack={away} defend={home} />
          <Drive attack={home} defend={away} />
        </section>
      )}
      {[away, home].filter(({ watch }) => watch.length > 0).map((team, i) => (
        <section key={team.team}>
          <h3>{nickname(team.team)} to watch</h3>
          {i === 0 && (
            <p className={css.small}>
              His box score{playoffs && " from the regular season"}, then what Next Gen Stats adds.
              {playoffs && " There is no injury report for the playoffs here, so check who is out."}
            </p>
          )}
          <Watch team={team} data={data} />
        </section>
      ))}
      {reported && (
        <section>
          <h3>Out or in doubt</h3>
          <p className={css.small}>{hurt.length ? "Only quarterbacks, running backs, receivers and tight ends." : "No quarterback, running back, receiver or tight end is listed."}</p>
          <ul className={css.hurt}>{hurt.map((player) => <Hurt key={player.player_id} player={player} season={data.season!} />)}</ul>
        </section>
      )}
    </>
  );
}

/** One team's offense beside the defense it faces. The better the rank, the longer the bar. */
function Drive({ attack, defend }: { attack: WeekTeam; defend: WeekTeam }) {
  const bars = [
    { team: attack.team, side: "offense", rank: attack.offense_rank! },
    { team: defend.team, side: "defense", rank: defend.defense_rank! },
  ];
  return (
    <div className={css.drive}>
      <p>When the {nickname(attack.team)} have the ball</p>
      <ul>
        {bars.map(({ team, side, rank }) => (
          <li key={side}>
            <span>{nickname(team)} {side}</span>
            <span className={css.track} aria-hidden="true"><span data-side={side} style={{ width: `${(100 * (33 - rank)) / 32}%` }} /></span>
            <b>{ordinal(rank)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function viewOf(player: Watched, everyone: Week["everyone"]): View {
  if (player.position === "QB") return passerView(player.figures, everyone.QB);
  if (player.position === "RB") return runnerView(player.figures, everyone.RB);
  return catcherView(player.figures, everyone[player.position], player.position === "WR" ? "wide receivers" : "tight ends");
}

const list = (...parts: (string | false)[]) => parts.filter(Boolean).join(", ");

function Watch({ team, data }: { team: WeekTeam; data: Week }) {
  return (
    <ul className={css.players}>
      {team.watch.map((player) => {
        const { adds, verdict } = viewOf(player, data.everyone);
        const doubt = team.injured.find((p) => p.player_id === player.player_id);
        const { yards, tds } = player.figures;
        return (
          <li key={player.player_id}>
            <p>
              <PlayerLink id={player.player_id} position={player.position} season={data.season!}>{player.name}</PlayerLink>
              <span>{player.position}{doubt && `, ${doubt.status.toLowerCase()}`}</span>
            </p>
            <p>
              {list(
                count(yards, player.position === "RB" ? "rushing yard" : "yard"), tds > 0 && count(tds, "touchdown"),
                player.position === "QB" && player.figures.interceptions > 0 && count(player.figures.interceptions, "interception"),
              )}
            </p>
            {adds && <p>{verdict ?? adds}</p>}
          </li>
        );
      })}
    </ul>
  );
}

const Hurt = ({ player: { player_id, name, position, team, status, injury }, season }: { player: Injured & { team: string }; season: number }) => (
  <li>
    <PlayerLink id={player_id} position={position} season={season}>{name}</PlayerLink> <span>{position}, {nickname(team)}.</span> <span><b>{status}</b>{injury && ` (${injury})`}</span>
  </li>
);

function Finished({ game: { leaders, total, away_score, home_score }, season }: { game: WeekGame; season: number }) {
  return (
    <>
      {leaders && <Led leaders={leaders} season={season} />}
      {total !== null && <p>Expected points, both teams: {total}. They scored {away_score! + home_score!}.</p>}
    </>
  );
}

function Led({ leaders: { passing, receiving, running }, season }: { leaders: Leaders; season: number }) {
  const lines = [
    { what: "Passing", player: passing, also: passing.interceptions > 0 && count(passing.interceptions, "interception") },
    { what: "Receiving", player: receiving, also: `${receiving.receptions} ${receiving.receptions === 1 ? "catch" : "catches"}` },
    { what: "Running", player: running, also: count(running.carries, "run") },
  ];
  return (
    <section>
      <h3>Most yards</h3>
      <ul className={css.players}>
        {lines.map(({ what, player, also }) => (
          <li key={what}>
            <p>
              <PlayerLink id={player.player_id} position={player.position} season={season}>{player.name}</PlayerLink>
              <span>{player.position}, {nickname(player.team)}</span>
            </p>
            <p>{what}: {list(count(player.yards, "yard"), player.tds > 0 && count(player.tds, "touchdown"), also)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Loads every game since 1999, so only an open card has it. */
function Meetings({ game: { away, home }, season, week }: { game: WeekGame; season: number; week: number }) {
  const { rows, isPending, error, recent } = useHistory("games");
  const met = meetings(rows, away.team, home.team, season, week);
  return (
    <section>
      <h3>Last meetings</h3>
      {isPending ? <p className="muted">Loading</p> : error ? <p className="muted">They didn't load.</p> : met.length === 0 ? <p className="muted">No meetings since 1999.</p> : (
        <>
          <p>{series(met, away.team, home.team)}</p>
          <ul>{met.map((g) => <li key={`${g.season} ${g.week}`}>{result(g)}</li>)}</ul>
          {recent === "failed" && <p className={css.small}>Games of this season didn't load, so they are missing here.</p>}
        </>
      )}
    </section>
  );
}
