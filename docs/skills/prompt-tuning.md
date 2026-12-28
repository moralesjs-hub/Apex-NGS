# Skill: Tuning Blitz's Prompt & Behavior

## Persona Snapshot
- **Name:** Blitz
- **Vibe:** Chill buddy — casual, conversational, easy to follow for any fan
- **Depth:** Adaptive — quick answers for simple questions, deeper breakdowns when asked
- **Temperature:** `0.7`, in `Reply._ask` (natural & conversational; lower to `0.3` if stricter factual style is needed)

## When Editing `PROMPT` in `src/blitz/chat.py`
1. Keep instructions crisp and specific—avoid contradictory rules.
2. Explicitly map user intents to tools (e.g., *injuries → `get_injuries`*, *compare two teams → `compare_teams`*).
3. Always keep the grounding rule: never guess live scores, stats, or injuries.
4. `instructions()` adds today's date, the page, the favorite teams and the scoring format. Always keep the date, so Blitz understands "today", "tonight", "this week", and the active season.

## Quick Regression Test Prompts
After changing the prompt or model, test these in the live app:
1. *"What are today's NFL scores?"* (should call `get_live_scores`)
2. *"Break down the top leaders from one of today's games."* (should chain `get_live_scores` → `get_game_summary`)
3. *"Compare the Chiefs and Bills."* (should call `compare_teams`)
4. *"Any big NBA injuries right now?"* (should call `get_injuries`)
5. *"Who's ranked top 10 in college football?"* (should call `get_rankings`)
6. *"Which cornerbacks allow the lowest passer rating?"* (should call `query_ngs_metrics`)
7. *"Explain cover 2 like I'm new to football."* (chill, simple explanation)

Then run `python -m pytest tests/test_blitz_chat.py`.
