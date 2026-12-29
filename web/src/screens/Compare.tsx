import { useEffect, useMemo, useState } from "react";
import type { Player, StatPosition } from "../api";
import { AskBlitz } from "../blitz/AskBlitz";
import { useList } from "../lists";
import { readAll, type Reading } from "../perspective";
import { listKey, positionOf, POSITION_GROUPS, type ListKey } from "../positions";
import { useSeason, useUrlState } from "../state";
import type { ExplorerConfig, SeasonRow } from "../ui/Explorer";
import { Message } from "../ui/Message";
import { PlayerPicker } from "../ui/PlayerPicker";
import type { Measure } from "../ui/Scatter";
import { ScreenLink } from "../ui/ScreenLink";
import { TwoDots } from "../ui/TwoDots";
import css from "./Compare.module.css";
import { QUARTERBACKS } from "./Quarterbacks";
import { TIGHT_ENDS, WIDE_RECEIVERS } from "./Receivers";
import { SETUPS } from "./Specialists";

type Config = ExplorerConfig<SeasonRow>;
const configOf = (key: ListKey) => ({ qb: QUARTERBACKS, wr: WIDE_RECEIVERS, te: TIGHT_ENDS }[key as string] ?? SETUPS[key as StatPosition].config) as unknown as Config;

/** Uses the asked ids where the season has them. Otherwise the first player is the top of `ranked` and the second the next one down. */
export function choosePair(ranked: Player[], asked: { a: string | null; b: string | null; selected: string | null }) {
  const has = (id: string | null) => ranked.some((p) => p.player_id === id);
  const best = (not: string | null | undefined) => ranked.find((p) => p.player_id !== not)?.player_id;
  const wantedB = has(asked.b) ? asked.b : null;
  const a = [asked.a, asked.selected === wantedB ? null : asked.selected].find((id) => id && has(id)) ?? best(wantedB);
  const b = wantedB && wantedB !== a ? wantedB : best(a);
  return { a, b };
}

/** What the box score and what it misses each say about the question, in one line. Null when there is nothing to say. */
export function answer(names: [string, string], readings: [Reading | undefined, Reading | undefined]): string | null {
  const [a, b] = readings;
  if (!a || !b) return null;
  const pick = (one: number, two: number) => (one === two ? null : names[one > two ? 0 : 1]);
  const [known, missed] = [pick(a.known.at, b.known.at), pick(a.missed.at, b.missed.at)];
  const otherOf = (name: string) => (name === names[0] ? names[1] : names[0]);
  if (!missed) return known && `${known} leads ${otherOf(known)} on the box score. Even on what it misses.`;
  if (!known) return `${missed} leads ${otherOf(missed)} on what it misses. Even on the box score.`;
  return known === missed
    ? `${missed} leads ${otherOf(missed)} on both (each card compares with the full list).`
    : `The box score favors ${known}. What it misses favors ${missed}.`;
}

export function Compare() {
  const { get, set } = useUrlState();
  const key = listKey(get("pos"));
  return (
    <>
      <header className="head">
        <div>
          <h1>Compare two players</h1>
          <p className="lede">Settle it with more than the box score.</p>
        </div>
        <select className={`input ${css.position}`} aria-label="Position" value={key} onChange={(e) => set({ pos: e.target.value, a: null, b: null })}>
          {POSITION_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.positions.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </optgroup>
          ))}
        </select>
      </header>
      <Pair key={key} list={key} config={configOf(key)} />
    </>
  );
}

function Pair({ list, config }: { list: ListKey; config: Config }) {
  const asked = useSeason();
  const { get, set } = useUrlState();
  const query = useList<SeasonRow>(list, asked);
  const { lens, noun, x } = config;
  const players = useMemo(() => [...(query.data ?? [])].sort((p, q) => x.value(q) - x.value(p)), [query.data, x]);
  const readings = useMemo(() => readAll(lens, players), [lens, players]);
  // While another season loads, the list still holds the old one.
  const season = players[0]?.season ?? asked;

  const { a, b } = choosePair(players, { a: get("a"), b: get("b"), selected: list === "wr" || list === "qb" ? get(list) : null });
  const gone = [...new Set([get("a"), get("b")])].filter((id) => id && !players.some((p) => p.player_id === id)).length;

  // A link can name one player twice. The address then gets the pair on screen, and the reason stays until the pair changes.
  const twice = get("a") !== null && get("a") === get("b") && get("a") === a;
  const pair = `${a} ${b} ${season}`;
  const [doubled, setDoubled] = useState<string | null>(null);
  if (twice ? doubled !== pair : doubled !== null && doubled !== pair) setDoubled(twice ? pair : null);
  useEffect(() => {
    if (twice) set({ b: b ?? null });
  }, [twice, b, set]);

  if (query.data === undefined) {
    return query.error
      ? <Message title={query.error.message} onRetry={() => void query.refetch()}>The list of {noun} didn't load.</Message>
      : <Message title={`Loading ${noun}`} busy />;
  }
  const [first, second] = [a, b].map((id) => players.find((p) => p.player_id === id));
  if (!first || !second) return <Message title={`Not enough ${noun} in ${season}`}>Pick another season at the top of the page.</Message>;

  /** Picking the player who is already on the other side trades places. */
  const pick = (side: "a" | "b", id: string) => {
    const other = side === "a" ? b : a;
    const mine = side === "a" ? a : b;
    const rest = id === other ? mine : other;
    set(side === "a" ? { a: id, b: rest ?? null } : { a: rest ?? null, b: id });
  };
  const reason = gone > 0 ? `${gone === 1 ? "A player" : "The players"} you had selected ${gone === 1 ? "has" : "have"} no ${season} figures here` : doubled && `${first.player_name} was chosen twice`;
  const said = answer([first.player_name, second.player_name], [readings.get(first), readings.get(second)]);
  const { path, urlKey } = positionOf(list);

  return (
    <>
      <div className={css.pickers} data-tour="compare-pickers">
        <PlayerPicker label="Player one" tone="offense" players={players} value={a} onChange={(id) => pick("a", id)} />
        <button type="button" className="button" onClick={() => set({ a: b ?? null, b: a ?? null })}>Swap</button>
        <PlayerPicker label="Player two" tone="defense" players={players} value={b} onChange={(id) => pick("b", id)} />
      </div>
      {reason && <p className="muted">{reason}, so {first.player_name} and {second.player_name} are compared instead.</p>}

      <section className={css.answer} aria-label="Answer" aria-live="polite">
        <h2>{lens.question}</h2>
        {said && <p>{said}</p>}
      </section>
      <div className={css.two}>
        {([[first, "offense"], [second, "defense"]] as const).map(([player, tone]) => (
          <section key={tone} className={`panel ${css.player}`} aria-label={player.player_name}>
            <h3><ScreenLink path={path} extra={{ [urlKey]: player.player_id }}>{player.player_name}<span className="sr-only">, open full page</span></ScreenLink></h3>
            <TwoDots lens={lens} row={player} reading={readings.get(player)} tone={tone} />
          </section>
        ))}
      </div>
      <div className="row">
        <AskBlitz question={`Compare ${first.player_name} and ${second.player_name} in ${season}. What does the box score miss about each of them?`}>Ask Blitz about these two</AskBlitz>
      </div>
      <section className={`panel ${css.figures}`} aria-label="All figures">
        <table>
          <thead><tr><td /><th scope="col">{first.player_name}</th><th scope="col">{second.player_name}</th></tr></thead>
          <tbody>{config.columns.map((m) => <Row key={m.key} measure={m} players={[first, second]} />)}</tbody>
        </table>
      </section>
    </>
  );
}

const Row = ({ measure: m, players }: { measure: Measure<SeasonRow>; players: SeasonRow[] }) => (
  <tr>
    <th scope="row">{m.name}<small>{m.note}</small></th>
    {players.map((p) => <td key={p.player_id}>{m.format(m.value(p))}</td>)}
  </tr>
);
