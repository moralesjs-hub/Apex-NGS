# Apex-NGS

NFL Next Gen Stats (NGS) Scouting & Efficiency Intelligence Engine. Analyzes tracking metrics, computes custom efficiency scores, and generates automated scouting dossiers with AI. Its chat assistant, Blitz, answers sports questions from live scores and the site's own figures.

## Tech Stack
- **Language:** Python 3.11
- **Database:** PostgreSQL 16 with `pgvector`
- **Containerization:** Docker & Docker Compose
- **Core Libraries:** SQLAlchemy, Pandas
- **Web app:** React, TypeScript, Vite (in `web/`)

## Getting Started

### Prerequisites
- Docker & Docker Compose
- Python 3.11 (only for [running without the app container](#local-development))
- A [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) key (optional: needed for Blitz, AI-written dossiers, fantasy questions and semantic search)

### 1. Environment Setup
Copy the example environment file and fill in your keys:
```bash
cp .env.example .env
```

`DATABASE_URL` is required: the API, ingestion, and seeding scripts stop with an error if it is not set. Never commit real credentials; `.env` is git-ignored.

### 2. Run Database & Services
```bash
docker compose up -d --build --wait
```
This starts PostgreSQL with `pgvector` on `localhost:5433`, and the web app and API on port 8000. The app container always uses this bundled database, whatever `DATABASE_URL` is set to in `.env`.

### 3. Load Data
Create the tables and download the Next Gen Stats (needs internet access):
```bash
docker compose exec apex-ngs python -m src.ingestion.ngs_loader
```

Pass specific seasons to refresh only those, for example `python -m src.ingestion.ngs_loader 2026`. The default is 2024, 2025 and 2026.

Then, if you set `AI_GATEWAY_API_KEY`, build the semantic search index for the latest loaded season:
```bash
docker compose exec apex-ngs python seed_index.py
```

Load the figures of running backs, defenders, kickers and punters (about 15 seconds):
```bash
docker compose exec apex-ngs python -m src.ingestion.player_stats
```

Load each team's figures for every game, for the Teams page (a few seconds a season):
```bash
docker compose exec apex-ngs python -m src.ingestion.team_stats
```

Load the data for fantasy start/sit, which also tells tight ends from wide receivers (about 10 seconds):
```bash
docker compose exec apex-ngs python -m src.fantasy.ingest
```

### 4. Open the App
- Web app: http://localhost:8000 (it opens on the player stats)
- API docs: http://localhost:8000/docs (off on Vercel)

Stop everything with `docker compose down`. Add `-v` to also delete the loaded data.

## Local Development

To run the app outside Docker, start only the database. If the app container is running, stop it first with `docker compose stop apex-ngs` to free port 8000.

```bash
docker compose up -d --wait db

python3.11 -m venv .venv         # Windows: py -3.11 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt

python -m src.ingestion.ngs_loader
python -m src.ingestion.player_stats
python -m src.ingestion.team_stats
python -m src.fantasy.ingest
python seed_index.py             # needs AI_GATEWAY_API_KEY
```

Run the API with the virtual environment active:
```bash
uvicorn src.api.main:app --port 8000
```

The web app needs Node 22 or newer. For development, with the API running, start it with hot reload on http://localhost:5173:
```bash
cd web
npm install
npm run dev
```

To have the API serve it on port 8000 instead, as Docker does, run `npm run build` and restart the API. `npm test` runs its tests. The picture shown with shared links is `web/public/share.png`, made from `web/share-image.html`.

In VS Code, the "Launch Apex-NGS (Port 8000)" configuration starts the database and the API.

## Teams

How good each team's offense and defense are, by expected points added (EPA) on each pass and run, sacks, scrambles and penalties included. Kicks, kneels and spikes are left out. A defense's figure is what the offenses it faced added, turned round, so that higher is better on both sides. Only the regular season counts.

Records, scores and the next game come from the schedule that the fantasy load stores. Only a row for each team and game is kept (table `team_games`), not the plays.

Data: [nflverse](https://github.com/nflverse/nflverse-data) play-by-play and team stats, CC BY 4.0.

## Go Long, the Daily Game

Every page asks for the day's Go Long first: ten questions such as "a tight end who caught 8 touchdowns in a season". Any right answer counts, and the less obvious the player, the farther the throw, from a 10-yard checkdown to a 100-yard Hail Mary. Everyone gets the same ten, and a new game starts at midnight New York time. The game runs in the browser, which also keeps the score and streak. The lock is there for fun, not for security: the API answers without it.

The 60 sets are files in `web/src/goLong/data`, made from nflverse data since 2016. After day 60 they start over. To make them again, for example when a season ends:

```bash
python scripts/build_go_long.py
```

How obvious a player is comes from an estimate in that script: what he produced, with the last two seasons counting most, and a list of household names. Only players who are out of the league can be a Hail Mary.

## Play Simulator

The page `/simulator` shows real passes on a 3D field, in two parts. In "Change a play" visitors change the throw or the defense and see the chance of a completion move. In "Caught or picked?" a play stops at the throw, and they guess how it ended. There are 12 plays for each offense and season from 2023 to 2025, the ones that changed the chance to win the most. Everything runs in the browser, without the API, the database or AI.

**What is real.** Who was on the field, everyone's position, the formation, route, coverage, pass rush, situation and result. The exact spots and the runs are simulated, and the space around the receiver is an estimate from Next Gen Stats averages. The site has no player tracking data, and the page says so. NFL tracking data from the Big Data Bowl must not be added: its terms only allow using it for the contest.

**Where everyone lines up.** Next Gen Stats says for each game where a man mostly played, such as in the slot rather than outside, or at the edge of the line rather than inside. Depth charts say who of two tackles, guards, ends or corners was on the left. How many stood in the backfield and in the box was counted on the play itself. Everyone gets a `role` from this, and `web/src/simulator/motion.ts` lines the roles up as that formation and coverage usually do. Not in the sources, and so a guess: which side a receiver was on, unless the ball went to him, and how far apart they stood. The ball always starts in the middle of the field. If a defender intercepts the ball far from where a man like him would be, he trades places with another one.

**How good the chance of a catch is.** It comes from a logistic regression on 50,750 throws. Each season below was predicted by a model that had not seen it. Log loss measures how far off the chances are, so lower is better.

| Season | This model | Completion rate alone | nflverse's own catch model |
| --- | --- | --- | --- |
| 2023 | 0.542 | 0.621 | 0.552 |
| 2024 | 0.532 | 0.613 | 0.541 |
| 2025 | 0.549 | 0.626 | 0.558 |

The nflverse model doesn't know the route or the coverage. The features were chosen with these tests in view, so expect new seasons to come out slightly worse. The chance says what happened on throws like this one, not that a change would cause it, and it doesn't know how good the players are.

**How good the chance of a pick is.** A second regression says how many of the throws that aren't caught are picked, from the same features. So the chances of the three endings always make 100%. Tested the same way:

| Season | This model | Interception rate alone |
| --- | --- | --- |
| 2023 | 0.103 | 0.112 |
| 2024 | 0.095 | 0.103 |
| 2025 | 0.101 | 0.108 |

Only 1 throw in 44 is picked, so these numbers are small to begin with and can't be compared with those above. Of the tenth of throws with the highest chance the model expected 6.9% to be picked, and 7.0% were. Few throws get more than 10%, and those got too much: 13% on average, where 11% were picked. That is why the page then only says "over 10%".

**The other numbers.** A passer's record counts his regular season as official figures do, except that spikes are left out. How often a defense plays a coverage counts every regular season play on which the passer dropped back. Neither plays a part in the chances. The chance to win, before and after a play, is nflverse's.

The plays and the model are files in `web/src/simulator/data`. Routes and coverages are charted, and published after a season ends. To add one, put the year in `SEASONS` in the script and run:

```bash
python scripts/build_simulator.py
```

**The guessing game.** Everyone gets the same 60 rounds of five, half of them picked. Visitors play against the computer, which goes by the chances and is right on 70% of the plays. Scores and unfinished rounds are kept in the browser only.

The rounds aren't random. The plays were chosen for how much they swung a game, which a deep throw mostly does when it is caught, so random rounds would teach that deep throws are safe. Instead a script trades plays until as many are picked as the chances say, whether you go by the depth, the down or the score. Deal the rounds again when the plays, the model or the movement have changed. It takes about 20 seconds, the same plays always give the same rounds, and visitors keep their totals:

```bash
cd web
npm run deal
```

Data: FTN Data via [nflverse](https://github.com/nflverse/nflverse-data), CC BY-SA 4.0, and nflverse play-by-play, CC BY 4.0. The files in that folder are shared under CC BY-SA 4.0 as well, but for the Next Gen Stats averages in them, which belong to the NFL. The [licence note](web/src/simulator/data/LICENSE.md) there says which is which. The code of the app is not covered by it.

## Fantasy Start/Sit

Pick two to four quarterbacks, running backs, receivers or tight ends, and the page says who to start and why. A formula makes the pick. With an AI key, visitors can also ask questions; the AI chooses from ten fixed lookups, and its numbers are checked against the results before an answer is shown.

**How accurate it is.** Tested on every pair of relevant same-position players in 2024 to 2026, with each season predicted only from earlier ones. A close call is a pair whose season averages are within 3 points.

| PPR | Formula right | Higher season average right |
| --- | --- | --- |
| All pairs | 64.2% | 62.5% |
| Close calls | 58.2% | 54.6% |

The tests only include players who took the field, stop at week 17, and use final betting lines. The page shows no percentage where they don't apply.

**Keep the data fresh.** Run `python -m src.fantasy.ingest` at least once a day in season, and again after the final injury reports, for example with cron or your host's scheduler. It replaces everything in one step, so visitors never see half-loaded data. The new season appears on its own about two weeks before its first game. The page shows when the data was last updated. Injury news is not live.

**Tables.** The loader creates the new tables. Until it has run, the page says that no data is loaded.

Data: [nflverse](https://github.com/nflverse/nflverse-data) and [ffopportunity](https://github.com/ffverse/ffopportunity).

### Lineup builder

Enter a roster of up to 25 players and the slots of your league, and the page fills in the best legal lineup for the week, with reasons for the closest calls. It uses the start/sit projections, no AI, and saves nothing on the server. The roster is kept in the browser and in the page's address, so your host's request logs can contain player ids.

**From Sleeper.** Type a Sleeper username and choose a league. The page reads the team, the lineup spots and the scoring, locks in starters whose games have begun, and lists the changes to make in Sleeper. The browser asks [Sleeper's public API](https://docs.sleeper.com/) directly, so no username or password reaches this server; `/api/fantasy/sleeper-ids` only translates player ids. Sleeper's API is free for non-commercial use, and it can't change a lineup. Best ball leagues, and leagues with more spots than the page has, load without the list of changes.

**From a screenshot.** Players can be typed, pasted or read from a screenshot of a fantasy app. Reading happens in the browser with [Tesseract.js](https://github.com/naptha/tesseract.js) and the picture isn't uploaded. The reader is about 7 MB, comes from this site, and is only downloaded when someone uses it.

- Players who are on a bye, ruled out or already playing are never put in. Players who haven't been playing lately only start if nobody else fits.
- Among running backs, receivers and tight ends, the latest game goes to the flex slot, so there is still someone to swap in late.
- Players marked as already started keep their place, and count with the points they scored once results are loaded.

**Weather.** In Lineup and Start/Sit, a small symbol beside each game still to come shows the weather, and a tap says more. It stands out for wind of 15 mph or more, likely rain or snow, and 20°F or colder. Indoor games say so, and forecasts start 7 days before the game. The server asks [Open-Meteo](https://open-meteo.com/) (no key, free for non-commercial use, CC BY 4.0) and keeps the answer for half an hour; without an answer outdoor games have no symbol. Projections leave the weather out. Measured on 2012 to 2025 (half PPR, against each player's own average): in wind of 15 mph or more quarterbacks scored 1.8 points less than in calm games, receivers and tight ends 0.7 less, running backs about the same. The betting lines did not account for it. Stadiums with a roof that can open get a forecast once the roof is reported open, and neutral-site games have no symbol. Venues are stored by the data load, so the symbols appear after the first load following an update.

**Report card.** For every finished week of the season it shows what three lineups from that roster would have scored: this builder's, one by season average, and the best one possible, which leaves a slot empty rather than start someone who lost points. The first two only use what was known before the week. Players listed as Out or Doubtful are left out of all three. Anyone else who sat out can still be chosen, and then counts zero, because that wasn't known in advance. The data doesn't say when a player went on the reserve list, so that counts as a surprise too. Projections are only stored for past weeks a player took part in; for other weeks his latest earlier projection stands in. Like the accuracy tests, it uses final betting lines.

## Blitz, the Chat Assistant

Blitz answers questions about scores, schedules, standings, injuries, rosters and news, and about this site's own figures, reports and projections. It opens from the button in the corner or at `/blitz`, and is off during Go Long and the simulator so that it can't give answers away. Visitors can add up to two pictures to a message.

The model chooses from fourteen fixed lookups (`src/blitz/tools.py`). Eleven ask ESPN's public endpoints, which are not documented and can change without notice. Three read this site's database. When a lookup fails, Blitz says so. Chats are kept in the visitor's browser only, and the server stores none of their text.

To try it without a key or cost, `tests/fake_gateway.py` plays the model. The [spec](docs/specs/blitz-integration.md) shows how to run it and describes the API.

## Before Going Public

Set these in `.env` or your host's settings. `.env.example` explains each one.

- `VISITOR_SALT`: long random text, used to scramble visitor addresses before they are counted.
- `ADMIN_TOKEN`: stops visitors from rebuilding the search index and replacing saved scouting reports. In the web app the index buttons and "Write again" are then hidden; [use the token instead](#replacing-a-saved-report).
- `TRUSTED_PROXIES`: not needed on Vercel. Elsewhere, 1 if a load balancer or proxy sits in front, and only if the app can't be reached around it. Otherwise visitors can fake their address and dodge the limits.
- `ALLOWED_ORIGINS`: your site's address, such as `https://stats.example.com`, so that shared links show a preview picture. On Vercel that works without it. Also needed if a proxy changes the `Host` header without sending `X-Forwarded-Host`. Otherwise visitors' AI requests are refused.
- `AI_CHATS_PER_VISITOR`, `AI_QUESTIONS_PER_VISITOR`, `AI_REPORTS_PER_VISITOR`, `AI_REQUESTS_PER_DAY`: daily limits. One message to Blitz can take up to six calls to the model, and one fantasy question several, so also set a [budget](https://vercel.com/docs/ai-gateway) for the key in Vercel's AI Gateway settings. Only the budget limits what you pay.
  - Blitz, fantasy questions, and reports with searches can each use at most two thirds of `AI_REQUESTS_PER_DAY`: 200 of the default 300. So no single one can use up everything. This softens abuse but doesn't prevent it: a visitor is an address, so someone with enough addresses can still use it all up.
  - Blitz also takes at most 15 messages a minute from one visitor, and at most 3 of them at the same time in each server process. The database counts them, or Upstash Redis if `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set.
  - A request that the AI service refused or never got isn't counted. Failed reports and searches that may have been charged for count in full. A question or message that got no answer in time counts for the site, but not for the visitor.
- `AI_MODEL`: the model for Blitz, fantasy answers and reports, `openai/gpt-4o-mini` unless you set another from the gateway's list. It has to support tools, and pictures for Blitz. The log names the tokens each reply used.
- `AI_EMBEDDING_MODEL`: leave it alone once reports are saved. Search compares vectors, and those of two models can't be compared. After a change, run `python seed_index.py` and write the other reports again.

Without Docker, start `uvicorn` with `--no-access-log --no-proxy-headers`, as the Docker image does: the first keeps visitor addresses out of the logs, the second stops visitors from faking theirs.

### Replacing a saved report

The first report written for a player and season is kept, also when it was written for a PDF. Later visitors get that one, and it doesn't count toward their limit. Two texts that no AI wrote are the exception: the short profile made for the search index, and the template used when the AI fails. Any visitor can have those replaced by an AI report, with the button or by downloading the PDF. So the first PDF of a player who only has such a text costs one AI report, and later ones are free. If the AI fails or a limit is reached, the PDF uses the saved text.

You can replace any report, for example when new games have made its numbers old:
```bash
curl -X POST -H "X-Admin-Token: $ADMIN_TOKEN" "https://stats.example.com/api/scout/receiver/PLAYER_ID?season=2026"
```
Use `/api/scout/qb/` for quarterbacks. The id is in the address of the Receivers or Quarterbacks page once you pick a player, after `wr=` or `qb=`. Without an `ADMIN_TOKEN`, the "Write again" button does this on the computer the app runs on. `python seed_index.py` replaces the reports of the players it indexes with short profiles.

## Hosting on Vercel

Vercel builds the web app, runs the API as one function (`index.py`) and refreshes the data itself, as set in `vercel.json`. The free Hobby plan is enough for personal, non-commercial use. Every push to `main` deploys.

**Settings.** Add these to the Vercel project for the Production environment, then redeploy:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | A PostgreSQL database with `pgvector`. On Neon, use the *pooled* connection string. |
| `AI_GATEWAY_API_KEY` | Optional, for the AI features. Set a budget for it in the AI Gateway settings. |
| `CRON_SECRET` | Long random text. The data refresh refuses to run without it. |
| `VISITOR_SALT`, `ADMIN_TOKEN` | See [Before Going Public](#before-going-public). |

**Data refresh.** Vercel calls `/api/cron/refresh` at about 6 AM, noon and 6 PM New York time. Each run replaces the fantasy data and the current season of the player and team stats. It also creates missing tables and loads missing seasons, so an empty database fills itself. To fill it right after the first deployment, open the project's Observability tab, then Schedules, and run `refresh-data`. Failed runs show there and leave the old data in place; the next run tries again.

The refresh doesn't build the search index. Run `python seed_index.py` with the same `DATABASE_URL` and an AI Gateway key. It does replace search vectors saved before the move to AI Gateway, up to 200 in a run, and leaves the reports' text alone. Until then search leaves those reports out.
