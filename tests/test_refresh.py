"""The route the host's scheduler calls to refresh the data."""
from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from src.api import main, refresh
from src.db.models import NGSPassingMetric, NGSRecipientMetric
from src.fantasy import ingest
from src.ingestion import ngs_loader, player_stats, team_stats
from tests.conftest import passer, receiver

SECRET = "a long random secret"
CALLED = {"Authorization": f"Bearer {SECRET}"}


@pytest.fixture
def loads(monkeypatch):
    """Records which loads ran, in place of the real ones. Put an exception in `errors` to make one fail."""
    ran, errors = [], {}

    def stand_in(name):
        def load():
            ran.append(name)
            if name in errors:
                raise errors[name]
        return load

    monkeypatch.setenv("CRON_SECRET", SECRET)
    monkeypatch.setattr(ingest, "refresh", stand_in("fantasy"))
    monkeypatch.setattr(refresh, "refresh_ngs", stand_in("ngs"))
    monkeypatch.setattr(player_stats, "refresh", stand_in("positions"))
    monkeypatch.setattr(team_stats, "refresh", stand_in("teams"))
    return ran, errors


@pytest.fixture
def client():
    return TestClient(main.app)


def test_the_scheduler_refreshes_everything(client, loads):
    response = client.get("/api/cron/refresh", headers=CALLED)

    assert (response.status_code, response.json()) == (200, {"fantasy": "loaded", "next_gen_stats": "loaded", "positions": "loaded", "teams": "loaded"})
    assert loads[0] == ["fantasy", "ngs", "positions", "teams"]


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"Authorization": SECRET}])
def test_nobody_else_can(client, loads, headers):
    assert client.get("/api/cron/refresh", headers=headers).status_code == 401
    assert loads[0] == []


@pytest.mark.parametrize("secret", ["", "  "])
def test_without_a_secret_nobody_can(client, loads, monkeypatch, secret):
    monkeypatch.setenv("CRON_SECRET", secret)

    assert client.get("/api/cron/refresh", headers={"Authorization": "Bearer "}).status_code == 401
    assert loads[0] == []


def test_one_failure_does_not_stop_the_others_but_fails_the_run(client, loads):
    ran, errors = loads
    errors["fantasy"] = ValueError("postgresql://user:password@host")
    response = client.get("/api/cron/refresh", headers=CALLED)

    assert (response.status_code, response.json()) == (500, {"fantasy": "failed", "next_gen_stats": "loaded", "positions": "loaded", "teams": "loaded"})
    assert ran == ["fantasy", "ngs", "positions", "teams"]


def test_a_run_sent_twice_is_not_a_failure(client, loads):
    loads[1]["fantasy"] = ingest.AlreadyRunning("busy")

    assert client.get("/api/cron/refresh", headers=CALLED).status_code == 200


@pytest.mark.parametrize("today, current", [(date(2026, 12, 26), 2026), (date(2027, 2, 1), 2026), (date(2027, 9, 1), 2027)])
def test_an_empty_database_gets_every_season(db, today, current):
    assert ngs_loader.seasons_to_refresh(db, today) == list(range(2024, current + 1))


def test_only_the_current_season_and_incomplete_ones_are_loaded_again(db):
    db.add_all([receiver("wr1", 2024), passer("qb1", 2024), receiver("wr1", 2025), receiver("wr1", 2026), passer("qb1", 2026)])
    db.commit()

    assert ngs_loader.seasons_to_refresh(db, date(2026, 12, 26)) == [2025, 2026]


@pytest.fixture
def full_seasons(db):
    """2024 to 2026 loaded, with nothing wrong."""
    for season in (2024, 2025, 2026):
        db.add_all([receiver("wr1", season), receiver("wr1", season, week=1), passer("qb1", season), passer("qb1", season, week=1)])
    db.commit()
    return db


@pytest.mark.parametrize("model", [NGSRecipientMetric, NGSPassingMetric])
@pytest.mark.parametrize("week, team", [(0, "MIN"), (1, "LAR")])  # not the team of the volume, and an old code
def test_a_loaded_season_with_wrong_teams_is_loaded_again(full_seasons, model, week, team):
    db = full_seasons
    assert ngs_loader.seasons_to_refresh(db, date(2026, 12, 26)) == [2026]
    db.query(model).filter_by(season=2024, week=week).update({"team": team})
    db.commit()

    assert ngs_loader.seasons_to_refresh(db, date(2026, 12, 26)) == [2024, 2026]


@pytest.mark.parametrize("source_has_the_season", [True, False])
def test_wrong_teams_are_only_loaded_again_once(full_seasons, monkeypatch, source_has_the_season):
    """The source still has the wrong teams, or no longer has the season at all."""
    db = full_seasons
    for model in (NGSRecipientMetric, NGSPassingMetric):
        db.query(model).filter_by(season=2024).update({"team": "LAR"})
        db.query(model).filter_by(season=2024, week=0).update({"team": "MIN"})
    db.commit()
    rows = [{"player_gsis_id": "p1", "season": 2024, "week": week, "team_abbr": team, "targets": 9, "attempts": 9}
            for week, team in ((0, "MIN"), (1, "LAR"))]
    data = pd.DataFrame(rows if source_has_the_season else [])
    monkeypatch.setattr(ngs_loader.nfl, "import_ngs_data", lambda stat_type, years: data)
    ngs_loader.ingest_seasons([2024], db=db)

    assert ngs_loader.seasons_to_refresh(db, date(2026, 12, 26)) == [2026]
    assert {team for (team,) in db.query(NGSRecipientMetric.team).filter_by(season=2024)} == {"LA"}
