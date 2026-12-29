import { useState } from "react";
import css from "../history/History.module.css";
import { THROUGH, useHistory, useMissing, useSettled } from "../history/load";
import { PlayerHistory } from "../history/PlayerHistory";
import { TeamHistory } from "../history/TeamHistory";
import { winShare } from "../history/stats";
import type { TeamSeason } from "../history/types";
import { useUrlState } from "../state";
import { Message } from "../ui/Message";

/** The team to open with: the champion or, until there is one, the best record. Of those that are level, the one that outscored the others by more. */
export function opener(teams: TeamSeason[]): string {
  const latest = teams.filter((t) => t.season === teams.at(-1)!.season);
  const margin = (t: TeamSeason) => t.points - t.allowed;
  return (latest.find((t) => t.finish === "champion") ?? latest.sort((a, b) => winShare(b) - winShare(a) || margin(b) - margin(a))[0]!).team;
}

export function History() {
  const { get, set } = useUrlState();
  const [kept, setKept] = useState<{ team?: string; player?: string }>({});
  const side = get("player") === null ? "team" : "player";
  const asked = get(side);
  const teams = useHistory("teams");
  const games = useHistory("games", { enabled: side === "team" });
  const settled = useSettled(teams);
  const { missing, retry } = useMissing();
  const rows = settled ? teams.rows : [];
  const team = settled ? (rows.find((t) => t.team === asked)?.team ?? opener(rows)) : "";

  /** Each side opens where it was left. */
  function turn(to: "team" | "player") {
    if (to === side) return;
    setKept({ ...kept, [side]: side === "team" ? team : asked });
    set({ [side]: null, [to]: kept[to] ?? team, stat: null, year: null, vs: null }, { push: true });
  }

  return (
    <div className={css.page}>
      <h1>History</h1>
      <div className={`segmented ${css.side}`} role="group" aria-label="Teams or players">
        <button type="button" aria-pressed={side === "team"} disabled={!settled} onClick={() => turn("team")}>Teams</button>
        <button type="button" aria-pressed={side === "player"} disabled={!settled} onClick={() => turn("player")}>Players</button>
      </div>
      <p className={`lede ${css.lede}`}>This season next to every one since 1999.</p>
      {teams.error ?? (side === "team" && games.error) ? (
        <Message title="The seasons didn't load" onRetry={() => { teams.refetch(); games.refetch(); }} />
      ) : side === "player" ? (
        <PlayerHistory team={team} teams={rows} />
      ) : settled && !games.isPending ? (
        <TeamHistory team={team} teams={rows} games={games.rows} />
      ) : (
        <Message title="Loading seasons" busy />
      )}
      {missing && (
        <div className={css.missing} role="status">
          <span>The {THROUGH + 1} season didn't load, so this ends with {THROUGH}.</span>
          <button type="button" className="button" onClick={retry}>Try again</button>
        </div>
      )}
    </div>
  );
}
