import model from "./data/model.json";
import {
  type Coverage, COVERAGES, type Driver, HALF_WIDTH, MOST_SPACE, type Odds, type Play, type Route, SIDES, type Side, type Situation, type ThrowSetup, type Zone,
} from "./types";

/**
 * The chance of a completion, from a logistic regression on real throws. scripts/build_simulator.py fits and tests it, and writes the weights.
 * What a setup adds up to has to be the same here as there: `features` is a copy of the one in that script.
 */

export const ROUTE_NAMES: Record<Route, string> = {
  "SCREEN": "Screen", "SWING": "Swing", "QUICK OUT": "Quick out", "TEXAS/ANGLE": "Angle", "SHALLOW CROSS/DRAG": "Shallow cross", "SLANT": "Slant", "HITCH/CURL": "Curl",
  "IN/DIG": "Dig", "DEEP OUT": "Deep out", "WHEEL": "Wheel", "CORNER": "Corner", "POST": "Post", "GO": "Go",
};
export const COVERAGE_NAMES: Record<Coverage, string> = {
  COVER_0: "Cover 0 man", COVER_1: "Cover 1 man", COVER_2: "Cover 2 zone", "2_MAN": "Cover 2 man", COVER_3: "Cover 3 zone", COVER_4: "Cover 4 zone",
  COVER_6: "Cover 6 zone", COVER_9: "Cover 9 zone",
};
const MAN: readonly Coverage[] = ["COVER_0", "COVER_1", "2_MAN"];
/** Whether each defender follows a man, rather than guarding a part of the field. */
export const isMan = (coverage: Coverage) => MAN.includes(coverage);

export const SEASONS: number[] = model.seasons;
const files = import.meta.glob<Play[]>("./data/plays-*.json", { import: "default" });
/** The plays of a season: a dozen for each offense, those that changed its chance to win the most. */
export const loadPlays = async (season: number): Promise<Play[]> => files[`./data/plays-${season}.json`]!();

/** What the model said about seasons it had not seen, against what happened there. */
export const ACCURACY = model.accuracy;

type Group = keyof typeof model.groups;
const GROUPS = Object.keys(model.groups) as Group[];
const LABELS: Record<Group, string> = {
  depth: "Throw depth", side: "Side of the field", route: "Route", coverage: "Coverage", rush: "Pass rush", time: "Time to throw", situation: "Situation",
};
const weights = (group: Group) => model.groups[group].weights as Record<string, number>;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const over = (value: number, limit: number) => Math.max(0, value - limit);
const chanceOf = (total: number) => 1 / (1 + Math.exp(-total));

function features(setup: ThrowSetup, situation: Situation): Record<string, number> {
  const { route, airYards, side, coverage, pressure } = setup;
  const goal = situation.yardsToEndZone;
  // Play-by-play measures a throw into the end zone to the goal line, however deep it was.
  const depth = Math.min(clamp(airYards, -8, 50), goal);
  const short = goal - airYards;
  const time = clamp(setup.timeToThrow, 1, 6);
  const ahead = clamp(depth, 0, 20) / 10;
  const usual = model.routes[route];
  return {
    depth, ...Object.fromEntries(model.knots.map((knot) => [`depth>${knot}`, over(depth, knot)])),
    [`${route} depth`]: depth - usual.mean, [`${route} far`]: over(depth, usual.far),
    "past sticks": Number(airYards >= situation.toGo), "near goal": short > 0 ? over(4, short) : 0, "end zone": Number(short <= 0),
    middle: Number(side === "middle"), [route]: 1, [coverage]: 1,
    pressure: Number(pressure), "pressure ahead": Number(pressure) * clamp(depth, 0, 15), rushers: clamp(setup.rushers, 3, 7) - 4,
    time: time - 2.6, "time>4": over(time, 4), "time ahead": (time - 2.6) * ahead, "time>4 ahead": over(time, 4) * ahead,
    "out of pocket": Number(situation.outOfPocket), "play action": Number(situation.playAction), "late down": Number(situation.down >= 3), "red zone": over(20, goal),
  };
}

const weigh = (by: Record<string, number>, values: Record<string, number>) => Object.entries(by).reduce((sum, [name, weight]) => sum + weight * (values[name] ?? 0), 0);

/** What each group adds. All of them and the constant make the chance. */
function parts(setup: ThrowSetup, situation: Situation): Record<Group, number> {
  const values = features(setup, situation);
  return Object.fromEntries(GROUPS.map((group) => [group, weigh(weights(group), values)])) as Record<Group, number>;
}
const total = (added: Record<Group, number>) => GROUPS.reduce((sum, group) => sum + added[group], model.constant);

/** From 0 to 1. */
export const completionChance = (setup: ThrowSetup, situation: Situation): number => chanceOf(total(parts(setup, situation)));

/** How the throw can end. How many of those that aren't caught are picked comes from a second regression on the same features. */
export function odds(setup: ThrowSetup, situation: Situation): Odds {
  const caught = completionChance(setup, situation);
  const picked = (1 - caught) * chanceOf(model.picked.constant + weigh(model.picked.weights, features(setup, situation)));
  return { caught, incomplete: 1 - caught - picked, picked };
}

/** The chance that the throw was picked, for someone who knows that it was caught or picked and that either is as common, as in the guessing game. */
export function pickedOfHalf(setup: ThrowSetup, situation: Situation): number {
  const { caught, picked } = odds(setup, situation);
  const [a, b] = [caught / model.rates.caught, picked / model.rates.picked];
  return b / (a + b);
}

/** Of a hundred real catches, how many were easier than one of this throw. */
export const harderThan = (setup: ThrowSetup, situation: Situation): number => {
  const chance = 100 * completionChance(setup, situation);
  return Math.min(99, 100 - model.catches.filter((other) => other <= chance).length);
};

const DEPTHS = ["under 10 yd", "10 to 19 yd", "20+ yd"];
/** What the passer's throws of about this depth came to in that regular season. */
export function passerRecord({ passing }: Play, airYards: number): { depth: string; throws: number; caught: number; touchdowns: number; picked: number } {
  const band = Number(airYards >= 10) + Number(airYards >= 20);
  const [throws, caught, touchdowns, picked] = passing[band]!;
  return { depth: DEPTHS[band]!, throws, caught, touchdowns, picked };
}

/** On how many of a hundred passes the defense played the coverage in that regular season, and all of the league. */
export function coverageHabit({ season, defense }: Play, coverage: Coverage): { team: number; league: number } {
  const shares = (model.coverages as Record<string, Record<string, number[]>>)[season]!;
  const at = COVERAGES.indexOf(coverage);
  return { team: shares[defense]![at]!, league: shares.NFL![at]! };
}

/** What moves the chance, each against the average throw with everything else as it is. The biggest comes first. */
export function drivers(setup: ThrowSetup, situation: Situation): Driver[] {
  const added = parts(setup, situation);
  const all = total(added);
  return GROUPS
    .map((key) => ({ key, label: LABELS[key], points: 100 * (chanceOf(all) - chanceOf(all - added[key] + model.groups[key].average)) }))
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
}

/** The depths at which a route is really thrown, but for the odd one, in whole yards. */
export const depthRange = (route: Route): [number, number] => [model.routes[route].from, model.routes[route].to];

/** The setup with a depth that goes with its route and ends at the goal line, which is where the data stops counting. */
export function fitSetup(setup: ThrowSetup, situation: Situation): ThrowSetup {
  const [from, to] = depthRange(setup.route);
  return { ...setup, airYards: Math.min(clamp(setup.airYards, from, to), situation.yardsToEndZone) };
}

const THIRD = HALF_WIDTH / 3;
const EDGES: Record<Side, [number, number]> = { left: [-HALF_WIDTH, -THIRD], middle: [-THIRD, THIRD], right: [THIRD, HALF_WIDTH] };

/**
 * The chance of the same throw all over where its route goes. The end zone is one patch, as the data doesn't say how deep in it a throw was. The other
 * patches stand for their middle, but the row the ball goes to stands for the depth of this throw, so that the field and the page say the same.
 */
export function zones(setup: ThrowSetup, situation: Situation): Zone[] {
  const [from, to] = depthRange(setup.route);
  const goal = situation.yardsToEndZone;
  const strips: [number, number][] = [];
  for (let x = Math.floor(from / 5) * 5; x < Math.min(to, goal); x += 5) strips.push([x, Math.min(x + 5, goal)]);
  if (to >= goal) strips.push([goal, goal + 10]);
  const own = strips.findLast(([fromX]) => fromX <= setup.airYards) ?? strips[0];
  return strips.flatMap((strip) => SIDES.map((side) => {
    const [fromX, toX] = strip;
    const airYards = strip === own ? setup.airYards : fromX >= goal ? goal : clamp((fromX + toX) / 2, from, to);
    return { fromX, toX, fromY: EDGES[side][0], toY: EDGES[side][1], chance: completionChance({ ...setup, side, airYards }, situation) };
  }));
}

/** How little two throws have in common. The route counts the most, and five yards as much as the other side of the field. */
const apart = (a: ThrowSetup, b: ThrowSetup) =>
  Number(a.route !== b.route) * 3 + Math.abs(a.airYards - b.airYards) / 5 + Number(a.side !== b.side)
  + Number(isMan(a.coverage) !== isMan(b.coverage)) + Number(a.coverage !== b.coverage) / 2
  + Number(a.pressure !== b.pressure) + Math.abs(a.timeToThrow - b.timeToThrow) / 2 + Math.abs(a.rushers - b.rushers) / 4;

/** The real plays most like this setup, without the play itself. */
export const similarPlays = (play: Play, setup: ThrowSetup, plays: Play[], count: number): Play[] =>
  plays.filter((other) => other.id !== play.id).map((other) => ({ other, far: apart(setup, other.setup) }))
    .sort((a, b) => a.far - b.far).slice(0, count).map(({ other }) => other);

/** Below this a share says more about luck than about the throw. */
const ENOUGH = 25;
/**
 * Real throws of about the same depth to the same side, against man or zone alike, and with or without pressure alike. Those into the end zone are
 * only compared with each other. `gain` is the yards each catch gained on average. Null if there are too few.
 */
export function realThrows({ airYards, side, coverage, pressure }: ThrowSetup, situation: Situation): { throws: number; completed: number; gain: number } | null {
  const { bands, endZoneBands, throws: table } = model.real;
  const past = (edges: number[]) => edges.filter((edge) => airYards >= edge).length;
  const band = airYards >= situation.yardsToEndZone ? bands.length + 1 + past(endZoneBands) : past(bands);
  const [throws, completed, gain] = table[band]![SIDES.indexOf(side)]![Number(isMan(coverage))]![Number(pressure)]! as [number, number, number];
  return throws < ENOUGH ? null : { throws, completed, gain };
}

/**
 * Yards between the target and the nearest defender when the ball arrives, for the simulation to show. An estimate: his average of the season, moved by
 * how much this throw differs from his usual ones. It plays no part in the chance.
 */
export function estimatedSeparation(play: Play, setup: ThrowSetup): number {
  const { behind, short, deep, man, usual, league } = model.separation;
  const his = play.receiver ?? league;
  const yards = setup.airYards;
  const depth = behind * Math.min(yards, 0) + short * clamp(yards, 0, 10) + deep * over(yards, 10);
  const change = depth - (usual[0]! + usual[1]! * his.airYards) + man * (Number(isMan(setup.coverage)) - his.manShare);
  return clamp(his.separation + change, 0.5, MOST_SPACE);
}
