/**
 * Deals the rounds of "Caught or picked?": npm run deal, after the plays, the chances or the movement have changed.
 *
 * Rounds at random would teach the wrong lesson. The simulator has the plays that swung their games the most, and a deep throw mostly does that when it is
 * caught. If catches and picks are made equally common, 22% of ours that go 30 yards or more are picked, but 88% of all real ones. So a season's plays are
 * shuffled, and then traded for one another until the odds hold. The same plays always give the same rounds.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "vite";

const WEB = resolve(import.meta.dirname, "..");
/** For each season. */
const ROUNDS = 20;
const PLAYS = 5;
const DEALT = ROUNDS * PLAYS;
/** Seconds until the ball leaves. Sooner there is nothing to see yet, and later it takes long. */
const THROWN = [1.2, 4.6];
/** Yards per second. From the throw on, everyone runs to where the real result needs him, and in some plays that is too far for a man. */
const TOP_SPEED = 10.5;

/**
 * What a visitor can go by: the odds, the depth, the down, and who leads. The odds alone wouldn't do. A pick on fourth down costs hardly more than any miss,
 * so the simulator has next to none, and every fourth down would be a catch.
 */
const CLUES = [
  ({ odds }) => Math.min(4, Math.floor(odds * 5)),
  ({ depth }) => Math.max(-1, Math.min(3, Math.floor(depth / 10))),
  ({ down }) => down,
  ({ lead, quarter }) => `${Math.sign(lead)} ${quarter >= 4 ? "late" : "early"}`,
];

const sum = (list, value) => list.reduce((total, one) => total + value(one), 0);
const picks = (plays) => sum(plays, (play) => play.picked);
/** How many someone gets who always goes by the odds, as the computer on the page does. */
const oddsRight = (plays) => sum(plays, (play) => Number(play.odds >= 0.5 === Boolean(play.picked)));
/** How many someone gets who only looks at how long the throw is. */
const depthRight = (plays) => sum(plays, (play) => Number(play.depth >= 10 === Boolean(play.picked)));
/** What happened was at least twice as likely as the other. */
const easy = (play) => Math.abs(play.picked - play.odds) <= 1 / 3;
const beyond = (value, low, high) => Math.max(0, low - value, value - high);
const inRounds = (plays) => Array.from({ length: ROUNDS }, (_, i) => plays.slice(i * PLAYS, (i + 1) * PLAYS));

/** How much is wrong with a season's deal, 0 if nothing is. The first hundred plays of the deck are its rounds, and the others stay out. */
function wrong(deck) {
  const dealt = deck.slice(0, DEALT);
  let faults = Math.abs(picks(dealt) - DEALT / 2);
  // Among plays with the same clue as many are picked as the odds say, give or take one.
  for (const clue of CLUES) {
    for (const same of Object.values(Object.groupBy(dealt, clue))) faults += beyond(picks(same) - sum(same, (play) => play.odds), -1, 1);
  }
  for (const round of inRounds(dealt)) {
    faults += 2 * PLAYS - new Set(round.map((play) => play.game)).size - new Set(round.map((play) => play.passer)).size;
    faults += beyond(picks(round), 1, PLAYS - 1);
    // An easy one to start with.
    faults += Number(!easy(round[0]));
    // And a deep one, because five short throws look alike.
    faults += Number(!round.some((play) => play.depth >= 15));
  }
  // Those who are new get a kind round, with catches and picks in it. The long throws are picked and the short ones caught, but for one at most. The computer
  // misses one as well, so it can be beaten.
  const first = dealt.slice(0, PLAYS);
  return faults + Math.abs(oddsRight(first) - (PLAYS - 1)) + beyond(depthRight(first), PLAYS - 1, PLAYS) + beyond(picks(first), 2, 3);
}
/** The first play that they see. The throw is long enough to watch it fly, and if there is such a one, somebody runs into an end zone with it. */
function opening(plays) {
  const good = plays.filter((play) => easy(play) && play.depth >= 15);
  return good.find((play) => play.touchdown) ?? good[0];
}

function deal(season, plays) {
  // Dice that fall the same way every time (the generator of Park and Miller).
  let seed = season;
  const dice = (sides) => { seed = (seed * 48271) % 2147483647; return seed % sides; };
  const deck = [...plays];
  const trade = (i, j) => { [deck[i], deck[j]] = [deck[j], deck[i]]; };
  // Sometimes it gets stuck where no trade helps. Then the deck is shuffled again.
  for (let shuffles = 0; shuffles < 20; shuffles++) {
    for (let i = deck.length - 1; i > 0; i--) trade(i, dice(i + 1));
    // This one stays where it is.
    trade(0, deck.indexOf(opening(deck)));
    let faults = wrong(deck);
    for (let tries = 0; tries < 30_000 && faults > 0; tries++) {
      const [i, j] = [1 + dice(DEALT - 1), 1 + dice(deck.length - 1)];
      trade(i, j);
      const now = wrong(deck);
      if (now > faults) trade(i, j);
      else faults = now;
    }
    if (faults === 0) return inRounds(deck);
  }
  throw new Error(`Found no good deal for ${season}. Are there enough picks?`);
}

function fastest({ at, end }) {
  const step = 0.05;
  const men = (time) => { const { attackers, defenders } = at(time); return [...attackers, ...defenders]; };
  let [most, before] = [0, men(0)];
  for (let time = step; time <= end; time += step) {
    const now = men(time);
    most = Math.max(most, ...now.map((man, i) => Math.hypot(man.x - before[i].x, man.y - before[i].y) / step));
    before = now;
  }
  return most;
}

// The model and the movement are in TypeScript, which Vite can load. It leaves out the settings and packages of the page, so as not to disturb an `npm run dev`.
const vite = await createServer({ root: WEB, configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true }, appType: "custom" });
const { loadPlays, pickedOfHalf, SEASONS } = await vite.ssrLoadModule("/src/simulator/model.ts");
const { guessing } = await vite.ssrLoadModule("/src/simulator/guess.ts");

const seasons = [];
for (const season of SEASONS) {
  const plays = (await loadPlays(season)).filter(({ setup, result }) => (result.complete || result.intercepted) && beyond(setup.timeToThrow, ...THROWN) === 0);
  const smooth = plays.filter((play) => fastest(guessing(play).answer) <= TOP_SPEED);
  // What the rules above look at. `odds` is the chance that a throw like this was picked rather than caught, if both are as common.
  seasons.push(deal(season, smooth.map(({ id, attackers, passer, setup, situation, quarter, score, result }) => ({
    id, game: id.split("-")[0], passer: attackers[passer].name, picked: Number(result.intercepted), touchdown: result.touchdown || result.returned,
    odds: pickedOfHalf(setup, situation), depth: setup.airYards, down: situation.down, quarter, lead: score[0] - score[1],
  }))));
  console.log(`${season}: dealt ${DEALT} of ${smooth.length} plays. ${plays.length - smooth.length} more need someone to run too fast.`);
}
await vite.close();

// The seasons take turns, the newest first.
const rounds = Array.from({ length: ROUNDS }, (_, i) => seasons.map((season) => season[i])).flat();
console.log(`${rounds.length} rounds. Going by the odds is right on ${((100 * oddsRight(rounds.flat())) / (rounds.length * PLAYS)).toFixed(1)}% of the plays.`);
writeFileSync(resolve(WEB, "src/simulator/data/rounds.json"), `[\n${rounds.map((round) => JSON.stringify(round.map((play) => play.id))).join(",\n")}\n]\n`);
