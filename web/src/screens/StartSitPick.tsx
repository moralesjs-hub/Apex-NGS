import { formatPoints, utc, type Pick, type PickPlayer } from "../fantasy";
import { StartSitChains } from "./StartSitChains";
import css from "./StartSit.module.css";

/** Yellow is player one and blue is player two, as chosen. Players three and four share a neutral mark. */
export type Tone = "offense" | "defense" | "neutral";
export const toneOf = (id: string, slots: string[]): Tone => (["offense", "defense"] as const)[slots.indexOf(id)] ?? "neutral";

const REASON = {
  ok: null,
  out: "Can't play this week",
  bye: "On a bye",
  started: "Game already started",
  no_data: "Not enough games to project",
};
/** Why a player can't be picked, or a warning about one who can. */
export const statusNote = (p: PickPlayer) => p.note ?? REASON[p.status];

export const span = (years: number[]) => {
  const [first, last] = [Math.min(...years), Math.max(...years)];
  return first === last ? `${first} season` : `${first} to ${last} seasons`;
};

export function verdict(pick: Pick): string {
  if (!pick.pick) return "Add someone else to compare.";
  if (!pick.runner_up) return "The only one of these players who can be started, so there was nothing to compare.";
  if (!pick.label) return "There are too few games this season to say how sure this is.";
  if (pick.chance === null) return `${pick.label}: too few games this season to say how often picks like this are right`;
  return `${pick.label}: picks like this have been right ${Math.round(pick.chance)}% of the time`;
}

/** How a past week turned out, or null when it can't be told. */
export function outcome(pick: Pick): string | null {
  const played = pick.players.filter((p) => p.status === "ok" && p.actual !== null).sort((a, b) => b.actual! - a.actual!);
  const [best, next] = played;
  const chosen = played.find((p) => p.player_id === pick.pick);
  if (!best || !next || !chosen) return null;
  if (chosen.actual === best.actual) {
    return next.actual === best.actual ? `They tied on ${formatPoints(best.actual!)} points.` : `The pick was right: ${best.player_name} scored the most.`;
  }
  return `The pick was wrong: ${best.player_name} scored ${formatPoints(best.actual!)}, ${chosen.player_name} ${formatPoints(chosen.actual!)}.`;
}

interface Props { pick: Pick; slots: string[]; seasons: number[] | undefined }

export function StartSitPick({ pick, slots, seasons }: Props) {
  const runnerUp = pick.players.find((p) => p.player_id === pick.runner_up);
  const warnings = pick.players.filter((p) => statusNote(p));
  const misses = pick.chance === null ? null : Math.round((100 - pick.chance) / 10);
  const result = pick.upcoming ? null : outcome(pick);
  return (
    <section className={`panel ${css.pick}`} aria-labelledby="pick-headline">
      <div aria-live="polite">
        <h2 id="pick-headline" className={css.headline}>{pick.headline}</h2>
        <p className={css.verdict}>{verdict(pick)}</p>
        {misses !== null && (
          <p className={`muted ${css.fine}`}>
            {misses > 0 ? `About ${misses} in 10 miss` : "Some still miss"}
            {seasons?.length ? `, going by tests on the ${span(seasons)}.` : ", going by tests on past games."}
          </p>
        )}
        {result && <p className={css.outcome}>{result}</p>}
      </div>
      {warnings.length > 0 && (
        <ul className={css.warnings} aria-label="Player status">
          {warnings.map((p) => <li key={p.player_id}><strong>{p.player_name}:</strong> {statusNote(p)}</li>)}
        </ul>
      )}
      <StartSitChains pick={pick} slots={slots} />
      <Points title="Why" items={pick.reasons} />
      <div className={css.sides}>
        <Points title={runnerUp ? `The case for ${runnerUp.player_name}` : "The other side"} items={pick.other_side} />
        <Points title="What would change this" items={pick.would_change} />
      </div>
      <PlayerTable pick={pick} slots={slots} />
      {pick.upcoming && <p className={`muted ${css.fine}`}>Injury news isn't live. Check who is inactive before kickoff.</p>}
    </section>
  );
}

function Points({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className={css.points}>
      <h3>{title}</h3>
      <ul>{items.map((text) => <li key={text}>{text}</li>)}</ul>
    </div>
  );
}

const kickoffTime = (time: string) =>
  utc(time).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const zone = (time: string) =>
  new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(utc(time)).find((part) => part.type === "timeZoneName")?.value;

function PlayerTable({ pick, slots }: { pick: Pick; slots: string[] }) {
  const scored = pick.players.some((p) => p.actual !== null);
  const kickoff = pick.players.find((p) => p.kickoff)?.kickoff;
  const number = (value: number | null) => (value === null ? <span className="muted">None</span> : formatPoints(value));
  return (
    <table className={css.players}>
      <caption>
        Week {pick.week}, {pick.season}
        {kickoff && <span className="muted"> Kickoffs in your time ({zone(kickoff)})</span>}
      </caption>
      <thead>
        <tr>
          <th scope="col">Player</th>
          <th scope="col">Projected</th>
          <th scope="col"><abbr title="Average points a game this season">Average</abbr></th>
          {scored && <th scope="col">Scored</th>}
        </tr>
      </thead>
      <tbody>
        {pick.players.map((p) => (
          <tr key={p.player_id} data-unavailable={p.status !== "ok" || undefined}>
            <th scope="row">
              <span className={css.name}>
                <i className={css.key} data-tone={toneOf(p.player_id, slots)} aria-hidden="true" />
                <span>{p.player_name}{p.player_id === pick.pick && <b className={css.start}>Start</b>}</span>
              </span>
              <span className={css.game}>
                {[p.position, p.team].filter(Boolean).join(", ")}
                {p.opponent && ` ${p.home === false ? "at" : "vs"} ${p.opponent}`}
              </span>
              {p.kickoff && <span className={css.game}>{kickoffTime(p.kickoff)}</span>}
              {statusNote(p) && <span className={css.note}>{statusNote(p)}</span>}
            </th>
            <td>{number(p.points)}</td>
            <td>{number(p.season_average)}</td>
            {scored && <td className={css.scored}>{number(p.actual)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
