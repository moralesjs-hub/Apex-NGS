# Fantasy Start/Sit Implementation Plan

> **For agentic workers:** tasks 2 to 6 run in parallel, one agent each, against the Contracts section. The lead integrates, commits and reviews.

**Goal:** A public Start/Sit page that picks which fantasy player to start, explains why, and answers questions using only numbers from the database.

**Architecture:** A loader downloads five public data sources, trains a ridge formula per position and scoring format on earlier seasons, and stores projections plus measured hit rates. The API reads those rows, so a pick never trains or downloads anything. Gemini picks from ten fixed lookups; every number in its answer is checked against the lookup results.

**Tech Stack:** Existing only: FastAPI, SQLAlchemy, pandas, numpy, httpx, React, react-query. Gemini is called over REST with httpx because the pinned `google-genai` 0.2.1 drops the thought signatures Gemini 3 needs for function calling, and newer releases conflict with the pinned pydantic.

**Spec:** https://claude.ai/artifact/XyVL3zQYbbmXM29nRsBhsg (approved 2026-12-25, option "open to the public")

## Global Constraints

- QB, RB, WR, TE only. Formats `ppr`, `half`, `standard`. Two to four players per pick.
- Season N is always predicted by a formula trained on seasons before N, using only games before that week.
- Labels by projected gap: under 1 Toss-up, under 4 Lean, under 6 Good, else Strong. The percentage shown is the measured hit rate of that label.
- A close call is a pair whose season averages are within 3 points.
- Picks work without a Gemini key.
- Visitor addresses are never stored, only a salted hash that changes daily.
- Every table is created by the loader (`init_db`); before it runs the API says no data is loaded.

## Review Focus

1. A player on a bye, ruled out, or whose game has started: excluded with the reason, never recommended.
2. The current week is partly played, and betting lines are missing for later weeks: projections still work, using the formula without lines for everyone compared.
3. Two players with the same name, or a nickname or missing punctuation: ask which one, never guess.
4. Gemini is down, slow, over quota, or invents a number: show the plain lookup numbers, no AI text.
5. A visitor spoofs `X-Forwarded-For` to dodge the limit: ignored unless `TRUSTED_PROXIES` says a proxy is in front.

## Files

| File | Responsibility |
| --- | --- |
| `src/db/models.py` | New tables `fantasy_players`, `fantasy_weeks`, `fantasy_games`, `fantasy_injuries`, `fantasy_projections`, `fantasy_formulas`, `fantasy_picks`, `fantasy_questions`, `ai_usage` |
| `src/fantasy/scoring.py` | Formats and points |
| `src/fantasy/sources.py` | Download and tidy the five sources into data frames |
| `src/fantasy/formula.py` | Features, ridge, projections, accuracy test |
| `src/fantasy/ingest.py` | `python -m src.fantasy.ingest [seasons]` |
| `src/fantasy/picks.py` | Current week, candidate status, pick, reasons, saving and grading |
| `src/fantasy/lookups.py` | The ten lookups, each returning one table |
| `src/fantasy/chat.py` | Gemini loop and number check |
| `src/api/limits.py` | Per-visitor and site-wide daily AI limits |
| `src/api/fantasy.py` | `/api/fantasy/*` routes |
| `web/src/fantasy.ts`, `web/src/screens/StartSit.tsx` | Page |

## Tasks

Each task: write the failing test, run it, implement, run it again, commit.

- [ ] **1. Data.** `sources.load(seasons) -> Sources(weeks, games, players, injuries)`; `ingest.save(db, sources)` replaces the given seasons in one transaction. Tests: points per format from a hand-worked stat line; a player with snaps but no stats gets a zero row; reloading does not duplicate. Check against published box scores.
- [ ] **2. Formula.** `formula.build_features(weeks, games, targets, fmt)`, `formula.run(weeks, games, targets, fmt) -> Result(projections, accuracy)`. Tests: changing a later game never changes an earlier feature; a week with no line gets a no-lines projection only; ridge matches the closed form. Acceptance on real data: beats the season average on close calls in 2024, 2025 and 2026, each label within 5 points per season.
- [ ] **3. Picks.** `picks.make_pick(db, player_ids, week, fmt, now)`, `picks.track_record(db, fmt)`. Tests: each line of Review Focus 1 and 2; a pick is saved only before the first kickoff; grading ignores pairs where someone did not play.
- [ ] **4. Lookups and chat.** `lookups.run(db, name, args, ctx) -> Table`, `chat.answer(db, question, ctx, history) -> Answer`. Tests: Review Focus 3 and 4; every lookup on a small database; a made-up number triggers one retry, then the plain numbers.
- [ ] **5. Limits and routes.** `limits.spend(db, request, kind)`. Applies to `/api/fantasy/ask` and to the existing endpoints that call Gemini, because a public site exposes those too. Tests: 429 after the limit; site-wide cap; Review Focus 5.
- [ ] **6. Page.** Tests: pick from the URL; excluded player; ask, limit reached and no key. Screenshots at desktop and phone sizes.
- [ ] **7. Fifty questions.** Run the design's 50-question set with a scripted model that also invents numbers, on real data. Real Gemini needs a key and is run by the owner.
- [ ] **8. README, full test run, pull request.**

## Contracts

Parallel work meets only here. Names and shapes are fixed; ask the lead before changing one.

### Python

```python
# src/fantasy/formula.py            (agent: formula)
@dataclass
class Result: projections: pd.DataFrame; accuracy: dict
def run(weeks, games, players, scoring: str) -> Result
#   projections: columns of FantasyProjection for every week of the latest season (played weeks: those who
#   played; other weeks: everyone in `players` whose last_season is the latest or the one before and whose team has a game).
#   accuracy: the Accuracy object below.
def label_for(gap: float) -> str     # "Toss-up" | "Lean" | "Good" | "Strong"

# src/fantasy/ingest.py             (agent: formula)
def save(db, sources) -> None        # replaces the given seasons and all projections in one transaction
def main(argv=None) -> None          # python -m src.fantasy.ingest [seasons]; default every season since 2022

# src/fantasy/picks.py              (agent: picks)
class NotLoaded(Exception)           # no projections, or the tables do not exist
class UnknownPlayer(Exception)
def current_week(db, now) -> tuple[int, int]            # latest season; first week with a game not yet kicked off, else its last week
def weeks(db, now) -> list[dict]                        # [{"week": 4, "upcoming": False}, ...] weeks that have projections
def make_pick(db, player_ids, week, scoring, now) -> dict       # the Pick object below; never writes
def save_pick(db, pick: dict, now) -> bool              # False if not allowed (a game started, fewer than two candidates)
def track_record(db, scoring) -> dict                   # the TrackRecord object below

# src/fantasy/lookups.py            (agent: lookups)
@dataclass(frozen=True)
class Context: season: int; week: int; scoring: str; player_ids: tuple[str, ...]; now: datetime
class LookupFailed(Exception)        # message is safe to show to the model and the visitor
DECLARATIONS: list[dict]             # Gemini functionDeclarations, one per lookup
def run(db, name: str, args: dict, ctx: Context) -> dict        # a Table; raises LookupFailed

# src/fantasy/chat.py               (agent: chat)
class ChatUnavailable(Exception)
def configured() -> bool             # a real GEMINI_API_KEY is set
def answer(db, question, ctx, history, transport: httpx.BaseTransport | None = None) -> dict   # Answer without questions_left

# src/api/limits.py                 (agent: chat)
def spend(db, request, kind: Literal["question", "report"]) -> int   # what is left; raises HTTPException 429
def left(db, request, kind) -> int
```

All datetimes are UTC without a timezone. `now` is always passed in below the route layer. Percentages are 0 to 100.

### JSON

```ts
type Scoring = "ppr" | "half" | "standard"
type Label = "Toss-up" | "Lean" | "Good" | "Strong"

// percentages of pairs where the choice outscored the other player
interface Accuracy {
  seasons: number[]; pairs: number; close_pairs: number
  formula: number; average: number; formula_close: number; average_close: number
  labels: Record<Label, number>
  by_season: Record<string, { formula_close: number; average_close: number; labels: Record<Label, number> }>
}

// GET /api/fantasy/status   (200 with loaded:false and nulls when there is no data)
interface Status {
  loaded: boolean; season: number | null; week: number | null
  weeks: { week: number; upcoming: boolean }[]
  updated_at: string | null                       // "2026-12-26T02:00:00Z"
  questions: { enabled: boolean; left: number; limit: number }
}
// GET /api/fantasy/players  -> players who played this season or last, by name
interface Players { players: { player_id: string; player_name: string; position: string; team: string }[] }

// POST /api/fantasy/pick  { player_ids: string[2..4], week: number | null, scoring: Scoring }
interface Pick {
  season: number; week: number; scoring: Scoring; upcoming: boolean
  pick: string | null; runner_up: string | null   // player ids; runner_up null when only one can play
  label: Label | null; chance: number | null      // null when there is nobody to compare with, or too little data
  headline: string                                // "Start Ja'Marr Chase"
  notice: string | null                           // why there is no percentage, or why to be careful; shown next to the headline
  reasons: string[]; other_side: string[]; would_change: string[]   // plain sentences, at most 3 each
  players: {
    player_id: string; player_name: string; position: string; team: string | null
    opponent: string | null; home: boolean | null; kickoff: string | null
    points: number | null; season_average: number | null
    status: "ok" | "bye" | "out" | "started" | "no_data"
    note: string | null                           // "Ruled out (ankle)", "Questionable (knee)", "On a bye"
    actual: number | null                         // fantasy points scored, once played
  }[]                                             // best first, unavailable players last
}

// POST /api/fantasy/ask  { question: string (1..300), player_ids: string[0..4], week, scoring, history: {question, answer}[0..3] }
interface Table { title: string; columns: string[]; rows: (string | number | null)[][]; note: string | null }
interface Answer {
  kind: "answer" | "numbers" | "cannot"
  answer: string | null                           // set for "answer": plain text, no markdown
  message: string | null                          // set for "numbers" and "cannot"
  sources: Table[]                                // the lookups used, in order
  questions_left: number
}

// GET /api/fantasy/track-record?scoring=ppr
interface TrackRecord {
  scoring: Scoring; accuracy: Accuracy
  graded: number; formula_right: number; average_right: number; waiting: number
  picks: { season: number; week: number; pick: string; over: string; label: Label   // names; newest first, at most 20
           pick_points: number | null; over_points: number | null; right: boolean | null }[]
}
```

Errors are `{"detail": "a sentence for the visitor"}`: 404 unknown player or week, 422 bad input, 429 limit reached, 503 not loaded or Gemini unavailable.

### Rules for picks

- `out`: game status Out or Doubtful for that week (Doubtful players took the field in 1 of 230 cases since 2022), or a roster status of reserve, unable to perform, cut or retired. `bye`: the team has no game. `started`: kicked off, in a week that still has games to come. `no_data`: no projection.
- Questionable stays a candidate with a note; 61% of Questionable players have played since 2022.
- Compare with `points` only when every candidate has it, otherwise `points_without_lines` for all.
- Fewer than 3 games this season for either of the top two: no `chance`, and the label is at most Lean.
- A week that is fully played is a replay: nobody is `started`, and `actual` is filled in.

### Changes after review

- `chance` is only given when it was measured for that case: two candidates, weeks up to 17, both with 3 or more games this season, both playing lately, and data that is up to date. Otherwise it is null and `notice` says why in one or two sentences. The page shows `notice` and never makes up its own reason.
- **Not playing lately:** outside replays, a candidate who took no snap in his team's last two or more games stays `ok` with the note "Has not played since week N" (or "Has not played this season"), and ranks below every candidate who has been playing. If that decides the pick, `label` and `chance` are null.
- **Old data:** an earlier week of the season has kicked off but its results are not loaded. `notice` says so.
- With three or four players, right and wrong mean "against the runner-up", on the page and in the track record.
- `lookups.py` uses the defense ranking and the replay rule from `picks.py` (`defense_ranks`, `is_replay`), so page and chat cannot disagree.
- A question is refunded only if Gemini never returned a reply. At most 8 questions run at once; the ninth gets a 503 before anything is spent.
- Stored questions are deleted after 90 days.

### After the first run with real Gemini (2026-12-26)

- `src/agents/gemini.py` makes every Gemini request, for scouting reports too, so all of them have time limits. `google-genai` is gone.
- Three models are tried: `PRIMARY_MODEL`, `FALLBACK_MODEL`, `LAST_MODEL`. One that failed goes last for a minute. The next model gets the lookups already done.
- One reply may take 12 seconds while another model is left, and a question 50 seconds. When every model is overloaded, they are tried again after 1, 2 and 4 seconds.
- A question Gemini never replied to isn't counted for the visitor. It still counts for the site if Gemini may have charged for it.
- Gemini gets lookup rows with a name on every value. A rank, or points allowed, can't be passed off as a team's expected score.
