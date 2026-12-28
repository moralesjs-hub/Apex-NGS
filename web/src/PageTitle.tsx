import { useEffect } from "react";
import { usePosition, useQuarterbacks, useReceivers, type Player, type StatPosition } from "./api";
import { useFantasyPlayers } from "./fantasy";
import { POSITIONS } from "./positions";
import { useUrlState } from "./state";

interface Props { path: string; label: string; season: number | null }

/** Sets the browser's title. A page about players names them, and a round of the guessing game its number, so tabs, bookmarks and shared links can be told apart. src/api/web.py does the same for link previews. */
export function PageTitle({ path, label, season }: Props) {
  const { get } = useUrlState();
  const ids = (...keys: string[]) => keys.map((key) => get(key)).filter((id) => id !== null);

  if (path === "/") return <Title />;
  if (path === "/start-sit") {
    const chosen = [...new Set((get("p") ?? "").split(",").slice(0, 4).map((id) => id.trim()).filter(Boolean))];
    if (chosen.length > 1) return <Fantasy ids={chosen} label={label} say={(names) => `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`} />;
  }
  const round = get("round");
  if (path === "/simulator" && round !== null) return <Title text={`Caught or picked?${/^\d{1,2}$/.test(round) ? ` Round ${round}` : ""}`} />;
  if (season !== null) {
    const quarterbacks = path === "/quarterbacks" || get("pos") === "qb";
    const Stats = quarterbacks ? Quarterbacks : Receivers;
    const position = POSITIONS.find((p) => p.path === path);
    const [id] = position ? ids(position.urlKey) : [];
    if (position && id) {
      if (position.api) return <Specialists position={position.api} ids={[id]} season={season} label={label} say={([name]) => name!} />;
      return <Stats ids={[id]} season={season} label={label} say={([name]) => name!} />;
    }
    if (path === "/compare") {
      const pair = [...new Set(ids("a", "b"))];
      if (pair.length === 2) return <Stats ids={pair} season={season} label={label} say={([a, b]) => `${a} and ${b} compared`} />;
    }
  }
  return <Title text={label} />;
}

interface NamedProps { ids: string[]; label: string; say: (names: string[]) => string }

/* Each asks for the list that its page needs anyway, so nothing extra is downloaded. */
const Fantasy = (props: NamedProps) => <Named {...props} players={useFantasyPlayers().data} />;
const Receivers = ({ season, ...props }: NamedProps & { season: number }) => <Named {...props} players={useReceivers(season).data} />;
const Quarterbacks = ({ season, ...props }: NamedProps & { season: number }) => <Named {...props} players={useQuarterbacks(season).data} />;
const Specialists = ({ season, position, ...props }: NamedProps & { season: number; position: StatPosition }) =>
  <Named {...props} players={usePosition(position, season).data} />;

function Named({ ids, label, say, players }: NamedProps & { players: Player[] | undefined }) {
  const names = ids.flatMap((id) => players?.find((p) => p.player_id === id)?.player_name ?? []);
  return <Title text={names.length === ids.length ? say(names) : label} />;
}

/** Without a text it is Home's, which is HOME in src/api/web.py. */
function Title({ text }: { text?: string }) {
  useEffect(() => { document.title = text ? `${text} | Apex-NGS` : "Apex-NGS: Next Gen Stats for everyday fans"; }, [text]);
  return null;
}
