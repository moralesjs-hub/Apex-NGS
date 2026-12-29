import type { ReactNode } from "react";
import { pageOf } from "../positions";
import { ScreenLink } from "./ScreenLink";
import { NAMED } from "./usePanel";

/** Where a name leads: a page, and what its address says of it. */
export interface Place { path: string; extra: Record<string, string> }

const inSeason = (season: number | undefined): Record<string, string> => (season === undefined ? {} : { season: String(season) });
export const teamPlace = (team: string, season?: number): Place => ({ path: "/teams", extra: { ...inSeason(season), team } });
/** Undefined for a position without a page. */
export function playerPlace(id: string, position: string, season?: number): Place | undefined {
  const page = pageOf(position);
  return page && { path: page.path, extra: { ...inSeason(season), [page.urlKey]: id } };
}
export const historyPlace = (of: { team: string } | { player: string }): Place => ({ path: "/history", extra: { ...of } });

interface Shared {
  /** For a page about one season: the season the next page opens with, whatever was chosen before. */
  season?: number;
  className?: string;
  children: ReactNode;
}

/** Opens a team's panel on Teams. */
export const TeamLink = ({ team, season, ...rest }: Shared & { team: string }) => (
  <ScreenLink {...teamPlace(team, season)} state={NAMED} {...rest} />
);

/** Opens a player on the page of his position. Someone at a position without one is only named. */
export function PlayerLink({ id, position, season, children, className }: Shared & { id: string; position: string }) {
  const place = playerPlace(id, position, season);
  if (!place) return <span className={className}>{children}</span>;
  return <ScreenLink {...place} state={NAMED} className={className}>{children}</ScreenLink>;
}

/** Opens a team or a player on History, next to every season since 1999. */
export const HistoryLink = ({ team, player, className, children }: { className?: string; children: ReactNode } & ({ team: string; player?: never } | { player: string; team?: never })) => (
  <ScreenLink {...historyPlace(team !== undefined ? { team } : { player: player! })} className={className}>{children}</ScreenLink>
);
