"""Downloads the public data behind start/sit and tidies it into data frames.

Sources: nflverse (https://github.com/nflverse/nflverse-data) and ffopportunity
(https://github.com/ffverse/ffopportunity).
"""
import io
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from itertools import product
from typing import List, Optional, Sequence

import httpx
import pandas as pd

NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download"
OPPORTUNITY = "https://github.com/ffverse/ffopportunity/releases/download/latest-data"
FILES = {
    "snaps": f"{NFLVERSE}/snap_counts/snap_counts_{{}}.parquet",
    "stats": f"{NFLVERSE}/stats_player/stats_player_week_{{}}.parquet",
    "injuries": f"{NFLVERSE}/injuries/injuries_{{}}.parquet",
    "expected": f"{OPPORTUNITY}/ep_weekly_{{}}.parquet",
}
POSITIONS = ("QB", "RB", "WR", "TE")
ROUNDS = ("WC", "DIV", "CON", "SB")

FIRST_SEASON = 2022
# The schedule comes out in May, but until rosters are cut in late August nobody is setting a lineup for week 1.
# Until this long before the first kickoff the newest season stays the last one played.
OPENS_BEFORE = timedelta(days=14)
# A season's files appear after its first games. If they are missing longer than this, something is wrong.
PUBLISHED_WITHIN = timedelta(days=5)

STATS = {
    "attempts": "attempts", "passing_yards": "pass_yards", "passing_tds": "pass_tds",
    "passing_interceptions": "interceptions", "carries": "carries", "rushing_yards": "rush_yards",
    "rushing_tds": "rush_tds", "targets": "targets", "receptions": "receptions",
    "receiving_yards": "rec_yards", "receiving_tds": "rec_tds",
}
OTHER_POINTS = {
    "passing_2pt_conversions": 2, "rushing_2pt_conversions": 2, "receiving_2pt_conversions": 2,
    "special_teams_tds": 6, "fumbles_lost_total": -2,
}
SHARES = ["target_share", "air_yards_share"]
EXPECTED = {"total_fantasy_points_exp": "expected_points", "receptions_exp": "expected_receptions"}
KEY = ["player_id", "season", "week"]
GAME = ["game_id", "season", "week", "kickoff", "home_team", "away_team", "home_score", "away_score", "total_line", "spread_line"]
COLUMNS = {
    "snaps": ["pfr_player_id", "season", "week", "game_type", "position", "team", "opponent", "offense_snaps",
              "offense_pct"],
    "stats": [*KEY, "season_type", *STATS, *OTHER_POINTS, *SHARES],
    "injuries": ["gsis_id", "season", "week", "game_type", "report_primary_injury", "practice_primary_injury",
                 "report_status", "practice_status"],
    "expected": [*KEY, *EXPECTED],
}


class NotPublished(Exception):
    pass


@dataclass
class Sources:
    weeks: pd.DataFrame
    games: pd.DataFrame
    players: pd.DataFrame
    injuries: pd.DataFrame
    venues: pd.DataFrame = field(default_factory=lambda: pd.DataFrame(columns=["game_id", "season", "stadium_id", "roof"]))
    playoffs: Optional[pd.DataFrame] = None  # None if they could not be read, and then the stored ones stay


def plain_name(name: str) -> str:
    """'Amon-Ra St. Brown' and "Ja'Marr Chase Jr." become 'amon ra st brown' and 'jamarr chase'."""
    text = unicodedata.normalize("NFD", name)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"[.'’]", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text).strip()
    return re.sub(r" (jr|sr|ii|iii|iv|v)$", "", text)


def download(client: httpx.Client, url: str) -> pd.DataFrame:
    response = client.get(url)
    response.raise_for_status()
    return pd.read_parquet(io.BytesIO(response.content))


def tidy_weeks(snaps: pd.DataFrame, stats: pd.DataFrame, expected: pd.DataFrame, players: pd.DataFrame) -> pd.DataFrame:
    """One row per regular-season game in which a player took an offensive snap."""
    ids = players[["pfr_id", "gsis_id"]].dropna().drop_duplicates("pfr_id")
    weeks = snaps[(snaps.game_type == "REG") & (snaps.offense_snaps > 0)].merge(
        ids, left_on="pfr_player_id", right_on="pfr_id"
    )
    weeks = weeks.rename(columns={"gsis_id": "player_id"})
    weeks["position"] = weeks.position.replace({"FB": "RB", "HB": "RB"})
    weeks = weeks[weeks.position.isin(POSITIONS)].drop_duplicates(KEY)
    weeks["snap_pct"] = weeks.offense_pct * 100
    weeks = weeks[KEY + ["position", "team", "opponent", "snap_pct"]]

    stats = stats[stats.season_type == "REG"].drop_duplicates(KEY)
    weeks = weeks.merge(stats[KEY + list(STATS) + list(OTHER_POINTS) + SHARES], how="left", on=KEY)
    expected = expected.dropna(subset=["player_id"]).astype({"season": int, "week": int}).drop_duplicates(KEY)
    weeks = weeks.merge(expected[KEY + list(EXPECTED)], how="left", on=KEY)

    numbers = list(STATS) + list(OTHER_POINTS) + SHARES + list(EXPECTED)
    weeks[numbers] = weeks[numbers].astype(float).fillna(0.0)
    weeks = weeks.rename(columns={**STATS, **EXPECTED})
    weeks["base_points"] = (
        weeks.pass_yards * 0.04 + weeks.pass_tds * 4 - weeks.interceptions * 2
        + (weeks.rush_yards + weeks.rec_yards) * 0.1 + (weeks.rush_tds + weeks.rec_tds) * 6
        + sum(weeks[column] * value for column, value in OTHER_POINTS.items())
    )
    weeks["expected_base_points"] = weeks.expected_points - weeks.expected_receptions
    weeks[SHARES] *= 100
    counts = list(STATS.values())
    weeks[counts] = weeks[counts].astype(int)
    return weeks.drop(columns=[*OTHER_POINTS, "expected_points"]).reset_index(drop=True)


def _kickoff(games: pd.DataFrame) -> pd.Series:
    eastern = pd.to_datetime(games.gameday + " " + games.gametime.fillna("13:00"))
    return eastern.dt.tz_localize("America/New_York").dt.tz_convert("UTC").dt.tz_localize(None)


def tidy_games(games: pd.DataFrame, seasons: Sequence[int]) -> pd.DataFrame:
    games = games[games.season.isin(seasons) & (games.game_type == "REG")]
    return games.assign(kickoff=_kickoff(games))[GAME].reset_index(drop=True)


def tidy_playoffs(games: pd.DataFrame, seasons: Sequence[int]) -> pd.DataFrame:
    """The games after the regular season. Each joins the schedule once its teams are known."""
    games = games[games.season.isin(seasons) & games.game_type.isin(ROUNDS)].dropna(subset=["home_team", "away_team", "gameday"])
    games = games.assign(kickoff=_kickoff(games), round=games.game_type, neutral=games.location == "Neutral")
    return games[[*GAME, "round", "neutral"]].reset_index(drop=True)


def _playoffs(schedule: pd.DataFrame, seasons: Sequence[int]) -> Optional[pd.DataFrame]:
    """Nothing about fantasy needs them, so a fault here must not stop the load."""
    try:
        return tidy_playoffs(schedule, seasons)
    except Exception as error:
        print(f"--> The playoff games could not be read ({error!r}). The stored ones stay.", flush=True)
        return None


def tidy_venues(games: pd.DataFrame, seasons: Sequence[int]) -> pd.DataFrame:
    """Stadium and roof. Neutral games are left out, because the source has listed some of them under the home team's
    own stadium."""
    known = (games.location == "Home") & games.stadium_id.notna()
    games = games[games.season.isin(seasons) & (games.game_type == "REG") & known]
    return games[["game_id", "season", "stadium_id", "roof"]].reset_index(drop=True)


def tidy_injuries(injuries: pd.DataFrame) -> pd.DataFrame:
    injuries = injuries[(injuries.game_type == "REG") & injuries.gsis_id.notna()]
    out = pd.DataFrame({
        "player_id": injuries.gsis_id,
        "season": injuries.season.astype(int),
        "week": injuries.week.astype(int),
        "injury": injuries.report_primary_injury.fillna(injuries.practice_primary_injury),
        "game_status": injuries.report_status,
        "practice": injuries.practice_status,
    })
    return out.drop_duplicates(["player_id", "season", "week"], keep="last").reset_index(drop=True)


def tidy_players(players: pd.DataFrame, weeks: pd.DataFrame) -> pd.DataFrame:
    """Everyone, on the team they are with now. The position and season they last played come from `weeks` and are
    empty for anyone not in it. Those people are kept because earlier seasons may be stored already."""
    last = weeks.sort_values(["season", "week"]).drop_duplicates("player_id", keep="last")
    info = players.dropna(subset=["gsis_id", "display_name"]).drop_duplicates("gsis_id")
    out = info.rename(columns={
        "gsis_id": "player_id", "display_name": "player_name", "latest_team": "team", "status": "roster_status",
    })[["player_id", "player_name", "team", "roster_status"]]
    out = out.merge(
        last[["player_id", "position", "season"]].rename(columns={"season": "last_season"}), how="left", on="player_id"
    )
    out["search_name"] = out.player_name.map(plain_name)
    return out


def open_seasons(games: pd.DataFrame, now: datetime) -> List[int]:
    """Every season since the first one used, up to the newest that visitors should see."""
    starts = games.groupby("season").kickoff.min()
    return [int(season) for season, start in starts.items() if season >= FIRST_SEASON and start - OPENS_BEFORE <= now]


def may_be_unpublished(games: pd.DataFrame, season: int, now: datetime) -> bool:
    """Whether a season can have no files yet: only the newest, until a few days after its first finished game."""
    finished = games[(games.season == season) & games.home_score.notna() & (games.kickoff < now - PUBLISHED_WITHIN)]
    return season == games.season.max() and finished.empty


def load(seasons: Sequence[int], now: datetime, transport: Optional[httpx.BaseTransport] = None) -> Sources:
    """Downloads the given seasons, or `open_seasons` if there are none."""
    with httpx.Client(follow_redirects=True, timeout=60, transport=transport) as client, ThreadPoolExecutor(6) as pool:
        schedule = download(client, f"{NFLVERSE}/schedules/games.parquet")
        games = tidy_games(schedule, schedule.season.unique())
        seasons = list(seasons) or open_seasons(games, now)
        unknown = sorted(set(seasons) - set(games.season))
        if unknown or not seasons:
            raise NotPublished(f"The schedule has no games for {', '.join(map(str, unknown)) or 'any season'}. "
                               "Nothing was changed.")

        def fetch(kind: str, season: int) -> Optional[pd.DataFrame]:
            try:
                return download(client, FILES[kind].format(season))
            except httpx.HTTPStatusError as error:
                if error.response.status_code == 404 and may_be_unpublished(games, season, now):
                    return None
                raise

        wanted = list(product(FILES, seasons))
        directory = pool.submit(download, client, f"{NFLVERSE}/players/players.parquet")
        frames = dict(zip(wanted, pool.map(lambda file: fetch(*file), wanted)))
        players = directory.result()

    def every(kind: str) -> pd.DataFrame:
        published = [frames[kind, season] for season in seasons if frames[kind, season] is not None]
        if not published:
            return pd.DataFrame(columns=COLUMNS[kind]).astype({"season": int, "week": int})
        return pd.concat(published, ignore_index=True)

    weeks = tidy_weeks(every("snaps"), every("stats"), every("expected"), players)
    return Sources(
        weeks=weeks,
        games=games[games.season.isin(seasons)].reset_index(drop=True),
        players=tidy_players(players, weeks),
        injuries=tidy_injuries(every("injuries")),
        venues=tidy_venues(schedule, seasons),
        playoffs=_playoffs(schedule, seasons),
    )
