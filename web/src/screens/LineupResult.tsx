import { formatPoints, formatResults, localTime, zone, type PickPlayer, type Scoring } from "../fantasy";
import { slotInfo, type Call, type Lineup, type Slot } from "../lineup";
import { ScreenLink } from "../ui/ScreenLink";
import { statusNote } from "./StartSitPick";
import css from "./Lineup.module.css";

const POSITIONS: Record<string, string> = { QB: "a quarterback", RB: "a running back", WR: "a wide receiver", TE: "a tight end" };
const either = (words: string[]) => (words.length < 2 ? words.join() : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);

/** Why nobody is in a spot. */
export function whyEmpty(slot: Slot, { starters, bench }: Pick<Lineup, "starters" | "bench">): string {
  const { takes } = slotInfo(slot);
  const fits = (p: PickPlayer) => takes.includes(p.position);
  const left = bench.filter(fits);
  const want = either(takes.map((position) => POSITIONS[position]!));
  if (left.length > 0) {
    const reasons = left.map((p) => {
      const note = statusNote(p);
      return note ? `${p.player_name}, ${note[0]!.toLowerCase()}${note.slice(1)}` : p.player_name;
    });
    return `Nobody left can play. On your bench: ${reasons.join("; ")}.`;
  }
  return starters.some((s) => s.player && fits(s.player)) ? `Everyone who fits is starting already. Add ${want}.` : `Add ${want} to fill this spot.`;
}

export function totalLabel(lineup: Pick<Lineup, "starters">): string {
  const chosen = lineup.starters.filter((s) => s.player);
  const scored = chosen.filter((s) => s.absent || s.player!.actual !== null).length;
  if (scored === 0) return "projected points";
  return scored === chosen.length ? "points scored" : "points, scored so far and projected";
}

interface Props {
  lineup: Lineup;
  started: string[];
  onStarted: (id: string, on: boolean, name: string) => void;
}

export function LineupResult({ lineup, started, onStarted }: Props) {
  const kickoff = [...lineup.starters.map((s) => s.player), ...lineup.bench].find((p) => p?.kickoff)?.kickoff;
  const row = (player: PickPlayer, slot: Slot | null, absent: boolean) => (
    <PlayerRow key={player.player_id} player={player} slot={slot} upcoming={lineup.upcoming} started={started.includes(player.player_id)} absent={absent} onStarted={onStarted} />
  );
  return (
    <section className={`panel ${css.result}`} aria-labelledby="lineup-title">
      <div className={css.resultHead}>
        <h2 id="lineup-title">Your best lineup, week {lineup.week}</h2>
        {lineup.total !== null && (
          <p className={css.total} aria-live="polite"><b>{formatPoints(lineup.total)}</b> <span className="muted">{totalLabel(lineup)}</span></p>
        )}
      </div>
      {lineup.notice && <p className={css.caution}>{lineup.notice}</p>}
      <ol className={css.players} aria-label="Starters">
        {lineup.starters.map(({ slot, player, absent }, i) =>
          player ? row(player, slot, absent) : (
            <li key={`${slot}-${i}`} className={css.empty}>
              <SlotName slot={slot} />
              <span className={css.who}><b>Empty</b><span className={css.game}>{whyEmpty(slot, lineup)}</span></span>
            </li>
          ),
        )}
      </ol>
      {lineup.bench.length > 0 && (
        <>
          <h3>Bench</h3>
          <ul className={css.players} data-bench aria-label="Bench">{lineup.bench.map((p) => row(p, null, !lineup.upcoming && p.status === "ok" && p.actual === null))}</ul>
        </>
      )}
      {kickoff && <p className={`muted ${css.fine}`}>Kickoffs are in your time ({zone(kickoff)}).</p>}
    </section>
  );
}

interface RowProps { player: PickPlayer; slot: Slot | null; upcoming: boolean; started: boolean; absent: boolean; onStarted: Props["onStarted"] }

/** The narrow column has no room for "Superflex". */
function SlotName({ slot }: { slot: Slot }) {
  const { label, short } = slotInfo(slot);
  return <span className={css.slot}>{label === short ? label : <><span aria-hidden="true">{short}</span><span className="sr-only">{label}</span></>}</span>;
}

function PlayerRow({ player: p, slot, upcoming, started, absent, onStarted }: RowProps) {
  // The points already say that he didn't play.
  const note = absent && /^(Already played|Did not play)$/.test(p.note ?? "") ? null : statusNote(p);
  return (
    <li data-unavailable={(p.status !== "ok" && !started) || undefined}>
      {slot ? <SlotName slot={slot} /> : <span className={css.slot}>{p.position}</span>}
      <span className={css.who}>
        <b>{p.player_name}</b>
        <span className={css.game}>
          <span>{[p.position, p.team].filter(Boolean).join(", ")}{p.opponent && ` ${p.home === false ? "at" : "vs"} ${p.opponent}`}</span>
          {p.kickoff && <span>{localTime(p.kickoff)}</span>}
        </span>
        {note && <span className={css.note}>{note}</span>}
        {upcoming && (started || p.status === "started") && (
          <button type="button" className={`button ${css.toggle}`} aria-pressed={started} aria-label={`I started ${p.player_name}`} onClick={() => onStarted(p.player_id, !started, p.player_name)}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <rect x="1" y="1" width="12" height="12" rx="3" />
              {started && <path d="M4 7.2 6.2 9.4 10.2 4.8" />}
            </svg>
            I started him
          </button>
        )}
      </span>
      <span className={css.points}>
        {p.actual !== null ? (
          <>
            <b>{formatPoints(p.actual)}</b><span>scored</span>
            {p.points !== null && <span>{formatPoints(p.points)} projected</span>}
          </>
        ) : absent ? (
          <>
            <b>{formatPoints(0)}</b><span>didn't play</span>
            {p.points !== null && <span>{formatPoints(p.points)} projected</span>}
          </>
        ) : p.points !== null ? (
          <><b>{formatPoints(p.points)}</b><span>projected</span></>
        ) : (
          <span>No projection</span>
        )}
      </span>
    </li>
  );
}

/** The decisions that could go either way. */
export function LineupCalls({ lineup, scoring }: { lineup: Lineup; scoring: Scoring }) {
  const all = [...lineup.starters.flatMap((s) => (s.player ? [s.player] : [])), ...lineup.bench];
  const calls = lineup.calls.flatMap((call) => {
    const [start, over] = [call.start, call.over].map((id) => all.find((p) => p.player_id === id));
    return start && over ? [{ call, start, over }] : [];
  });
  if (calls.length === 0) return null;
  return (
    <section className={`panel ${css.calls}`} aria-labelledby="calls-title">
      <h2 id="calls-title">Closest calls</h2>
      <ul>
        {calls.map(({ call, start, over }) => (
          <li key={`${call.start}-${call.over}`}>
            <h3>Start {start.player_name} over {over.player_name} at {slotInfo(call.slot).label}</h3>
            <p className={css.sure}>{sureness(call)}</p>
            {start.actual !== null && over.actual !== null && (
              <p className={css.sure}>{turnedOut(start as Played, over as Played)}</p>
            )}
            {call.reasons.map((reason) => <p key={reason}>{reason}</p>)}
            {call.comparable && (
              <ScreenLink
                path="/start-sit"
                extra={{ p: `${call.start},${call.over}`, week: String(lineup.week), scoring }}
                aria-label={`Compare ${start.player_name} and ${over.player_name} in Start/Sit`}
              >
                Compare them in Start/Sit
              </ScreenLink>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Played = PickPlayer & { actual: number };
function turnedOut(start: Played, over: Played) {
  const [a, b] = formatResults(start.actual, over.actual);
  const verdict = start.actual === over.actual ? "Level" : start.actual > over.actual ? "Right" : "Wrong";
  return `${verdict}: ${start.player_name} scored ${a} and ${over.player_name} ${b}.`;
}

export function sureness({ label, chance, gap }: Pick<Call, "label" | "chance" | "gap">): string {
  const apart = `${formatPoints(Math.abs(gap))} points apart.`;
  const odds = chance === null ? "" : ` Picks like this have been right ${Math.round(chance)}% of the time.`;
  return `${label ? `${label}, ${apart}` : apart}${odds}`;
}
