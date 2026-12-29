"""Loads start/sit data and projections: python -m src.fantasy.ingest [seasons]"""
import argparse
import sys
import time
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional, Sequence

import httpx
import pandas as pd
from sqlalchemy import Integer, delete, func, insert, select
from sqlalchemy.orm import Session

from src.db.models import (
    AiUsage, FantasyFormula, FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyQuestion,
    FantasyVenue, FantasyWeek, PlayoffGame,
)
from src.db.session import SessionLocal, init_db
from src.fantasy import formula, sources
from src.fantasy.scoring import PER_CATCH

KEEP_USAGE_DAYS = 7
KEEP_QUESTION_DAYS = 90
LOCK = 20260910  # any number no other program uses for an advisory lock on this database


class AlreadyRunning(Exception):
    pass


def _lock(db: Session) -> None:
    """Allows one load at a time, until this transaction ends. SQLite is only used in tests."""
    if db.get_bind().dialect.name == "postgresql" and not db.scalar(select(func.pg_try_advisory_xact_lock(LOCK))):
        raise AlreadyRunning("Another load is running on this database. Nothing was changed. Try again later.")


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
    if fresh.empty or stored.empty:
        return stored if fresh.empty else fresh
    return pd.concat([stored, fresh], ignore_index=True)


def _refuse_to_empty(db: Session, fresh: Dict[type, pd.DataFrame], seasons: Sequence[int]) -> None:
    """A season that has rows and suddenly has none in the download is a fault at the source, not news."""
    for model, what in ((FantasyWeek, "statistics"), (FantasyGame, "games"), (FantasyInjury, "injury reports")):
        stored = select(model.season).where(model.season.in_(seasons)).distinct()
        lost = sorted(set(db.scalars(stored)) - set(fresh[model].season))
        if lost:
            raise formula.NotEnoughData(f"The download has no {what} for {', '.join(map(str, lost))}, but the database "
                                        "does. Nothing was changed. Try again later.")
    stored = select(FantasyWeek.season, FantasyWeek.week).where(FantasyWeek.season.in_(seasons)).distinct()
    weeks = fresh[FantasyWeek]
    lost = sorted({tuple(row) for row in db.execute(stored)} - set(zip(weeks.season, weeks.week)))
    if lost:
        named = ", ".join(f"week {week} of {season}" for season, week in lost[:3])
        raise formula.NotEnoughData(f"The download is missing statistics that the database has, such as {named}. "
                                    "Nothing was changed. Try again later.")


def _merge_players(db: Session, fresh: pd.DataFrame, weeks: pd.DataFrame) -> pd.DataFrame:
    """Everyone with a game in `weeks`, with position and last season taken from all their games."""
    stored = _stored(db, FantasyPlayer)
    stored = stored[~stored.player_id.isin(fresh.player_id)]
    players = pd.concat([fresh, stored], ignore_index=True) if len(stored) else fresh
    players = players[players.player_id.isin(weeks.player_id)].reset_index(drop=True)
    last = weeks.sort_values(["season", "week"]).drop_duplicates("player_id", keep="last").set_index("player_id")
    return players.assign(
        position=players.player_id.map(last.position), last_season=players.player_id.map(last.season).astype(int)
    )


def _save_playoffs(db: Session, games: Optional[pd.DataFrame]) -> None:
    """Replaces the seasons that have playoff games. If it fails, the stored ones stay and the rest is still saved."""
    if games is None or games.empty:
        return
    try:
        with db.begin_nested():
            db.execute(delete(PlayoffGame).where(PlayoffGame.season.in_({int(season) for season in games.season})))
            _insert(db, PlayoffGame, games)
    except Exception as error:
        print(f"--> The playoff games could not be saved ({type(error).__name__}). The stored ones stay.", flush=True)


def save(db: Session, data: sources.Sources) -> None:
    """Replaces the seasons in `data`, and all players and projections, or leaves everything as it was."""
    try:
        _lock(db)
        seasons = sorted({int(season) for season in data.games.season} | {int(season) for season in data.weeks.season})
        fresh_weeks = formula.published(data.weeks)
        _refuse_to_empty(db, {FantasyWeek: fresh_weeks, FantasyGame: data.games, FantasyInjury: data.injuries}, seasons)
        weeks = _with_stored(db, FantasyWeek, fresh_weeks, seasons)
        games = _with_stored(db, FantasyGame, data.games, seasons)
        players = _merge_players(db, data.players, weeks)
        injuries = data.injuries.assign(injury=data.injuries.injury.str.slice(0, FantasyInjury.injury.type.length))

        results = {}
        for scoring in PER_CATCH:
            print(f"--> Projecting {scoring} points...", flush=True)
            results[scoring] = formula.run(weeks, games, players, scoring)

        print("--> Saving...", flush=True)
        for model in (FantasyWeek, FantasyGame, FantasyInjury, FantasyVenue):
            db.execute(delete(model).where(model.season.in_(seasons)))
        for model in (FantasyPlayer, FantasyProjection, FantasyFormula):
            db.execute(delete(model))
        _insert(db, FantasyPlayer, players)
        _insert(db, FantasyWeek, fresh_weeks)
        _insert(db, FantasyGame, data.games)
        _insert(db, FantasyInjury, injuries)
        _insert(db, FantasyVenue, data.venues)
        _save_playoffs(db, data.playoffs)
        for scoring, result in results.items():
            _insert(db, FantasyProjection, result.projections)
            db.add(FantasyFormula(scoring=scoring, accuracy=result.accuracy, updated_at=datetime.utcnow()))
        db.execute(delete(AiUsage).where(AiUsage.day < date.today() - timedelta(days=KEEP_USAGE_DAYS)))
        db.execute(delete(FantasyQuestion).where(
            FantasyQuestion.created_at < datetime.utcnow() - timedelta(days=KEEP_QUESTION_DAYS)
        ))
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
    parser.add_argument(
        "seasons", nargs="*", type=int,
        help=f"seasons to load, e.g. 2026. Without any: every season since {sources.FIRST_SEASON}, with a new one "
             f"added {sources.OPENS_BEFORE.days} days before its first game. The page shows the newest season loaded.",
    )
    return sorted(set(parser.parse_args(argv).seasons))


def refresh(seasons: Sequence[int] = ()) -> None:
    """Downloads and saves the given seasons, or every open one. Raises, with nothing changed, if anything fails."""
    with SessionLocal() as db:
        _lock(db)  # before downloading, and so that two first loads do not create the tables at the same time
        init_db()
    print(f"--> Downloading {', '.join(map(str, seasons)) or 'all seasons'}...", flush=True)
    data = sources.load(seasons, datetime.utcnow())
    with SessionLocal() as db:
        save(db, data)


def main(argv: Optional[Sequence[str]] = None) -> None:
    seasons = parse_seasons(argv)
    started = time.monotonic()
    try:
        refresh(seasons)
    except httpx.HTTPStatusError as error:
        sys.exit(f"Download failed with status {error.response.status_code}: {error.request.url}. Nothing was changed.")
    except httpx.HTTPError as error:
        sys.exit(f"Download failed: {error!r}. Nothing was changed.")
    except (AlreadyRunning, sources.NotPublished, formula.NotEnoughData) as error:
        sys.exit(str(error))
    print(f"Fantasy data loaded in {time.monotonic() - started:.0f} seconds.", flush=True)


if __name__ == "__main__":
    main()
