import { Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { usePlayersNow, useSeasons, type Player } from "../api";
import { THROUGH, useHistory } from "../history/load";
import type { Person } from "../history/types";
import { pageOf } from "../positions";
import { screenLink, useAddressNow } from "../state";
import { Fit, fitOf, FULL_NAMES } from "../teams";
import { nickname } from "../words";
import { Combobox } from "./Combobox";
import { historyPlace, playerPlace, teamPlace, type Place } from "./links";
import css from "./NameBox.module.css";
import { findPlayers } from "./PlayerPicker";
import { NAMED } from "./usePanel";

/** A line of the list, in the shape that the search takes. A team has its code as the id. */
interface Entry extends Player { detail: string; place: Place; weight?: number }

const TEAMS = Object.entries(FULL_NAMES).map(([team, name]): Player => ({ player_id: team, player_name: name, team }));
const MOST_TEAMS = 4;
const MOST = 8;

/** The teams that a text names. Letters inside a word don't count: "hill" is Tyreek Hill and not Philadelphia. */
const findTeams = (text: string) => findPlayers(TEAMS, text).filter((team) => fitOf(team, text) !== Fit.InName);

const detailOf = (entry: Entry) => entry.detail;
const weightOf = (entry: Entry) => entry.weight ?? 0;
/** Among those with the same name, the one with the long career comes first, and playing lately counts as this many seasons. */
const LATELY = 8;
const career = (person: Person | undefined) => (person ? person.last - person.first + 1 : 1);

/** Everyone the box knows. Whoever has figures this season opens on his own page, and the others on History. */
function useNames(enabled: boolean) {
  const season = useSeasons().data?.default ?? undefined;
  const past = useHistory("players", { enabled });
  const now = usePlayersNow(enabled);
  const people = useMemo(() => {
    const careers = new Map(past.rows.map((person) => [person.player_id, person]));
    const playing = new Map((now.data ?? []).flatMap((player): [string, Entry][] => {
      const place = playerPlace(player.player_id, player.position, season);
      const page = pageOf(player.position);
      if (!place || !page) return [];
      return [[player.player_id, {
        ...player,
        detail: `${page.short}, ${nickname(player.team)}`,
        place,
        weight: LATELY + career(careers.get(player.player_id)),
      }]];
    }));
    const others = past.rows.filter((person) => !playing.has(person.player_id)).map((person): Entry => {
      const { player_id, name, position, first, last, team } = person;
      const years = first === last ? String(first) : `${first} to ${last}`;
      return {
        player_id,
        player_name: name,
        // Only his last team is known, so nobody finds him by a team.
        team: "",
        detail: `${position}, ${last === season ? nickname(team) : years}`,
        place: historyPlace({ player: player_id }),
        weight: career(person) + (last >= THROUGH ? LATELY : 0),
      };
    });
    return [...playing.values(), ...others];
  }, [past.rows, now.data, season]);
  // Without this season's list everyone opens on History, so a first failure is no reason to go on waiting.
  return { people, season, loading: past.isPending || (now.isPending && now.failureCount === 0), failed: past.error !== null };
}

const leave = () => (document.activeElement as HTMLElement | null)?.blur();

/** Finds any player or team from any page. On a phone it is a magnifier until it has the focus, and then covers the bar. */
export function NameBox() {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  // The names are only downloaded for someone who uses the box.
  const [used, setUsed] = useState(false);
  const { people, season, loading, failed } = useNames(used);
  const navigate = useNavigate();
  const addressNow = useAddressNow();

  useEffect(() => {
    let suppressSlash = false;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      event.preventDefault();
      event.stopPropagation();
      suppressSlash = true;
      window.setTimeout(() => { suppressSlash = false; }, 120);
      const input = root.current?.querySelector<HTMLInputElement>("input");
      if (!input) return;
      input.focus();
    };
    const onBeforeInput = (event: InputEvent) => {
      if (suppressSlash && event.data === "/") {
        event.preventDefault();
        suppressSlash = false;
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("beforeinput", onBeforeInput as EventListener, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("beforeinput", onBeforeInput as EventListener, true);
    };
  }, []);

  const find = useCallback((text: string): Entry[] => {
    if (!text.trim()) return [];
    const teams = findTeams(text).slice(0, MOST_TEAMS).map((team): Entry => ({ ...team, detail: "Team", place: teamPlace(team.team, season) }));
    return [...teams, ...findPlayers(people, text, weightOf)].slice(0, MOST);
  }, [people, season]);

  function note(text: string, found: Entry[]) {
    if (!text) return null;
    if (loading) return "Loading names";
    if (failed) return found.length > 0 ? "Older player history didn't load. Showing current players." : "The players' names didn't load. Try again in a minute.";
    return found.length > 0 ? null : `No player or team matches "${text}". Defenders, kickers and punters are only here for ${season ?? "this season"}.`;
  }

  function go({ place: { path, extra } }: Entry) {
    leave();
    void navigate(screenLink(addressNow().search, path, extra), { state: NAMED });
  }

  return (
    <div ref={root} className={css.box} data-tour="name-box" onFocus={() => setUsed(true)}>
      <label htmlFor={id} className="sr-only">Find a player or team</label>
      <Combobox id={id} label="Players and teams" placeholder="Find a player or team" find={find} detail={detailOf} note={note} onChoose={go}>
        <Search className={css.icon} size={18} strokeWidth={1.75} aria-hidden="true" />
      </Combobox>
      <button type="button" className={css.close} aria-label="Close" onMouseDown={(e) => e.preventDefault()} onClick={leave}>
        <X size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
