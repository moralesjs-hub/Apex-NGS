import { Check } from "lucide-react";
import { useState } from "react";
import { useMatchup, useReceivers, type Matchup, type Receiver, type Scheme } from "../api";
import { useSeason, useUrlState } from "../state";
import { Field } from "../ui/Field";
import { Message } from "../ui/Message";
import { PdfExport } from "../ui/PdfExport";
import { PlayerPicker } from "../ui/PlayerPicker";
import { ShellGlyph } from "../ui/ShellGlyph";
import { Stat } from "../ui/Stat";
import css from "./Coverage.module.css";

const CHANCES: Scheme["chances"][] = ["Low", "Medium", "High"];
const level = (scheme: Scheme) => CHANCES.indexOf(scheme.chances);

const oneDecimal = (value: number) => Number(value.toFixed(1));

/** Taken from the rounded figures, so what is on screen always adds up. */
export function changeFromBaseline(projected: number, baseline: number): string {
  const change = oneDecimal(oneDecimal(projected) - oneDecimal(baseline));
  if (change === 0) return "no change";
  return `${change > 0 ? "+" : "−"}${Math.abs(change).toFixed(1)}`;
}

/** Splits "Cover 1 (Press-Man)" into its number, name and plain-language description. */
function readScheme(scheme: Scheme) {
  const parts = /^(Cover (\d+))\s*(?:\((.+)\))?/.exec(scheme.scheme);
  const detail = parts?.[3]?.toLowerCase() ?? "";
  return {
    ...scheme,
    cover: Number(parts?.[2] ?? 0),
    name: parts?.[1] ?? scheme.scheme,
    detail: detail.charAt(0).toUpperCase() + detail.slice(1),
  };
}

const highestRsi = (receivers: Receiver[]) =>
  receivers.reduce<Receiver | undefined>(
    (best, r) => (!best || r.route_separation_index > best.route_separation_index ? r : best),
    undefined,
  );

export function Coverage() {
  const season = useSeason();
  const { get, set } = useUrlState();
  const receivers = useReceivers(season);
  const players = receivers.data ?? [];
  const askedId = get("wr");
  const player = players.find((r) => r.player_id === askedId) ?? highestRsi(players);

  // While a new season's list loads, `player` still comes from the old one, so don't ask for it yet.
  const matchup = useMatchup(receivers.isPlaceholderData ? undefined : player?.player_id, season);
  const [shown, setShown] = useState<Matchup>();
  if (matchup.data && matchup.data !== shown) setShown(matchup.data);
  const current = matchup.data ?? shown;

  return (
    <>
      <header>
        <h1>Coverage matchups</h1>
        <p className="lede">These are estimates from hand-written rules and season averages, not measured results. They have not been shown to predict how a receiver will do.</p>
      </header>
      {receivers.isPending ? (
        <Message title="Loading receivers" busy />
      ) : receivers.isError && !receivers.data ? (
        <Message title={receivers.error.message} onRetry={() => void receivers.refetch()}>The receiver list didn't load.</Message>
      ) : !player ? (
        <Message title={`No receivers for ${season}`}>Pick another season at the top of the page.</Message>
      ) : (
        <>
          <section className={`panel ${css.setup}`} aria-label="Receiver">
            <PlayerPicker
              label="Receiver" tone="offense" players={players} value={player.player_id}
              onChange={(id) => set({ wr: id })}
            />
            <dl className="stats">
              <Stat label="Average separation" value={player.separation.toFixed(1)} note="yd" />
              <Stat label="Average cushion" value={player.cushion.toFixed(1)} note="yd" />
              <Stat label="Average air yards" value={player.air_yards.toFixed(1)} note="yd" />
              <Stat label="Separation index (RSI)" value={player.route_separation_index.toFixed(2)} />
            </dl>
            <PdfExport playerId={player.player_id} season={player.season} />
            {askedId && player.player_id !== askedId && (
              <p className={`muted ${css.replaced}`}>
                The player you had selected has no {player.season} figures, so this is {player.player_name}, who has the highest
                separation index.
              </p>
            )}
          </section>
          {matchup.isError && !matchup.data ? (
            <Message title={matchup.error.message} onRetry={() => void matchup.refetch()}>
              The coverage projections for {player.player_name} didn't load.
            </Message>
          ) : !current ? (
            <Message title="Loading projections" busy />
          ) : (
            <Projections matchup={current} busy={!matchup.data} />
          )}
        </>
      )}
    </>
  );
}

function Projections({ matchup, busy }: { matchup: Matchup; busy: boolean }) {
  const { get, set } = useUrlState();
  const byChances = get("order") === "win";
  const schemes = matchup.schemes.map(readScheme);
  const toughest = [...schemes].sort((a, b) => level(a) - level(b) || a.cover - b.cover);
  const listed = byChances ? toughest : [...schemes].sort((a, b) => a.cover - b.cover);
  const selected = schemes.find((s) => String(s.cover) === get("cov")) ?? toughest[0];
  if (!selected) return <Message title="No projections for this receiver">Pick another receiver above.</Message>;

  return (
    <div className={css.board} aria-busy={busy}>
      <section className={`panel ${css.picture}`} aria-labelledby="matchup-title">
        <h2 id="matchup-title">{matchup.player_name} against {selected.name}</h2>
        <Field
          cushion={matchup.baseline_cushion} separation={matchup.baseline_separation} airYards={matchup.air_yards}
          projected={selected.projected_separation} playerName={matchup.player_name}
        />
        <div className={css.mandate} aria-live="polite">
          <h3>Coaching note for {selected.name}</h3>
          <p className={css.side}><i data-tone={selected.coaching_note_for} />For the {selected.coaching_note_for}</p>
          <p>{selected.coaching_mandate}</p>
        </div>
      </section>

      <section className="panel" aria-labelledby="coverages-title">
        <div className={css.listHead}>
          <h2 id="coverages-title">Coverages</h2>
          <div className="segmented" role="group" aria-label="Order coverages by">
            <button type="button" aria-pressed={!byChances} onClick={() => set({ order: null })}>Number</button>
            <button type="button" aria-pressed={byChances} onClick={() => set({ order: "win" })}>Lowest chances</button>
          </div>
        </div>
        <p className={`muted ${css.about}`}>Chances depend on the estimated separation and the coverage, not on the change from his average.</p>
        <div className={css.columns} aria-hidden="true">
          <span>Estimated separation</span>
          <span>Chances to get open</span>
        </div>
        <div role="radiogroup" aria-labelledby="coverages-title" className={css.list}>
          {listed.map((s) => {
            const change = changeFromBaseline(s.projected_separation, matchup.baseline_separation);
            return (
              <label key={s.cover} className={css.option}>
                <input
                  type="radio" name="coverage" className="sr-only" value={s.cover} checked={s === selected}
                  onChange={() => set({ cov: s.cover })}
                  aria-label={
                    `${s.name}, ${s.detail}. ${s.chances} chances. Estimated separation ${s.projected_separation.toFixed(1)} yards, ` +
                    `${change === "no change" ? change : `${change} yards`} from average.`
                  }
                />
                <ShellGlyph cover={s.cover} />
                <span className={css.name}>
                  <strong>{s.name}<Check size={16} strokeWidth={1.75} className={css.check} aria-hidden="true" /></strong>
                  <span className={css.detail}>{s.detail}</span>
                </span>
                <span className={css.separation}>
                  <strong>{s.projected_separation.toFixed(1)} yd</strong>
                  <span className={css.detail}>{change}</span>
                </span>
                <span className={css.chances}>
                  <strong>{s.chances}</strong>
                  <span className={css.steps}>{CHANCES.map((step, i) => <i key={step} data-on={i <= level(s) || undefined} />)}</span>
                </span>
              </label>
            );
          })}
        </div>
      </section>
    </div>
  );
}
