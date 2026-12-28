# Blitz in Apex-NGS

Apex helps casual fans see what Next Gen Stats add to the stats they know. Blitz is the same help by conversation: one
assistant, reachable from every page, that looks figures up instead of remembering them. It is off while you play a game.

## Where Blitz is

| Page | Floating button and popup | Blitz in the menu | Requests |
|---|---|---|---|
| Home, Stats, Fantasy Helper, Data status, Privacy, Terms, not found | yes | yes | allowed |
| `/blitz` | no, the page is the chat | current | allowed |
| `/go-long` | no | off | refused |
| `/simulator`, both "Change a play" and "Caught or picked?" | no | off | refused |
| The daily Go Long that comes before the site opens | no, the site isn't there yet | no menu | none are made |

Entering a game stops an answer that is still coming, closes the popup and keeps the chat. `App.tsx` marks these screens
with `game`, and passes `off` and `page` to `BlitzProvider`. The server refuses a chat request whose `page` is a game
(`blitz_off`). Only the first part of the address counts, decoded and in lower case, so `/simulator?m=1` is a game too. The browser says which page it is on, so that check is a second line and not a security boundary.

## The chat API

`POST /api/blitz/chat`, JSON:

```
{
  "messages": [{"role": "user" | "assistant", "content": "...", "images": [{"name": "...", "type": "image/png", "url": "data:image/png;base64,..."}]}],
  "preferences": {"favorite_teams": ["Kansas City Chiefs"], "fantasy_format": "none" | "ppr" | "half_ppr" | "standard"},
  "page": "/receivers"
}
```

The answer is `application/x-ndjson`, one JSON object a line:

| Line | Meaning |
|---|---|
| `{"type":"tool","id":"...","name":"get_live_scores","state":"running"\|"done"\|"failed"}` | A lookup started or ended |
| `{"type":"text","text":"..."}` | More of the answer |
| `{"type":"error","message":"..."}` | It broke off, with a sentence for the visitor. Last line |
| `{"type":"done"}` | Finished. Last line |

A stream that ends without `done` or `error` was cut off, and the client says so.
Before the stream starts, errors are `{"detail": "a sentence for the visitor", "code": "..."}`: 400 `invalid`, 403
`blitz_off` or `forbidden`, 413 `too_large`, 429 `rate_limited` (with `Retry-After`), 503 `not_configured` or `busy`.
Nothing from the provider, no key and no exception text ever goes out.

Limits: 4 MB body, counted as it arrives; 40 messages; 2,000 characters in a visitor's message; 2 pictures a message and
4 a request, PNG, JPEG or WebP, checked by their first bytes; 30,000 commas in the body, which bounds the items in its lists; 1,200 output tokens a step; 6 steps; 15 requests a minute,
40 a day and 3 answers at the same time (in one server process) for each visitor, inside the site's daily AI total. Upstash Redis counts the minute when it is set up, or
else the database does.

`favorite_teams` only takes the names in `src/blitz/teams.py`; any other makes the request `invalid`,
except the old name of a renamed team, which counts as the new one. The oldest messages of a long chat are accepted but not read:
the model gets the latest 24,000 characters. Of the pictures it gets only those of the newest message that has any. Earlier
ones become the words "[screenshot shared earlier]".

To try it without a key or a network, run a stand-in for the gateway and point the API at it. The words "scores", "two", "slow",
"break" and "down" in a message show a failed lookup, two lookups at once, a slow answer, one that is cut off and one that
never starts. `AI_GATEWAY_URL` is ignored on Vercel.

```bash
python -m tests.fake_gateway 8090
AI_GATEWAY_URL=http://127.0.0.1:8090 AI_GATEWAY_API_KEY=fake AI_CHATS_PER_VISITOR=1000 uvicorn src.api.main:app --port 8002
```

`GET /api/system/status` tells the site whether AI is on (`ai_configured`) and which model writes (`ai_model`).

## Environment

| Name | Needed | Default |
|---|---|---|
| `AI_GATEWAY_API_KEY` | for all AI | none: AI is off and says so |
| `AI_MODEL` | no | `openai/gpt-4o-mini` |
| `AI_EMBEDDING_MODEL` | no | `openai/text-embedding-3-small`, at 768 dimensions |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | no | none: the database counts |

## Search vectors

Reports saved before this change have vectors from another model, which can't be compared with new ones. Those vectors are
shorter than 1 (0.59 to 0.60) and new ones are exactly 1 long, so search leaves the old ones out, and the refresh job
makes new vectors for them in place. The report text doesn't change and there is no migration.

## Look

Tokens are in `web/src/styles.css`: flat dark surfaces, neutral hairlines, one accent (`--accent`). `--offense` and
`--defense` are for data only. Space Grotesk for headings and big figures, Plus Jakarta Sans for the rest. Icons are
`lucide-react` at `strokeWidth={1.75}`. No emoji, gradients, glows, blur, badges over headings or upper-case labels. An
inner radius is the outer one less the padding. On a phone the main menu is at the bottom, `--menu` high.
