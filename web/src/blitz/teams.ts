import { FULL_NAMES, NICKNAMES, fitOf } from "../teams";

export interface Team { name: string; league: string }

/** The other leagues that Blitz can look up. Each team is its code on ESPN, then its name. */
const OTHERS: Record<string, string[]> = {
  NBA: [
    "ATL Atlanta Hawks", "BOS Boston Celtics", "BKN Brooklyn Nets", "CHA Charlotte Hornets", "CHI Chicago Bulls", "CLE Cleveland Cavaliers",
    "DAL Dallas Mavericks", "DEN Denver Nuggets", "DET Detroit Pistons", "GSW Golden State Warriors", "HOU Houston Rockets",
    "IND Indiana Pacers", "LAC LA Clippers", "LAL Los Angeles Lakers", "MEM Memphis Grizzlies", "MIA Miami Heat", "MIL Milwaukee Bucks",
    "MIN Minnesota Timberwolves", "NOP New Orleans Pelicans", "NYK New York Knicks", "OKC Oklahoma City Thunder", "ORL Orlando Magic",
    "PHI Philadelphia 76ers", "PHX Phoenix Suns", "POR Portland Trail Blazers", "SAC Sacramento Kings", "SAS San Antonio Spurs",
    "TOR Toronto Raptors", "UTA Utah Jazz", "WAS Washington Wizards",
  ],
  MLB: [
    "ARI Arizona Diamondbacks", "ATH Athletics", "ATL Atlanta Braves", "BAL Baltimore Orioles", "BOS Boston Red Sox", "CHC Chicago Cubs",
    "CHW Chicago White Sox", "CIN Cincinnati Reds", "CLE Cleveland Guardians", "COL Colorado Rockies", "DET Detroit Tigers",
    "HOU Houston Astros", "KC Kansas City Royals", "LAA Los Angeles Angels", "LAD Los Angeles Dodgers", "MIA Miami Marlins",
    "MIL Milwaukee Brewers", "MIN Minnesota Twins", "NYM New York Mets", "NYY New York Yankees", "PHI Philadelphia Phillies",
    "PIT Pittsburgh Pirates", "SD San Diego Padres", "SF San Francisco Giants", "SEA Seattle Mariners", "STL St. Louis Cardinals",
    "TB Tampa Bay Rays", "TEX Texas Rangers", "TOR Toronto Blue Jays", "WSH Washington Nationals",
  ],
  NHL: [
    "ANA Anaheim Ducks", "BOS Boston Bruins", "BUF Buffalo Sabres", "CGY Calgary Flames", "CAR Carolina Hurricanes",
    "CHI Chicago Blackhawks", "COL Colorado Avalanche", "CBJ Columbus Blue Jackets", "DAL Dallas Stars", "DET Detroit Red Wings",
    "EDM Edmonton Oilers", "FLA Florida Panthers", "LAK Los Angeles Kings", "MIN Minnesota Wild", "MTL Montreal Canadiens",
    "NSH Nashville Predators", "NJD New Jersey Devils", "NYI New York Islanders", "NYR New York Rangers", "OTT Ottawa Senators",
    "PHI Philadelphia Flyers", "PIT Pittsburgh Penguins", "SJS San Jose Sharks", "SEA Seattle Kraken", "STL St. Louis Blues",
    "TBL Tampa Bay Lightning", "TOR Toronto Maple Leafs", "UTA Utah Mammoth", "VAN Vancouver Canucks", "VGK Vegas Golden Knights",
    "WSH Washington Capitals", "WPG Winnipeg Jets",
  ],
  WNBA: [
    "ATL Atlanta Dream", "CHI Chicago Sky", "CON Connecticut Sun", "DAL Dallas Wings", "GSV Golden State Valkyries", "IND Indiana Fever",
    "LVA Las Vegas Aces", "LAS Los Angeles Sparks", "MIN Minnesota Lynx", "NYL New York Liberty", "PHX Phoenix Mercury",
    "POR Portland Fire", "SEA Seattle Storm", "TOR Toronto Tempo", "WAS Washington Mystics",
  ],
};

/** What fans call them. "Sox" stays out, because it is in both names. */
const SHORT_FORMS: Record<string, string[]> = {
  "Los Angeles Chargers": ["bolts"], "Tampa Bay Lightning": ["bolts"], "Arizona Cardinals": ["cards"], "St. Louis Cardinals": ["cards"],
  "Philadelphia 76ers": ["sixers"], "Golden State Warriors": ["dubs"], "Cleveland Cavaliers": ["cavs"], "Dallas Mavericks": ["mavs"],
  "Minnesota Timberwolves": ["wolves", "t-wolves"], "New York Yankees": ["yanks"], "Arizona Diamondbacks": ["dbacks", "d-backs"],
  "Toronto Blue Jays": ["jays"], "Washington Nationals": ["nats"], "Montreal Canadiens": ["habs"], "Washington Capitals": ["caps"],
  "Colorado Avalanche": ["avs"], "Nashville Predators": ["preds"], "New York Islanders": ["isles"], "Carolina Hurricanes": ["canes"],
};

const NFL = Object.entries(FULL_NAMES).map(([code, name]) => ({ code, name, league: "NFL", nickname: NICKNAMES[code]!.toLowerCase() }));
const REST = Object.entries(OTHERS).flatMap(([league, teams]) => teams.map((team) => {
  const [code, ...words] = team.split(" ");
  return { code: code!, name: words.join(" "), league, nickname: words.at(-1)!.toLowerCase() };
}));

/** How many letters have to change to get from one word to the other. Two letters the wrong way round count as one. */
function distance(a: string, b: string): number {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? rows[i - 2]![j - 2]! + 1 : Infinity;
      row.push(Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), swapped));
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}

/** Teams that fit what was typed, the best first. Only when none does, those that a typing mistake could have meant. */
export function findTeams(typed: string, without: string[] = [], most = 6): Team[] {
  const query = typed.trim().toLowerCase().replace(/\s+/g, " ");
  if (!query) return [];
  const open = [...NFL, ...REST].filter((team) => !without.includes(team.name));
  const best = (scores: { team: Team; score: number | null }[]) =>
    scores
      .flatMap(({ team: { name, league }, score }) => (score === null ? [] : [{ name, league, score }]))
      .sort((a, b) => a.score - b.score)
      .slice(0, most)
      .map(({ name, league }) => ({ name, league }));

  const fitting = best(open.map((team) => {
    const name = team.name.toLowerCase();
    const score = team.code.toLowerCase() === query || team.nickname === query || name === query || SHORT_FORMS[team.name]?.includes(query) ? 0
      : team.nickname.startsWith(query) || name.startsWith(query) ? 1
      : name.includes(query) ? 2
      // Knows more short forms, such as Niners and Bucs.
      : team.league === "NFL" && fitOf({ player_id: "", player_name: "", team: team.code }, query) !== null ? 3
      : null;
    return { team, score };
  }));
  if (fitting.length > 0 || query.length < 3) return fitting;

  const allowed = query.length <= 4 ? 1 : 2;
  return best(open.map((team) => {
    const words = team.name.toLowerCase().split(" ");
    // Every ending of the name, such as "kansas city chiefs", "city chiefs" and "chiefs", whole or as far as the query goes.
    const parts = words.map((_, i) => words.slice(i).join(" ")).concat(words);
    const score = Math.min(...parts.flatMap((part) => [distance(query, part), distance(query, part.slice(0, query.length)) + 0.5]));
    return { team, score: score <= allowed + 0.5 ? score : null };
  }));
}
