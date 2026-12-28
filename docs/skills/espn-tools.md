# Skill: Adding & Maintaining ESPN Live Tools

## Goal
Keep Blitz's live sports tools fast, reliable, cached, and safe against missing fields in ESPN's public JSON endpoints.

## Rules
1. **Location:** Implement raw data fetching in `src/lib/espn.ts` and register the tool in `src/app/api/chat/route.ts`.
2. **Caching (`next.revalidate`):**
   - Live scores & game summaries: `30` seconds
   - News, injuries & team info: `120`–`300` seconds
   - Standings & schedules: `300` seconds
   - Team lists & rosters: `3600` seconds
3. **Defensive parsing:** Always guard optional fields (`?.`, `??`) because ESPN omits keys depending on game state (scheduled vs. in-progress vs. final) and league.
4. **Keep payloads compact:** Slice long lists (e.g. `.slice(0, 18)`) so tool responses stay concise and fast for the LLM.
5. **Clear tool descriptions & Zod schemas:** Tell the model *when* to call the tool and what format inputs expect (e.g., `YYYYMMDD` for dates, `gameId` from `get_live_scores`).
6. **Build check:** Always verify TypeScript compiles cleanly with `npm run build` before pushing.
