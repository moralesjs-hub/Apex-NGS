import { describe, expect, it } from "vitest";
import { unpack } from "./load";
import { isGameShort, nameIn, theTeam } from "./names";
import { CATCHER_STATS, PASSER_STATS, played, RUNNER_STATS, TEAM_STATS, type PlayerStat } from "./stats";
import { ending, paceOf, playerHeadline, rankIn, resultsOf, tally, teamHeadline } from "./story";
import type { CatcherSeason, Packed, PasserSeason, PlayerSeason, RunnerSeason, TableName, Tables, TeamSeason } from "./types";

/* The rules meet the real seasons up to 2025, which stay as they are, and made-up ones for 2026. */

const files = import.meta.glob<Packed>("./data/*.json", { import: "default", eager: true });
const table = <N extends TableName>(name: N) => unpack<Tables[N]>(files[`./data/${name}.json`]!);
const finished = <T extends { season: number }>(rows: T[]) => rows.filter((row) => row.season <= 2025);
const TEAMS = finished(table("teams"));
const GAMES = finished(table("games"));
const stat = (key: string) => TEAM_STATS.find((s) => s.key === key)!;
const season = (team: string, year: number) => TEAMS.find((t) => t.team === team && t.season === year)!;
const now = (team: string, record: string, extra: Partial<TeamSeason> = {}): TeamSeason => {
  const [wins, losses, ties = 0] = record.split("-").map(Number) as [number, number, number?];
  return { season: 2026, team, wins, losses, ties, points: 300, allowed: 300, offense: 0, defense: 0, coach: null, qb: null, finish: null, ...extra };
};

/** What History says first about a team, at the end of 2025 or with some rows for 2026. */
function about(team: string, key: string, ...rows: TeamSeason[]) {
  const { fact, says } = teamHeadline(stat(key), team, [...TEAMS, ...rows], GAMES);
  return [fact, says];
}
const start = (team: string, record: string) => about(team, "wins", now(team, record));

describe("a team's season that is being played", () => {
  it("is compared with the others after as many games", () => {
    expect(start("SF", "13-1")).toEqual(["13-1", "The 49ers' best start through 14 games since 1999."]);
    expect(start("CHI", "12-3")[1]).toBe("The Bears' best start through 15 games since 2006."); // 13-2 then
    expect(start("DET", "11-3")[1]).toBe("The Lions' 2nd best start through 14 games since 1999."); // 12-2 in 2024
    expect(start("HOU", "13-1")[1]).toBe("The Texans' best start through 14 games in their history.");
  });

  it("names the seasons that it is level with, unless there are many", () => {
    expect(start("MIA", "1-13")[1]).toBe("Level with 2007 for the Dolphins' worst start through 14 games since 1999.");
    // 11-3 in 2001, 2011, 2019 and 2023.
    expect(start("SF", "11-3")[1]).toBe("One win more than last year at this point.");
  });

  it("is compared with last year when nothing about it is special", () => {
    expect(start("SEA", "10-5")).toEqual(["10-5", "Two wins fewer than last year at this point."]);
    expect(start("HOU", "2-12")[1]).toBe("Seven wins fewer than last year at this point."); // worse in 2022, but that isn't long ago
    expect(start("JAX", "10-4")[1]).toBe("The same record as last year at this point.");
    expect(start("PIT", "8-5-1")).toEqual(["8-5-1", "As many wins as last year at this point."]); // 8-6 then
  });

  it("isn't called the best or the worst after three games", () => {
    expect(start("SF", "3-0")[1]).toBe("The same record as last year at this point.");
    expect(start("MIA", "0-3")[1]).not.toContain("worst");
  });

  it("has its points compared a game", () => {
    expect(about("SF", "points", now("SF", "13-1", { points: 427 }))).toEqual(["30.5 points a game", "The 49ers' most through 14 games since 1999."]); // 425 in 2023
    expect(about("DET", "allowed", now("DET", "11-3", { allowed: 319 }))).toEqual(["22.8 points allowed a game", "1.8 fewer than last year at this point."]); // 345 then
    expect(about("HOU", "allowed", now("HOU", "9-5", { allowed: 227 }))[1]).toBe("The Texans' fewest through 14 games in their history."); // 228 in 2025
  });

  it("has a rate per play that can still change", () => {
    const rows = [now("SF", "13-1", { offense: 0.18 }), now("SEA", "10-5", { offense: 0.05 })];
    expect(about("SF", "offense", ...rows)).toEqual(["1st of 2 on offense", "The 49ers' best offense since 1999, if it goes on like this."]);
    expect(about("SEA", "offense", ...rows)[0]).toBe("2nd of 2 on offense");
  });
});

describe("a team's finished season", () => {
  it("is compared with whole seasons, and says who won it all", () => {
    expect(about("SEA", "wins")).toEqual(["14-3 in 2025", "The Seahawks' best record since 1999, and they won the Super Bowl."]);
    expect(about("NE", "wins")).toEqual(["14-3 in 2025", "The Patriots' best record since 2016."]);
    expect(about("SF", "wins")[1]).toBe("Six wins more than the year before.");
    expect(about("DAL", "wins")).toEqual(["7-9-1 in 2025", "As many wins as the year before."]);
    expect(about("HOU", "allowed")).toEqual(["17.4 points allowed a game in 2025", "The Texans' fewest in their history."]);
    expect(about("ARI", "offense")).toEqual(["23rd of 32 on offense in 2025", "They were 10th the year before."]);
  });

  it("covers the weeks in which nobody knows yet who made the playoffs", () => {
    expect(start("SF", "14-3")).toEqual(["14-3 in 2026", "The 49ers' best record since 1999."]);
    expect([ending(now("SF", "13-1")), ending(now("SF", "14-3")), ending(season("SF", 2019)), ending(season("SF", 2024))]).toEqual([
      "Season still going", "Regular season over", "Lost the Super Bowl", "Missed the playoffs",
    ]);
  });

  it("ranks teams with a tie as half a win, and those that are level together", () => {
    expect(["DEN", "NE", "SEA", "JAX"].map((team) => rankIn(stat("wins"), season(team, 2025), TEAMS))).toEqual([1, 1, 1, 4]);
    expect(["SEA", "HOU"].map((team) => rankIn(stat("allowed"), season(team, 2025), TEAMS))).toEqual([1, 2]);
  });
});

it("adds up a team's games to the record and points of each of its seasons", () => {
  const wrong = TEAMS.filter((t) => {
    const { wins, losses, ties, points, allowed } = tally(resultsOf(GAMES, t.team, t.season));
    return [wins, losses, ties, points, allowed].join() !== [t.wins, t.losses, t.ties, t.points, t.allowed].join();
  });
  expect(wrong).toEqual([]);
  expect(resultsOf(GAMES, "SF", 2019).at(-1)).toEqual({ week: 17, opponent: "SEA", ours: 26, theirs: 21 });
});

it("only guesses where a total ends once there is something to go by", () => {
  expect([paceOf(13, 14), paceOf(1734, 15), paceOf(3, 3), paceOf(12, 17), paceOf(0, 10), paceOf(1, 16)]).toEqual([16, 1965, null, null, null, null]);
});

it("calls teams what they were called", () => {
  expect([nameIn("LA", 2015), nameIn("LA", 2016), nameIn("LAC", 2016), nameIn("LV", 2019), nameIn("LV", 2020), nameIn("WAS", 2021), nameIn("WAS", 2022), nameIn("SF", 1999)]).toEqual([
    "St. Louis Rams", "Rams", "San Diego Chargers", "Oakland Raiders", "Raiders", "Washington", "Commanders", "49ers",
  ]);
  expect([theTeam("LA", 2005), theTeam("WAS", 2005), theTeam("WAS", 2025)]).toEqual(["the Rams", "Washington", "the Commanders"]);
});

it("knows whose figures lack a game", () => {
  const most = (team: string, year: number) => Math.max(...[...table("qb"), ...table("rb"), ...table("wr")].filter((r) => r.team === team && r.season === year).map((r) => r.games));
  const short = [["BAL", 1999], ["LA", 1999], ["BUF", 2000], ["KC", 2000], ["LAC", 2000], ["MIA", 2000]] as const;
  for (const [team, year] of short) {
    expect(isGameShort(team, year)).toBe(true);
    expect(most(team, year)).toBe(played(season(team, year)) - 1);
  }
  expect([isGameShort("LA", 2000), isGameShort("SF", 1999), isGameShort("LA", 2026)]).toEqual([false, false, false]);
});

const PEOPLE = table("players");
/** Of the players with a name, the one with the longest career. */
const who = (name: string) => PEOPLE.filter((p) => p.name === name).sort((a, b) => b.last - b.first - (a.last - a.first))[0]!;

/** What History says first about a player, at the end of 2025 or with some figures for 2026 after as many games of his team. */
function career<T extends PlayerSeason>(stats: PlayerStat<T>[], rows: T[], name: string, key: string, latest?: Partial<T>, games = 15) {
  const person = who(name);
  const all = finished(rows).filter((r) => !("position" in r) || r.position === person.position);
  const own = all.filter((r) => r.player_id === person.player_id);
  const extra = latest ? [{ ...own.at(-1)!, season: 2026, ...latest }] : [];
  const headline = playerHeadline(stats.find((s) => s.key === key)!, person, [...own, ...extra], [...all, ...extra], { season: latest ? 2026 : 2025, games: latest ? games : null });
  return [headline.fact, headline.says];
}
const [QB, RB, WR] = [table("qb"), table("rb"), table("wr")];
const passer = (name: string, key: string, latest?: Partial<PasserSeason>, games?: number) => career(PASSER_STATS, QB, name, key, latest, games);
const runner = (name: string, key: string, latest?: Partial<RunnerSeason>, games?: number) => career(RUNNER_STATS, RB, name, key, latest, games);
const catcher = (name: string, key: string, latest?: Partial<CatcherSeason>, games?: number) => career(CATCHER_STATS, WR, name, key, latest, games);

describe("a player who isn't playing now", () => {
  it("is remembered for his best season", () => {
    expect(runner("Adrian Peterson", "yards")).toEqual(["2,097 yards in 2012", "His best season, and the most by any running back since 1999."]);
    expect(passer("Tom Brady", "yards")).toEqual(["5,316 yards in 2021", "His best season, the 3rd most by any quarterback since 1999."]);
    expect(catcher("Steve Smith", "yards")).toEqual(["1,563 yards in 2005", "His best season, 1st among wide receivers that year."]);
    expect(runner("Karlos Williams", "yards")).toEqual(["517 yards in 2015", "His only season, 40th among running backs that year."]);
  });

  it("may have had a better one before 1999", () => {
    expect(passer("Peyton Manning", "yards")).toEqual(["5,477 yards in 2013", "His best season since 1999, and the most by any quarterback in that time."]);
    expect(catcher("Jerry Rice", "yards")).toEqual(["1,211 yards in 2002", "His best season since 1999, 13th among wide receivers that year."]);
  });

  it("can have several best seasons, or none", () => {
    expect(catcher("Vernon Davis", "touchdowns")).toEqual(["13 touchdowns in 2013", "His best season, level with 2009."]);
    expect(runner("Rudi Johnson", "touchdowns")).toEqual(["12 touchdowns in 2006", "His best season, level with 2004 and 2005."]);
    expect(catcher("A.J. Jenkins", "touchdowns")).toEqual(["No touchdowns in 2014", "None in any of his 3 seasons."]);
  });

  it("only gets credit for few interceptions if he threw enough", () => {
    expect(passer("Tom Brady", "interceptions")).toEqual(["2 interceptions in 2016", "His fewest in a season as a starter, on 432 passes."]); // none on 3 in 2000
    expect(passer("Matt Barkley", "interceptions")).toEqual(["14 interceptions in 2016", "On 216 passes, the most he threw in a season."]);
  });

  it("has his Next Gen Stats compared since they began", () => {
    expect(passer("Tom Brady", "accuracy")[1]).toMatch(/^His best season since 2016, \d+\w\w of \d+ quarterbacks that year\.$/);
    expect(passer("Robert Griffin III", "accuracy")).toEqual(["1.3 completions below expected per 100 passes in 2016", "The only season that Next Gen Stats lists him for."]);
  });

  it("has his latest season put in its place when that is over", () => {
    expect(passer("Patrick Mahomes", "touchdowns")).toEqual(["22 touchdowns in 2025", "His 8th best of 9 seasons. The best had 50, in 2018."]);
    expect(catcher("Cooper Kupp", "room")).toEqual(["3.0 yards of room in 2025", "His least open season."]);
    expect(catcher("Jaxon Smith-Njigba", "yards")).toEqual(["1,793 yards in 2025", "His best season, the 7th most by any wide receiver since 1999."]);
  });
});

describe("a player's season that is being played", () => {
  const JSN = "Jaxon Smith-Njigba"; // 1,793 yards and 10 touchdowns in 2025

  it("says what it is already, and only then what it may become", () => {
    expect(catcher(JSN, "yards", { yards: 1970 })).toEqual(["1,970 yards so far", "Already the most by any wide receiver since 1999."]);
    expect(catcher(JSN, "yards", { yards: 1734 })).toEqual(["1,734 yards so far", "On pace for 1,965, which would be the most by any wide receiver since 1999."]);
    expect(catcher(JSN, "touchdowns", { tds: 16 })).toEqual(["16 touchdowns so far", "Already his best season."]);
    expect(catcher(JSN, "yards", { yards: 1650 })[1]).toBe("On pace for 1,870, which would be his best season.");
    expect(catcher(JSN, "yards", { yards: 800 })[1]).toBe("On pace for 907. His best season had 1,793, in 2025.");
    expect(catcher(JSN, "yards", { yards: 300 }, 3)[1]).toBe("His best season had 1,793, in 2025.");
  });

  it("only promises few interceptions to someone who starts", () => {
    const line = { interceptions: 6, attempts: 450 };
    expect(passer("Brock Purdy", "interceptions", line, 14)).toEqual(["6 interceptions so far", "On pace for 7, which would be his fewest in a season as a starter."]); // 4 on 170 passes in 2022
    expect(passer("Brock Purdy", "interceptions", { ...line, attempts: 100 }, 14)[1]).toBe("On pace for 7. He threw 10 last season.");
  });

  it("has rates that can still change", () => {
    expect(passer("Josh Allen", "accuracy", { cpoe: 5 })).toEqual(["5.0 completions above expected per 100 passes so far", "His best season, if it goes on like this."]);
    expect(passer("Josh Allen", "accuracy", { cpoe: -0.9 })).toEqual(["0.9 completions below expected per 100 passes so far", "His best season was 2020, with +4.2 per 100 passes."]);
    expect(passer("Josh Allen", "time", { time_to_throw: 3.9 })).toEqual(["3.90 seconds to throw so far", "His slowest season, if it goes on like this."]);
  });

  it("has nothing to be compared with if it is his first", () => {
    const row = { ...WR[0]!, player_id: "new", position: "WR" as const, season: 2026, yards: 932, tds: 0, separation: 3 };
    const person = { player_id: "new", name: "New Guy", position: "WR" as const, first: 2026, last: 2026, team: "TEN" };
    const first = (key: string) => {
      const { fact, says } = playerHeadline(CATCHER_STATS.find((s) => s.key === key)!, person, [row], [...finished(WR), row], { season: 2026, games: 14 });
      return [fact, says];
    };
    expect(first("yards")).toEqual(["932 yards so far", "On pace for 1,132. No earlier season to compare with."]);
    expect(first("touchdowns")).toEqual(["No touchdowns so far", "No earlier season to compare with."]);
    expect(first("room")).toEqual(["3.0 yards of room so far", "Next Gen Stats lists no earlier season of his."]);
  });
});

it("has a whole sentence for every kind of career", () => {
  const said = PEOPLE.filter((_, i) => i % 30 === 0).flatMap(({ name, position }) => {
    const say = { QB: passer, RB: runner, WR: catcher, TE: catcher }[position];
    return ["yards", "touchdowns", position === "QB" ? "interceptions" : "catches"].map((key) => say(name, key).join(". "));
  });
  expect(said.length).toBeGreaterThan(300);
  expect(said.filter((text) => !/^(No|−?\d)[^.]*( in \d{4}| so far)\. [A-Z][^.]*\.( The best had [\d,]+, in \d{4}\.)?$/.test(text) || /NaN|undefined|null|Infinity/.test(text))).toEqual([]);
});
