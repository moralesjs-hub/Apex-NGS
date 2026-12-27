import type { StatPosition } from "./api";

export interface Position {
  path: string;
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
      { path: "/quarterbacks", label: "Quarterbacks", short: "QB", urlKey: "qb" },
      { path: "/running-backs", label: "Running backs", short: "RB", urlKey: "player", api: "rb" },
      { path: "/receivers", label: "Wide receivers", short: "WR", urlKey: "wr" },
      { path: "/tight-ends", label: "Tight ends", short: "TE", urlKey: "player" },
    ],
  },
  {
    label: "Defense",
    positions: [
      { path: "/edge-rushers", label: "Edge rushers", short: "Edge", urlKey: "player", api: "edge" },
      { path: "/defensive-tackles", label: "Defensive tackles", short: "DT", urlKey: "player", api: "dt" },
      { path: "/linebackers", label: "Linebackers", short: "LB", urlKey: "player", api: "lb" },
      { path: "/cornerbacks", label: "Cornerbacks", short: "CB", urlKey: "player", api: "cb" },
      { path: "/safeties", label: "Safeties", short: "S", urlKey: "player", api: "s" },
    ],
  },
  {
    label: "Special teams",
    positions: [
      { path: "/kickers", label: "Kickers", short: "K", urlKey: "player", api: "k" },
      { path: "/punters", label: "Punters", short: "P", urlKey: "player", api: "p" },
    ],
  },
];
export const POSITIONS = POSITION_GROUPS.flatMap((group) => group.positions);
