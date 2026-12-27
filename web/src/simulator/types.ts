/**
 * What the parts of the play simulator share.
 *
 * Places are in yards from where the ball is snapped: `x` downfield, towards the end zone the offense attacks, and `y` across the
 * field, with 0 in the middle and positive to the offense's right. A throw to the "left" therefore ends at a negative `y`.
 * Times are in seconds from the snap.
 */
export const HALF_WIDTH = 53.3 / 2;

export const ROUTES = [
  "SCREEN", "SWING", "QUICK OUT", "TEXAS/ANGLE", "SHALLOW CROSS/DRAG", "SLANT", "HITCH/CURL", "IN/DIG", "DEEP OUT", "WHEEL", "CORNER", "POST", "GO",
] as const;
export type Route = (typeof ROUTES)[number];

export const COVERAGES = ["COVER_0", "COVER_1", "COVER_2", "2_MAN", "COVER_3", "COVER_4", "COVER_6", "COVER_9"] as const;
export type Coverage = (typeof COVERAGES)[number];

export const SIDES = ["left", "middle", "right"] as const;
export type Side = (typeof SIDES)[number];

/** What the visitor can change. The completion chance uses all of it. */
export interface ThrowSetup {
  route: Route;
  /** Yards past the line of scrimmage where the ball was caught or would have been. */
  airYards: number;
  side: Side;
  coverage: Coverage;
  /** 3 to 7. */
  rushers: number;
  pressure: boolean;
  /** Seconds. */
  timeToThrow: number;
}

/** What the chance also uses, and stays as it was. */
export interface Situation {
  down: number;
  toGo: number;
  yardsToEndZone: number;
  outOfPocket: boolean;
  playAction: boolean;
}

/**
 * Where a man lined up. TE is beside the line, SL in the slot, WR outside and RB in the backfield, whatever he is on the roster. NB is a corner in the slot. Left and right
 * are as his own team sees it, so the left end is across from the right tackle.
 */
export const ROLES = ["QB", "LT", "LG", "C", "RG", "RT", "TE", "SL", "WR", "RB", "LDE", "LDT", "NT", "RDT", "RDE", "LB", "LCB", "RCB", "NB", "S"] as const;
export type Role = (typeof ROLES)[number];

/** Men of a defense who do much the same, so that one could play where another of them does. */
export type Unit = "corner" | "nickel" | "safety" | "backer" | "lineman";
export const unitOf = (role: Role): Unit => (role === "LCB" || role === "RCB" ? "corner" : role === "NB" ? "nickel" : role === "S" ? "safety" : role === "LB" ? "backer" : "lineman");

export interface Man {
  name: string;
  /** On the roster: QB, RB, FB, WR, TE, T, G, C, and DE, DT, NT, OLB, ILB, MLB, LB, CB, FS, SS, S, DB. */
  pos: string;
  number: number | null;
  /** In this very game, as far as the sources say. */
  role: Role;
}

/** How a passer's throws of one depth ended in a regular season. Incomplete ones are what is left. */
export type Tally = [throws: number, caught: number, touchdowns: number, picked: number];

/** A real pass. Who played, the setup, the situation and the result are real. Where everyone ran is not in the data. */
export interface Play {
  /** Game and play, such as "2025_15_DET_MIN-1234". */
  id: string;
  season: number;
  /** 19 and up are the playoffs. */
  week: number;
  offense: string;
  defense: string;
  home: string;
  quarter: number;
  /** Time left in the quarter, such as "12:44". */
  clock: string;
  /** Before the play, the offense's first. */
  score: [number, number];
  formation: "SHOTGUN" | "UNDER CENTER" | "PISTOL";
  /** How many defenders stood close in front of the offensive line, or null if nobody counted. */
  box: number | null;
  /** Eleven each. */
  attackers: Man[];
  defenders: Man[];
  /** Places in `attackers`. */
  passer: number;
  target: number;
  setup: ThrowSetup;
  situation: Situation;
  result: {
    complete: boolean;
    /** Gained in all, from the line of scrimmage. 0 when incomplete. */
    yards: number;
    touchdown: boolean;
    intercepted: boolean;
    /** Place in `defenders` of the man who intercepted it, or null. */
    interceptor: number | null;
    /** Whether an interception was run back for a touchdown. */
    returned: boolean;
    /** The offense's chance to win before the play, in percent, and how many points the play changed it by. */
    before: number;
    swing: number;
  };
  /** The passer's season: throws under 10 yards deep, from 10 to 19, and from 20 on. */
  passing: [Tally, Tally, Tally];
  /** The target's Next Gen Stats average for the season, or null if he had too few targets. */
  receiver: { separation: number; airYards: number; manShare: number } | null;
}

/** The three ways a throw can end, as shares that make 1. */
export interface Odds { caught: number; incomplete: number; picked: number }

/** One thing behind the chance: how many points of a hundred it adds, against an average throw. */
export interface Driver { key: string; label: string; points: number }

/** A patch of the field and the chance of a throw to it. Edges are in the same yards as everything else. */
export interface Zone { fromX: number; toX: number; fromY: number; toY: number; chance: number }

export interface Spot { x: number; y: number }
/** `heading` is the direction of running in radians: 0 is downfield, and positive turns to the offense's right. */
export interface Pose extends Spot { heading: number; /** Yards per second. */ speed: number }
/** `height` in yards. */
export interface BallPose extends Spot { height: number }
export interface Frame { attackers: Pose[]; defenders: Pose[]; ball: BallPose }

/** The most that the estimate of the space around the target can be. Beyond that it says little. */
export const MOST_SPACE = 5;
/** The estimate in words. It is a rough one, so in whole yards. */
export const spaceText = (yards: number) => (yards >= MOST_SPACE - 0.05 ? `${MOST_SPACE} yd or more` : yards < 0.75 ? "under 1 yd" : `about ${Math.round(yards)} yd`);

/** The whole simulated play. It doesn't change: other settings make a new one. */
export interface Simulation {
  /** When the ball leaves the hand, when it arrives, and when the picture ends. */
  release: number;
  arrival: number;
  end: number;
  /** Where the ball comes down. The target is there, except on a real interception: then the man who made it is. */
  spot: Spot;
  /** Whether the setup is that of the real play, which then ends as it really did. Otherwise the picture stops when the ball arrives, and `end` is `arrival`. */
  real: boolean;
  /** Place in `defenders` of the man closest to the target when the ball arrives. */
  nearest: number;
  /** Places in `defenders` of those who rush the passer. */
  rushing: number[];
  /** Any time from 0 to `end`. Cheap enough to call for every frame drawn. */
  at(time: number): Frame;
}

export type View = "broadcast" | "sideline" | "above";
/** What is drawn on the field besides the players. */
export interface Layers { zones: boolean; paths: boolean }
