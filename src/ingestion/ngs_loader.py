import argparse
from collections import defaultdict
from datetime import date
from typing import Any, List, Optional, Sequence
import nfl_data_py as nfl
import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from src.analytics.metrics import main_team
from src.db.models import NGSPassingMetric, NGSRecipientMetric
from src.db.session import SessionLocal, init_db

# Add a year here once nflverse publishes it, or pass seasons on the command line.
DEFAULT_SEASONS = (2024, 2025, 2026)
OLD_TEAM_CODES = {"LAR": "LA"}  # nflverse has used both for the Rams
VOLUMES = {NGSRecipientMetric: "targets", NGSPassingMetric: "attempts"}
LOCK = 20260911  # any number no other program uses for an advisory lock on this database


def _wait_for_other_loads(db: Session) -> None:
    """Until this transaction ends, so that two loads at once can't both insert a season. SQLite is only used in tests."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(LOCK)))


def safe_float(val, default=0.0):
    if val is None or pd.isna(val):
        return default
    try:
        return float(val)
    except (ValueError, TypeError):
        return default


def safe_int(val, default=0):
    if val is None or pd.isna(val):
        return default
    try:
        return int(val)
    except (ValueError, TypeError):
        return default


def _right_teams(model, rows: Sequence[Any]) -> List[str]:
    """The team each row should have. The source gives season totals (week 0) a player's latest team, even one he
    joined after that season, so they get the team he had the most targets or attempts for."""
    teams = [OLD_TEAM_CODES.get(row.team, row.team) for row in rows]
    weeks = defaultdict(list)
    for row, team in zip(rows, teams):
        weeks[row.season, row.player_id].append((row.week, team, getattr(row, VOLUMES[model])))
    return [
        (main_team(weeks[row.season, row.player_id]) or team) if row.week == 0 else team
        for row, team in zip(rows, teams)
    ]


def _correct_teams(model, rows: Sequence[Any]) -> None:
    for row, team in zip(rows, _right_teams(model, rows)):
        row.team = team


def _correct_stored_teams(db: Session, model, season: int) -> None:
    """For a season the source no longer has, which would otherwise be chosen for a refresh every time."""
    _wait_for_other_loads(db)
    _correct_teams(model, db.query(model).filter(model.season == season).all())
    db.commit()


def ingest_receiving_ngs(season: int, db: Session = None):
    close_session = False
    if db is None:
        db = SessionLocal()
        close_session = True

    try:
        print(f"--> [1/2] Fetching {season} NGS receiving data...", flush=True)
        df = nfl.import_ngs_data(stat_type="receiving", years=[season])

        if df is None or df.empty:
            print(f"No receiving data returned for {season}.", flush=True)
            _correct_stored_teams(db, NGSRecipientMetric, season)
            return 0

        _wait_for_other_loads(db)
        db.query(NGSRecipientMetric).filter(NGSRecipientMetric.season == season).delete()

        records = []
        for _, row in df.iterrows():
            player_id = str(row.get("player_gsis_id") or row.get("player_id") or "UNKNOWN")
            player_name = str(row.get("player_display_name") or "Unknown")
            team = str(row.get("team_abbr") or "FA")
            week = safe_int(row.get("week"), 0)

            metric = NGSRecipientMetric(
                player_id=player_id,
                player_name=player_name,
                team=team,
                season=season,
                week=week,
                avg_cushion=safe_float(row.get("avg_cushion")),
                avg_separation=safe_float(row.get("avg_separation")),
                avg_intended_air_yards=safe_float(row.get("avg_intended_air_yards")),
                catch_percentage=safe_float(row.get("catch_percentage")),
                share_of_intended_air_yards=safe_float(row.get("percent_share_of_intended_air_yards")),
                targets=safe_int(row.get("targets")),
                receptions=safe_int(row.get("receptions")),
                yards=safe_int(row.get("yards")),
                tds=safe_int(row.get("rec_touchdowns")),
            )
            records.append(metric)

        _correct_teams(NGSRecipientMetric, records)
        db.bulk_save_objects(records)
        db.commit()
        print(f"--> Ingested {len(records)} receiving records for {season}.", flush=True)
        return len(records)
    except Exception as e:
        db.rollback()
        print(f"Error ingesting receiving data: {e}", flush=True)
        raise
    finally:
        if close_session:
            db.close()


def ingest_passing_ngs(season: int, db: Session = None):
    close_session = False
    if db is None:
        db = SessionLocal()
        close_session = True

    try:
        print(f"--> [2/2] Fetching {season} NGS passing data...", flush=True)
        df = nfl.import_ngs_data(stat_type="passing", years=[season])

        if df is None or df.empty:
            print(f"No passing data returned for {season}.", flush=True)
            _correct_stored_teams(db, NGSPassingMetric, season)
            return 0

        _wait_for_other_loads(db)
        db.query(NGSPassingMetric).filter(NGSPassingMetric.season == season).delete()

        records = []
        for _, row in df.iterrows():
            player_id = str(row.get("player_gsis_id") or row.get("player_id") or "UNKNOWN")
            player_name = str(row.get("player_display_name") or "Unknown")
            team = str(row.get("team_abbr") or "FA")
            week = safe_int(row.get("week"), 0)

            metric = NGSPassingMetric(
                player_id=player_id,
                player_name=player_name,
                team=team,
                season=season,
                week=week,
                avg_time_to_throw=safe_float(row.get("avg_time_to_throw")),
                avg_completed_air_yards=safe_float(row.get("avg_completed_air_yards")),
                avg_intended_air_yards=safe_float(row.get("avg_intended_air_yards")),
                aggressiveness_pct=safe_float(row.get("aggressiveness")),
                expected_completion_pct=safe_float(row.get("expected_completion_percentage")),
                completion_pct_over_expected=safe_float(row.get("completion_percentage_above_expectation")),
                passer_rating=safe_float(row.get("passer_rating")),
                attempts=safe_int(row.get("attempts")),
                completions=safe_int(row.get("completions")),
            )
            records.append(metric)

        _correct_teams(NGSPassingMetric, records)
        db.bulk_save_objects(records)
        db.commit()
        print(f"--> Ingested {len(records)} passing records for {season}.", flush=True)
        return len(records)
    except Exception as e:
        db.rollback()
        print(f"Error ingesting passing data: {e}", flush=True)
        raise
    finally:
        if close_session:
            db.close()


def ingest_seasons(seasons: Sequence[int] = DEFAULT_SEASONS, db: Optional[Session] = None) -> None:
    """Loads receiving and passing data, replacing each season's existing rows."""
    for season in seasons:
        ingest_receiving_ngs(season, db=db)
        ingest_passing_ngs(season, db=db)


def _seasons_with_wrong_teams(db: Session) -> set:
    """Loading a season corrects its teams, so no season is found twice."""
    wrong = set()
    for model, volume in VOLUMES.items():
        rows = db.query(model.player_id, model.season, model.week, model.team, getattr(model, volume)).all()
        wrong.update(row.season for row, team in zip(rows, _right_teams(model, rows)) if row.team != team)
    return wrong


def seasons_to_refresh(db: Session, today: date) -> List[int]:
    """The season being played, or the last one played, plus any earlier one that isn't fully loaded or has wrong teams."""
    current = today.year if today.month >= 9 else today.year - 1
    loaded = [set(db.scalars(select(model.season).distinct())) for model in VOLUMES]
    wrong = _seasons_with_wrong_teams(db)
    return [season for season in range(DEFAULT_SEASONS[0], current + 1)
            if season == current or season in wrong or not all(season in seasons for seasons in loaded)]


def parse_seasons(argv: Optional[Sequence[str]] = None) -> List[int]:
    parser = argparse.ArgumentParser(description="Load Next Gen Stats seasons from nflverse.")
    parser.add_argument("seasons", nargs="*", type=int, help="seasons to load, e.g. 2025 2026")
    return parser.parse_args(argv).seasons or list(DEFAULT_SEASONS)


if __name__ == "__main__":
    selected_seasons = parse_seasons()
    init_db()
    ingest_seasons(selected_seasons)
    print("Ingestion pipeline finished successfully!", flush=True)