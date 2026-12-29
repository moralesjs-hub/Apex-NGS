import type { WeekGame, WeekNumber, WeekTeam } from "./api";
import type { Game } from "./history/types";
import { count, nickname, ordinal } from "./words";

/* The rules behind the sentences on This week. What they say has to be true of the ranks and scores, so each has a test. */

export const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

const ROUNDS = { WC: "Wild card round", DIV: "Divisional round", CON: "Conference championship", SB: "Super Bowl" };
/** "Week 7", or "Divisional round" in the playoffs. */
export const weekName = ({ week, round }: WeekNumber) => (round ? `${ROUNDS[round]}${round === "CON" ? "s" : ""}` : `Week ${week}`);

/** "49ers at Chiefs", or "49ers vs Chiefs" where nobody is at home. */
export const gameName = ({ away, home, neutral }: WeekGame) => `${nickname(away.team)} ${neutral ? "vs" : "at"} ${nickname(home.team)}`;

export const isFinal = (g: WeekGame) => g.home_score !== null && g.away_score !== null;

/** The games by day. While some are still to be decided, those come first and the finished ones are together at the end. */
export function groups(games: WeekGame[]): [string, WeekGame[]][] {
  const open = games.filter((g) => !isFinal(g));
  const days = new Map<string, WeekGame[]>();
  for (const game of open.length ? open : games) days.set(dayOf(game.kickoff), [...(days.get(dayOf(game.kickoff)) ?? []), game]);
  const finished = open.length ? games.filter(isFinal) : [];
  return finished.length ? [...days, ["Final scores", finished]] : [...days];
}

/** "Chiefs favored by 2.5". */
export function favorite({ spread, home, away }: WeekGame): string | null {
  if (spread === null) return null;
  if (spread === 0) return "Neither team is favored";
  return `${nickname((spread > 0 ? home : away).team)} favored by ${Math.abs(spread)}`;
}

/** From this many points on, it is a surprise if the favorite loses. */
const CLEAR = 6;
/** Whether the favorite won: "The Texans were favored by 6.5 and won by 4." */
export function outcome({ spread, home, away, home_score, away_score }: WeekGame): string | null {
  if (spread === null || home_score === null || away_score === null) return null;
  if (spread === 0) return "Neither team was favored.";
  const team = `${nickname((spread > 0 ? home : away).team)} were favored by ${Math.abs(spread)}`;
  const margin = (home_score - away_score) * Math.sign(spread);
  if (margin === 0) return `The ${team}, and nobody won.`;
  if (margin > 0) return `The ${team} and won by ${margin}.`;
  return Math.abs(spread) >= CLEAR ? `An upset: the ${team}.` : `The ${team} and lost.`;
}

interface Ranked { team: string; side: "offense" | "defense"; rank: number }

const TEAMS = 32;
const TOP = 5;
/** 27 teams are better, so it is one of the five worst also when some of those are level. */
const BOTTOM = TEAMS - TOP + 1;
/** Ranks this far apart are a clear difference, and this close they are none. */
const APART = 10;
const CLOSE = 4;

/** "the league's 2nd best offense", "one of its five worst defenses". */
function place({ side, rank }: Ranked, whose: string): string {
  if (rank === TEAMS) return `${whose} worst ${side}`;
  if (rank >= BOTTOM) return `one of ${whose} five worst ${side}s`;
  return `${whose} ${rank === 1 ? "" : `${ordinal(rank)} `}best ${side}`;
}

/** What the ranks say about a game, in one sentence. Null if nothing stands out. */
export function matchup(away: WeekTeam, home: WeekTeam): string | null {
  if (away.offense_rank === null || away.defense_rank === null || home.offense_rank === null || home.defense_rank === null) return null;
  const [us, them] = [nickname(away.team), nickname(home.team)];
  const offenses: Ranked[] = [{ team: us, side: "offense", rank: away.offense_rank }, { team: them, side: "offense", rank: home.offense_rank }];
  const defenses: Ranked[] = [{ team: us, side: "defense", rank: away.defense_rank }, { team: them, side: "defense", rank: home.defense_rank }];

  // One of the best offenses or defenses against one of the best or worst. The most extreme such pair counts.
  const pairs = [[offenses[0]!, defenses[1]!], [offenses[1]!, defenses[0]!]]
    .map(([a, b]) => (a!.rank <= b!.rank ? { best: a!, other: b! } : { best: b!, other: a! }))
    .filter(({ best, other }) => best.rank <= TOP && (other.rank <= TOP || other.rank >= BOTTOM));
  const middling = ({ best, other }: (typeof pairs)[number]) => best.rank + Math.min(other.rank, TEAMS + 1 - other.rank);
  const [pair] = pairs.sort((a, b) => middling(a) - middling(b));
  if (pair) return `The ${pair.best.team} have ${place(pair.best, "the league's")}, the ${pair.other.team} ${place(pair.other, "its")}.`;

  for (const [many, word] of [[TOP, "five"], [10, "ten"]] as const) {
    for (const both of [offenses, defenses]) {
      if (both.every(({ rank }) => rank <= many)) return `Two of the ${word} best ${both[0]!.side}s.`;
      if (both.every(({ rank }) => rank > TEAMS - many)) return `Two of the ${word} worst ${both[0]!.side}s.`;
    }
  }

  // Above zero where the away team is better.
  const offense = home.offense_rank - away.offense_rank;
  const defense = home.defense_rank - away.defense_rank;
  if (Math.min(Math.abs(offense), Math.abs(defense)) >= APART) {
    const [better, other] = offense > 0 ? [us, them] : [them, us];
    return offense > 0 === defense > 0 ? `The ${better} rank well ahead on offense and on defense.` : `The ${better} have the better offense, the ${other} the better defense.`;
  }
  const [best] = [...offenses, ...defenses].sort((a, b) => a.rank - b.rank);
  if (best!.rank <= TOP) return `The ${best!.team} have ${place(best!, "the league's")}.`;
  return Math.max(Math.abs(offense), Math.abs(defense)) <= CLOSE ? "Even on paper, on offense and on defense." : null;
}

/** The last five meetings of two teams before a week, newest first. */
export function meetings(games: Game[], a: string, b: string, season: number, week: number): Game[] {
  return games
    .filter((g) => (g.home === a && g.away === b) || (g.home === b && g.away === a))
    .filter((g) => g.season < season || (g.season === season && g.week < week))
    .sort((x, y) => y.season - x.season || y.week - x.week)
    .slice(0, 5);
}

/** Who won most of them: "The Chiefs won 4 of the last 5." */
export function series(met: Game[], a: string, b: string): string {
  const won = (team: string) => met.filter((g) => (g.home === team ? g.home_score > g.away_score : g.away_score > g.home_score)).length;
  const [ours, theirs] = [won(a), won(b)];
  if (ours === theirs) return `${count(ours, "win")} each in the last ${met.length}.`;
  const most = Math.max(ours, theirs);
  return `The ${nickname(ours > theirs ? a : b)} won ${most < met.length ? `${most} of the last ${met.length}` : most > 1 ? `the last ${most}` : "the last one"}.`;
}

/** "Feb 11, 2024, Super Bowl: Chiefs 25, 49ers 22", the winner first. */
export function result({ date, type, home, away, home_score, away_score }: Game): string {
  const day = new Date(`${date}T12:00`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  // The space that doesn't break keeps a score on the line of its team.
  const sides = [`${nickname(away)}\u00a0${away_score}`, `${nickname(home)}\u00a0${home_score}`];
  return `${day}${type === "REG" ? "" : `, ${ROUNDS[type]}`}: ${(home_score > away_score ? sides.reverse() : sides).join(", ")}`;
}
