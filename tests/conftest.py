import os

# Set before any src import so tests can never reach a real database.
os.environ["DATABASE_URL"] = "sqlite://"
os.environ.pop("AI_GATEWAY_API_KEY", None)

import json
import math

import httpx
import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.agents.scouting_writer import ScoutingAgent
from src.db.models import NGSPassingMetric, NGSRecipientMetric
from src.db.session import Base


@pytest.fixture
def session_factory():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    # PostgreSQL has this function from pgvector. SQLite keeps a vector as text.
    event.listen(engine, "connect", lambda connection, _: connection.create_function(
        "vector_norm", 1, lambda vector: vector and math.hypot(*json.loads(vector))))
    Base.metadata.create_all(engine)
    yield sessionmaker(bind=engine, autoflush=False)
    engine.dispose()


@pytest.fixture
def db(session_factory):
    with session_factory() as session:
        yield session


@pytest.fixture
def add_receiver(db):
    def _add(player_id, **overrides):
        values = {
            "player_name": f"Receiver {player_id}",
            "team": "CHS",
            "season": 2024,
            "week": 0,
            "avg_cushion": 5.9,
            "avg_separation": 3.0,
            "avg_intended_air_yards": 10.0,
            "catch_percentage": 65.0,
            "targets": 50,
            "receptions": 30,
        }
        db.add(NGSRecipientMetric(player_id=player_id, **{**values, **overrides}))
        db.commit()

    return _add


@pytest.fixture
def add_qb(db):
    def _add(player_id, **overrides):
        values = {
            "player_name": f"QB {player_id}",
            "team": "CHS",
            "season": 2024,
            "week": 0,
            "avg_time_to_throw": 2.5,
            "aggressiveness_pct": 20.0,
            "completion_pct_over_expected": 1.5,
            "passer_rating": 90.0,
            "attempts": 300,
        }
        db.add(NGSPassingMetric(player_id=player_id, **{**values, **overrides}))
        db.commit()

    return _add


UNIT_VECTOR = [768 ** -0.5] * 768  # 1 long, as the ones that search uses


class FakeGateway:
    """Stands in for the AI gateway only; ScoutingAgent's own code still runs."""

    def __init__(self):
        self.fail_for = None  # embedding any text containing this fails

    def __call__(self, request):
        text = request.content.decode()
        if not request.url.path.endswith("/embeddings") or (self.fail_for and self.fail_for in text):
            return httpx.Response(429, json={"error": {"message": "quota exceeded", "type": "rate_limit"}})
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.1] * 768}]})


@pytest.fixture
def fake_ai():
    return FakeGateway()


@pytest.fixture
def agent(fake_ai):
    return ScoutingAgent(api_key="test-key", transport=httpx.MockTransport(fake_ai))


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
