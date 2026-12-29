import { useTrend, type Quarterback, type QuarterbackWeek } from "../api";
import { AskBlitz } from "../blitz/AskBlitz";
import { useList } from "../lists";
import { measureOf } from "../measures";
import { PASSING } from "../perspective";
import { useSeason } from "../state";
import { Dossier } from "../ui/Dossier";
import { aboutPlayer, Explorer, type ExplorerConfig } from "../ui/Explorer";
import { HistoryLink } from "../ui/links";
import { Figures, ReportFold, Seasons, Weekly } from "../ui/PlayerDetail";
import { ScreenLink } from "../ui/ScreenLink";
import type { Measure } from "../ui/Scatter";

const rating = measureOf("passer_rating");
const main = (["completion_pct", "cpoe", "passer_rating", "time_to_throw", "aggressiveness", "attempts"] as const).map((key): Measure<Quarterback> => measureOf(key));

export const QUARTERBACKS: ExplorerConfig<Quarterback> = {
  title: "Quarterbacks",
  lede: "The completion rate counts every catch the same. Harder throws should count for more.",
  urlKey: "qb",
  noun: "quarterbacks",
  lens: PASSING,
  x: measureOf("completion_pct"),
  y: measureOf("cpoe"),
  volume: measureOf("attempts"),
  xTitle: "Completion rate (%)",
  yTitle: "Completions per 100 throws, over expected",
  columns: main,
  notes: ["Passer rating is the usual one, from 0 to 158.3."],
};

export function Quarterbacks() {
  const query = useList<Quarterback>("qb", useSeason());
  return <Explorer config={QUARTERBACKS} query={query}>{(player) => <Detail player={player} />}</Explorer>;
}

function Detail({ player }: { player: Quarterback }) {
  const { player_id: id, season } = player;
  const trend = useTrend<QuarterbackWeek, Quarterback>(id, season);
  return (
    <>
      <nav className="row" aria-label="More on this player">
        <AskBlitz question={aboutPlayer(player)}>Ask Blitz about this</AskBlitz>
        <ScreenLink className="button" path="/compare" extra={{ a: id, pos: "qb" }}>Compare</ScreenLink>
        <HistoryLink player={id} className="button">Every season since 1999</HistoryLink>
      </nav>
      <Figures row={player} measures={main} />
      <Seasons query={trend} measures={main} />
      <Weekly
        title="Passer rating by week" query={trend} measure={rating} row={player} volume="attempts"
        toPoint={(w) => ({ week: w.week, value: w.passer_rating, note: `${w.attempts} attempts` })}
      />
      <ReportFold><Dossier key={`${id} ${season}`} player={player} kind="qb" season={season} /></ReportFold>
    </>
  );
}
