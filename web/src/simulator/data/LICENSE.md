# Where this data comes from

`scripts/build_simulator.py` makes the files in this folder, and `web/scripts/deal-rounds.mjs` makes `rounds.json` from them. There is no player tracking data in them: no places, speeds or paths of anyone.

| Source | Licence | Used for |
| --- | --- | --- |
| FTN Data via nflverse: [participation and FTN charting](https://github.com/nflverse/nflverse-data/releases), 2023 to 2025 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | Who was on the field, how many of them in the backfield and in the box, formation, route, coverage, rushers, pressure, time to throw, play action, out of the pocket, and how often each defense plays each coverage |
| [nflverse play-by-play](https://github.com/nflverse/nflverse-data/releases), 2023 to 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Depth, side and result of each throw, the moment in the game, the chance to win before it and the change, and each passer's regular season |
| [Next Gen Stats receiving averages](https://github.com/nflverse/nflverse-data/releases), by way of nflverse | As published by the NFL | A receiver's average separation and depth |
| [Weekly rosters](https://github.com/nflverse/nflverse-data/releases) with the position Next Gen Stats had a man in for a game, by way of nflverse, 2023 to 2025 | As published by the NFL | Everyone's `role`, such as slot corner |
| [Depth charts](https://github.com/nflverse/nflverse-data/releases) of the clubs, and for 2025 of ESPN, by way of nflverse | As published by them | Which side a man plays on, also in his `role` |

What was changed: the sources were joined play by play. Throws without a target or a known route or coverage were left out, and so were throwaways, spikes and two-point tries.
The passers' records and how often a defense plays a coverage count all passes of the regular season but spikes and two-point tries.
`plays-*.json` holds a selection of about a dozen throws for each offense and season, with the passer's record of that season. `model.json` holds the weights of two models that were fitted to all throws,
for the chance of a catch and of a pick, how they did in their tests, counts of similar throws, how hard catches are, and how many of a hundred passes each defense plays each coverage on.
`checks.json` holds a few throws to test the models with. `rounds.json` lists plays for the guessing game.

Because the FTN data is shared alike, the files in this folder are too: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), with credit to **FTN Data via nflverse**.

That does not cover what comes from Next Gen Stats, which belongs to the NFL and is not ours to license: `receiver.separation` and `receiver.airYards` in `plays-*.json`,
and `separation` in `model.json`, which was worked out from them. Nor does it cover the positions behind each `role`. It does not extend to the code of the app either.
