import { ChevronDown } from "lucide-react";
import { useCallback, useId, useMemo } from "react";
import type { Player } from "../api";
import { fitOf, teamText } from "../teams";
import { Combobox } from "./Combobox";
import css from "./PlayerPicker.module.css";

export interface PlayerPickerProps<T extends Player = Player> {
  label: string;
  players: T[];
  value: string | undefined;
  onChange: (playerId: string) => void;
  /** Colour key for the player this picker controls. */
  tone?: "offense" | "defense";
  /** For adding several players one after another: focus stays here on a touch screen too. */
  adding?: boolean;
  /** What stands beside each name. Defaults to his team. */
  detail?: (player: T) => string;
  /** Ties are broken by this weight descending before alphabetical order. */
  weight?: (player: T) => number;
  /** Maximum rows shown at once before asking the visitor to type. */
  limit?: number;
}

/** Players whose name or team fits every typed word: the best fits first, then weight, then by name. */
export function findPlayers<T extends Player>(players: T[], query: string, weight?: (player: T) => number): T[] {
  return players
    .flatMap((player) => {
      const fit = fitOf(player, query);
      return fit === null ? [] : [{ player, fit }];
    })
    .sort((a, b) => a.fit - b.fit || (weight ? weight(b.player) - weight(a.player) : 0) || a.player.player_name.localeCompare(b.player.player_name))
    .map(({ player }) => player);
}

const defaultDetail = (player: Player) => teamText(player);

export function PlayerPicker<T extends Player = Player>({
  label, players, value, onChange, tone, adding, detail = defaultDetail, weight, limit,
}: PlayerPickerProps<T>) {
  const id = useId();
  const find = useCallback((query: string) => findPlayers(players, query, weight), [players, weight]);
  const note = useCallback(
    (query: string, found: T[]) => (found.length > 0 ? null : query ? `No player or team matches "${query}".` : "No players in this season."),
    [],
  );
  const current = useMemo(() => players.find((p) => p.player_id === value), [players, value]);
  const shown = current ? `${current.player_name}, ${detail(current)}` : "";

  return (
    <div className={css.picker}>
      <label htmlFor={id} className={css.label}>
        {tone && <span className={css.dot} data-tone={tone} aria-hidden="true" />}
        {label}
      </label>
      <Combobox
        id={id} label={label} placeholder={shown || "Type a name or team"}
        find={find} limit={limit} detail={detail} note={note} value={value} shown={shown} adding={adding}
        onChoose={(player) => { if (player.player_id !== value) onChange(player.player_id); }}
      >
        <ChevronDown size={18} strokeWidth={1.75} className={css.chevron} aria-hidden="true" />
      </Combobox>
    </div>
  );
}
