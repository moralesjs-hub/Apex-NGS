import type { Lineup } from "./lineup";
import { changesFor, gainOver, readLeague, readSynced, readTeam, saveSynced } from "./sleeper";

const league = (over = {}) => readLeague({ league_id: "1", name: " Home ", total_rosters: 12, roster_positions: ["QB", "RB", "RB", "WR", "TE", "FLEX", "SUPER_FLEX", "K", "DEF", "BN", "IR"], scoring_settings: { rec: 1, pass_td: 4 }, ...over });

it("reads spots and scoring", () => {
  expect(league()).toEqual({ league_id: "1", name: "Home", teams: 12, scoring: "ppr", notes: [], apart: null, slots: { QB: 1, RB: 2, WR: 1, TE: 1, FLEX: 1, SUPERFLEX: 1 } });
  expect(league({ scoring_settings: { rec: 0.5 } }).scoring).toBe("half");
  expect(league({ scoring_settings: null }).scoring).toBe("standard");
});

it("says what it can't take into account", () => {
  const { slots, notes, apart } = league({ roster_positions: ["QB", "QB", "QB", "REC_FLEX"], scoring_settings: { rec: 0.8, pass_td: 6, bonus_rec_te: 0.5 } });
  expect(slots).toMatchObject({ QB: 2, FLEX: 1 });
  expect(notes).toEqual([
    "Your league has a flex spot for only two positions. Here any RB, WR or TE can fill it.",
    "The projections don't include your league's 0.8 points per catch or 6-point passing touchdowns or extra points for tight ends.",
  ]);
  expect(apart).toMatch(/^Your league has more lineup spots/);
  expect(league({ roster_positions: ["DL", "LB"] })).toMatchObject({ slots: { QB: 1 }, apart: expect.stringMatching(/^This page doesn't cover/) });
  expect(league({ settings: { best_ball: 1 } }).apart).toMatch(/^This is a best ball league/);
  expect(league({ settings: { best_ball: 0 } }).apart).toBeNull();
});

const ids = { players: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i), `p${i}`])), others: { 90: "K", 91: "WR" } };

it("puts starters first, leaves out the taxi squad and counts who is missing", () => {
  expect(readTeam({ players: ["1", "2", "3", "4", "90", "91", "95", "DEN"], starters: ["3", "0x", "DEN"], reserve: ["1"], taxi: ["4"] }, ids)).toEqual({
    roster: ["p3", "p2", "p1"], starters: ["p3"], reserve: ["p1"], unseen: 0,
    notes: ["1 player left out: on your taxi squad.", "1 player left out: no games yet, so no projection.", "1 player left out: not in our data."],
  });
  // A kicker and an open spot aren't missing. A receiver without games and someone unknown are.
  expect(readTeam({ players: ["1"], starters: ["1", "90", "0", "DEN", "91", "95"] }, { ...ids, players: { 1: "p1" } }).unseen).toBe(2);
  const big = readTeam({ players: Object.keys(ids.players), starters: ["39"], reserve: null, taxi: null }, ids);
  expect(big.roster).toHaveLength(25);
  expect(big.roster[0]).toBe("p39");
  expect(big.notes).toEqual(["15 players left out: this page takes 25."]);
});

const p = (player_id: string, position: string, points: number | null, actual: number | null = null) => ({ player_id, player_name: player_id, position, team: "X", points, actual, status: "ok" });
const lineup = {
  week: 16, upcoming: true,
  starters: [{ player: p("q", "QB", 20, 5), absent: false }, { player: p("r1", "RB", 15), absent: false }, { player: p("w1", "WR", 14), absent: false }, { player: p("t1", "TE", 9), absent: false }, { player: null, absent: false }],
  bench: [p("w2", "WR", 10), p("r2", "RB", 11), p("x", "RB", null)],
} as unknown as Lineup;

it("pairs changes by position and adds up what they are worth", () => {
  const team = { roster: [], notes: [], reserve: [], unseen: 0, week: 16, starters: ["q", "w2", "r2"] };
  expect(changesFor(lineup, team)).toEqual([{ start: "r1", bench: "r2" }, { start: "w1", bench: "w2" }, { start: "t1", bench: null }]);
  expect(gainOver(lineup, team)).toBe(17);
  expect(changesFor(lineup, { ...team, starters: ["q", "r1", "w1", "t1"] })).toEqual([]);
  // A starter who can't play and has nobody to take his place is still something to do.
  expect(changesFor(lineup, { ...team, starters: ["q", "r1", "w1", "t1", "x"] })).toEqual([{ start: null, bench: "x" }]);
  expect(changesFor(lineup, { ...team, week: 15 })).toBeNull();
  expect(changesFor({ ...lineup, upcoming: false }, team)).toBeNull();
});

it("remembers the team, and nothing broken", () => {
  const synced = { user: { user_id: "7", name: "J" }, league: league(), at: 5, season: 2026, week: 16, notes: ["n"], reserve: [], unseen: 0, roster: ["00-0010001", "00-0010002"], starters: ["00-0010001"] };
  saveSynced(synced);
  expect(readSynced()).toEqual(synced);
  const kept = JSON.parse(window.localStorage.getItem("apex-ngs.sleeper")!) as Record<string, object>;
  for (const broken of [{ roster: "10001" }, { ...kept, at: null }, { ...kept, season: undefined }, { ...kept, league: { ...kept.league, name: {} } }, null]) {
    window.localStorage.setItem("apex-ngs.sleeper", JSON.stringify(broken));
    expect(readSynced()).toBeNull();
  }
  window.localStorage.setItem("apex-ngs.sleeper", JSON.stringify({ ...kept, notes: [{}, "n"] }));
  expect(readSynced()?.notes).toEqual(["n"]);
});
