# Where this data comes from

`scripts/build_history.py` makes the files in this folder. There is no player tracking data in them.

| Source | Licence | Used for |
| --- | --- | --- |
| [nflverse schedule, box scores and play-by-play](https://github.com/nflverse/nflverse-data/releases), since 1999 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Every game and score, coaches, how each team's season ended, points added and taken away per play, and the figures of the players |
| [Next Gen Stats season averages](https://github.com/nflverse/nflverse-data/releases) since 2016, by way of nflverse | As published by the NFL | The columns named below |

What was changed: games and plays were added up to seasons, with the regular season only for records, points and players. Teams that moved have today's code in every season.
Targets were left empty from 2003 to 2008, when nobody counted them. The points per play are nflverse's expected points of each pass and run, averaged, and turned round for the defense.
Everyone has one position in all his seasons. Yards over expected per carry was worked out from the season's total.

With credit to **nflverse**, the files in this folder are shared under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) as well.

That does not cover what comes from Next Gen Stats, which belongs to the NFL and is not ours to license: `time_to_throw` and `cpoe` in `qb.json`,
`over_expected_per_carry` and `stacked_box_pct` in `rb.json`, and `separation` and `cushion` in `wr.json`. It does not extend to the code of the app either.
