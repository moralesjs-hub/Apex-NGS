"""Loads start/sit data and projections: python -m src.fantasy.ingest [seasons]"""
import argparse
import sys
import time
from datetime import date, datetime, timedelta
from typing import List, Optional, Sequence

import httpx
import pandas as pd
from sqlalchemy import Integer, delete, insert, select
from sqlalchemy.orm import Session

from src.db.models import (
    AiUsage, FantasyFormula, FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyWeek,
)
from src.db.session import SessionLocal, init_db
from src.fantasy import formula, sources
from src.fantasy.scoring import PER_CATCH

# Add a year here once its first games are published, or pass seasons on the command line.
DEFAULT_SEASONS = (2022, 2023, 2024, 2025, 2026)
KEEP_USAGE_DAYS = 7


def _records(frame: pd.DataFrame, model) -> List[dict]:
    """Rows as plain Python values, with None where a value is missing."""
    columns = {column.name: column for column in model.__table__.columns}
    frame = frame[list(columns)].copy()
    for name, column in columns.items():
        if isinstance(column.type, Integer):
            frame[name] = frame[name].astype("Int64")
    frame = frame.astype(object)
    return frame.where(frame.notna(), None).to_dict("records")


def _insert(db: Session, model, frame: pd.DataFrame) -> None:
    records = _records(frame, model)
    if records:
        db.execute(insert(model), records)


def _stored(db: Session, model, without: Sequence[int] = ()) -> pd.DataFrame:
    query = select(*model.__table__.columns)
    if without:
        query = query.where(model.season.not_in(without))
    rows = db.execute(query)
    return pd.DataFrame(rows.all(), columns=list(rows.keys()))


def _with_stored(db: Session, model, fresh: pd.DataFrame, seasons: Sequence[int]) -> pd.DataFrame:
    """The fresh seasons plus every other season already in the database."""
    stored = _stored(db, model, without=seasons)
    return pd.concat([stored, fresh], ignore_index=True) if len(stored) else fresh


def _merge_players(db: Session, fresh: pd.DataFrame, weeks: pd.DataFrame) -> pd.DataFrame:
    """Fresh players plus those already stored, with position and last season taken from all their games."""
    stored = _stored(db, FantasyPlayer)
    stored = stored[~stored.player_id.isin(fresh.player_id)]
    players = pd.concat([fresh, stored], ignore_index=True) if len(stored) else fresh.copy()
    last = weeks.sort_values(["season", "week"]).drop_duplicates("player_id", keep="last").set_index("player_id")
    players["position"] = players.player_id.map(last.position).fillna(players.position)
    players["last_season"] = players.player_id.map(last.season).fillna(players.last_season).astype(int)
    return players


def save(db: Session, data: sources.Sources) -> None:
    """Replaces the seasons in `data`, and all players and projections, or leaves everything as it was."""
    if data.weeks.empty or data.games.empty:
        raise formula.NotEnoughData("The download has no games in it, so nothing was changed.")
    try:
        seasons = sorted({int(season) for season in data.games.season} | {int(season) for season in data.weeks.season})
        fresh_weeks = formula.published(data.weeks)
        weeks = _with_stored(db, FantasyWeek, fresh_weeks, seasons)
        games = _with_stored(db, FantasyGame, data.games, seasons)
        players = _merge_players(db, data.players, weeks)
        injuries = data.injuries.assign(injury=data.injuries.injury.str.slice(0, FantasyInjury.injury.type.length))

        results = {}
        for scoring in PER_CATCH:
            print(f"--> Projecting {scoring} points...", flush=True)
            results[scoring] = formula.run(weeks, games, players, scoring)

        print("--> Saving...", flush=True)
        for model in (FantasyWeek, FantasyGame, FantasyInjury):
            db.execute(delete(model).where(model.season.in_(seasons)))
        for model in (FantasyPlayer, FantasyProjection, FantasyFormula):
            db.execute(delete(model))
        _insert(db, FantasyPlayer, players)
        _insert(db, FantasyWeek, fresh_weeks)
        _insert(db, FantasyGame, data.games)
        _insert(db, FantasyInjury, injuries)
        for scoring, result in results.items():
            _insert(db, FantasyProjection, result.projections)
            db.add(FantasyFormula(scoring=scoring, accuracy=result.accuracy, updated_at=datetime.utcnow()))
        db.execute(delete(AiUsage).where(AiUsage.day < date.today() - timedelta(days=KEEP_USAGE_DAYS)))
        db.commit()
    except Exception:
        db.rollback()
        raise
    print(f"--> Saved {len(fresh_weeks)} player games, {len(data.games)} games and {len(injuries)} injury reports "
          f"for {', '.join(map(str, seasons))}.", flush=True)
    for scoring, result in results.items():
        accuracy = result.accuracy
        print(f"--> {scoring}: {len(result.projections)} projections. Close calls right: formula "
              f"{accuracy['formula_close']}%, season average {accuracy['average_close']}%.", flush=True)


def parse_seasons(argv: Optional[Sequence[str]] = None) -> List[int]:
    parser = argparse.ArgumentParser(description="Load fantasy data and projections from nflverse.")
    parser.add_argument("seasons", nargs="*", type=int, help="seasons to load, e.g. 2026")
    return sorted(set(parser.parse_args(argv).seasons)) or list(DEFAULT_SEASONS)


def main(argv: Optional[Sequence[str]] = None) -> None:
    seasons = parse_seasons(argv)
    started = time.monotonic()
    init_db()
    print(f"--> Downloading {', '.join(map(str, seasons))}...", flush=True)
    try:
        data = sources.load(seasons)
    except httpx.HTTPStatusError as error:
        sys.exit(f"Download failed with status {error.response.status_code}: {error.request.url}. Nothing was changed.")
    except httpx.HTTPError as error:
        sys.exit(f"Download failed: {error!r}. Nothing was changed.")
    try:
        with SessionLocal() as db:
            save(db, data)
    except formula.NotEnoughData as error:
        sys.exit(str(error))
    print(f"Fantasy data loaded in {time.monotonic() - started:.0f} seconds.", flush=True)


if __name__ == "__main__":
    main()
