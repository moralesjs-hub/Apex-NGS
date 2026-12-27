import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  /** Why the lineup here can't be compared with the one in Sleeper, if it can't. */
  apart: string | null;
}
export interface SleeperTeam {
  roster: string[];
  starters: string[];
  /** On injured reserve in Sleeper, from where nobody can start. */
  reserve: string[];
  /** How many of its starters are missing here, though they take a spot that this page fills. */
  unseen: number;
  week: number;
  notes: string[];
}
/** The team on this device, as Sleeper had it at `at`. */
export interface Synced extends SleeperTeam { user: SleeperUser; league: SleeperLeague; /** A league gets a new id each season. */ season: number; at: number }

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
  if (!name) throw new SleeperError("Type your Sleeper username first.");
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

  const covered = Object.values(slots).some((n) => n > 0);
  const apart = (league.settings as Row | null | undefined)?.best_ball === 1 ? "This is a best ball league, so Sleeper sets the lineup for you."
    : over ? "Your league has more lineup spots than this page can fill, so it can't say what to change in Sleeper."
    : covered ? null : "This page doesn't cover your league's lineup spots, so these are the usual ones.";

  return {
    league_id: String(league.league_id),
    name: typeof league.name === "string" && league.name.trim() ? league.name.trim() : "Unnamed league",
    teams: typeof league.total_rosters === "number" ? league.total_rosters : 0,
    slots: covered ? slots : USUAL_SLOTS,
    scoring,
    notes,
    apart,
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
  const covered = (id: string) => id in ids.others ? /^(QB|RB|WR|TE)$/.test(ids.others[id]!) : /^[1-9]\d*$/.test(id) && !(id in ids.players);
  return {
    roster,
    starters: starters.filter((id) => roster.includes(id)),
    reserve: ours(reserve).filter((id) => roster.includes(id)),
    // An open spot is written as "0".
    unseen: texts(team.starters).filter(covered).length,
    notes,
  };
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

/** Without `start`, nobody here can take the place of a starter who can't play. */
export type Change = { start: string; bench: string | null } | { start: null; bench: string };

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
  return [
    ...start.map((p) => ({ start: p.player_id, bench: pairs.get(p.player_id) ?? null })),
    ...bench.filter((p) => !taken.has(p.player_id)).map((p) => ({ start: null, bench: p.player_id })),
  ];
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

/** What is in storage now, to notice a change by another tab. */
export function storedSynced(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** A league as it was written. */
function readKept(league: Row | undefined): SleeperLeague | null {
  const slots = readSlots(league?.slots);
  if (!league || !slots) return null;
  const kept = {
    league_id: league.league_id as string, name: league.name as string, teams: league.teams as number, slots,
    scoring: league.scoring as Scoring, notes: texts(league.notes), apart: typeof league.apart === "string" ? league.apart : null,
  };
  const sound = [kept.league_id, kept.name].every((v) => typeof v === "string" && v) && Number.isFinite(kept.teams)
    && ["ppr", "half", "standard"].includes(kept.scoring);
  return sound ? kept : null;
}
const writeKept = (league: SleeperLeague) => ({ ...league, slots: writeSlots(league.slots) });

export function readSynced(): Synced | null {
  try {
    const s = JSON.parse(storedSynced() ?? "null") as Row | null;
    const user = s?.user as Row | undefined;
    const league = readKept(s?.league as Row | undefined);
    if (!s || !user || !league) return null;
    const list = (value: unknown) => readRoster(typeof value === "string" ? value : null);
    const synced: Synced = {
      user: { user_id: user.user_id as string, name: user.name as string },
      league,
      roster: list(s.roster), starters: list(s.starters), reserve: list(s.reserve), notes: texts(s.notes),
      unseen: s.unseen as number, week: s.week as number, season: s.season as number, at: s.at as number,
    };
    const { unseen, week, season, at } = synced;
    const sound = synced.roster.length > 0 && [synced.user.user_id, synced.user.name].every((v) => typeof v === "string" && v)
      && [unseen, week, season, at].every(Number.isFinite);
    return sound ? synced : null;
  } catch {
    // Not ours.
    return null;
  }
}

export function saveSynced(synced: Synced) {
  try {
    const { roster, starters, reserve, league } = synced;
    window.localStorage.setItem(KEY, JSON.stringify({
      ...synced, roster: writeRoster(roster), starters: writeRoster(starters), reserve: writeRoster(reserve), league: writeKept(league),
    }));
  } catch {
    // It has to be entered again next time.
  }
}

const LEAGUES_KEY = "apex-ngs.sleeper-leagues";
interface Leagues { leagues: SleeperLeague[]; /** When Sleeper listed them. */ at: number }

function readLeagues(userId: string, season: number): Leagues | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(LEAGUES_KEY) ?? "null") as Row | null;
    if (!kept || kept.user_id !== userId || kept.season !== season || !Number.isFinite(kept.at)) return null;
    return { leagues: rows(kept.leagues).flatMap((league) => readKept(league) ?? []), at: kept.at as number };
  } catch {
    // Not ours.
    return null;
  }
}

function saveLeagues(userId: string, season: number, leagues: SleeperLeague[]) {
  try {
    window.localStorage.setItem(LEAGUES_KEY, JSON.stringify({ user_id: userId, season, at: Date.now(), leagues: leagues.map(writeKept) }));
  } catch {
    // They are asked for again next time.
  }
}

/** The leagues of whoever's team is on this device. They are there at once, and asked for again when the page opens. */
export function useLeagues(user: SleeperUser | undefined, season: number | null | undefined) {
  const client = useQueryClient();
  const key = (userId: string, year: number) => ["sleeper-leagues", userId, year];
  const [userId, year] = [user?.user_id ?? "", season ?? 0];
  const { data } = useQuery({
    queryKey: key(userId, year),
    queryFn: async () => {
      const leagues = await findLeagues(user!, year);
      saveLeagues(userId, year, leagues);
      return leagues;
    },
    enabled: user !== undefined && year > 0,
    initialData: () => readLeagues(userId, year)?.leagues,
    initialDataUpdatedAt: () => readLeagues(userId, year)?.at,
    staleTime: 10 * 60_000,
    // Without an answer the list on this device still works.
    retry: false,
  });
  return {
    leagues: data ?? [],
    /** Keeps a list that was just read. */
    remember: (of: SleeperUser, leagues: SleeperLeague[]) => {
      saveLeagues(of.user_id, year, leagues);
      client.setQueryData(key(of.user_id, year), leagues);
    },
  };
}

export const describeLeague = ({ teams, scoring, slots }: SleeperLeague) =>
  [teams > 0 && `${teams} teams`, { ppr: "PPR", half: "Half PPR", standard: "Standard" }[scoring], describeSlots(slots)]
    .filter(Boolean).join(" · ");
