import { ArrowRight, ArrowUp } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { useQuarterbacks, useReceivers, useSeasons, useTeams } from "../api";
import { MAX_LETTERS } from "../blitz/chat";
import { useBlitz } from "../blitz/state";
import { savedAnswers, QUESTIONS, streak, today, total } from "../goLong/goLong";
import { FULL_NAMES, NICKNAMES } from "../teams";
import { Message } from "../ui/Message";
import { ScreenLink } from "../ui/ScreenLink";
import css from "./Home.module.css";

const PAGES = [
  ["/receivers", "Players", "Every position, ranked and explained"],
  ["/teams", "Teams", "Who is good on offense and on defense"],
  ["/compare", "Compare", "Two players side by side"],
  ["/simulator", "Simulator", "Change a real play and see what happens"],
  ["/start-sit", "Start/Sit", "Settle who to play this week"],
  ["/lineup", "Lineup", "Your best fantasy team, every week"],
] as const;

/** Where the site opens once the day's Go Long is done. */
export function Home() {
  return (
    <>
      <header>
        <h1>See what the box score misses</h1>
        <p className="lede">Next Gen Stats track how players move on every play. Here they are in plain words.</p>
      </header>
      <div className={css.columns}>
        <section aria-labelledby="leaders"><Leaders /></section>
        <div className={css.side}>
          <AskBlitz />
          <Today />
        </div>
      </div>
      <nav aria-labelledby="explore">
        <h2 id="explore">Explore Apex</h2>
        <ul className={css.pages}>
          {PAGES.map(([path, label, about]) => (
            <li key={path}><ScreenLink path={path}><strong>{label}</strong><span className="muted">{about}</span></ScreenLink></li>
          ))}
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
      <h2 id="leaders">{season === null ? "Who stands out" : `Who stands out in ${season}`}{week ? <span className={css.week}>Through week {week}</span> : null}</h2>
      {season !== null ? <Rows season={season} /> : seasons.isPending ? <Message title="Loading the leaders" busy /> : (
        <Message title="The leaders didn't load" onRetry={() => void seasons.refetch()} />
      )}
    </>
  );
}

/** One plain sentence for each of three figures, from the lists that their own pages use. */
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
        <Leader path="/receivers" extra={{ wr: open.player_id }} topic="Most open receiver" name={open.player_name} figure={open.separation.toFixed(1)} unit="yards">
          That is how far away the nearest defender is when the ball gets to him.
        </Leader>
      )}
      {accurate && (
        <Leader path="/quarterbacks" extra={{ qb: accurate.player_id }} topic="Most accurate quarterback" name={accurate.player_name} figure={`+${accurate.cpoe.toFixed(1)}`} unit="points">
          He completes that much more of his passes, in percentage points, than their difficulty suggests.
        </Leader>
      )}
      {offense && (
        <Leader path="/teams" extra={{ team: offense.team }} topic="Best offense" name={FULL_NAMES[offense.team] ?? offense.team} figure={offense.points.toFixed(1)} unit="points a game">
          Play for play, nobody gets closer to scoring than the {NICKNAMES[offense.team] ?? offense.team}.
        </Leader>
      )}
    </ul>
  );
}

interface LeaderProps { path: string; extra: Record<string, string>; topic: string; name: string; figure: string; unit: string; children: ReactNode }

const Leader = ({ path, extra, topic, name, figure, unit, children }: LeaderProps) => (
  <li>
    <ScreenLink path={path} extra={extra}>
      <span className={css.topic}>{topic}</span>
      <strong className={css.name}>{name}</strong>
      <span className={css.figure}><b>{figure}</b> {unit}</span>
      <span className={css.why}>{children}</span>
    </ScreenLink>
  </li>
);

function AskBlitz() {
  const { busy, send, setDraft } = useBlitz();
  const [text, setText] = useState("");
  const navigate = useNavigate();
  function ask(event: FormEvent) {
    event.preventDefault();
    // An answer that is still coming can't be interrupted, so the question waits in the chat's own field.
    if (busy) { if (text.trim()) setDraft(text); } else send(text, []);
    void navigate("/blitz");
  }
  return (
    <form className={`panel ${css.ask}`} onSubmit={ask}>
      <h2><label htmlFor="ask-blitz">Ask Blitz a question</label></h2>
      <div>
        <input id="ask-blitz" className="input" value={text} maxLength={MAX_LETTERS} autoComplete="off" placeholder="Who gets open the most?" onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="button primary" aria-label="Ask"><ArrowUp size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      </div>
      <p className="muted">Scores, players, injuries, standings and fantasy.</p>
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
        <strong>{done ? `You threw ${total(answers).toLocaleString("en-US")} yards today` : "Go Long"}</strong>
        <span className="muted">{done ? `${days > 1 ? `${days} days in a row. ` : ""}See your Go Long` : "Name NFL players, the less obvious the better"}</span>
      </span>
      <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />
    </ScreenLink>
  );
}
