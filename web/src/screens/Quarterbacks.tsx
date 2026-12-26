import { Link } from "react-router";
import { useQuarterbacks, useTrend, type Quarterback, type QuarterbackWeek } from "../api";
import { useScreenLink, useSeason } from "../state";
import { Dossier } from "../ui/Dossier";
import { Explorer, type ExplorerConfig } from "../ui/Explorer";
import { Figures, Weekly } from "../ui/PlayerDetail";
import type { Measure } from "../ui/Scatter";

const fixed = (digits: number) => (value: number) => value.toFixed(digits);
const signed = (value: number) => {
  const text = value.toFixed(1);
  return Number(text) > 0 ? `+${text}` : text.replace(/^-0\.0$/, "0.0").replace("-", "\u2212");
};

const timeToThrow: Measure<Quarterback> = { key: "time_to_throw", label: "Time to throw", title: "Average seconds from snap to release", value: (r) => r.time_to_throw, format: fixed(2), unit: "s" };
const tightWindow: Measure<Quarterback> = { key: "aggressiveness", label: "Tight-window", title: "Share of throws with a defender within a yard of the receiver", value: (r) => r.aggressiveness, format: (v) => `${v.toFixed(1)}%` };
const attempts: Measure<Quarterback> = { key: "attempts", label: "Attempts", value: (r) => r.attempts, format: String };
const pressureRisk: Measure<Quarterback> = { key: "pressure_risk_index", label: "Pressure risk", title: "Time to throw multiplied by the tight-window share", value: (r) => r.pressure_risk_index, format: fixed(2) };
const rating: Measure<Quarterback> = { key: "passer_rating", label: "Passer rating", title: "passer rating", value: (r) => r.passer_rating, format: fixed(1) };
const cpoe: Measure<Quarterback> = { key: "cpoe", label: "CPOE", title: "Completion percentage over expected", value: (r) => r.cpoe, format: signed, unit: "points" };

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
  const link = useScreenLink();
  const { player_id: id, season } = player;
  const trend = useTrend<QuarterbackWeek>(id, season);
  return (
    <>
      <Figures row={player} measures={[timeToThrow, tightWindow, rating, cpoe, attempts, pressureRisk]} />
      <Weekly
        title="Passer rating by week" query={trend} measure={rating} row={player} volume="attempts"
        toPoint={(w) => ({ week: w.week, value: w.passer_rating, note: `${w.attempts} attempts` })}
      />
      <Dossier key={`${id} ${season}`} player={player} kind="qb" season={season} />
      <nav className="row" aria-label="More on this player">
        <Link className="button" to={link("/compare", { a: id, pos: "qb" })}>Compare</Link>
      </nav>
    </>
  );
}
