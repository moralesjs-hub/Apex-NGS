import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.db.models import NGSPassingMetric, NGSRecipientMetric
from src.db.session import Base


def receiver(player_id, season, week=0, **overrides):
    values = dict(
        player_id=player_id, player_name=f"WR {player_id}", team="CIN", season=season, week=week,
        avg_cushion=6.0, avg_separation=3.0, avg_intended_air_yards=10.0,
        catch_percentage=65.0, targets=100, receptions=65,
    )
    return NGSRecipientMetric(**{**values, **overrides})


def passer(player_id, season, week=0, **overrides):
    values = dict(
        player_id=player_id, player_name=f"QB {player_id}", team="CIN", season=season, week=week,
        avg_time_to_throw=2.7, aggressiveness_pct=15.0, completion_pct_over_expected=1.0,
        passer_rating=95.0, attempts=400,
    )
    return NGSPassingMetric(**{**values, **overrides})


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()
    engine.dispose()


@pytest.fixture
def two_seasons(db):
    """wr1 and qb1 play both seasons; wr2 only 2024. Weekly rows sit beside the week 0 totals."""
    for season, separation, rating in [(2024, 2.0, 80.0), (2025, 4.0, 110.0)]:
        db.add_all([
            receiver("wr1", season, week=1, avg_separation=9.0, targets=20),
            receiver("wr1", season, avg_separation=separation),
            passer("qb1", season, week=1, passer_rating=1.0, attempts=30),
            passer("qb1", season, passer_rating=rating),
        ])
    db.add(receiver("wr2", 2024))
    db.commit()
    return db
