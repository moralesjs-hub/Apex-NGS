# Where this data comes from

`scripts/build_simulator.py` makes every file in this folder. Nothing here comes from NFL player tracking.

| Source | Licence | Used for |
| --- | --- | --- |
| FTN Data via nflverse: [participation and FTN charting](https://github.com/nflverse/nflverse-data/releases), 2023 to 2025 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | Who was on the field, formation, route, coverage, rushers, pressure, time to throw, play action, out of the pocket |
| [nflverse play-by-play](https://github.com/nflverse/nflverse-data/releases), 2023 to 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Depth, side and result of each throw, the moment in the game, and the change in the chance to win |
| [Next Gen Stats receiving averages](https://github.com/nflverse/nflverse-data/releases), by way of nflverse | As published by the NFL | A receiver's average separation and depth |

What was changed: the sources were joined play by play. Throws without a target or a known route or coverage were left out, and so were throwaways, spikes and two-point tries.
`plays-*.json` holds a selection of about a dozen throws for each offense and season. `model.json` holds the weights of a model that was fitted to all throws, counts of similar throws, and how the model did in its tests.
`checks.json` holds a few throws to test the model with.

Because the FTN data is shared alike, the files in this folder are too: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), with credit to **FTN Data via nflverse**.

That does not cover the Next Gen Stats averages, which belong to the NFL and are not ours to license: `receiver.separation` and `receiver.airYards` in `plays-*.json`,
and `separation` in `model.json`, which was worked out from them. It does not extend to the code of the app either.
