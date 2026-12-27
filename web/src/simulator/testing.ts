import type { Play, Tally } from "./types";

/** For tests: a real play, except for the receiver's averages. */
export const PLAY: Play = {
  "id": "2025_11_GB_NYG-3651",
  "season": 2025,
  "week": 11,
  "offense": "GB",
  "defense": "NYG",
  "home": "NYG",
  "quarter": 4,
  "clock": "05:56",
  "score": [
    19,
    20
  ],
  "formation": "SHOTGUN",
  "box": 6,
  "attackers": [
    {
      "name": "Aaron Banks",
      "pos": "G",
      "number": 65,
      "role": "LG"
    },
    {
      "name": "Sean Rhyan",
      "pos": "G",
      "number": 75,
      "role": "C"
    },
    {
      "name": "Jordan Morgan",
      "pos": "G",
      "number": 77,
      "role": "RG"
    },
    {
      "name": "Jordan Love",
      "pos": "QB",
      "number": 10,
      "role": "QB"
    },
    {
      "name": "Chris Brooks",
      "pos": "RB",
      "number": 30,
      "role": "RB"
    },
    {
      "name": "Zach Tom",
      "pos": "T",
      "number": 50,
      "role": "RT"
    },
    {
      "name": "Rasheed Walker",
      "pos": "T",
      "number": 63,
      "role": "LT"
    },
    {
      "name": "Josh Whyle",
      "pos": "TE",
      "number": 81,
      "role": "TE"
    },
    {
      "name": "Christian Watson",
      "pos": "WR",
      "number": 9,
      "role": "WR"
    },
    {
      "name": "Dontayvion Wicks",
      "pos": "WR",
      "number": 13,
      "role": "WR"
    },
    {
      "name": "Savion Williams",
      "pos": "WR",
      "number": 83,
      "role": "TE"
    }
  ],
  "defenders": [
    {
      "name": "Cordale Flott",
      "pos": "CB",
      "number": 28,
      "role": "RCB"
    },
    {
      "name": "Nic Jones",
      "pos": "CB",
      "number": 31,
      "role": "NB"
    },
    {
      "name": "Korie Black",
      "pos": "CB",
      "number": 38,
      "role": "LCB"
    },
    {
      "name": "Darius Alexander",
      "pos": "DT",
      "number": 91,
      "role": "RDT"
    },
    {
      "name": "Jevon Holland",
      "pos": "FS",
      "number": 8,
      "role": "S"
    },
    {
      "name": "Bobby Okereke",
      "pos": "ILB",
      "number": 58,
      "role": "LB"
    },
    {
      "name": "Demetrius Flannigan-Fowles",
      "pos": "ILB",
      "number": 33,
      "role": "LB"
    },
    {
      "name": "Dexter Lawrence",
      "pos": "NT",
      "number": 97,
      "role": "LDT"
    },
    {
      "name": "Brian Burns",
      "pos": "OLB",
      "number": 0,
      "role": "LDE"
    },
    {
      "name": "Abdul Carter",
      "pos": "OLB",
      "number": 51,
      "role": "RDE"
    },
    {
      "name": "Dane Belton",
      "pos": "SS",
      "number": 24,
      "role": "S"
    }
  ],
  "passer": 3,
  "target": 10,
  "setup": {
    "route": "CORNER",
    "airYards": 33,
    "side": "left",
    "coverage": "COVER_4",
    "rushers": 5,
    "pressure": true,
    "timeToThrow": 5.6
  },
  "situation": {
    "down": 3,
    "toGo": 10,
    "yardsToEndZone": 53,
    "outOfPocket": false,
    "playAction": false
  },
  "result": {
    "complete": true,
    "yards": 33,
    "touchdown": false,
    "intercepted": false,
    "interceptor": null,
    "returned": false,
    "before": 42,
    "swing": 21.6
  },
  "passing": [
    [270, 203, 14, 2],
    [106, 62, 5, 2],
    [62, 26, 4, 2]
  ],
  "receiver": {
    "separation": 2.8,
    "airYards": 11.2,
    "manShare": 0.31
  }
};

/** The same play, but it ended the other way: a catch was picked by a corner, and a pick was caught for a few yards. The passer's season then counts it as that. */
export const turned = (play: Play): Play => {
  const { result, setup, week, defenders, passing } = play;
  const now = result.intercepted ? 1 : -1;
  const depth = Number(setup.airYards >= 10) + Number(setup.airYards >= 20);
  const [short, middle, deep] = passing.map(([throws, caught, touchdowns, picked], i): Tally => (i === depth && week <= 18 ? [throws, caught + now, touchdowns, picked - now] : [throws, caught, touchdowns, picked]));
  return {
    ...play, passing: [short!, middle!, deep!],
    result: result.intercepted
      ? { ...result, complete: true, yards: setup.airYards + 3, intercepted: false, interceptor: null, returned: false, swing: 21 }
      : { ...result, complete: false, yards: 0, touchdown: false, intercepted: true, interceptor: defenders.findIndex(({ role }) => role === "RCB" || role === "LCB"), swing: -21 },
  };
};
