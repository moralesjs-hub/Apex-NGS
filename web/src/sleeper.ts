import { request } from "./api";
import type { Scoring } from "./fantasy";
import { describeSlots, MAX_ROSTER, readRoster, readSlots, slotInfo, USUAL_SLOTS, writeRoster, writeSlots, type Lineup, type Slot, type Slots } from "./lineup";

/** Sleeper's public, read-only service. The browser asks it directly, so a username never passes through this site. */
const SLEEPER = "https://api.sleeper.app/v1";
export const leagueLink = (league: string) => `https://sleeper.com/leagues/${league}`;

/** With a sentence for the visitor. */
export class SleeperError extends Error {}

export interface SleeperUser { user_id: string; name: string }
export interface SleeperLeague {
  league_id: string;
  name: string;
  teams: number;
  slots: Slots;
  scoring: Scoring;
  /** What this page can't take into account. */
  notes: string[];
}
export interface SleeperTeam { roster: string[]; starters: string[]; week: number; notes: string[] }
/** The team on this device, as Sleeper had it at `at`. */
export interface Synced extends SleeperTeam { user: SleeperUser; league: SleeperLeague; at: number }

async function ask(path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${SLEEPER}${path}`, { signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new SleeperError("Sleeper can't be reached. Check your connection and try again.");
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new SleeperError(response.status === 429 ? "Sleeper is busy. Try again in a minute." : "Sleeper didn't answer properly. Try again in a minute.");
  return response.json().catch(() => { throw new SleeperError("Sleeper didn't answer properly. Try again in a minute."); });
}

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((v): v is Row => typeof v === "object" && v !== null) : []);
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

export async function findUser(username: string): Promise<SleeperUser> {
  const name = username.trim().replace(/^@/, "");
  const user = name ? ((await ask(`/user/${encodeURIComponent(name)}`)) as Row | null) : null;
  if (typeof user?.user_id !== "string") throw new SleeperError(`Sleeper has no user called "${name}". Your username is on your profile in the Sleeper app.`);
  return { user_id: user.user_id, name: typeof user.display_name === "string" ? user.display_name : name };
}

const SPOTS: Record<string, Slot> = { QB: "QB", RB: "RB", WR: "WR", TE: "TE", FLEX: "FLEX", WRRB_FLEX: "FLEX", REC_FLEX: "FLEX", SUPER_FLEX: "SUPERFLEX" };

/** The spots and scoring of a league, as near as this page comes to them. */
export function readLeague(league: Row): SleeperLeague {
  const notes: string[] = [];
  const positions = texts(league.roster_positions);
  const slots: Slots = { QB: 0, RB: 0, WR: 0, TE: 0, FLEX: 0, SUPERFLEX: 0 };
  let over = false;
  for (const position of positions) {
    const slot = SPOTS[position];
    if (!slot) continue;
    if (slots[slot] < slotInfo(slot).most) slots[slot]++;
    else over = true;
  }
  if (over) notes.push("Your league has more spots than this page can fill.");
  if (positions.some((p) => p === "WRRB_FLEX" || p === "REC_FLEX")) notes.push("Your league has a flex spot for only two positions. Here any RB, WR or TE can fill it.");

  const rules = (league.scoring_settings ?? {}) as Record<string, unknown>;
  const rule = (name: string) => (typeof rules[name] === "number" ? (rules[name] as number) : 0);
  const rec = rule("rec");
  const scoring: Scoring = rec >= 0.75 ? "ppr" : rec >= 0.25 ? "half" : "standard";
  const differs = [
    ![0, 0.5, 1].includes(rec) && `${rec} points per catch`,
    rule("pass_td") > 0 && rule("pass_td") !== 4 && `${rule("pass_td")}-point passing touchdowns`,
    rule("bonus_rec_te") > 0 && "extra points for tight ends",
  ].filter((text) => text !== false);
  if (differs.length > 0) notes.push(`The projections don't include your league's ${differs.join(" or ")}.`);

  return {
    league_id: String(league.league_id),
    name: typeof league.name === "string" && league.name.trim() ? league.name.trim() : "Unnamed league",
    teams: typeof league.total_rosters === "number" ? league.total_rosters : 0,
    slots: Object.values(slots).some((n) => n > 0) ? slots : USUAL_SLOTS,
    scoring,
    notes,
  };
}

export async function findLeagues(user: SleeperUser, season: number): Promise<SleeperLeague[]> {
  const leagues = rows(await ask(`/user/${user.user_id}/leagues/nfl/${season}`)).filter((l) => typeof l.league_id === "string");
  if (leagues.length === 0) throw new SleeperError(`${user.name} has no Sleeper leagues for ${season}.`);
  return leagues.map(readLeague);
}

export interface SleeperIds { players: Record<string, string>; others: Record<string, string> }

/** Our ids for the players of one Sleeper roster. */
export function readTeam(team: Row, ids: SleeperIds): Omit<SleeperTeam, "week"> {
  const [taxi, reserve] = [texts(team.taxi), texts(team.reserve)];
  const all = texts(team.players).filter((id) => !taxi.includes(id));
  const ours = (list: string[]) => list.flatMap((id) => ids.players[id] ?? []);
  const starters = ours(texts(team.starters));
  // The starters matter most, and those on injured reserve least.
  const ordered = [...new Set([...starters, ...ours(all.filter((id) => !reserve.includes(id))), ...ours(all)])];
  const roster = ordered.slice(0, MAX_ROSTER);

  const notes: string[] = [];
  const left = (n: number, why: string) => { if (n > 0) notes.push(`${n} ${n === 1 ? "player" : "players"} left out: ${why}.`); };
  left(ordered.length - roster.length, `this page takes ${MAX_ROSTER}`);
  left(ours(taxi).length, "on your taxi squad");
  left(all.filter((id) => /^(QB|RB|WR|TE)$/.test(ids.others[id] ?? "")).length, "no games yet, so no projection");
  // Defenses are written as team codes. Kickers are in `others`.
  left(all.filter((id) => /^\d+$/.test(id) && !(id in ids.players) && !(id in ids.others)).length, "not in our data");
  return { roster, starters: starters.filter((id) => roster.includes(id)), notes };
}

export async function loadTeam(user: SleeperUser, league: SleeperLeague): Promise<SleeperTeam> {
  const [rosters, state, ids] = await Promise.all([
    ask(`/league/${encodeURIComponent(league.league_id)}/rosters`),
    ask("/state/nfl"),
    request<SleeperIds>("/api/fantasy/sleeper-ids"),
  ]);
  const mine = rows(rosters).find((r) => r.owner_id === user.user_id) ?? rows(rosters).find((r) => texts(r.co_owners).includes(user.user_id));
  if (!mine) throw new SleeperError(`${user.name} has no team in ${league.name}.`);
  const team = readTeam(mine, ids);
  if (team.roster.length === 0) throw new SleeperError(`Your team in ${league.name} has no players yet.`);
  const { leg, week } = (state ?? {}) as Row;
  return { ...team, week: Number(leg ?? week) || 0 };
}

export interface Change { start: string; bench: string | null }

/** What to change in Sleeper to get this lineup. Null when Sleeper's starters aren't for this week. */
export function changesFor(lineup: Lineup, team: SleeperTeam): Change[] | null {
  if (!lineup.upcoming || lineup.week !== team.week) return null;
  const chosen = lineup.starters.flatMap((s) => s.player ?? []);
  const start = chosen.filter((p) => !team.starters.includes(p.player_id));
  const bench = lineup.bench.filter((p) => team.starters.includes(p.player_id));
  // Two at the same position read best together.
  const taken = new Set<string>();
  const pairs = new Map<string, string>();
  for (const same of [true, false]) {
    for (const p of start) {
      if (pairs.has(p.player_id)) continue;
      const other = bench.find((b) => !taken.has(b.player_id) && (!same || b.position === p.position));
      if (!other) continue;
      taken.add(other.player_id);
      pairs.set(p.player_id, other.player_id);
    }
  }
  return start.map((p) => ({ start: p.player_id, bench: pairs.get(p.player_id) ?? null }));
}

/** How many more points this lineup is expected to score than the one in Sleeper. */
export function gainOver(lineup: Lineup, team: SleeperTeam): number {
  const worth = (p: { actual: number | null; points: number | null }) => p.actual ?? p.points ?? 0;
  const starters = lineup.starters.flatMap((s) => (s.player ? [{ id: s.player.player_id, worth: s.absent ? 0 : worth(s.player) }] : []));
  const everyone = [...starters, ...lineup.bench.map((p) => ({ id: p.player_id, worth: worth(p) }))];
  const sum = (list: typeof everyone) => list.reduce((total, p) => total + p.worth, 0);
  return sum(starters) - sum(everyone.filter((p) => team.starters.includes(p.id)));
}

// On this device

const KEY = "apex-ngs.sleeper";

export function readSynced(): Synced | null {
  try {
    const s = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as (Omit<Synced, "roster" | "starters" | "league"> & { roster: string; starters: string | null; league: Omit<SleeperLeague, "slots"> & { slots: string } }) | null;
    const slots = readSlots(s?.league.slots);
    const roster = readRoster(s?.roster ?? null);
    if (!s || !slots || roster.length === 0 || !s.user.user_id || !s.league.league_id || !Array.isArray(s.notes) || !Array.isArray(s.league.notes)) return null;
    return { ...s, roster, starters: readRoster(s.starters), league: { ...s.league, slots } };
  } catch {
    // Blocked, or not ours.
    return null;
  }
}

export function saveSynced(synced: Synced) {
  try {
    const { roster, starters, league } = synced;
    window.localStorage.setItem(KEY, JSON.stringify({ ...synced, roster: writeRoster(roster), starters: writeRoster(starters), league: { ...league, slots: writeSlots(league.slots) } }));
  } catch {
    // It has to be entered again next time.
  }
}

export const describeLeague = ({ teams, scoring, slots }: SleeperLeague) =>
  [teams > 0 && `${teams} teams`, { ppr: "PPR", half: "Half PPR", standard: "Standard" }[scoring], describeSlots(slots)]
    .filter(Boolean).join(" · ");
