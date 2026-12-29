import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSeasons, type Specialist } from "../api";
import { listFor, questionFor, savedPick, savePick } from "../daily";
import { DAILY_LIMIT, highestScore, streak, today, todayGames } from "../goLong/game";
import { useList } from "../lists";
import { LENSES, readAll } from "../perspective";
import { positionOf } from "../positions";
import { teamText } from "../teams";
import { Message } from "../ui/Message";
import { ScreenLink } from "../ui/ScreenLink";
import { Line, TwoDots } from "../ui/TwoDots";
import css from "./Home.module.css";

const ARROW = <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />;

/** Where the site opens once the day's Go Long is done: one question that the box score gets wrong as often as not. */
export function Home() {
  return (
    <>
      <header>
        <h1>See what the box score misses</h1>
      </header>
      <Today />
      <nav className={css.play} aria-label="Play">
        <GoLongLink />
        <ScreenLink path="/simulator"><strong>Simulator</strong>{ARROW}</ScreenLink>
      </nav>
    </>
  );
}

function Today() {
  const seasons = useSeasons();
  const season = seasons.data?.default ?? null;
  const [day] = useState(() => today());
  /** 0 is the day's question. Every one after it is extra. */
  const [extra, setExtra] = useState(0);
  if (season === null) {
    return seasons.isPending ? <Message title="Loading the question" busy /> : <Message title="The question didn't load" onRetry={() => void seasons.refetch()} />;
  }
  return <Asked key={extra} season={season} day={day} extra={extra} onNext={() => setExtra(extra + 1)} />;
}

interface AskedProps { season: number; day: number; extra: number; onNext: () => void }

function Asked({ season, day, extra, onNext }: AskedProps) {
  const turn = day + extra;
  const key = listFor(turn);
  const lens = LENSES[key];
  const query = useList<Specialist>(key, season);
  const rows = query.data;
  const [saved] = useState(() => (extra === 0 ? savedPick(day) : null));
  const [pick, setPick] = useState<string | null>(saved?.pick ?? null);
  const answer = useRef<HTMLParagraphElement>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current) answer.current?.focus({ preventScroll: true });
  }, [pick]);

  const readings = useMemo(() => readAll(lens, rows ?? []), [lens, rows]);
  const question = useMemo(() => {
    if (!rows) return null;
    // The figures move during the day, but a question that was answered stays the same.
    const before = saved?.pair.map((id) => rows.find((r) => r.player_id === id));
    const [a, b] = before ?? [];
    const [first, second] = [a && readings.get(a), b && readings.get(b)];
    if (a && b && first && second) return { pair: [a, b] as const, right: first.missed.at > second.missed.at ? a : b };
    return questionFor(lens, rows, turn);
  }, [rows, readings, lens, saved, turn]);

  if (!rows) {
    return query.isPending ? <Message title="Loading the question" busy /> : <Message title="The question didn't load" onRetry={() => void query.refetch()} />;
  }
  if (!question) return <Message title="No question yet">There are too few games to judge by.</Message>;
  const { pair, right } = question;
  const { path, urlKey } = positionOf(key);
  const choose = (id: string) => {
    answered.current = true;
    setPick(id);
    if (extra === 0) savePick({ day, pair: [pair[0].player_id, pair[1].player_id], pick: id });
  };

  return (
    <section className={css.question} data-tour="daily-question" aria-labelledby="question">
      <h2 id="question">{lens.question}</h2>
      {pick === null ? (
        <div className={css.two}>
          {pair.map((p) => (
            <button key={p.player_id} type="button" className={css.choice} onClick={() => choose(p.player_id)}>
              <span><strong>{p.player_name}</strong> <span className="muted">{teamText(p)}</span></span>
              <span className={css.line}><Line known={readings.get(p)!.known.at} /></span>
              <span className={css.known}><i aria-hidden="true" />{lens.known.say(p)}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <p ref={answer} tabIndex={-1} className={css.result}>
            <strong>{pick === right.player_id ? "Right." : "Not quite."}</strong> It's {right.player_name}.
          </p>
          <div className={css.two}>
            {pair.map((p) => (
              <div key={p.player_id} className={`panel ${css.shown}`} data-right={p === right || undefined}>
                <h3>
                  <ScreenLink path={path} extra={{ [urlKey]: p.player_id }}>{p.player_name}{ARROW}</ScreenLink>
                </h3>
                <TwoDots lens={lens} row={p} reading={readings.get(p)} tone={key === "cb" || key === "edge" ? "defense" : "offense"} reveal={answered.current} />
              </div>
            ))}
          </div>
          <button type="button" className={`button primary ${css.next}`} onClick={onNext}>Another one</button>
        </>
      )}
    </section>
  );
}

/** The day's Go Long. It can be unfinished here when it didn't load, or when the day changed. */
function GoLongLink() {
  const day = today();
  const games = todayGames(day);
  const days = streak(day);
  const done = games.length > 0;
  const best = done ? Math.max(...games.map((g) => g.score)) : highestScore(day);
  return (
    <ScreenLink path="/go-long">
      <span>
        <strong>{done ? `Go Long: ${best.toLocaleString("en-US")} yards` : "Play today's Go Long"}</strong>{" "}
        {done && <span className="muted">{games.length} of {DAILY_LIMIT} today{days > 1 ? ` · ${days} days in a row` : ""}</span>}
      </span>
      {ARROW}
    </ScreenLink>
  );
}
