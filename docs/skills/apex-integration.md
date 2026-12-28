# Skill: Integrating Blitz into Apex-NGS

## Target Repo
`moralesjs-hub/Apex-NGS`
- **Backend (`src/`):** Python (`api`, `agents`, `analytics`, `db` with `pgvector`, `fantasy`, `ingestion`, `services`)
- **Frontend (`web/`):** React + Vite + TypeScript

## Integration Plan
1. **Shared Persona:** Reuse Blitz's `SYSTEM_PROMPT` (chill buddy, adaptive depth, date awareness) and add an NFL Next Gen Stats scouting instruction layer.
2. **Add Apex-Specific Tools:** Alongside the ESPN live tools, expose tools that query Apex's backend:
   - `query_ngs_metrics` — Player efficiency & Next Gen Stats from `src/analytics`
   - `search_scouting_reports` — Semantic search over `pgvector` embeddings in `src/db`
   - `get_fantasy_outlook` — Fantasy projections/rankings from `src/fantasy`
3. **Frontend Component:** Port the streaming chat UI from `src/app/page.tsx` into `web/src/` as either a dedicated `/blitz` route or a floating drawer styled with Apex's theme.
4. **Deployment:** Keep `AI_GATEWAY_API_KEY` (and `AI_MODEL`) in Vercel Environment Variables so Blitz stays decoupled from any single model provider.
