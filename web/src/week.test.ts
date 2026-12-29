import { describe, expect, it } from "vitest";
import type { WeekGame, WeekTeam } from "./api";
import type { Game } from "./history/types";
import { favorite, gameName, groups, matchup, meetings, outcome, result, series, weekName } from "./week";

const side = (team: string, offense_rank: number | null = null, defense_rank: number | null = null): WeekTeam =>
  ({ team, wins: 0, losses: 0, ties: 0, offense_rank, defense_rank, injured: [], watch: [] });
const game = (extra: Partial<WeekGame> = {}): WeekGame => ({
  game_id: "g", kickoff: "2099-01-04T18:00:00Z", neutral: false, away: side("SF"), home: side("KC"),
  home_score: null, away_score: null, spread: 2.5, total: 47.5, leaders: null, ...extra,
});

it("names the weeks, the rounds after them and the games", () => {
  const names = [null, "WC", "DIV", "CON", "SB"] as const;
  expect(names.map((round, i) => weekName({ week: 18 + i, round })))
    .toEqual(["Week 18", "Wild card round", "Divisional round", "Conference championships", "Super Bowl"]);
  expect([gameName(game()), gameName(game({ neutral: true }))]).toEqual(["49ers at Chiefs", "49ers vs Chiefs"]);
});

it("puts the games still to come first, and keeps a finished week in the order it was played", () => {
  const thursday = game({ game_id: "thursday", kickoff: "2099-01-01T18:00:00Z", home_score: 20, away_score: 10 });
  const sunday = game({ game_id: "sunday" });
  const order = (games: WeekGame[]) => groups(games).map(([day, all]) => [day, ...all.map((g) => g.game_id)]);

  expect(order([thursday, sunday])).toEqual([["Sunday, January 4", "sunday"], ["Final scores", "thursday"]]);
  expect(order([thursday, { ...sunday, home_score: 3, away_score: 0 }])).toEqual([["Thursday, January 1", "thursday"], ["Sunday, January 4", "sunday"]]);
});

describe("the line", () => {
  it("names the favorite", () => {
    expect([2.5, -6, 0, null].map((spread) => favorite(game({ spread }))))
      .toEqual(["Chiefs favored by 2.5", "49ers favored by 6", "Neither team is favored", null]);
  });

  it("says after the game whether the favorite won", () => {
    const after = (spread: number | null, away_score: number, home_score: number) => outcome(game({ spread, away_score, home_score }));
    expect(after(2.5, 17, 20)).toBe("The Chiefs were favored by 2.5 and won by 3.");
    expect(after(-6.5, 17, 13)).toBe("The 49ers were favored by 6.5 and won by 4.");
    expect(after(5.5, 20, 17)).toBe("The Chiefs were favored by 5.5 and lost.");
    expect(after(6, 20, 17)).toBe("An upset: the Chiefs were favored by 6.");
    expect(after(3, 20, 20)).toBe("The Chiefs were favored by 3, and nobody won.");
    expect(after(0, 20, 17)).toBe("Neither team was favored.");
    expect([after(null, 20, 17), outcome(game())]).toEqual([null, null]);
  });
});

describe("the matchup in a sentence", () => {
  /** The ranks: 49ers offense and defense, then Chiefs offense and defense. */
  const says = (...[a, b, c, d]: [number | null, number | null, number | null, number | null]) => matchup(side("SF", a, b), side("KC", c, d));

  it("begins with one of the best against one of the best or worst", () => {
    expect(says(1, 20, 20, 3)).toBe("The 49ers have the league's best offense, the Chiefs its 3rd best defense.");
    expect(says(2, 20, 15, 32)).toBe("The 49ers have the league's 2nd best offense, the Chiefs its worst defense.");
    expect(says(2, 20, 15, 27)).toBe("The 49ers have the league's 2nd best offense."); // five are worse than the 27th
    expect(says(28, 15, 20, 5)).toBe("The Chiefs have the league's 5th best defense, the 49ers one of its five worst offenses.");
    expect(says(5, 1, 2, 5)).toBe("The 49ers have the league's best defense, the Chiefs its 2nd best offense."); // the bigger of two
  });

  it("then has two alike, a clear difference, or one that stands out", () => {
    expect(says(5, 15, 1, 16)).toBe("Two of the five best offenses.");
    expect(says(15, 23, 16, 30)).toBe("Two of the ten worst defenses.");
    expect(says(6, 7, 16, 17)).toBe("The 49ers rank well ahead on offense and on defense.");
    expect(says(17, 7, 7, 17)).toBe("The Chiefs have the better offense, the 49ers the better defense.");
    expect(says(12, 15, 14, 4)).toBe("The Chiefs have the league's 4th best defense.");
    expect(says(12, 17, 16, 13)).toBe("Even on paper, on offense and on defense.");
  });

  it("says nothing if the ranks don't, or before there are any", () => {
    expect([says(12, 17, 17, 13), says(15, 22, 16, 30)]).toEqual([null, null]);
    expect(says(null, null, null, null)).toBeNull();
  });
});

describe("the last meetings", () => {
  const met = (season: number, week: number, away: string, away_score: number, home: string, home_score: number, extra: Partial<Game> = {}): Game =>
    ({ season, week, type: "REG", date: `${season}-10-20`, away, away_score, home, home_score, neutral: false, ...extra });
  const ALL = [
    met(2014, 5, "KC", 17, "SF", 22), met(2018, 3, "SF", 27, "KC", 38), met(2019, 21, "SF", 20, "KC", 31), met(2022, 7, "KC", 44, "SF", 23),
    met(2023, 22, "SF", 22, "KC", 25, { date: "2024-02-11", type: "SB" }), met(2024, 7, "KC", 28, "SF", 18), met(2024, 9, "KC", 30, "TB", 24),
  ];

  it("are the latest five of the two teams before the week", () => {
    expect(meetings(ALL, "SF", "KC", 2026, 16).map((g) => g.season)).toEqual([2024, 2023, 2022, 2019, 2018]);
    expect(meetings(ALL, "KC", "SF", 2024, 7).map((g) => g.season)).toEqual([2023, 2022, 2019, 2018, 2014]);
  });

  it("add up to who won most", () => {
    const summed = (games: Game[]) => series(games, "SF", "KC");
    expect(summed(ALL.slice(1, 6))).toBe("The Chiefs won the last 5.");
    expect(summed(ALL.slice(0, 5))).toBe("The Chiefs won 4 of the last 5.");
    expect(summed(ALL.slice(0, 2))).toBe("1 win each in the last 2.");
    expect(summed(ALL.slice(0, 1))).toBe("The 49ers won the last one.");
  });

  it("have the winner first, and the round if it was in the playoffs", () => {
    expect(result(ALL[5]!)).toBe("Oct 20, 2024: Chiefs\u00a028, 49ers\u00a018");
    expect(result(ALL[4]!)).toBe("Feb 11, 2024, Super Bowl: Chiefs\u00a025, 49ers\u00a022");
  });
});
