import { useEffect } from "react";
import type { Player } from "./api";
import { useFantasyPlayers } from "./fantasy";
import { useHistory } from "./history/load";
import { useList } from "./lists";
import { listKey, POSITIONS, type ListKey } from "./positions";
import { useUrlState } from "./state";
import { FULL_NAMES } from "./teams";

interface Props { path: string; label: string; season: number | null }

/** Sets the browser's title. A page about players or teams names them, and a round of the guessing game its number, so tabs, bookmarks and shared links can be told apart. src/api/web.py does the same for link previews. */
export function PageTitle({ path, label, season }: Props) {
  const { get } = useUrlState();
  const ids = (...keys: string[]) => keys.map((key) => get(key)).filter((id) => id !== null);

  if (path === "/") return <Title />;
  if (path === "/history") {
    const player = get("player");
    if (player) return <HistoryPlayerTitle id={player} label={label} />;
    const team = get("team");
    if (team && FULL_NAMES[team]) return <Title text={`${FULL_NAMES[team]} since ${team === "HOU" ? 2002 : 1999}`} />;
    return <Title text={label} />;
  }
  if (path === "/start-sit") {
    const chosen = [...new Set((get("p") ?? "").split(",").slice(0, 4).map((id) => id.trim()).filter(Boolean))];
    if (chosen.length > 1) return <Fantasy ids={chosen} label={label} say={(names) => `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`} />;
  }
  const round = get("round");
  if (path === "/simulator" && round !== null) return <Title text={`Caught or picked?${/^\d{1,2}$/.test(round) ? ` Round ${round}` : ""}`} />;
  if (season !== null) {
    const position = POSITIONS.find((p) => p.path === path);
    const [id] = position ? ids(position.urlKey) : [];
    if (position && id) return <Listed list={position.key} ids={[id]} season={season} label={label} say={([name]) => name!} />;
    if (path === "/compare") {
      const pair = [...new Set(ids("a", "b"))];
      if (pair.length === 2) return <Listed list={listKey(get("pos"))} ids={pair} season={season} label={label} say={([a, b]) => `${a} and ${b} compared`} />;
    }
  }
  return <Title text={label} />;
}

function HistoryPlayerTitle({ id, label }: { id: string; label: string }) {
  const people = useHistory("players");
  const name = people.rows.find((p) => p.player_id === id)?.name;
  return <Title text={name ? `${name}, season by season` : label} />;
}

interface NamedProps { ids: string[]; label: string; say: (names: string[]) => string }

/* Each asks for the list that its page needs anyway, so nothing extra is downloaded. */
const Fantasy = (props: NamedProps) => <Named {...props} players={useFantasyPlayers().data} />;
const Listed = ({ list, season, ...props }: NamedProps & { list: ListKey; season: number }) => <Named {...props} players={useList<Player>(list, season).data} />;

function Named({ ids, label, say, players }: NamedProps & { players: Player[] | undefined }) {
  const names = ids.flatMap((id) => players?.find((p) => p.player_id === id)?.player_name ?? []);
  return <Title text={names.length === ids.length ? say(names) : label} />;
}

/** Without a text it is Home's, which is HOME in src/api/web.py. */
function Title({ text }: { text?: string }) {
  useEffect(() => { document.title = text ? `${text} | Apex` : "Apex: See what the box score misses"; }, [text]);
  return null;
}
