"""Downloads the public data behind start/sit and tidies it into data frames.

Sources: nflverse (https://github.com/nflverse/nflverse-data) and ffopportunity
(https://github.com/ffverse/ffopportunity).
"""
import io
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Dict, Sequence

import httpx
import pandas as pd

NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download"
OPPORTUNITY = "https://github.com/ffverse/ffopportunity/releases/download/latest-data"
POSITIONS = ("QB", "RB", "WR", "TE")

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


@dataclass
class Sources:
    weeks: pd.DataFrame
    games: pd.DataFrame
    players: pd.DataFrame
    injuries: pd.DataFrame


def plain_name(name: str) -> str:
    """'Amon-Ra St. Brown' and "Ja'Marr Chase Jr." become 'amon ra st brown' and 'jamarr chase'."""
    text = unicodedata.normalize("NFD", name)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"[.'’]", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text).strip()
    return re.sub(r" (jr|sr|ii|iii|iv|v)$", "", text)


def _download(client: httpx.Client, url: str) -> pd.DataFrame:
    response = client.get(url)
    response.raise_for_status()
    return pd.read_parquet(io.BytesIO(response.content))


def tidy_weeks(snaps: pd.DataFrame, stats: pd.DataFrame, expected: pd.DataFrame, players: pd.DataFrame) -> pd.DataFrame:
    """One row per regular-season game in which a player took an offensive snap."""
    key = ["player_id", "season", "week"]
    ids = players[["pfr_id", "gsis_id"]].dropna().drop_duplicates("pfr_id")
    weeks = snaps[(snaps.game_type == "REG") & (snaps.offense_snaps > 0)].merge(
        ids, left_on="pfr_player_id", right_on="pfr_id"
    )
    weeks = weeks.rename(columns={"gsis_id": "player_id"})
    weeks["position"] = weeks.position.replace({"FB": "RB", "HB": "RB"})
    weeks = weeks[weeks.position.isin(POSITIONS)].drop_duplicates(key)
    weeks["snap_pct"] = weeks.offense_pct * 100
    weeks = weeks[key + ["position", "team", "opponent", "snap_pct"]]

    stats = stats[stats.season_type == "REG"].drop_duplicates(key)
    weeks = weeks.merge(stats[key + list(STATS) + list(OTHER_POINTS) + SHARES], how="left", on=key)
    expected = expected.dropna(subset=["player_id"]).astype({"season": int, "week": int}).drop_duplicates(key)
    weeks = weeks.merge(expected[key + list(EXPECTED)], how="left", on=key)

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


def tidy_games(games: pd.DataFrame, seasons: Sequence[int]) -> pd.DataFrame:
    games = games[games.season.isin(seasons) & (games.game_type == "REG")].copy()
    eastern = pd.to_datetime(games.gameday + " " + games.gametime.fillna("13:00"))
    games["kickoff"] = eastern.dt.tz_localize("America/New_York").dt.tz_convert("UTC").dt.tz_localize(None)
    return games[[
        "game_id", "season", "week", "kickoff", "home_team", "away_team",
        "home_score", "away_score", "total_line", "spread_line",
    ]].reset_index(drop=True)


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
    """Everyone in `weeks`, at the position they last played, on the team they are with now."""
    last = weeks.sort_values(["season", "week"]).drop_duplicates("player_id", keep="last")
    info = players.dropna(subset=["gsis_id"]).drop_duplicates("gsis_id").rename(columns={"gsis_id": "player_id"})
    out = last[["player_id", "position", "season"]].merge(
        info[["player_id", "display_name", "latest_team", "status"]], on="player_id"
    )
    out = out.rename(columns={
        "display_name": "player_name", "latest_team": "team", "status": "roster_status", "season": "last_season",
    })
    out["search_name"] = out.player_name.map(plain_name)
    return out


def load(seasons: Sequence[int]) -> Sources:
    urls: Dict[str, str] = {
        "players": f"{NFLVERSE}/players/players.parquet",
        "games": f"{NFLVERSE}/schedules/games.parquet",
    }
    for season in seasons:
        urls[f"snaps {season}"] = f"{NFLVERSE}/snap_counts/snap_counts_{season}.parquet"
        urls[f"stats {season}"] = f"{NFLVERSE}/stats_player/stats_player_week_{season}.parquet"
        urls[f"injuries {season}"] = f"{NFLVERSE}/injuries/injuries_{season}.parquet"
        urls[f"expected {season}"] = f"{OPPORTUNITY}/ep_weekly_{season}.parquet"

    with httpx.Client(follow_redirects=True, timeout=60) as client, ThreadPoolExecutor(6) as pool:
        frames = dict(zip(urls, pool.map(lambda url: _download(client, url), urls.values())))

    def every(kind: str) -> pd.DataFrame:
        return pd.concat([frames[f"{kind} {season}"] for season in seasons], ignore_index=True)

    weeks = tidy_weeks(every("snaps"), every("stats"), every("expected"), frames["players"])
    return Sources(
        weeks=weeks,
        games=tidy_games(frames["games"], seasons),
        players=tidy_players(frames["players"], weeks),
        injuries=tidy_injuries(every("injuries")),
    )
