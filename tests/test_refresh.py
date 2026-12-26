"""The route the host's scheduler calls to refresh the data."""
from datetime import date

import pytest
from fastapi.testclient import TestClient

from src.api import main, refresh
from src.fantasy import ingest
from src.ingestion import ngs_loader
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
    return ran, errors


@pytest.fixture
def client():
    return TestClient(main.app)


def test_the_scheduler_refreshes_both(client, loads):
    response = client.get("/api/cron/refresh", headers=CALLED)

    assert (response.status_code, response.json()) == (200, {"fantasy": "loaded", "next_gen_stats": "loaded"})
    assert loads[0] == ["fantasy", "ngs"]


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"Authorization": SECRET}])
def test_nobody_else_can(client, loads, headers):
    assert client.get("/api/cron/refresh", headers=headers).status_code == 401
    assert loads[0] == []


@pytest.mark.parametrize("secret", ["", "  "])
def test_without_a_secret_nobody_can(client, loads, monkeypatch, secret):
    monkeypatch.setenv("CRON_SECRET", secret)

    assert client.get("/api/cron/refresh", headers={"Authorization": "Bearer "}).status_code == 401
    assert loads[0] == []


def test_one_failure_does_not_stop_the_other_but_fails_the_run(client, loads):
    ran, errors = loads
    errors["fantasy"] = ValueError("postgresql://user:password@host")
    response = client.get("/api/cron/refresh", headers=CALLED)

    assert (response.status_code, response.json()) == (500, {"fantasy": "failed", "next_gen_stats": "loaded"})
    assert ran == ["fantasy", "ngs"]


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
