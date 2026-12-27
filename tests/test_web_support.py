"""Endpoints added for the web app, and serving its build."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api import main
from src.api.web import mount_web
from src.db.models import ScoutingDossier
from src.db.session import get_db


@pytest.fixture
def client(two_seasons):
    main.app.dependency_overrides[get_db] = lambda: two_seasons
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_trend_lists_weeks_without_the_season_total(client):
    receiver = client.get("/api/analytics/player-trend/wr1?season=2024").json()
    assert receiver["weeks"] == [{"week": 1, "targets": 20, "separation": 9.0, "cushion": 6.0}]

    passer = client.get("/api/analytics/player-trend/qb1").json()
    assert passer["season"] == 2025
    assert passer["weeks"] == [{"week": 1, "attempts": 30, "time_to_throw": 2.7, "passer_rating": 1.0}]


def test_trend_is_empty_for_a_player_without_weekly_rows(client):
    assert client.get("/api/analytics/player-trend/wr2?season=2024").json()["weeks"] == []


def test_trend_has_every_season_newest_first_with_the_figures_of_the_lists(client):
    seasons = client.get("/api/analytics/player-trend/wr1?season=2024").json()["seasons"]
    assert [(row["season"], row["separation"]) for row in seasons] == [(2025, 4.0), (2024, 2.0)]
    listed = client.get("/api/analytics/receivers?season=2025").json()["data"][0]
    assert seasons[0].items() <= listed.items()

    passer = client.get("/api/analytics/player-trend/qb1").json()["seasons"]
    assert [(row["season"], row["passer_rating"]) for row in passer] == [(2025, 110.0), (2024, 80.0)]
    assert [row["season"] for row in client.get("/api/analytics/player-trend/wr2").json()["seasons"]] == [2024]
    assert client.get("/api/analytics/player-trend/nobody").json()["seasons"] == []


def test_saved_dossier_is_read_per_season_and_never_generated(client, two_seasons):
    two_seasons.add(ScoutingDossier(player_id="wr1", player_name="WR", season=2024, dossier_text="Saved"))
    two_seasons.commit()

    saved = client.get("/api/scout/dossier/wr1?season=2024").json()
    assert (saved["dossier"], saved["indexed"]) == ("Saved", False)
    assert client.get("/api/scout/dossier/wr1?season=2025").json()["dossier"] is None
    assert two_seasons.query(ScoutingDossier).count() == 1


@pytest.mark.parametrize("key, configured", [("", False), ("your_gemini_api_key_here", False), ("real", True)])
def test_status_reports_index_size_and_gemini_key(client, two_seasons, monkeypatch, key, configured):
    monkeypatch.setenv("GEMINI_API_KEY", key)
    two_seasons.add_all([
        ScoutingDossier(player_id="a", player_name="A", season=2024, dossier_text="x", embedding=[0.1] * 768),
        ScoutingDossier(player_id="b", player_name="B", season=2024, dossier_text="not searchable"),
    ])
    two_seasons.commit()

    status = client.get("/api/system/status").json()
    assert status["seasons"] == [2025, 2024]
    assert status["indexed_dossiers"] == {"2024": 1}
    assert status["gemini_configured"] is configured


def test_other_websites_may_not_read_the_api(client):
    response = client.get("/api/analytics/seasons", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


@pytest.mark.parametrize("change, says", [
    ({"query": "x" * 301}, "300 characters"), ({"limit": 21}, "1 to 20"), ({"limit": -1}, "1 to 20"),
])
def test_a_search_too_large_is_refused_in_a_sentence(client, change, says):
    response = client.post("/api/analytics/semantic-search", json={"query": "deep threat", **change})
    assert response.status_code == 422 and says in response.json()["detail"]


def test_built_web_app_is_served_without_hiding_the_api(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "app.js").write_text("js")
    (tmp_path / "index.html").write_text("web app")
    app = FastAPI()
    app.get("/api/thing")(lambda: "thing")
    assert mount_web(app, tmp_path)
    client = TestClient(app)

    assert client.get("/").text == "web app"
    assert client.get("/compare").text == "web app"
    script = client.get("/assets/app.js")
    assert script.text == "js" and "immutable" in script.headers["cache-control"]
    assert "immutable" not in client.get("/").headers["cache-control"]
    assert client.get("/api/thing").json() == "thing"
    assert client.get("/api/unknown").status_code == 404


def test_api_runs_without_a_web_build(tmp_path):
    assert not mount_web(FastAPI(), tmp_path)
