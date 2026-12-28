import { CircleAlert } from "lucide-react";
import type { Ref } from "react";
import { formatPoints, formatResults, localTime, useFantasyStatus, useWeather, zone, type Pick, type PickPlayer } from "../fantasy";
import { StartSitChains } from "./StartSitChains";
import { Kickoff } from "./Weather";
import { Line } from "../ui/TwoDots";
import dots from "../ui/TwoDots.module.css";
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

/** How sure the pick is. Why a percentage is missing is for the API to say, in `notice`, which then starts with the label. */
export function verdict(pick: Pick): string | null {
  if (!pick.pick) return "Add someone else to compare.";
  if (pick.label && pick.chance !== null) return `${pick.label}: picks like this have outscored the other player ${Math.round(pick.chance)}% of the time`;
  if (!pick.runner_up) return "There was nobody to compare him with.";
  return pick.notice ? null : pick.label;
}

/** How a past week turned out against the runner-up, as in the track record. Null when it can't be told. */
export function outcome(pick: Pick): string | null {
  const scored = (id: string | null) => pick.players.find((p) => p.player_id === id && p.actual !== null);
  const [chosen, other] = [scored(pick.pick), scored(pick.runner_up)];
  if (!chosen || !other) return null;
  const [a, b] = [chosen.actual!, other.actual!];
  const [aShown, bShown] = formatResults(a, b);
  const result =
    a === b ? `${chosen.player_name} and ${other.player_name} tied on ${aShown}.`
    : a > b ? `Right: ${chosen.player_name} outscored ${other.player_name}, ${aShown} to ${bShown}.`
    : `Wrong: ${other.player_name} outscored ${chosen.player_name}, ${bShown} to ${aShown}.`;
  const better = pick.players
    .filter((p) => p !== chosen && p !== other && p.actual !== null && p.actual > Math.max(a, b))
    .sort((x, y) => y.actual! - x.actual!)
    .map((p) => `${p.player_name} (${formatPoints(p.actual!)})`);
  return better.length > 0 ? `${result} ${better.join(" and ")} scored more than both.` : result;
}

interface Props {
  /** The headline and what belongs to it. */
  ref?: Ref<HTMLDivElement>;
  pick: Pick;
  slots: string[];
  seasons: number[] | undefined;
  onWeek: (week: number) => void;
}

export function StartSitPick({ ref, pick, slots, seasons, onWeek }: Props) {
  const runnerUp = pick.players.find((p) => p.player_id === pick.runner_up);
  // The notice can already say this about a player, and once is enough.
  const said = pick.notice?.toLowerCase() ?? "";
  const warnings = pick.players.filter((p) => statusNote(p) && !said.includes(`${p.player_name} ${statusNote(p)}`.toLowerCase()));
  // Late in a week everyone may have played, and then the question is about the next one.
  const next = useFantasyStatus().data?.weeks.find((w) => w.upcoming && w.week > pick.week)?.week;
  const over = !pick.pick && pick.players.some((p) => p.status === "started") && next !== undefined;
  const sure = over ? null : verdict(pick);
  const misses = pick.chance === null ? null : Math.round((100 - pick.chance) / 10);
  const weather = useWeather(pick.week, pick.upcoming);
  const result = pick.upcoming ? null : outcome(pick);
  return (
    <section className={`panel ${css.pick}`} aria-labelledby="pick-headline">
      <div ref={ref} className={css.said} aria-live="polite">
        <h2 id="pick-headline" className={css.headline} data-long={pick.headline.length > 40 || undefined}>{pick.headline}</h2>
        {sure && <p className={css.verdict}>{sure}</p>}
        {over && <button type="button" className="button primary" onClick={() => onWeek(next)}>Try week {next}</button>}
        {misses !== null && (
          <p className={`muted ${css.fine}`}>
            Tested one player against one other on {seasons?.length ? `the ${span(seasons)}` : "past games"}.{" "}
            {misses > 0 ? `About ${misses} in 10 missed.` : "Some still missed."}
          </p>
        )}
        {pick.notice && (
          <p className={`callout ${css.caution}`}>
            {pick.label && pick.chance === null && <><strong>{pick.label}.</strong> </>}
            {pick.notice}
          </p>
        )}
        {result && <p className={css.outcome}>{result}</p>}
      </div>
      {warnings.length > 0 && (
        <ul className={css.warnings} aria-label="Player status">
          {warnings.map((p) => <li key={p.player_id}><CircleAlert size={18} strokeWidth={1.75} aria-hidden="true" /><span><strong>{p.player_name}:</strong> {statusNote(p)}</span></li>)}
        </ul>
      )}
      <StartSitChains pick={pick} slots={slots} />
      <Chances pick={pick} slots={slots} />
      <Points title="Why" items={pick.reasons} />
      <div className={css.sides}>
        <Points title={runnerUp ? `The case for ${runnerUp.player_name}` : "The other side"} items={pick.other_side} />
        <Points title="What would change this" items={pick.would_change} />
      </div>
      <PlayerTable pick={pick} slots={slots} weather={weather} />
      {pick.upcoming && <p className={`muted ${css.fine}`}>Injury news isn't live. Check who is inactive before kickoff.</p>}
    </section>
  );
}

/** The box score against the chances behind it. It says what was, not what comes next. */
function Chances({ pick, slots }: { pick: Pick; slots: string[] }) {
  const shown = pick.players.flatMap((p) => (p.recent ? [{ ...p, recent: p.recent }] : []));
  if (shown.length === 0) return null;
  const most = Math.max(1, ...shown.flatMap((p) => [p.recent.points, p.recent.expected]));
  const at = (points: number) => Math.max(0, points / most);
  return (
    <div className={css.points}>
      <h3>What the points miss</h3>
      {shown.map(({ player_id: id, player_name, recent: { games, points, expected } }) => {
        const gap = points - expected;
        const says = Math.abs(gap) < 2 ? "Scored about what the chances were worth" : gap > 0 ? "Scored more than the chances were worth" : "Scored less than the chances were worth";
        return (
          <div key={id} className={css.form}>
            <p><strong>{player_name}</strong> <span className="muted">{says}</span></p>
            <div className={dots.line} data-tone={toneOf(id, slots)}><Line known={at(points)} missed={at(expected)} /></div>
            <p className={css.fine}>{formatPoints(points)} points a game over the last {games} games. Chances worth {formatPoints(expected)}.</p>
          </div>
        );
      })}
    </div>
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

function PlayerTable({ pick, slots, weather }: { pick: Pick; slots: string[]; weather: ReturnType<typeof useWeather> }) {
  const scored = pick.players.some((p) => p.actual !== null);
  const kickoff = pick.players.find((p) => p.kickoff)?.kickoff;
  const number = (value: number | null, none = "None") => (value === null ? <span className="muted">{none}</span> : formatPoints(value));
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
              {p.kickoff && (
                <span className={`${css.game} ${css.time}`}>
                  <Kickoff player={p} time={localTime(p.kickoff)} weather={weather(p)} />
                </span>
              )}
              {statusNote(p) && <span className={css.note}>{statusNote(p)}</span>}
            </th>
            <td>{number(p.points)}</td>
            <td>{number(p.season_average)}</td>
            {scored && <td className={css.scored}>{number(p.actual, "Not in yet")}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
