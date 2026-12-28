# Skill: Adding & Maintaining ESPN Live Tools

## Goal
Keep Blitz's live sports tools fast, reliable, cached, and safe against missing fields in ESPN's public JSON endpoints.

## Rules
1. **Location:** Fetch and shorten the data in `src/blitz/espn.py`. Register the tool in `src/blitz/tools.py`: its description in `ESPN` and its arguments in `_ESPN_TAKES`, under the name of the function. The web app shows a label for each tool, so tell whoever works on `web/src/blitz/` about a new one.
2. **Caching (`_keep`, in seconds):**
   - Live scores & game summaries: `30`
   - News & team info: `120`
   - Injuries, standings, schedules & player search: `300`
   - Rankings: `1800`
   - Team lists & rosters: `3600`
3. **Defensive parsing:** Read every field through `_dict`, `_items`, `_first` and `_text`, and build results with `_tidy`, because ESPN omits keys depending on game state (scheduled vs. in-progress vs. final) and league.
4. **Keep payloads compact:** Slice long lists (e.g. `[:18]`) so tool responses stay concise and fast for the LLM, and say so with `_cut`, or Blitz takes the part for the whole.
5. **Fixed addresses:** Only a league from `LEAGUES`, digits and a player's name may go into an address.
6. **Clear tool descriptions:** Tell the model *when* to call the tool and what format inputs expect (e.g., `YYYYMMDD` for dates, `gameId` from `get_live_scores`). Arguments are checked against the declaration before the function runs.
7. **Tests:** Add made-up replies to `tests/test_blitz_lookups.py` and run `python -m pytest tests/test_blitz_lookups.py`. Tests never ask ESPN.
