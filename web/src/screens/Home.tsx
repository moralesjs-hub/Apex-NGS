import { ArrowRight, ArrowUp } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useQuarterbacks, useReceivers, useSeasons, useTeams } from "../api";
import { useBlitz } from "../blitz/state";
import { savedAnswers, QUESTIONS, streak, today, total } from "../goLong/goLong";
import { FULL_NAMES } from "../teams";
import { Message } from "../ui/Message";
import { ScreenLink } from "../ui/ScreenLink";
import css from "./Home.module.css";

const PAGES = [
  ["/quarterbacks", "Players"],
  ["/teams", "Teams"],
  ["/compare", "Compare"],
  ["/simulator", "Simulator"],
  ["/start-sit", "Start/Sit"],
  ["/lineup", "Lineup"],
] as const;

/** Where the site opens once the day's Go Long is done. */
export function Home() {
  return (
    <>
      <header>
        <h1>See what the box score misses</h1>
      </header>
      <div className={css.columns}>
        <section aria-labelledby="leaders"><Leaders /></section>
        <div className={css.side}>
          <AskBlitz />
          <Today />
        </div>
      </div>
      <nav aria-labelledby="explore">
        <h2 id="explore">Explore</h2>
        <ul className={css.pages}>
          {PAGES.map(([path, label]) => <li key={path}><ScreenLink path={path}><strong>{label}</strong></ScreenLink></li>)}
        </ul>
      </nav>
    </>
  );
}

const most = <T,>(rows: T[] | undefined, value: (row: T) => number) =>
  rows?.reduce<T | undefined>((best, row) => (best === undefined || value(row) > value(best) ? row : best), undefined);

function Leaders() {
  const seasons = useSeasons();
  const season = seasons.data?.default ?? null;
  const week = season === null ? undefined : seasons.data?.last_week?.[season];
  return (
    <>
      <h2 id="leaders">{season === null ? "Leaders" : `${season} leaders`}{week ? <span className={css.week}>Week {week}</span> : null}</h2>
      {season !== null ? <Rows season={season} /> : seasons.isPending ? <Message title="Loading the leaders" busy /> : (
        <Message title="The leaders didn't load" onRetry={() => void seasons.refetch()} />
      )}
    </>
  );
}

/** Three figures, from the lists that their own pages use. Those pages explain them. */
function Rows({ season }: { season: number }) {
  const lists = [useReceivers(season), useQuarterbacks(season), useTeams(season)] as const;
  const [receivers, quarterbacks, teams] = lists;
  const open = most(receivers.data?.filter((r) => r.position !== "TE"), (r) => r.separation);
  const accurate = most(quarterbacks.data, (q) => q.cpoe);
  const offense = most(teams.data?.data, (t) => t.offense.epa);
  if (!open && !accurate && !offense) {
    if (lists.some((list) => list.isPending)) return <Message title="Loading the leaders" busy />;
    return <Message title="The leaders didn't load" onRetry={() => lists.forEach((list) => void list.refetch())} />;
  }
  return (
    <ul className={css.leaders}>
      {open && (
        <Leader path="/receivers" extra={{ wr: open.player_id }} topic="Most open receiver" name={open.player_name} figure={open.separation.toFixed(1)} unit="yards of space" />
      )}
      {accurate && (
        <Leader path="/quarterbacks" extra={{ qb: accurate.player_id }} topic="Most accurate quarterback" name={accurate.player_name} figure={`+${accurate.cpoe.toFixed(1)}%`} unit="above expected" />
      )}
      {offense && (
        <Leader path="/teams" extra={{ team: offense.team }} topic="Best offense" name={FULL_NAMES[offense.team] ?? offense.team} figure={offense.points.toFixed(1)} unit="points a game" />
      )}
    </ul>
  );
}

interface LeaderProps { path: string; extra: Record<string, string>; topic: string; name: string; figure: string; unit: string }

const Leader = ({ path, extra, topic, name, figure, unit }: LeaderProps) => (
  <li>
    <ScreenLink path={path} extra={extra}>
      <span className={css.topic}>{topic}</span>
      <strong className={css.name}>{name}</strong>
      <span className={css.figure}><b>{figure}</b> {unit}</span>
    </ScreenLink>
  </li>
);

function AskBlitz() {
  const { ask } = useBlitz();
  const [text, setText] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    ask(text);
  }
  return (
    <form className={`panel ${css.ask}`} onSubmit={submit}>
      <h2><label htmlFor="ask-blitz">Ask Blitz</label></h2>
      <div>
        <input id="ask-blitz" className="input" value={text} maxLength={2000} autoComplete="off" placeholder="Who gets open the most?" onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="button primary" aria-label="Ask"><ArrowUp size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      </div>
    </form>
  );
}

/** The day's Go Long. It can be unfinished here when it didn't load, or when the day changed. */
function Today() {
  const day = today();
  const answers = savedAnswers(day);
  const days = streak(day);
  const done = answers.length >= QUESTIONS;
  return (
    <ScreenLink path="/go-long" className={css.today}>
      <span>
        <strong>{done ? `Go Long: ${total(answers).toLocaleString("en-US")} yards` : "Play today's Go Long"}</strong>
        {done && days > 1 && <span className="muted">{days} days in a row</span>}
      </span>
      <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />
    </ScreenLink>
  );
}
