# Blitz in Apex-NGS

Apex helps casual fans see what Next Gen Stats add to the stats they know. Blitz is the same help by conversation: one
assistant, reachable from every page, that looks figures up instead of remembering them. It is off while you play a game.

## Where Blitz is

| Page | Floating button and popup | Blitz in the menu |
|---|---|---|
| Home, Stats, Fantasy Helper, Data status, Privacy, Terms, not found | yes | yes |
| `/blitz` | no, the page is Blitz | current |
| `/go-long` | no | off |
| `/simulator`, both "Change a play" and "Caught or picked?" | no | off |
| The daily Go Long that comes before the site opens | no, the site isn't there yet | no menu |

Entering a game removes the frame, which stops an answer that is still coming. Finished answers are in Blitz's history. `App.tsx` marks
these screens with `game`, and passes `off` and `page` to `BlitzProvider`. Blitz has an address of its own, so this keeps
answers out of the way and is not a security boundary.

## The frame

Blitz is the site in [sports-llm-web](https://github.com/moralesjs-hub/sports-llm-web), at `https://sports-llm-web.vercel.app`.
`web/src/blitz/Blitz.tsx` shows it in one `<iframe>` that loads on first use and stays, because a frame starts over when it moves
in the page. Styles turn it into the popup, the phone's sheet or the full page.

- Blitz allows only this site to frame it (`frame-ancestors`), and this site allows only Blitz as a frame (`frame-src`).
- They talk with `postMessage`, and each checks the other's address and window. A preview deployment of this site is another address, so Blitz doesn't open there:

| From | Message | Meaning |
|---|---|---|
| Blitz | `{type: "blitz:ready"}` | It is there. Without this for 15 seconds, the visitor is told and can try again |
| Blitz | `{type: "blitz:close"}` | Escape was pressed with nothing open in Blitz |
| Apex | `{type: "blitz:ask", text}` | A question to send, once Blitz is ready. The Ask Blitz buttons on the stats pages and the question field on Start/Sit send it |

- Browsers keep what a framed site saves apart from what it saves on its own address. So chats made here don't show on the Blitz
  site, or the other way round. Safari deletes them when it is closed. One parent domain for both sites would end that.

## Lookups

`POST /api/blitz/lookup` with `{"name", "arguments", "scoring": "ppr" | "half" | "standard"}`. The names are
`query_ngs_metrics`, `search_scouting_reports`, `get_fantasy_outlook`, `get_team_figures`, `recent_games`, `role_trend`,
`opponent_allowed` and `with_without_teammate`; `src/blitz/tools.py` declares their arguments, and
`src/app/api/chat/route.ts` in the Blitz repository describes them to the model. The answer is `{"result": {...}}`, or
`{"error": "a sentence for the model"}`. Other websites' pages are refused (403), and so are bodies over 8 KB (413), unknown fields
(400), a search over the daily limit (429) and more than 8 lookups at once in a server process (503). No key is needed: everything
it returns is also on this site's pages. Only searches of the reports cost anything, so only those are counted.

## Both on one computer

```bash
# in sports-llm-web
NEXT_PUBLIC_APEX_URL=http://localhost:8000 npm run build && AI_GATEWAY_API_KEY=... npx next start -p 3000
# here
(cd web && VITE_BLITZ_URL=http://127.0.0.1:3000 npm run build)
BLITZ_URL=http://127.0.0.1:3000 uvicorn src.api.main:app --port 8000
```

`tests/fake_gateway.py` stands in for the AI Gateway for this site's own AI features: set `AI_GATEWAY_URL` to it.

## Environment

| Name | Needed | Default |
|---|---|---|
| `AI_GATEWAY_API_KEY` | for all AI | none: AI is off and says so |
| `AI_MODEL` | no | `openai/gpt-4o-mini` |
| `AI_EMBEDDING_MODEL` | no | `openai/text-embedding-3-small`, at 768 dimensions |

## Search vectors

Reports saved before this change have vectors from another model, which can't be compared with new ones. Those vectors are
shorter than 1 (0.59 to 0.60) and new ones are exactly 1 long, so search leaves the old ones out, and the refresh job
makes new vectors for them in place. The report text doesn't change and there is no migration.

## Look

Tokens are in `web/src/styles.css`: flat dark surfaces, neutral hairlines, one accent (`--accent`). `--offense` and
`--defense` are for data only. Space Grotesk for headings and big figures, Plus Jakarta Sans for the rest. Icons are
`lucide-react` at `strokeWidth={1.75}`. No emoji, gradients, glows, blur, badges over headings or upper-case labels. An
inner radius is the outer one less the padding. On a phone the main menu is at the bottom, `--menu` high.
