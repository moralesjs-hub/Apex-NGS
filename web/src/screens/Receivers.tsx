import { useEffect } from "react";
import { Navigate, useLocation } from "react-router";
import { useReceivers, useTrend, type Receiver, type ReceiverWeek } from "../api";
import { AskBlitz } from "../blitz/AskBlitz";
import { isTightEnd, useList } from "../lists";
import { measureOf } from "../measures";
import { RECEIVING, type SpacedReceiver } from "../perspective";
import { useSeason, useUrlState } from "../state";
import { Dossier } from "../ui/Dossier";
import { aboutPlayer, Explorer, type ExplorerConfig } from "../ui/Explorer";
import { Field } from "../ui/Field";
import { HistoryLink } from "../ui/links";
import { Figures, ReportFold, Seasons, Weekly } from "../ui/PlayerDetail";
import { ScreenLink } from "../ui/ScreenLink";
import type { Measure } from "../ui/Scatter";

const separation: Measure<Receiver> = measureOf("separation");
const main = (["yards", "separation", "cushion", "air_yards", "catch_pct", "tds"] as const).map((key): Measure<Receiver> => measureOf(key));

export const WIDE_RECEIVERS: ExplorerConfig<SpacedReceiver> = {
  title: "Wide receivers",
  lede: "Yards say what came of the throws. Room says who was open, whether the ball came or not.",
  urlKey: "wr",
  noun: "wide receivers",
  lens: RECEIVING,
  x: measureOf("yards"),
  y: measureOf("space"),
  volume: measureOf("targets"),
  xTitle: "Receiving yards",
  yTitle: "Yards of room, against others thrown to as deep",
  columns: (["yards", "space", "separation", "cushion", "air_yards", "targets", "receptions", "catch_pct", "tds"] as const).map((key) => measureOf(key)),
  notes: ["Defenders stay closer on deep throws, so the ranking goes by the room a receiver gets for the depth he is thrown to."],
};
export const TIGHT_ENDS: ExplorerConfig<SpacedReceiver> = { ...WIDE_RECEIVERS, title: "Tight ends", urlKey: "player", noun: "tight ends" };

export function Receivers() {
  const season = useSeason();
  const query = useReceivers(season);
  const shown = useList<SpacedReceiver>("wr", season);
  const { get, set } = useUrlState();
  const { search, state } = useLocation();
  const id = get("wr");
  const tightEnd = query.data?.some((p) => p.player_id === id && isTightEnd(p)) ?? false;
  // Coverage leaves its tight end in the address too. Whoever then picks this position wants to see it, without him.
  const chosen = (state as { chosen?: boolean } | null)?.chosen ?? false;
  useEffect(() => {
    if (tightEnd && chosen) set({ wr: null });
  }, [tightEnd, chosen, set]);
  // Both used to be on this page, so older links to a tight end come here.
  if (tightEnd && !chosen) {
    const rest = new URLSearchParams(search);
    rest.delete("wr");
    rest.set("player", id!);
    return <Navigate replace to={`/tight-ends?${rest}`} />;
  }
  return <Explorer config={WIDE_RECEIVERS} query={shown}>{(player) => <Detail player={player} />}</Explorer>;
}

export function TightEnds() {
  const query = useList<SpacedReceiver>("te", useSeason());
  return <Explorer config={TIGHT_ENDS} query={query}>{(player) => <Detail player={player} />}</Explorer>;
}

function Detail({ player }: { player: Receiver }) {
  const { player_id: id, season } = player;
  const trend = useTrend<ReceiverWeek, Receiver>(id, season);
  return (
    <>
      <nav className="row" aria-label="More on this player">
        <AskBlitz question={aboutPlayer(player)}>Ask Blitz about this</AskBlitz>
        <ScreenLink className="button" path="/compare" extra={{ a: id, pos: isTightEnd(player) ? "te" : "wr" }}>Compare</ScreenLink>
        <ScreenLink className="button" path="/coverage" extra={{ wr: id }}>Coverage matchups</ScreenLink>
        <HistoryLink player={id} className="button">Every season since 1999</HistoryLink>
      </nav>
      <Field cushion={player.cushion} separation={player.separation} airYards={player.air_yards} playerName={player.player_name} />
      <Figures row={player} measures={main} />
      <Seasons query={trend} measures={main} />
      <Weekly
        title="Room by week" query={trend} measure={separation} row={player} volume="targets"
        toPoint={(w) => ({ week: w.week, value: w.separation, note: `${w.targets} targets` })}
      />
      <ReportFold><Dossier key={`${id} ${season}`} player={player} kind="receiver" season={season} /></ReportFold>
    </>
  );
}
