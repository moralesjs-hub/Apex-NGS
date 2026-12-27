import { useQuarterbacks, useTrend, type Quarterback, type QuarterbackWeek } from "../api";
import { signed, wordsFor } from "../measures";
import { useSeason } from "../state";
import { Dossier } from "../ui/Dossier";
import { Explorer, type ExplorerConfig } from "../ui/Explorer";
import { Figures, Seasons, Weekly } from "../ui/PlayerDetail";
import { ScreenLink } from "../ui/ScreenLink";
import type { Measure } from "../ui/Scatter";

const fixed = (digits: number) => (value: number) => value.toFixed(digits);

const timeToThrow: Measure<Quarterback> = { ...wordsFor("time_to_throw"), value: (r) => r.time_to_throw, format: fixed(2), unit: "s" };
const tightWindow: Measure<Quarterback> = { ...wordsFor("aggressiveness"), value: (r) => r.aggressiveness, format: (v) => `${v.toFixed(1)}%` };
const attempts: Measure<Quarterback> = { ...wordsFor("attempts"), value: (r) => r.attempts, format: String };
const pressureRisk: Measure<Quarterback> = { ...wordsFor("pressure_risk_index"), value: (r) => r.pressure_risk_index, format: fixed(2) };
const rating: Measure<Quarterback> = { ...wordsFor("passer_rating"), value: (r) => r.passer_rating, format: fixed(1) };
const cpoe: Measure<Quarterback> = { ...wordsFor("cpoe"), value: (r) => r.cpoe, format: (v) => signed(v, 1), unit: "points" };

const main = [timeToThrow, tightWindow, rating, cpoe, attempts, pressureRisk];

const config: ExplorerConfig<Quarterback> = {
  title: "Quarterbacks",
  lede: "How long passers hold the ball, and how often they throw into tight coverage.",
  urlKey: "qb",
  noun: "quarterbacks",
  x: timeToThrow,
  y: tightWindow,
  size: attempts,
  color: pressureRisk,
  xTitle: "Time to throw (seconds)",
  yTitle: "Tight-window throws (% of attempts)",
  columns: [rating, cpoe, timeToThrow, tightWindow, pressureRisk, attempts],
  leaders: [{ label: "Highest passer rating", measure: rating }, { label: "Best CPOE", measure: cpoe }],
  notes: [
    "Pressure risk is time to throw multiplied by the tight-window share. Higher means a longer hold and tighter throws.",
    "CPOE is completion percentage over expected: how many points above or below what the throws should have earned.",
  ],
};

export function Quarterbacks() {
  const query = useQuarterbacks(useSeason());
  return <Explorer config={config} query={query}>{(player) => <Detail player={player} />}</Explorer>;
}

function Detail({ player }: { player: Quarterback }) {
  const { player_id: id, season } = player;
  const trend = useTrend<QuarterbackWeek, Quarterback>(id, season);
  return (
    <>
      <Figures row={player} measures={main} />
      <Seasons query={trend} measures={main} />
      <Weekly
        title="Passer rating by week" query={trend} measure={rating} row={player} volume="attempts"
        toPoint={(w) => ({ week: w.week, value: w.passer_rating, note: `${w.attempts} attempts` })}
      />
      <Dossier key={`${id} ${season}`} player={player} kind="qb" season={season} />
      <nav className="row" aria-label="More on this player">
        <ScreenLink className="button" path="/compare" extra={{ a: id, pos: "qb" }}>Compare</ScreenLink>
      </nav>
    </>
  );
}
