import type { Player } from "./api";

/** What people call each team, by the code in the data: city, nickname, then short forms, other sites' codes and old ones. */
const TEAMS: Record<string, string[]> = {
  ARI: ["Arizona", "Cardinals", "ARZ"],
  ATL: ["Atlanta", "Falcons"],
  BAL: ["Baltimore", "Ravens", "BLT"],
  BUF: ["Buffalo", "Bills"],
  CAR: ["Carolina", "Panthers"],
  CHI: ["Chicago", "Bears"],
  CIN: ["Cincinnati", "Bengals"],
  CLE: ["Cleveland", "Browns", "CLV"],
  DAL: ["Dallas", "Cowboys"],
  DEN: ["Denver", "Broncos"],
  DET: ["Detroit", "Lions"],
  GB: ["Green Bay", "Packers", "GNB"],
  HOU: ["Houston", "Texans", "HST"],
  IND: ["Indianapolis", "Colts"],
  JAX: ["Jacksonville", "Jaguars", "Jags", "JAC"],
  KC: ["Kansas City", "Chiefs", "KAN"],
  LA: ["Los Angeles", "Rams", "LAR", "STL"],
  LAC: ["Los Angeles", "Chargers", "LA", "SD"],
  LV: ["Las Vegas", "Raiders", "LVR", "OAK"],
  MIA: ["Miami", "Dolphins"],
  MIN: ["Minnesota", "Vikings"],
  NE: ["New England", "Patriots", "Pats", "NWE"],
  NO: ["New Orleans", "Saints", "NOR"],
  NYG: ["New York", "Giants", "NY"],
  NYJ: ["New York", "Jets", "NY"],
  PHI: ["Philadelphia", "Eagles", "Philly"],
  PIT: ["Pittsburgh", "Steelers"],
  SEA: ["Seattle", "Seahawks"],
  SF: ["San Francisco", "49ers", "Niners", "SFO"],
  TB: ["Tampa Bay", "Buccaneers", "Bucs", "TAM"],
  TEN: ["Tennessee", "Titans"],
  WAS: ["Washington", "Commanders", "WSH"],
};

/** "Chicago Bears" for CHI. */
export const FULL_NAMES: Record<string, string> = Object.fromEntries(Object.entries(TEAMS).map(([code, [city, nickname]]) => [code, `${city} ${nickname}`]));

/** "Bears" for CHI. All of them end in an s. */
export const NICKNAMES: Record<string, string> = Object.fromEntries(Object.entries(TEAMS).map(([code, [, nickname]]) => [code, nickname!]));

/** Other sites' codes for teams, in lower case, such as "jac" for JAX. Without the ones that several teams could mean. */
export const TEAM_ALIASES: Record<string, string> = Object.fromEntries(
  Object.entries(TEAMS).flatMap(([code, names]) =>
    names.filter((name) => /^[A-Z]{2,3}$/.test(name) && !(name in TEAMS) && name !== "NY").map((name) => [name.toLowerCase(), code]),
  ),
);

/** Words without case, accents and punctuation, so "aj" finds "A.J." and "st brown" finds "St. Brown". */
const wordsOf = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f.'’]/g, "").replace(/[-,]/g, " ").toLowerCase().split(/\s+/).filter(Boolean);

const NAMES = new Map(Object.entries(TEAMS).map(([code, names]) => [code.toLowerCase(), names.map(wordsOf)]));

/** How well a player fits a search, best first. */
export enum Fit {
  /** Every word starts a part of the name. */
  Name,
  /** Every word is somewhere in the name. */
  InName,
  /** The rest is a whole team code, city or nickname. */
  Team,
  /** The rest is the start of one, such as "benga", or a part, such as "san". */
  TeamPart,
}

/** His team in the season shown, and the one he plays for today if that is another. */
export const teamText = ({ team, now_team: now }: Player) => (now ? `${team}, now\u00a0${now}` : team);

/** Null when a word fits neither the name nor a team of his. The team text can hold more than the code, such as "WR, CIN". */
export function fitOf(player: Player, query: string): Fit | null {
  const name = wordsOf(player.player_name);
  const joined = name.join(" ");
  const typed = wordsOf(query);
  const team = wordsOf(`${player.team} ${player.now_team ?? ""}`).flatMap((word) => [[word], ...(NAMES.get(word) ?? [])]);
  const whole = team.filter((words) => words.every((word) => typed.includes(word))).flat();
  return typed.reduce<Fit | null>((worst, word) => {
    if (worst === null) return null;
    const fit = name.some((part) => part.startsWith(word)) ? Fit.Name
      : joined.includes(word) ? Fit.InName
      : whole.includes(word) ? Fit.Team
      : team.flat().some((part) => part.startsWith(word)) ? Fit.TeamPart
      : null;
    return fit === null ? null : Math.max(worst, fit);
  }, Fit.Name);
}
