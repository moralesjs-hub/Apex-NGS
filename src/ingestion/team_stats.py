"""Loads each team's figures for every game: python -m src.ingestion.team_stats [seasons]

Sources, both from nflverse: the play-by-play, which rates every play in expected points added, and the team totals
of each week. Only a few numbers a game are kept, not the plays.
"""
import argparse
import io
from datetime import date
from typing import Any, Dict, List, Optional, Sequence

import httpx
import pandas as pd
from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from src.db.models import TeamGame
from src.db.session import SessionLocal, init_db
from src.fantasy.sources import NFLVERSE

FIRST_SEASON = 2024
LOCK = 20261227  # any number no other program uses for an advisory lock on this database

FILES = {
    "plays": f"{NFLVERSE}/pbp/play_by_play_{{}}.parquet",
    "totals": f"{NFLVERSE}/stats_team/stats_team_week_{{}}.parquet",
}
# The play-by-play has hundreds of columns. Reading only these keeps it within a small server's memory.
COLUMNS = {
    "plays": ["game_id", "season_type", "week", "posteam", "defteam", "pass", "rush", "epa"],
    "totals": ["game_id", "season_type", "team", "passing_yards", "sack_yards_lost", "rushing_yards", "passing_interceptions",
               "sack_fumbles_lost", "rushing_fumbles_lost", "receiving_fumbles_lost"],
}


class NotPublished(Exception):
    pass


def tidy(season: int, files: Dict[str, pd.DataFrame]) -> List[Dict[str, Any]]:
    """The rows of TeamGame for a season: a row for each team in each game that both files have."""
    plays = files["plays"]
    plays = plays[(plays.season_type == "REG") & plays.posteam.notna() & plays.epa.notna() & ((plays["pass"] == 1) | (plays["rush"] == 1))]
    plays = plays.assign(pass_epa=plays.epa.where(plays["pass"] == 1, 0.0), rush_epa=plays.epa.where(plays["rush"] == 1, 0.0))
    games = plays.groupby(["game_id", "week", "posteam", "defteam"], as_index=False).agg(
        plays=("epa", "size"), epa=("epa", "sum"), pass_plays=("pass", "sum"), pass_epa=("pass_epa", "sum"),
        rush_plays=("rush", "sum"), rush_epa=("rush_epa", "sum"),
    )

    totals = files["totals"]
    totals = totals[totals.season_type == "REG"]
    figures = [name for name in COLUMNS["totals"] if name not in ("game_id", "season_type", "team")]
    totals = totals.assign(**{name: totals[name].astype(float).fillna(0) for name in figures})
    totals = totals.assign(
        # The sack yards are negative.
        yards=totals.passing_yards + totals.sack_yards_lost + totals.rushing_yards,
        turnovers=totals.passing_interceptions + totals.sack_fumbles_lost + totals.rushing_fumbles_lost + totals.receiving_fumbles_lost,
    )[["game_id", "team", "yards", "turnovers"]]

    games = games.rename(columns={"posteam": "team", "defteam": "opponent"}).merge(totals, on=["game_id", "team"])
    counts = ["week", "plays", "pass_plays", "rush_plays", "yards", "turnovers"]
    games[counts] = games[counts].astype(int)
    return [{"season": season, **row} for row in games.to_dict("records")]


def fetch(season: int, transport: Optional[httpx.BaseTransport] = None) -> Dict[str, pd.DataFrame]:
    """Raises NotPublished if one of the season's files doesn't exist, as before its first games."""
    files = {}
    with httpx.Client(follow_redirects=True, timeout=60, transport=transport) as client:
        for name, url in FILES.items():
            response = client.get(url.format(season))
            if response.status_code == 404:
                raise NotPublished(f"Not published: {response.request.url}")
            response.raise_for_status()
            files[name] = pd.read_parquet(io.BytesIO(response.content), columns=COLUMNS[name])
    return files


def save(db: Session, season: int, rows: List[Dict[str, Any]]) -> None:
    """Replaces a season, unless the new rows leave out a game that the stored ones have."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(LOCK)))
    stored = {tuple(row) for row in db.execute(select(TeamGame.game_id, TeamGame.team).where(TeamGame.season == season))}
    lost = stored - {(row["game_id"], row["team"]) for row in rows}
    if lost or not rows:
        db.rollback()
        raise ValueError(f"The {season} download is missing games, such as {min(lost, default=('all', ''))[0]}. Nothing was changed.")
    db.execute(delete(TeamGame).where(TeamGame.season == season))
    db.execute(insert(TeamGame), rows)
    db.commit()


def loaded_seasons(db: Session) -> List[int]:
    return list(db.scalars(select(TeamGame.season).distinct()))


def refresh(seasons: Sequence[int] = ()) -> None:
    """Loads the given seasons, or the one being played or last played and any earlier one that is missing."""
    init_db()
    today = date.today()
    current = today.year if today.month >= 9 else today.year - 1
    with SessionLocal() as db:
        loaded = loaded_seasons(db)
    for season in seasons or [s for s in range(FIRST_SEASON, current + 1) if s == current or s not in loaded]:
        try:
            rows = tidy(season, fetch(season))
        except NotPublished as error:
            if season != current or season in loaded:
                raise
            print(f"--> Skipping {season}. {error}", flush=True)
            continue
        with SessionLocal() as db:
            save(db, season, rows)
        print(f"--> Saved {len(rows)} team game rows for {season}.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Load each team's figures by game from nflverse.")
    parser.add_argument("seasons", nargs="*", type=int, help="seasons to load, e.g. 2026")
    refresh(parser.parse_args().seasons)
