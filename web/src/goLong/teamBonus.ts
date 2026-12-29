import { THROUGH } from "../history/load";
import type { CatcherSeason, PasserSeason, Person, RunnerSeason } from "../history/types";
import { FULL_NAMES, NICKNAMES } from "../teams";
import { type Listed, type Question, QUESTIONS } from "./game";

/** Shared localStorage key written by Blitz on the same origin. */
export const BLITZ_PREFS_KEY = "blitz_preferences_v1";

export interface TeamHistoryData {
  players: Person[];
  qb: PasserSeason[];
  rb: RunnerSeason[];
  wr: CatcherSeason[];
}

const FULL_NAME_TO_CODE = new Map(
  Object.entries(FULL_NAMES).map(([code, full]) => [full.toLowerCase(), code]),
);

/** Reads NFL team codes saved in Blitz's My teams list, ignoring non-NFL leagues. */
export function readBlitzNflTeams(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(BLITZ_PREFS_KEY) ?? "null") as { favoriteTeams?: unknown } | null;
    if (!raw || !Array.isArray(raw.favoriteTeams)) return [];
    const seen = new Set<string>();
    const codes: string[] = [];
    for (const item of raw.favoriteTeams) {
      if (typeof item !== "string") continue;
      const code = FULL_NAME_TO_CODE.get(item.trim().toLowerCase());
      if (code && !seen.has(code)) {
        seen.add(code);
        codes.push(code);
      }
    }
    return codes;
  } catch {
    return [];
  }
}

export const bonusSince = (teamCode: string) => (teamCode === "HOU" ? 2002 : 1999);

/** Deceased players who are valid answers but never framed as forgotten Hail Marys. */
const REMEMBERED = new Set([
  "Rondale Moore", "Demaryius Thomas", "Dwayne Haskins", "Vincent Jackson", "Ronnie Hillman", "Doug Martin",
  "Jaylon Ferguson", "Jeff Gladney", "Marshawn Kneeland", "Steve McNair", "Sean Taylor", "Korey Stringer",
  "Darrent Williams", "Chris Henry", "Gaines Adams", "Joe McKnight", "Marion Barber",
]);

interface Slot {
  id: string;
  bars: readonly number[];
  makeText: (bar: number, label: string) => string;
  unit: (label: string) => [string, string];
  rows: (history: TeamHistoryData, teamCode: string) => { player_id: string; season: number; value: number }[];
}

const SLOTS: Slot[] = [
  {
    id: "qb_yards",
    bars: [3500, 3000, 2500, 2000, 1500, 1000, 500],
    makeText: (bar, label) => `A quarterback who threw for ${bar.toLocaleString("en-US")} yards in a season for ${label}`,
    unit: (label) => [`passing yard for ${label}`, `passing yards for ${label}`],
    rows: (h, t) => h.qb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.yards })),
  },
  {
    id: "qb_tds",
    bars: [25, 20, 15, 10, 5, 1],
    makeText: (bar, label) => bar === 1 ? `A quarterback who threw a touchdown pass for ${label}` : `A quarterback who threw ${bar} touchdown passes in a season for ${label}`,
    unit: (label) => [`touchdown pass for ${label}`, `touchdown passes for ${label}`],
    rows: (h, t) => h.qb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.tds })),
  },
  {
    id: "qb_ints",
    bars: [12, 10, 8, 6, 4, 2, 1],
    makeText: (bar, label) => bar === 1 ? `A quarterback who threw an interception for ${label}` : `A quarterback who threw ${bar} interceptions in a season for ${label}`,
    unit: (label) => [`interception for ${label}`, `interceptions for ${label}`],
    rows: (h, t) => h.qb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.interceptions })),
  },
  {
    id: "qb_rush_yards",
    bars: [250, 200, 150, 100, 50, 20],
    makeText: (bar, label) => `A quarterback who ran for ${bar} yards in a season for ${label}`,
    unit: (label) => [`rushing yard for ${label}`, `rushing yards for ${label}`],
    rows: (h, t) => h.qb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.rush_yards })),
  },
  {
    id: "qb_attempts",
    bars: [400, 300, 200, 100, 50],
    makeText: (bar, label) => `A quarterback who threw ${bar} passes in a season for ${label}`,
    unit: (label) => [`pass attempt for ${label}`, `pass attempts for ${label}`],
    rows: (h, t) => h.qb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.attempts })),
  },
  {
    id: "rb_yards",
    bars: [1000, 800, 600, 400, 200, 100],
    makeText: (bar, label) => `A running back who ran for ${bar.toLocaleString("en-US")} yards in a season for ${label}`,
    unit: (label) => [`rushing yard for ${label}`, `rushing yards for ${label}`],
    rows: (h, t) => h.rb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.yards })),
  },
  {
    id: "rb_tds",
    bars: [8, 6, 4, 2, 1],
    makeText: (bar, label) => bar === 1 ? `A running back who ran for a touchdown for ${label}` : `A running back who ran for ${bar} touchdowns in a season for ${label}`,
    unit: (label) => [`rushing touchdown for ${label}`, `rushing touchdowns for ${label}`],
    rows: (h, t) => h.rb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.tds })),
  },
  {
    id: "rb_catches",
    bars: [35, 25, 15, 10, 5],
    makeText: (bar, label) => `A running back who caught ${bar} passes in a season for ${label}`,
    unit: (label) => [`catch for ${label}`, `catches for ${label}`],
    rows: (h, t) => h.rb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.receptions })),
  },
  {
    id: "rb_carries",
    bars: [200, 150, 100, 50, 25],
    makeText: (bar, label) => `A running back who carried the ball ${bar} times in a season for ${label}`,
    unit: (label) => [`carry for ${label}`, `carries for ${label}`],
    rows: (h, t) => h.rb.filter((r) => r.team === t).map((r) => ({ player_id: r.player_id, season: r.season, value: r.carries })),
  },
  {
    id: "wr_yards",
    bars: [900, 750, 600, 500, 350, 200],
    makeText: (bar, label) => `A wide receiver who had ${bar} receiving yards in a season for ${label}`,
    unit: (label) => [`receiving yard for ${label}`, `receiving yards for ${label}`],
    rows: (h, t) => h.wr.filter((r) => r.team === t && r.position === "WR").map((r) => ({ player_id: r.player_id, season: r.season, value: r.yards })),
  },
  {
    id: "wr_tds",
    bars: [7, 5, 4, 3, 2, 1],
    makeText: (bar, label) => bar === 1 ? `A wide receiver who caught a touchdown for ${label}` : `A wide receiver who caught ${bar} touchdowns in a season for ${label}`,
    unit: (label) => [`touchdown catch for ${label}`, `touchdown catches for ${label}`],
    rows: (h, t) => h.wr.filter((r) => r.team === t && r.position === "WR").map((r) => ({ player_id: r.player_id, season: r.season, value: r.tds })),
  },
  {
    id: "wr_catches",
    bars: [60, 50, 40, 30, 20, 10],
    makeText: (bar, label) => `A wide receiver who caught ${bar} passes in a season for ${label}`,
    unit: (label) => [`catch for ${label}`, `catches for ${label}`],
    rows: (h, t) => h.wr.filter((r) => r.team === t && r.position === "WR").map((r) => ({ player_id: r.player_id, season: r.season, value: r.receptions })),
  },
  {
    id: "te_yards",
    bars: [500, 400, 300, 200, 100],
    makeText: (bar, label) => `A tight end who had ${bar} receiving yards in a season for ${label}`,
    unit: (label) => [`receiving yard for ${label}`, `receiving yards for ${label}`],
    rows: (h, t) => h.wr.filter((r) => r.team === t && r.position === "TE").map((r) => ({ player_id: r.player_id, season: r.season, value: r.yards })),
  },
  {
    id: "te_tds",
    bars: [5, 4, 3, 2, 1],
    makeText: (bar, label) => bar === 1 ? `A tight end who caught a touchdown for ${label}` : `A tight end who caught ${bar} touchdowns in a season for ${label}`,
    unit: (label) => [`touchdown catch for ${label}`, `touchdown catches for ${label}`],
    rows: (h, t) => h.wr.filter((r) => r.team === t && r.position === "TE").map((r) => ({ player_id: r.player_id, season: r.season, value: r.tds })),
  },
  {
    id: "te_catches",
    bars: [40, 30, 20, 10, 5],
    makeText: (bar, label) => `A tight end who caught ${bar} passes in a season for ${label}`,
    unit: (label) => [`catch for ${label}`, `catches for ${label}`],
    rows: (h, t) => h.wr.filter((r) => r.team === t && r.position === "TE").map((r) => ({ player_id: r.player_id, season: r.season, value: r.receptions })),
  },
];

/** Builds a verified 10-question Franchise Bonus drive using only real 1999–2025 history data. */
export function buildTeamDrive(
  teamCode: string,
  goPlayers: Listed[],
  history: TeamHistoryData,
  roll = Math.random,
  last = THROUGH,
): Question[] {
  const nickname = NICKNAMES[teamCode];
  if (!nickname) return [];
  const label = teamCode === "WAS" ? "Washington" : `the ${nickname}`;
  const since = bonusSince(teamCode);

  // Match history players to goLong players.json indices exactly like upgrade_go_long_1999.py.
  const namePosToIdx = new Map<string, number>();
  const nameToIdxs = new Map<string, number[]>();
  goPlayers.forEach(([name, pos], i) => {
    const normPos = pos === "FB" || pos === "HB" ? "RB" : pos;
    const lower = name.toLowerCase();
    namePosToIdx.set(`${lower}|${normPos}`, i);
    const list = nameToIdxs.get(lower);
    if (list) list.push(i);
    else nameToIdxs.set(lower, [i]);
  });

  const pidToIdx = new Map<string, number>();
  const active = new Set<number>();
  for (const p of history.players) {
    const lower = p.name.toLowerCase();
    const byPos = namePosToIdx.get(`${lower}|${p.position}`);
    const byName = nameToIdxs.get(lower);
    const idx = byPos ?? (byName?.length === 1 ? byName[0] : undefined);
    if (idx === undefined) continue;
    pidToIdx.set(p.player_id, idx);
    if (p.last >= last) active.add(idx);
  }

  // Fame purely from real historical production (weighted toward recent seasons).
  const fame = new Map<number, number>();
  const addFame = (idx: number | undefined, season: number, points: number) => {
    if (idx === undefined) return;
    const mult = season >= last - 1 ? 3 : season >= last - 5 ? 1.8 : 1;
    fame.set(idx, (fame.get(idx) ?? 0) + points * mult);
  };
  for (const r of history.qb) addFame(pidToIdx.get(r.player_id), r.season, r.yards * 0.04 + r.tds * 4 + r.rush_yards * 0.1 + r.rush_tds * 6);
  for (const r of history.rb) addFame(pidToIdx.get(r.player_id), r.season, r.yards * 0.1 + r.tds * 6 + r.receptions * 0.8 + r.rec_yards * 0.1);
  for (const r of history.wr) addFame(pidToIdx.get(r.player_id), r.season, r.yards * 0.1 + r.tds * 6 + r.receptions * 0.8);

  const tryBuild = (slot: Slot, minHits: number): Question | null => {
    const raw = slot.rows(history, teamCode);
    for (const bar of slot.bars) {
      const bestMap = new Map<number, [number, number]>();
      const hitSeasons = new Map<number, Set<number>>();
      for (const row of raw) {
        const idx = pidToIdx.get(row.player_id);
        if (idx === undefined) continue;
        if (row.value >= bar) {
          let set = hitSeasons.get(idx);
          if (!set) { set = new Set(); hitSeasons.set(idx, set); }
          set.add(row.season);
        }
        const prev = bestMap.get(idx);
        if (!prev || row.value > prev[0] || (row.value === prev[0] && row.season < prev[1])) {
          bestMap.set(idx, [row.value, row.season]);
        }
      }
      const hitPlayers = [...hitSeasons.keys()];
      const n = hitPlayers.length;
      if (n < minHits) continue;

      const order = hitPlayers.sort(
        (a, b) => (fame.get(b) ?? 0) * Math.sqrt(hitSeasons.get(b)!.size) - (fame.get(a) ?? 0) * Math.sqrt(hitSeasons.get(a)!.size),
      );
      const isGone = (idx: number) => !active.has(idx) && !REMEMBERED.has(goPlayers[idx]![0]);
      let gone = order.filter((idx, i) => i >= n * 0.45 && isGone(idx));
      if (gone.length === 0) gone = order.filter(isGone);
      if (gone.length === 0) continue;

      const longest = new Set(gone.slice(-Math.max(1, Math.round(n * 0.12))));
      const tiers: Record<string, number> = {};
      order.forEach((idx, i) => {
        const place = (i + 0.5) / n;
        const name = goPlayers[idx]![0];
        const tier = place < 0.22 ? 0 : place < 0.47 ? 1 : place < 0.72 || REMEMBERED.has(name) ? 2 : 3;
        tiers[idx] = longest.has(idx) ? 4 : tier;
      });

      const nearFloor = bar * 0.7;
      const best: Record<string, [number, number]> = {};
      for (const [idx, [val, season]] of [...bestMap.entries()].sort((a, b) => b[1][0] - a[1][0] || a[1][1] - b[1][1])) {
        if (val >= nearFloor || tiers[idx] !== undefined) {
          best[idx] = [Number.isInteger(val) ? val : Math.round(val * 10) / 10, season];
        }
      }

      return {
        text: slot.makeText(bar, label),
        unit: slot.unit(label),
        ngs: false,
        since,
        last,
        best,
        tiers,
      };
    }
    return null;
  };

  const built: Question[] = [];
  const used = new Set<string>();
  for (const minHits of [8, 6]) {
    for (const slot of SLOTS) {
      if (used.has(slot.id)) continue;
      const q = tryBuild(slot, minHits);
      if (q) {
        built.push(q);
        used.add(slot.id);
      }
    }
  }

  for (let i = built.length - 1; i > 0; i--) {
    const j = Math.floor(roll() * (i + 1));
    [built[i], built[j]] = [built[j]!, built[i]!];
  }
  return built.slice(0, QUESTIONS);
}
