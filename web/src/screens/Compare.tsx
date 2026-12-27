import { useEffect, useState } from "react";
import { ApiError, usePercentiles, useQuarterbacks, useReceivers } from "../api";
import type { Percentiles, Player, Quarterback, Receiver } from "../api";
import { useSeason, useUrlState } from "../state";
import { Message } from "../ui/Message";
import { PlayerPicker } from "../ui/PlayerPicker";
import { ordinal, Radar } from "../ui/Radar";
import { ScreenLink } from "../ui/ScreenLink";
import { useTween } from "../ui/useTween";
import css from "./Compare.module.css";

type Position = "wr" | "qb";
type Tone = "offense" | "defense";

/**
 * What a higher number says. "quality": he did better. "style": how he plays, or how he is defended.
 * "mix": worked out from both kinds, so counting it would count the quality twice and reward the style.
 */
type Kind = "quality" | "style" | "mix";
interface Metric { label: string; kind: Kind; note: string; unit: string; digits: number; signed?: boolean }

const METRICS: Record<string, Metric> = {
  separation: { label: "Separation", kind: "quality", note: "Yards from the nearest defender when the ball arrives", unit: "yd", digits: 2 },
  cushion: { label: "Cushion", kind: "style", note: "Yards the defender gives up at the snap", unit: "yd", digits: 2 },
  route_separation_index: { label: "Route separation index", kind: "mix", note: "Separation won for the cushion given, more for deep targets", unit: "", digits: 2 },
  catch_pct: { label: "Catch rate", kind: "quality", note: "Share of targets caught", unit: "%", digits: 1 },
  air_yards: { label: "Air yards", kind: "style", note: "Average distance downfield of a target", unit: "yd", digits: 1 },
  time_to_throw: { label: "Time to throw", kind: "style", note: "Average seconds from snap to throw", unit: "s", digits: 2 },
  aggressiveness: { label: "Tight-window throws", kind: "style", note: "Share of throws with a defender within a yard of the target", unit: "%", digits: 1 },
  cpoe: { label: "Completion over expected", kind: "quality", note: "Completion rate above or below what such throws usually get", unit: "pts", digits: 1, signed: true },
  passer_rating: { label: "Passer rating", kind: "quality", note: "Standard rating, from 0 to 158.3", unit: "", digits: 1 },
  pressure_risk_index: { label: "Pressure risk", kind: "style", note: "Time to throw combined with tight-window throws", unit: "", digits: 2 },
};

const POSITIONS = {
  wr: { label: "Receivers", plural: "receivers", screen: "/" },
  qb: { label: "Quarterbacks", plural: "quarterbacks", screen: "/quarterbacks" },
} as const;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const listed = (words: string[]) => (words.length < 2 ? words.join() : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
/** The names of measures, as they read inside a sentence. */
const named = (keys: string[]) => listed(keys.map((k) => METRICS[k]?.label.toLowerCase() ?? k));
const ofKind = (keys: string[], kind: Kind) => keys.filter((k) => METRICS[k]?.kind === kind);

/** Which measures the headline is about, and why not the others. */
export function whatCounts(keys: string[]): string {
  const [quality, style, mix] = (["quality", "style", "mix"] as const).map((kind) => named(ofKind(keys, kind)));
  return `The headline is only about ${quality}. ${capital(style!)} describe a playing style, not quality${mix && `, and ${mix} is worked out from the other measures`}.`;
}

/** Uses the asked ids where the season has them. Otherwise the first player is the top of `ranked` and the second the next one down. */
export function choosePair(ranked: Player[], asked: { a: string | null; b: string | null; selected: string | null }) {
  const has = (id: string | null) => ranked.some((p) => p.player_id === id);
  const best = (not: string | null | undefined) => ranked.find((p) => p.player_id !== not)?.player_id;
  const wantedB = has(asked.b) ? asked.b : null;
  const a = [asked.a, asked.selected === wantedB ? null : asked.selected].find((id) => id && has(id)) ?? best(wantedB);
  const b = wantedB && wantedB !== a ? wantedB : best(a);
  return { a, b };
}

/** Says which chosen players the season can't show, or null. `players` includes those with too few plays to be ranked. */
function explainReplaced(players: Player[], ranked: Player[], asked: (string | null)[], season: number): string | null {
  const gone = [...new Set(asked)].filter((id) => id && !ranked.some((p) => p.player_id === id));
  const known = gone.flatMap((id) => players.find((p) => p.player_id === id)?.player_name ?? []);
  const unknown = gone.length - known.length;
  const reasons = known.map((name) => `${name} has too few plays in ${season} to be ranked`);
  if (unknown === 1) reasons.push(`${reasons.length ? "a" : "A"} player you had selected has no ${season} figures`);
  if (unknown > 1) reasons.push(`The players you had selected have no ${season} figures`);
  return reasons.join(", and ") || null;
}

/** Percentile points between two ranks as shown on screen. Ranks that differ never round down to a tie. */
export function pointsApart(a: number, b: number): number {
  if (a === b) return 0;
  return Math.sign(a - b) * Math.max(1, Math.abs(Math.round(a) - Math.round(b)));
}

/** Who leads on the measures of quality. */
export function summarize(a: Percentiles, b: Percentiles): string {
  const quality = ofKind(a.keys, "quality");
  const gap = (key: string) => pointsApart(a.percentiles[key] ?? 0, b.percentiles[key] ?? 0);
  const [forA, forB, level] = [quality.filter((k) => gap(k) > 0), quality.filter((k) => gap(k) < 0), quality.filter((k) => gap(k) === 0)];
  const leads = [{ who: a, on: forA }, { who: b, on: forB }]
    .filter(({ on }) => on.length > 0)
    .map(({ who, on }, i) => `${who.player_name} ${i === 0 ? "leads on" : "on"} ${named(on)}`);
  return capital([...leads, ...(level.length > 0 ? [`level on ${named(level)}`] : [])].join(", "));
}

export function Compare() {
  const { get, set } = useUrlState();
  const position: Position = get("pos") === "qb" ? "qb" : "wr";
  return (
    <>
      <div className={css.top}>
        <div>
          <h1>Compare two players</h1>
          <p className="lede">See where each one ranks among everyone at the position.</p>
        </div>
        <div className={`segmented ${css.position}`} role="group" aria-label="Position">
          {(["wr", "qb"] as const).map((pos) => (
            <button
              key={pos}
              type="button"
              aria-pressed={pos === position}
              onClick={() => { if (pos !== position) set({ pos, a: null, b: null }); }}
            >
              {POSITIONS[pos].label}
            </button>
          ))}
        </div>
      </div>
      {position === "qb" ? <CompareQuarterbacks /> : <CompareReceivers />}
    </>
  );
}

function CompareReceivers() {
  const query = useReceivers(useSeason());
  return <Pair position="wr" query={query} rank={(p: Receiver) => p.route_separation_index} ranked={(p) => p.targets >= 15} />;
}

function CompareQuarterbacks() {
  const query = useQuarterbacks(useSeason());
  return <Pair position="qb" query={query} rank={(p: Quarterback) => p.passer_rating} ranked={(p) => p.attempts >= 20} />;
}

/** `ranked` repeats the minimums of the player-percentiles endpoint: nobody below them has a percentile. */
interface PairProps<P> {
  ranked: (player: P) => boolean;
  position: Position;
  query: { data: P[] | undefined; error: Error | null; refetch: () => unknown };
  rank: (player: P) => number;
}

function Pair<P extends Player & { season: number }>({ position, query, rank, ranked: isRanked }: PairProps<P>) {
  const asked = useSeason();
  const { get, set } = useUrlState();
  const { plural } = POSITIONS[position];
  const players = (query.data ?? []).filter(isRanked);
  // While another season loads, the list still holds the old one. Staying on its season keeps list and ranks together.
  const season = players[0]?.season ?? asked;

  const ranked = [...players].sort((x, y) => rank(y) - rank(x));
  const { a, b } = choosePair(ranked, { a: get("a"), b: get("b"), selected: get(position) });
  const replaced = explainReplaced(query.data ?? [], ranked, [get("a") ?? get(position), get("b")], season);

  // A link can name one player twice. The address then gets the pair on screen, and the reason stays until the pair changes.
  const twice = get("a") !== null && get("a") === get("b") && get("a") === a;
  const pair = `${a} ${b} ${season}`;
  const [doubled, setDoubled] = useState<string | null>(null);
  if (twice ? doubled !== pair : doubled !== null && doubled !== pair) setDoubled(twice ? pair : null);
  useEffect(() => {
    if (twice) set({ b: b ?? null });
  }, [twice, b, set]);

  const first = useProfile(a, season);
  const second = useProfile(b, season);

  if (query.data === undefined) {
    return query.error
      ? <Message title={query.error.message} onRetry={() => void query.refetch()}>The list of {plural} didn't load.</Message>
      : <Message title={`Loading ${plural}`} busy />;
  }
  if (players.length === 0) {
    return <Message title={`No ${plural} in ${season}`}>Pick another season at the top of the page.</Message>;
  }

  /** Picking the player who is already on the other side trades places. */
  const pick = (side: "a" | "b", id: string) => {
    const other = side === "a" ? b : a;
    const mine = side === "a" ? a : b;
    const rest = id === other ? mine : other;
    set(side === "a" ? { a: id, b: rest ?? null } : { a: rest ?? null, b: id });
  };
  const nameOf = (id: string | undefined) => players.find((p) => p.player_id === id)?.player_name ?? "This player";

  const problems = [{ id: a, profile: first }, { id: b, profile: second }].filter(({ profile }) => profile.error);
  const waiting = [first, second].some((p) => p.loading && !p.data);

  return (
    <>
      <div className={css.pickers}>
        <PlayerPicker label="Player one" tone="offense" players={players} value={a} onChange={(id) => pick("a", id)} />
        <button type="button" className="button" disabled={!a || !b} onClick={() => set({ a: b ?? null, b: a ?? null })}>
          Swap
        </button>
        <PlayerPicker label="Player two" tone="defense" players={players} value={b} onChange={(id) => pick("b", id)} />
      </div>
      {(replaced ?? doubled) && (
        <p className="muted">{replaced ?? `${nameOf(a)} was chosen twice`}, so {b ? `${nameOf(a)} and ${nameOf(b)} are compared` : `${nameOf(a)} is shown`} instead.</p>
      )}
      {problems.map(({ id, profile }) =>
        profile.error instanceof ApiError && profile.error.status === 404 ? (
          <Message key={id} title={`${nameOf(id)} isn't ranked in ${season}`}>Too few plays that season. Pick another player to compare.</Message>
        ) : (
          <Message key={id} title={`Ranks for ${nameOf(id)} didn't load`} onRetry={profile.retry}>{profile.error?.message}</Message>
        ),
      )}
      {waiting ? (
        <Message title="Loading ranks" busy />
      ) : (first.data ?? second.data) && (
        <Comparison
          position={position}
          season={season}
          cohort={players.length}
          a={first.data}
          b={second.data}
          busy={first.loading || second.loading}
        />
      )}
    </>
  );
}

/** Ranks for one side. The last ones stay up while the next player loads, so the dots move from old to new. */
function useProfile(id: string | undefined, season: number) {
  const query = usePercentiles(id, season);
  const [last, setLast] = useState<Percentiles>();
  // A failed refresh keeps the ranks it has.
  const error = query.data ? null : query.error;
  const keep = error ? undefined : (query.data ?? last);
  if (keep !== last) setLast(keep);
  return {
    data: id ? keep : undefined,
    error,
    loading: !!id && query.isPending,
    retry: () => void query.refetch(),
  };
}

interface ComparisonProps {
  position: Position;
  season: number;
  cohort: number;
  a: Percentiles | undefined;
  b: Percentiles | undefined;
  busy: boolean;
}

function Comparison({ position, season, cohort, a, b, busy }: ComparisonProps) {
  const [active, setActive] = useState<string | null>(null);
  const source = a ?? b;
  const keys = source?.keys ?? [];
  const sides: { profile: Percentiles; tone: Tone }[] = [];
  if (a) sides.push({ profile: a, tone: "offense" });
  if (b) sides.push({ profile: b, tone: "defense" });
  const values = sides.map(({ profile }) => keys.map((k) => profile.percentiles[k] ?? 0));
  const shown = useTween(values.flat());

  const rows = keys.map((key, i) => {
    const metric = METRICS[key] ?? { label: source?.categories[i] ?? key, kind: "mix", note: "", unit: "", digits: 2 };
    const gap = a && b ? pointsApart(a.percentiles[key] ?? 0, b.percentiles[key] ?? 0) : null;
    const leader = gap ? (gap > 0 ? a : b) : undefined;
    const points = Math.abs(gap ?? 0);
    const lead = gap === null ? "" : leader ? `${leader.player_name} ${points} ${points === 1 ? "point" : "points"} higher` : "Level";
    const parts = sides.map(({ profile }) => {
      const { value, unit } = format(metric, profile.raw[key]);
      return `${profile.player_name}: ${value}${unit && ` ${unit}`}, ${ordinal(profile.percentiles[key] ?? 0)} percentile`;
    });
    return { key, metric, lead, description: [metric.label, ...parts, lead].filter(Boolean).join(". ") };
  });

  const cell = (profile: Percentiles | undefined, tone: Tone, key: string, metric: Metric) => {
    if (!profile) return <span className="muted">No data</span>;
    const { value, unit } = format(metric, profile.raw[key]);
    return (
      <>
        <span className={css.value} data-tone={tone}>{value}{unit && <small>{unit === "%" ? "%" : ` ${unit}`}</small>}</span>
        <span className="muted">{ordinal(profile.percentiles[key] ?? 0)}</span>
      </>
    );
  };

  return (
    <div className={css.layout} aria-busy={busy}>
      <section className={`panel ${css.reading}`} aria-labelledby="compare-summary">
        <h2 id="compare-summary" aria-live="polite">{a && b ? summarize(a, b) : `Ranks for ${source?.player_name}`}</h2>
        <p className={`muted ${css.note}`}>
          Percentiles among {cohort} {POSITIONS[position].plural} in {season}, where 100 is the highest number.{" "}
          {whatCounts(keys)}
        </p>
        <div className={css.names}>
          {a ? <PlayerLink profile={a} tone="offense" position={position} /> : <span />}
          {b && <PlayerLink profile={b} tone="defense" position={position} />}
        </div>
        <ul className={css.rows} onPointerLeave={(e) => { if (e.pointerType !== "touch") setActive(null); }}>
          {rows.map(({ key, metric, lead, description }, i) => {
            const spots = sides.map(({ tone }, s) => ({ tone, at: shown[s * keys.length + i] ?? 0 }));
            const [one, two] = spots;
            // Dots that would cover each other part slightly, one up and one down.
            const part = one && two ? 5 * Math.max(0, 1 - Math.abs(one.at - two.at) / 4) : 0;
            return (
              <li
                key={key}
                className={css.metric}
                data-active={active === key || undefined}
                tabIndex={0}
                aria-label={description}
                onPointerEnter={() => setActive(key)}
                onFocus={() => setActive(key)}
                onBlur={() => setActive(null)}
              >
                <div className={css.head}>
                  <h3>{metric.label}</h3>
                  <p>{lead}</p>
                </div>
                <p className={`muted ${css.about}`}>{metric.note}</p>
                <div className={css.side}>{cell(a, "offense", key, metric)}</div>
                <svg className={css.track} height="30" aria-hidden="true">
                  <line className={css.rail} x1="0%" x2="100%" y1="15" y2="15" />
                  {[0, 25, 50, 75, 100].map((t) => <line key={t} className={css.rail} x1={`${t}%`} x2={`${t}%`} y1="9" y2="21" />)}
                  {one && two && <line className={css.join} x1={`${one.at}%`} x2={`${two.at}%`} y1={15 - part} y2={15 + part} />}
                  {spots.map(({ tone, at }, s) => (
                    <circle key={tone} className={css.dot} data-tone={tone} cx={`${at}%`} cy={s === 0 ? 15 - part : 15 + part} r="8" />
                  ))}
                </svg>
                <div className={css.side}>{cell(b, "defense", key, metric)}</div>
              </li>
            );
          })}
        </ul>
        <div className={css.scale} aria-hidden="true">
          <i>Percentile</i>
          {[0, 25, 50, 75, 100].map((t) => <span key={t} style={{ left: `${t}%` }}>{t}</span>)}
        </div>
      </section>
      <section className={`panel ${css.shape}`} aria-labelledby="compare-shape">
        <h2 id="compare-shape">Shape of each profile</h2>
        <Radar
          label="Percentile on each measure"
          axes={rows.map(({ key, metric, description }) => ({ key, label: metric.label, description }))}
          series={sides.map(({ profile, tone }, s) => ({ id: tone, name: profile.player_name, tone, values: values[s] ?? [] }))}
          activeKey={active}
          onActive={setActive}
        />
      </section>
    </div>
  );
}

function PlayerLink({ profile, tone, position }: { profile: Percentiles; tone: Tone; position: Position }) {
  return (
    <ScreenLink path={POSITIONS[position].screen} extra={{ [position]: profile.player_id }} className={css.player}>
      <span className={css.key} data-tone={tone} aria-hidden="true" />
      <span>{profile.player_name}</span>
      <span className="sr-only">, open full profile</span>
    </ScreenLink>
  );
}

function format({ digits, unit, signed }: Metric, raw: string | number | undefined): { value: string; unit: string } {
  const number = Number(raw);
  if (raw === undefined || Number.isNaN(number)) return { value: "No data", unit: "" };
  const text = Math.abs(number).toFixed(digits);
  const sign = Number(text) === 0 ? "" : number < 0 ? "\u2212" : signed ? "+" : "";
  return { value: sign + text, unit };
}
