import { useReceivers, useTrend, type Receiver, type ReceiverWeek } from "../api";
import { wordsFor } from "../measures";
import { useSeason } from "../state";
import { Dossier } from "../ui/Dossier";
import { Explorer, type ExplorerConfig } from "../ui/Explorer";
import { Field } from "../ui/Field";
import { Figures, Seasons, Weekly } from "../ui/PlayerDetail";
import { ScreenLink } from "../ui/ScreenLink";
import type { Measure } from "../ui/Scatter";

const fixed = (digits: number) => (value: number) => value.toFixed(digits);

const separation: Measure<Receiver> = { ...wordsFor("separation"), value: (r) => r.separation, format: fixed(2), unit: "yards" };
const cushion: Measure<Receiver> = { ...wordsFor("cushion"), value: (r) => r.cushion, format: fixed(2), unit: "yards" };
const rsi: Measure<Receiver> = { ...wordsFor("route_separation_index"), value: (r) => r.route_separation_index, format: fixed(2) };
const targets: Measure<Receiver> = { ...wordsFor("targets"), value: (r) => r.targets, format: String };
const receptions: Measure<Receiver> = { ...wordsFor("receptions"), value: (r) => r.receptions, format: String };
const catchRate: Measure<Receiver> = { ...wordsFor("catch_pct"), value: (r) => r.catch_pct, format: (v) => `${v.toFixed(1)}%` };
const airYards: Measure<Receiver> = { ...wordsFor("air_yards"), value: (r) => r.air_yards, format: fixed(1), unit: "yards" };

const main = [separation, cushion, rsi, catchRate, targets, airYards];

const config: ExplorerConfig<Receiver> = {
  title: "Receivers",
  lede: "The room defenders give at the snap, and the room left when the ball arrives.",
  urlKey: "wr",
  noun: "receivers",
  x: cushion,
  y: separation,
  size: targets,
  color: rsi,
  xTitle: "Cushion at the snap (yards)",
  yTitle: "Separation at the target (yards)",
  columns: [rsi, separation, cushion, airYards, targets, receptions, catchRate],
  leaders: [{ label: "Highest RSI", measure: rsi }, { label: "Most separation", measure: separation }],
  notes: ["RSI, the route separation index, is separation divided by cushion, weighted up for deeper targets. Higher means more open from less room."],
};

export function Receivers() {
  const query = useReceivers(useSeason());
  return <Explorer config={config} query={query}>{(player) => <Detail player={player} />}</Explorer>;
}

function Detail({ player }: { player: Receiver }) {
  const { player_id: id, season } = player;
  const trend = useTrend<ReceiverWeek, Receiver>(id, season);
  return (
    <>
      <Figures row={player} measures={main} />
      <Seasons query={trend} measures={main} />
      <Field cushion={player.cushion} separation={player.separation} airYards={player.air_yards} playerName={player.player_name} />
      <Weekly
        title="Separation by week" query={trend} measure={separation} row={player} volume="targets"
        toPoint={(w) => ({ week: w.week, value: w.separation, note: `${w.targets} targets` })}
      />
      <Dossier key={`${id} ${season}`} player={player} kind="receiver" season={season} />
      <nav className="row" aria-label="More on this player">
        <ScreenLink className="button" path="/compare" extra={{ a: id, pos: "wr" }}>Compare</ScreenLink>
        <ScreenLink className="button" path="/coverage" extra={{ wr: id }}>Coverage matchups</ScreenLink>
      </nav>
    </>
  );
}
