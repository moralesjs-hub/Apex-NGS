import type { Player } from "../api";
export interface PlayerPickerProps {
  label: string;
  players: Player[];
  value: string | undefined;
  onChange: (playerId: string) => void;
  /** Colour key for the player this picker controls. */
  tone?: "offense" | "defense";
}
export function PlayerPicker(_props: PlayerPickerProps) { return null; }
