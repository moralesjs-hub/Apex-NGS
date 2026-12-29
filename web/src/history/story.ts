import { nickname, ordinal, pace, rankOf, recordText, SEASON_LENGTH, whole } from "../words";
import { NOUNS, played, type PlayerStat, type TeamStat } from "./stats";
import type { Game, Person, PlayerSeason, TeamSeason } from "./types";

/* The sentences on History. They are made by rules, so each has to be true for every team and player since 1999. */

/** The first thing to read: a figure that the fan knows, how it compares with the other seasons, and which one it is about. */
export interface Headline { fact: string; says: string; season: number }

/** The first season in the data. Someone who has figures for it may have played before. */
const START = 1999;
/** After fewer games than this, how a season compares and where it will end is mostly luck. */
const EARLY = 4;
/** "The best since 2017" is only worth saying after this many years. */
const LONG_AGO = 5;

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const inWords = (n: number) => NUMBERS[n] ?? String(n);
const list = (years: number[]) => (years.length < 2 ? years.join() : `${years.slice(0, -1).join(", ")} and ${years.at(-1)}`);

/** Where a total ends if the season goes on like this. Null if it is over or too young to tell, or if nothing would be added. */
export function paceOf(total: number, games: number): number | null {
  const end = games >= EARLY && games < SEASON_LENGTH ? pace(total, games) : total;
  return end > total ? end : null;
}

/* Teams */

/** Whether there are regular season games to come. */
export const isRunning = (t: TeamSeason) => t.finish === null && played(t) < SEASON_LENGTH;

const ENDINGS = {
  champion: "Won the Super Bowl", SB: "Lost the Super Bowl", CON: "Lost the conference championship", DIV: "Lost in the divisional round",
  WC: "Lost in the wild card round", "": "Missed the playoffs",
};
/** Who made the playoffs is only known a while after the last regular season game. */
export const ending = (t: TeamSeason) => (t.finish === null ? (isRunning(t) ? "Season still going" : "Regular season over") : ENDINGS[t.finish]);

/** One of a team's games. */
export interface Result { week: number; opponent: string; ours: number; theirs: number }

/** A team's regular season games in the order it played them. */
export const resultsOf = (games: Game[], team: string, season: number): Result[] =>
  games
    .filter((g) => g.season === season && g.type === "REG" && (g.home === team || g.away === team))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((g) => (g.home === team
      ? { week: g.week, opponent: g.away, ours: g.home_score, theirs: g.away_score }
      : { week: g.week, opponent: g.home, ours: g.away_score, theirs: g.home_score }));

/** The record and the points of some games. */
export function tally(results: Result[]) {
  const sum = (value: (r: Result) => number) => results.reduce((total, r) => total + value(r), 0);
  return {
    wins: sum((r) => Number(r.ours > r.theirs)),
    losses: sum((r) => Number(r.ours < r.theirs)),
    ties: sum((r) => Number(r.ours === r.theirs)),
    points: sum((r) => r.ours),
    allowed: sum((r) => r.theirs),
  };
}

const league = (teams: TeamSeason[], season: number) => teams.filter((t) => t.season === season);
/** Its place in the league that season. */
export const rankIn = (stat: TeamStat, t: TeamSeason, teams: TeamSeason[]) =>
  rankOf(stat.order(t), league(teams, t.season).map(stat.order), stat.better === "less");

/** Where a season stands, counted from the most or from the fewest: its rank, who is level with it, and the last one that had at least as much. */
function place(value: number, others: { season: number; value: number }[], from: "more" | "less") {
  const ahead = others.filter((o) => (from === "more" ? o.value > value : o.value < value)).map((o) => o.season);
  const level = others.filter((o) => o.value === value).map((o) => o.season);
  return { rank: ahead.length + 1, level, last: Math.max(...ahead, ...level) };
}

/** What makes a season special among the team's own, or null. While it is being played, the others are given as they stood after as many games. */
function special(stat: TeamStat, now: TeamSeason, others: TeamSeason[]): string | null {
  const running = isRunning(now);
  if (played(now) < EARLY) return null;
  const all = others.map((t) => ({ season: t.season, value: stat.order(t) }));
  const start = (word: string) => (running ? word.replace("record", "start") : word);
  const ends = [
    { ...place(stat.order(now), all, stat.better), word: start(stat.best) },
    { ...place(stat.order(now), all, stat.better === "more" ? "less" : "more"), word: start(stat.worst) },
  ];
  // Every nickname ends in an s.
  const their = `${nickname(now.team)}'`;
  const span = running && !stat.perPlay ? ` through ${played(now)} games` : "";
  const ever = others[0]!.season === START ? `since ${START}` : "in their history";
  const stop = running && stat.perPlay ? ", if it goes on like this." : ".";

  const alone = ends.find((e) => e.rank === 1 && e.level.length === 0);
  if (alone) return `The ${their} ${alone.word}${span} ${ever}${stop}`;
  const shared = ends.find((e) => e.rank === 1 && e.level.length <= 3);
  if (shared) return `Level with ${list(shared.level)} for the ${their} ${shared.word}${span} ${ever}${stop}`;
  const since = ends.find((e) => now.season - e.last >= LONG_AGO);
  if (since) return `The ${their} ${since.word}${span} since ${since.last}${stop}`;
  const near = ends.find((e) => e.rank <= 3 && e.level.length === 0);
  return near ? `The ${their} ${ordinal(near.rank)} ${near.word}${span} ${ever}${stop}` : null;
}

/** How a season differs from the one before: "Three wins more than last year at this point." */
function change(stat: TeamStat, now: TeamSeason, last: TeamSeason, teams: TeamSeason[]): string {
  const before = isRunning(now) ? "last year" : "the year before";
  if (stat.perPlay) {
    const rank = rankIn(stat, last, teams);
    return rank === rankIn(stat, now, teams) ? `The same as ${before}.` : `They were ${ordinal(rank)} ${before}.`;
  }
  const then = isRunning(now) ? "last year at this point" : before;
  if (stat.key === "wins") {
    const more = now.wins - last.wins;
    if (more === 0) return `${recordText(now) === recordText(last) ? "The same record" : "As many wins"} as ${then}.`;
    return `${inWords(Math.abs(more))} win${Math.abs(more) === 1 ? "" : "s"} ${more > 0 ? "more" : "fewer"} than ${then}.`;
  }
  const [here, there] = [now, last].map((t) => Number(stat.order(t).toFixed(1))) as [number, number];
  return here === there ? `The same as ${then}.` : `${Math.abs(here - there).toFixed(1)} ${here > there ? "more" : "fewer"} than ${then}.`;
}

/** About a team's latest season. */
export function teamHeadline(stat: TeamStat, team: string, teams: TeamSeason[], games: Game[]): Headline {
  const own = teams.filter((t) => t.team === team);
  const now = own.at(-1)!;
  const others = own.slice(0, -1).map((t) => (isRunning(now) ? { ...t, ...tally(resultsOf(games, team, t.season).slice(0, played(now))) } : t));
  const fact = stat.perPlay ? `${ordinal(rankIn(stat, now, teams))} of ${league(teams, now.season).length} on ${stat.label.toLowerCase()}`
    : stat.key === "wins" ? recordText(now)
    : `${stat.order(now).toFixed(1)} points ${stat.key === "allowed" ? "allowed " : ""}a game`;
  const says = special(stat, now, others) ?? change(stat, now, others.at(-1)!, teams);
  return {
    fact: isRunning(now) ? fact : `${fact} in ${now.season}`,
    says: stat.key === "wins" && now.finish === "champion" ? says.replace(/\.$/, ", and they won the Super Bowl.") : says,
    season: now.season,
  };
}

/* Players */

/** The league's latest season, and how many games of it a player's team has played while more are to come. */
export interface Now { season: number; games: number | null }

interface Known<T> { row: T; season: number; value: number }

const values = <T extends PlayerSeason>(stat: PlayerStat<T>, rows: T[]): Known<T>[] =>
  rows.flatMap((row) => {
    const value = stat.value(row);
    return value === null ? [] : [{ row, season: row.season, value: Number(value.toFixed(stat.digits)) }];
  });

/** The one with the most, or the fewest. Of those that are level, the latest. */
const extreme = <T,>(known: Known<T>[], end: "more" | "less" = "more") =>
  known.reduce((best, k) => ((end === "more" ? k.value >= best.value : k.value <= best.value) ? k : best));

const about = <T,>(k: Known<T>, now: Now, text: (value: number) => string, says: string): Headline =>
  ({ fact: `${text(k.value)} ${k.season === now.season && now.games !== null ? "so far" : `in ${k.season}`}`, says, season: k.season });

const NOTHING_BEFORE = "No earlier season to compare with.";

/** For yards, touchdowns and catches. */
function total<T extends PlayerSeason>(stat: PlayerStat<T>, person: Person, own: Known<T>[], all: Known<T>[], now: Now): Headline {
  const [one, many] = NOUNS[person.position];
  const since = person.first === START ? ` since ${START}` : "";
  const text = (value: number) => (value === 0 ? `No ${stat.label.toLowerCase()}` : stat.text(value));
  const current = own.find((k) => k.season === now.season);
  const others = own.filter((k) => k !== current);

  if (current && now.games !== null) {
    const { value } = current;
    const end = paceOf(value, now.games);
    const onPace = end === null ? "" : `On pace for ${whole(end)}`;
    const record = extreme(all.filter((k) => k.season < now.season)).value;
    const best = others.length > 0 ? extreme(others) : null;
    const says = value > record ? `Already the most by any ${one} since ${START}.`
      : end !== null && end > record ? `${onPace}, which would be the most by any ${one} since ${START}.`
      : best === null ? `${onPace && `${onPace}. `}${NOTHING_BEFORE}`
      : value > best.value ? `Already his best season${since}.`
      : end !== null && end > best.value ? `${onPace}, which would be his best season${since}.`
      : best.value === 0 ? "None in his earlier seasons either."
      : `${onPace && `${onPace}. `}His best season had ${whole(best.value)}, in ${best.season}.`;
    return about(current, now, text, says);
  }

  const best = extreme(own);
  if (best.value === 0) return about(best, now, text, own.length === 1 ? "That was his only season." : `None in any of his ${own.length} seasons.`);
  if (current && current.value < best.value) {
    const rank = rankOf(current.value, own.map((k) => k.value));
    return about(current, now, text, `His ${ordinal(rank)} best of ${own.length} seasons. The best had ${whole(best.value)}, in ${best.season}.`);
  }
  const level = own.filter((k) => k !== best && k.value === best.value).map((k) => k.season);
  const rank = rankOf(best.value, all.map((k) => k.value));
  const era = since ? "in that time" : `since ${START}`;
  const compared = level.length > 0 ? `level with ${level.length > 3 ? `${level.length} others` : list(level)}`
    : rank === 1 ? (all.filter((k) => k.value === best.value).length === 1 ? `and the most by any ${one} ${era}` : `and no ${one} has had more ${era}`)
    : rank <= 10 ? `the ${ordinal(rank)} most by any ${one} ${era}`
    : `${ordinal(rankOf(best.value, all.filter((k) => k.season === best.season).map((k) => k.value)))} among ${many} that year`;
  return about(best, now, text, `His ${own.length === 1 ? "only" : "best"} season${since}, ${compared}.`);
}

/** The league ranks passers who throw this often for each game of their team. Below it, few interceptions say little. */
const PASSES_A_GAME = 14;
const lengthOf = (season: number) => (season < 2021 ? 16 : SEASON_LENGTH);

/** For interceptions. */
function fewest<T extends PlayerSeason>(stat: PlayerStat<T>, own: Known<T>[], now: Now): Headline {
  const tries = (k: Known<T>) => stat.tries!(k.row);
  const text = (value: number) => (value === 0 ? `No ${stat.label.toLowerCase()}` : stat.text(value));
  const current = own.find((k) => k.season === now.season);
  const others = own.filter((k) => k !== current);
  const starts = others.filter((k) => tries(k) >= PASSES_A_GAME * lengthOf(k.season));

  if (current && now.games !== null) {
    const end = paceOf(current.value, now.games);
    const onPace = end === null ? "" : `On pace for ${whole(end)}`;
    const last = others.at(-1);
    const best = end !== null && starts.length > 0 && tries(current) >= PASSES_A_GAME * now.games && end < extreme(starts, "less").value;
    const says = best ? `${onPace}, which would be his fewest in a season as a starter.`
      : `${onPace && `${onPace}. `}${last ? `He threw ${whole(last.value)} ${last.season === now.season - 1 ? "last season" : `in ${last.season}`}.` : NOTHING_BEFORE}`;
    return about(current, now, text, says);
  }
  const counted = current && tries(current) >= PASSES_A_GAME * lengthOf(current.season) ? [...starts, current] : starts;
  if (counted.length > 0) {
    const best = extreme(counted, "less");
    return about(best, now, text, `His fewest in a season as a starter, on ${whole(tries(best))} passes.`);
  }
  const busiest = own.reduce((most, k) => (tries(k) >= tries(most) ? k : most));
  return about(busiest, now, text, `On ${tries(busiest) === 1 ? "one pass" : `${whole(tries(busiest))} passes`}${own.length > 1 ? ", the most he threw in a season" : ""}.`);
}

/** For what Next Gen Stats adds. */
function rate<T extends PlayerSeason>(stat: PlayerStat<T>, person: Person, own: Known<T>[], all: Known<T>[], now: Now): Headline {
  const since = person.first < stat.since! ? ` since ${stat.since}` : "";
  const text = stat.say ?? stat.text;
  const good = stat.better ? "more" : "less";
  const word = good === "more" ? stat.most : stat.least;
  const current = own.find((k) => k.season === now.season);
  const others = own.filter((k) => k !== current);
  const top = extreme(own, good);

  if (current && (now.games !== null || current !== top)) {
    const running = now.games !== null;
    const best = others.length > 0 ? extreme(others, good) : null;
    const telling = !running || now.games! >= EARLY;
    const stop = running ? ", if it goes on like this." : ".";
    const says = best === null ? "Next Gen Stats lists no earlier season of his."
      : telling && current.value > extreme(others).value ? `His ${stat.most}${since}${stop}`
      : telling && current.value < extreme(others, "less").value ? `His ${stat.least}${since}${stop}`
      : `His ${word} was ${best.season}, with ${stat.text(best.value)}.`;
    return about(current, now, text, says);
  }
  const peers = all.filter((k) => k.season === top.season).map((k) => k.value);
  const rank = `${ordinal(rankOf(top.value, peers, good === "less"))} of ${peers.length} ${NOUNS[person.position][1]} that year`;
  return about(top, now, text, own.length === 1 ? "The only season that Next Gen Stats lists him for." : `His ${word}${since}, ${rank}.`);
}

/** About the season that a player is having or, when he isn't, the best one of his career. */
export function playerHeadline<T extends PlayerSeason>(stat: PlayerStat<T>, person: Person, own: T[], all: T[], now: Now): Headline {
  const [his, everyones] = [values(stat, own), values(stat, all)];
  if (stat.better === "less") return fewest(stat, his, now);
  return stat.total ? total(stat, person, his, everyones, now) : rate(stat, person, his, everyones, now);
}
