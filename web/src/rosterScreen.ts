import type { FantasyPlayer } from "./fantasy";
import { isSuffix, lastName, MAX_OPTIONS, POSITION, TEAM_ALIASES, wordsOf, type Unclear } from "./rosterText";

export interface ReadRoster { found: FantasyPlayer[]; unclear: Unclear[] }

interface Word { text: string; line: number }
interface Known { player: FantasyPlayer; full: string; short: string }

/** The longest name, as in "Amon Ra St Brown", with something to spare for spaces that aren't there. */
const MAX_WORDS = 6;
/** Letters that are easy to take for each other become the same one. */
const alike = (text: string) => text.replace(/[1i|]/g, "l").replace(/0/g, "o").replace(/5/g, "s").replace(/8/g, "b");

/** Whether at most `most` letters have to be changed, added or left out. */
function near(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]! <= most;
}

/**
 * Finds the players in the text of a screenshot. Between their names stand scores, times and buttons, and some letters are read
 * wrong, so this looks for the players it knows and passes over everything else.
 */
export function readScreen(text: string, players: FantasyPlayer[]): ReadRoster {
  const known: Known[] = players.map((player) => {
    const words = wordsOf(player.player_name).filter((w, i) => i === 0 || !isSuffix(w));
    return { player, full: alike(words.join("")), short: alike(words[0]![0]! + lastName(player.player_name)) };
  });
  const teams = new Map<string, string>(Object.entries(TEAM_ALIASES));
  for (const { team } of players) if (team) teams.set(team.toLowerCase(), team);

  const words: Word[] = text
    .split(/[\n\r]+/)
    // Scores can stand between a first name and the last name below it.
    .map((line) => wordsOf(line).filter((word) => !/^\d+$/.test(word)))
    .filter((line) => line.length > 0)
    .flatMap((line, number) => line.map((word) => ({ text: word, line: number })));
  const taken = new Set<number>();
  const hits: { at: number; options: FantasyPlayer[]; text: string }[] = [];

  /** The team and position beside a name or just below it. The team after "vs" or "at" is the opponent. */
  function beside(from: number, to: number) {
    let team: string | undefined;
    let position: string | undefined;
    for (let i = to; i < words.length && words[i]!.line <= words[from]!.line + 2 && !taken.has(i); i++) {
      const word = words[i]!.text;
      if (!/^(vs|at)$/.test(words[i - 1]!.text)) team ??= teams.get(word);
      position ??= POSITION[word] ?? (/^(k|pk|dst|def)$/.test(word) ? "K" : undefined);
    }
    // Some apps put the position in front.
    for (let i = from - 1; i >= 0 && words[i]!.line === words[from]!.line && !taken.has(i); i--) position ??= POSITION[words[i]!.text.replace(/\d$/, "")];
    return { team, position };
  }

  type Around = ReturnType<typeof beside>;
  function pass(match: (joined: string, count: number, around: () => Around) => Known[], lines = 1) {
    for (let at = 0; at < words.length; at++) {
      for (let size = MAX_WORDS; size >= 1; size--) {
        const span = words.slice(at, at + size);
        if (span.length < size || span.at(-1)!.line - span[0]!.line !== lines - 1) continue;
        if (span.some((_, i) => taken.has(at + i))) continue;
        // "TE E. Higgins" isn't Tee Higgins.
        if (size > 1 && POSITION[span[0]!.text]) continue;
        const around = () => beside(at, at + size);
        const options = match(alike(span.map((w) => w.text).join("")), size, around);
        if (options.length === 0) continue;
        const { team, position } = around();
        const narrow = (list: Known[], test: (k: Known) => boolean) => (list.length > 1 && list.some(test) ? list.filter(test) : list);
        const left = narrow(narrow(options, (k) => k.player.team === team), (k) => k.player.position === position);
        hits.push({ at, options: left.map((k) => k.player), text: span.map((w) => w.text).join(" ") });
        for (let i = 0; i < size; i++) taken.add(at + i);
        break;
      }
    }
  }

  // The surest first, so that a guess never takes the words of a name that is there in full.
  pass((joined) => known.filter((k) => k.full === joined));
  pass((joined) => known.filter((k) => k.full === joined), 2);
  pass((joined, _, around) => {
    // "C. Williams" is one letter from C.J. Williams, but it is an initial and a last name, which come next.
    if (joined.length < 8 || known.some((k) => k.short === joined)) return [];
    const { position } = around();
    return known.filter((k) => (!position || k.player.position === position) && near(k.full, joined, joined.length < 12 ? 1 : 2));
  });
  pass((joined, count, around) => {
    if (joined.length < 4) return [];
    const { team, position } = around();
    if (position === "K") return [];
    const options = known.filter((k) => k.short === joined);
    // Someone else can have this initial and last name, so what stands beside it must not say so.
    const agree = options.filter((k) => (!team || k.player.team === team) && (!position || k.player.position === position));
    // "Chill" is also C. Hill without its space.
    return count > 1 || team ? agree : [];
  });
  pass((joined, _, around) => {
    if (joined.length < 6) return [];
    const { team, position } = around();
    return known.filter((k) => k.player.team === team && (!position || k.player.position === position) && near(k.short, joined, 1));
  });

  hits.sort((a, b) => a.at - b.at);
  const found = new Set(hits.flatMap((hit) => (hit.options.length === 1 ? hit.options : [])));
  const unclear = hits
    .filter((hit) => hit.options.length > 1 && hit.options.length <= MAX_OPTIONS && !hit.options.some((p) => found.has(p)))
    .map(({ text: written, options }) => ({ text: written, options }));
  return { found: [...found], unclear };
}
