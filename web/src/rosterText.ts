import type { FantasyPlayer } from "./fantasy";
import { TEAM_ALIASES } from "./teams";

/** What a pasted name turned out to be. Only `found` ones are certain enough to add. */
export interface Unclear { text: string; options: FantasyPlayer[] }
export interface PastedRoster {
  found: FantasyPlayer[];
  /** The ones in `found` that were written with an initial, or with another team or position, to show how they were read. */
  read: { text: string; player: FantasyPlayer }[];
  /** Several players fit, or one fits only in part. The visitor chooses. */
  unclear: Unclear[];
  missing: string[];
  /** Kickers and defenses. */
  uncovered: string[];
}

const SUFFIX = /^(jr|sr|ii|iii|iv|v)$/;
export const POSITION: Record<string, string> = { qb: "QB", rb: "RB", hb: "RB", fb: "RB", wr: "WR", te: "TE" };
/** Lineup spots, positions and statuses that sites print beside a name. */
const SPOT = /^(qb|rb|hb|fb|wr|te|flex|flx|superflex|super|sflex|sf|op|util|bench|bn|be|ir|res|taxi|starters?|roster)\d?$/;
/** Column titles, buttons and injuries. */
const NOISE = /^(move|player|notes?|news|proj|projected|pts|points|score|opp|opponent|status|action|add|drop|trade|empty|rank|avg|\d+(st|nd|rd|th)|\d+(am|pm)|knee|ankle|hamstring|shoulder|concussion|groin|calf|foot|toe|hip|back|quad|ribs?|wrist|hand|finger|elbow|illness|personal)$/;
const STATUS = /^(q|d|o|p|out|gtd|ir|pup|sus|dtd|questionable|doubtful|probable|bye|active|na|\d+)$/;
/** The opponent and the time of the game. */
const GAME = /^(vs|at|sun|mon|tue|wed|thu|fri|sat|am|pm|et)$/;
const UNCOVERED = /^(k|pk|dst|def|defense)\d?$/;
export const MAX_OPTIONS = 6;

/** Words without case, accents and punctuation. "A.J." is one word, and "Amon-Ra" is two. */
export const wordsOf = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f.'’‘`]/g, "")
    .toLowerCase()
    .replace(/\bd\/st\b/g, "dst")
    .replace(/\b(q\/)?w\/r(\/t)?(\/q)?\b/g, "flex")
    .replace(/@/g, " at ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

export const isSuffix = (word: string) => SUFFIX.test(word);
/** Everything after the first name, without spaces. "Amon-Ra" is one first name. */
export const lastName = (name: string) => wordsOf(name.trim().split(/\s+/).slice(1).join(" ")).filter((w) => !isSuffix(w)).join("");
const nameKey = (words: string[]) => words.filter((w, i) => i === 0 || !isSuffix(w)).join("");
const suffixOf = (words: string[]) => words.slice(1).find(isSuffix);

/** How many letters have to be changed, added or left out. */
export function edits(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
/** The same for typing, where two letters that changed places are one mistake. */
const slips = (a: string, b: string) => {
  const at = [...a].findIndex((letter, i) => letter !== b[i]);
  return at >= 0 && a.slice(0, at) + (a[at + 1] ?? "") + a[at] + a.slice(at + 2) === b ? 1 : edits(a, b);
};

interface Known { player: FantasyPlayer; key: string; suffix: string | undefined; initial: string; last: string }

/** Finds the players in a roster pasted from anywhere: a name a line, or separated by commas. */
export function readPasted(text: string, players: FantasyPlayer[]): PastedRoster {
  const known: Known[] = players.map((player) => {
    const words = wordsOf(player.player_name);
    const plain = words.filter((w, i) => i === 0 || !isSuffix(w));
    return { player, key: plain.join(""), suffix: suffixOf(words), initial: plain[0]?.[0] ?? "", last: lastName(player.player_name) };
  });
  /** Whoever a misspelled name comes closest to. What stands beside the name must not say that it is someone else. */
  const nearest = (words: string[], { team, position }: { team?: string; position?: string }) => {
    const name = words.join("");
    const last = words.slice(1).join("");
    let least = 3;
    let best: Known[] = [];
    for (const k of known) {
      if (position && k.player.position !== position) continue;
      const first = k.key.slice(0, -k.last.length);
      const sameTeam = team !== undefined && k.player.team === team;
      const off = !last ? (k.last.length >= 7 && (sameTeam || !team) ? slips(name, k.last) : 3)
        : name.startsWith(first) ? slips(name.slice(first.length), k.last)
        : words[0]!.length === 1 ? (sameTeam && words[0] === k.initial ? slips(last, k.last) : 3)
        : sameTeam ? slips(name, k.key) : 3;
      // Two wrong letters are only one mistake too many in a long name. Without the first name, one is all there is to go by.
      const most = !last || words[0]!.length === 1 || k.last.length < 5 || (team && !sameTeam) ? 1 : 2;
      if (off > most || off > least) continue;
      if (off < least) best = [];
      least = off;
      best.push(k);
    }
    return best;
  };
  const named = (words: string[]) => known.filter((k) => k.key === nameKey(words));
  const teams = new Map<string, string>(Object.entries(TEAM_ALIASES));
  for (const { team } of players) if (team) teams.set(team.toLowerCase(), team);

  interface Entry { text: string; words: string[]; team?: string; position?: string; uncovered: boolean }
  const entries: Entry[] = [];
  const before = (word: string) => teams.has(word) || SPOT.test(word) || UNCOVERED.test(word) || /^\d+$/.test(word);
  const after = (word: string) => before(word) || STATUS.test(word) || GAME.test(word) || NOISE.test(word);
  /** Learns from the word at `at`. The team after "vs" or "at" is the opponent, and so is the second of two teams. */
  const note = (entry: Entry, words: string[], at: number, first = false) => {
    const word = words[at]!;
    entry.position ??= POSITION[word.replace(/\d$/, "")];
    const team = /^(vs|at)$/.test(words[at - 1] ?? "") ? undefined : teams.get(word);
    entry.team = first ? (team ?? entry.team) : (entry.team ?? team);
    if (UNCOVERED.test(word)) entry.uncovered = true;
  };

  let above: Entry | undefined;
  for (const line of text.split(/[\n\r;]+/)) {
    let current: Entry | undefined;
    const all = wordsOf(line);
    // "QB - BUF" on its own line belongs to the name above it.
    if (above && !above.team && all.every(after) && all.some((w) => teams.has(w)) && all.some((w) => POSITION[w])) current = above;
    for (const part of line.split(/[,\t]+/)) {
      const words = wordsOf(part);
      if (words.length === 0) continue;
      if (!words.every((w) => after(w) || isSuffix(w))) {
        current = { text: part.trim(), words, uncovered: false };
        entries.push(current);
        above = current;
      } else if (current) {
        // A comma can also stand between a name and his team, so this belongs to the name before it.
        for (const at of words.keys()) note(current, words, at);
      } else if (words.some((w) => teams.has(w)) && words.some((w) => UNCOVERED.test(w))) {
        entries.push({ text: part.trim(), words, uncovered: true });
      }
    }
  }

  const result: PastedRoster = { found: [], read: [], unclear: [], missing: [], uncovered: [] };
  const add = (player: FantasyPlayer) => {
    if (!result.found.includes(player)) result.found.push(player);
  };
  const count = (words: string[]) => words.filter((w) => !isSuffix(w)).length;
  for (const entry of entries) {
    let words = entry.words;
    // "TE E. Higgins" isn't Tee Higgins.
    if (POSITION[words[0]!] && words[1]?.length === 1 && words.length > 2) {
      note(entry, words, 0);
      words = words.slice(1);
    }
    let hits = named(words);
    while (hits.length === 0 && words.length > 1 && after(words.at(-1)!)) {
      note(entry, words, words.length - 1, true);
      words = words.slice(0, -1);
      hits = named(words);
    }
    // The K of "K Williams" is his initial, not a kicker's spot.
    const isShort = (list: string[]) => known.some((k) => k.initial === list[0] && k.last === nameKey(list.slice(1)));
    while (hits.length === 0 && count(words) > (words[0] === "k" ? 2 : 1) && before(words[0]!) && !isShort(words)) {
      note(entry, words, 0);
      words = words.slice(1);
      hits = named(words);
    }

    const suffix = suffixOf(words);
    const tests = [
      (k: Known) => !entry.position || k.player.position === entry.position,
      (k: Known) => !entry.team || k.player.team === entry.team,
      (k: Known) => !suffix || k.suffix === suffix,
    ];
    const narrow = (list: Known[]) =>
      tests.reduce((left, test) => {
        const fewer = left.length > 1 ? left.filter(test) : left;
        return fewer.length > 0 ? fewer : left;
      }, list);

    hits = narrow(hits);
    // With another position and another team beside the name, it can be someone who isn't in the list.
    const otherPosition = (k: Known) => entry.position !== undefined && k.player.position !== entry.position;
    const otherTeam = (k: Known) => entry.team !== undefined && k.player.team !== entry.team;
    const namesake = (k: Known) => otherPosition(k) && otherTeam(k);
    if (hits.length === 1 && !namesake(hits[0]!)) {
      add(hits[0]!.player);
      // Players change teams, so he is probably meant, but the visitor should know who was added.
      if (otherPosition(hits[0]!) || otherTeam(hits[0]!)) result.read.push({ text: entry.text, player: hits[0]!.player });
      continue;
    }
    if (hits.length === 0 && entry.uncovered) {
      result.uncovered.push(entry.text);
      continue;
    }
    if (hits.length === 0) {
      const plain = words.filter((w, i) => i === 0 || !isSuffix(w));
      const last = plain.slice(1).join("");
      const initial = plain[0]!.length === 1;
      hits = narrow(known.filter((k) => (last ? k.last === last && k.initial === plain[0]![0] : k.last === plain[0])));
      const [only] = hits;
      // An initial, a last name and the right team can only be him. Anything less is for the visitor to say.
      if (initial && hits.length === 1 && only && entry.team === only.player.team) {
        add(only.player);
        result.read.push({ text: entry.text, player: only.player });
        continue;
      }
    }
    if (hits.length === 0) hits = nearest(words.filter((w, i) => i === 0 || !isSuffix(w)), entry);
    if (hits.length > 0 && hits.length <= MAX_OPTIONS) result.unclear.push({ text: entry.text, options: hits.map((k) => k.player) });
    else result.missing.push(entry.text);
  }
  return result;
}
