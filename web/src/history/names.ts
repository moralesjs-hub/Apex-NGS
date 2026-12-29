import { nickname } from "../words";

/** Where a team was before it moved, and its last season there. */
const BEFORE: Record<string, { city: string; until: number }> = {
  LA: { city: "St. Louis", until: 2015 },
  LAC: { city: "San Diego", until: 2016 },
  LV: { city: "Oakland", until: 2019 },
};
/** The Commanders have had that name since 2022. Before, this site only says Washington. */
const onlyWashington = (team: string, season: number) => team === "WAS" && season < 2022;

/** What to call a team in a season: "49ers", but "St. Louis Rams" for the Rams of 2005. */
export function nameIn(team: string, season: number): string {
  if (onlyWashington(team, season)) return "Washington";
  const before = BEFORE[team];
  return before && season <= before.until ? `${before.city} ${nickname(team)}` : nickname(team);
}

/** The teams in the three games that nobody recorded the plays of. Their players are a game short in that season. */
const UNRECORDED: Record<number, string[]> = { 1999: ["BAL", "LA"], 2000: ["BUF", "KC", "LAC", "MIA"] };
export const isGameShort = (team: string, season: number) => UNRECORDED[season]?.includes(team) ?? false;

/** For a sentence: "the Rams", or "Washington". */
export const theTeam = (team: string, season: number) => (onlyWashington(team, season) ? "Washington" : `the ${nickname(team)}`);
