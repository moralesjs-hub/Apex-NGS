import type { StatPosition } from "./api";

/** Every list of players, by a short name that addresses use too. */
export type ListKey = "qb" | "wr" | "te" | StatPosition;

export interface Position {
  path: string;
  key: ListKey;
  label: string;
  /** What the position menu shows. */
  short: string;
  /** Holds the selected player in the address. Compare and Coverage use `wr` and `qb` too, so those go along to them. */
  urlKey: "wr" | "qb" | "player";
  /** Its name in the API. Without one, the position has a screen and a list of its own. */
  api?: StatPosition;
}

/** Every position with figures to show. Offensive linemen and long snappers have none. src/api/web.py has the addresses and labels too. */
export const POSITION_GROUPS: { label: string; positions: Position[] }[] = [
  {
    label: "Offense",
    positions: [
      { path: "/quarterbacks", key: "qb", label: "Quarterbacks", short: "QB", urlKey: "qb" },
      { path: "/running-backs", key: "rb", label: "Running backs", short: "RB", urlKey: "player", api: "rb" },
      { path: "/receivers", key: "wr", label: "Wide receivers", short: "WR", urlKey: "wr" },
      { path: "/tight-ends", key: "te", label: "Tight ends", short: "TE", urlKey: "player" },
    ],
  },
  {
    label: "Defense",
    positions: [
      { path: "/edge-rushers", key: "edge", label: "Edge rushers", short: "Edge", urlKey: "player", api: "edge" },
      { path: "/defensive-tackles", key: "dt", label: "Defensive tackles", short: "DT", urlKey: "player", api: "dt" },
      { path: "/linebackers", key: "lb", label: "Linebackers", short: "LB", urlKey: "player", api: "lb" },
      { path: "/cornerbacks", key: "cb", label: "Cornerbacks", short: "CB", urlKey: "player", api: "cb" },
      { path: "/safeties", key: "s", label: "Safeties", short: "S", urlKey: "player", api: "s" },
    ],
  },
  {
    label: "Special teams",
    positions: [
      { path: "/kickers", key: "k", label: "Kickers", short: "K", urlKey: "player", api: "k" },
      { path: "/punters", key: "p", label: "Punters", short: "P", urlKey: "player", api: "p" },
    ],
  },
];
export const POSITIONS = POSITION_GROUPS.flatMap((group) => group.positions);
export const positionOf = (key: ListKey) => POSITIONS.find((p) => p.key === key)!;
/** The position that an address asks for, or wide receivers, which it had to mean before there were others. */
export const listKey = (asked: string | null): ListKey => POSITIONS.find((p) => p.key === asked)?.key ?? "wr";

/** What the data calls a position, by the short name of the page that has it. */
const SAME: Record<string, string> = { FB: "RB", HB: "RB", EDGE: "Edge" };
/** The page of a position such as "WR", or undefined if it has none. */
export const pageOf = (position: string): Position | undefined => POSITIONS.find((p) => p.short === (SAME[position] ?? position));
