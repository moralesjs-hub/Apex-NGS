from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from src.api import main
from src.db.models import FantasyGame, FantasyPlayer, NGSPassingMetric, NGSRecipientMetric, ScoutingDossier
from src.db.session import get_db


class OfflineAgent(main.ScoutingAgent):
    """Real heuristic dossiers, no Gemini calls."""

    def _call_resilient_llm(self, prompt):
        return None

    def embed_text(self, text):
        return [0.1] * 768


@pytest.fixture
def client(two_seasons, monkeypatch):
    monkeypatch.setattr(main, "get_agent", OfflineAgent)
    main.app.dependency_overrides[get_db] = lambda: two_seasons
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def dossier_seasons(db, player_id):
    return sorted(s for (s,) in db.query(ScoutingDossier.season).filter(ScoutingDossier.player_id == player_id))


def test_lists_loaded_seasons(client):
    answer = client.get("/api/analytics/seasons").json()
    assert (answer["seasons"], answer["default"]) == ([2025, 2024], 2025)


def test_says_how_current_each_season_is(client, two_seasons, add_receiver, add_qb):
    add_receiver("w", season=2024, week=22)  # the playoffs, which season totals leave out
    add_receiver("w", season=2024, week=18)
    add_receiver("w", season=2025, week=5)
    add_qb("q", season=2025, week=6, created_at=datetime(2030, 1, 2, 3, 4, 5, 678))
    add_receiver("t", season=2023)  # only a season total
    answer = client.get("/api/analytics/seasons").json()
    assert answer["last_week"] == {"2024": 18, "2025": 6}
    assert answer["updated_at"] == "2030-01-02T03:04:05Z"
    assert answer["in_progress"] is False

    def game(week, score):
        two_seasons.add(FantasyGame(game_id=f"{week} {score}", season=2025, week=week, kickoff=datetime(2025, 10, 9),
                                    home_team="A", away_team="B", home_score=score, away_score=score))
        two_seasons.commit()
        return client.get("/api/analytics/seasons").json()["in_progress"]

    assert game(6, 20) is False
    assert game(7, None) is False
    assert game(6, None) is True


def test_seasons_answer_without_data_or_without_the_fantasy_tables(client, two_seasons):
    FantasyGame.__table__.drop(two_seasons.get_bind())
    assert client.get("/api/analytics/seasons").json()["in_progress"] is False
    for model in (NGSRecipientMetric, NGSPassingMetric):
        two_seasons.query(model).delete()
    two_seasons.commit()
    assert client.get("/api/analytics/seasons").json() == {
        "seasons": [], "default": None, "last_week": {}, "in_progress": False, "updated_at": None,
    }


@pytest.mark.parametrize("path", ["receivers", "qbs"])
def test_leaderboards_filter_by_season(client, path):
    older = client.get(f"/api/analytics/{path}?season=2024").json()
    latest = client.get(f"/api/analytics/{path}").json()

    assert older["season"] == 2024
    assert {r["season"] for r in older["data"]} == {2024}
    assert latest["season"] == 2025
    assert {r["season"] for r in latest["data"]} == {2025}


def test_percentiles_rank_within_the_selected_season(client):
    older = client.get("/api/analytics/player-percentiles/wr1?season=2024").json()
    latest = client.get("/api/analytics/player-percentiles/wr1?season=2025").json()

    assert older["percentiles"]["separation"] == 50.0
    assert latest["percentiles"]["separation"] == 100.0
    assert client.get("/api/analytics/player-percentiles/wr2?season=2025").status_code == 404


def test_matchup_simulation_filters_by_season(client):
    res = client.get("/api/analytics/matchup-simulation/wr1?season=2024").json()

    assert res["baseline_separation"] == 2.0


@pytest.mark.parametrize("position, player_id", [("receiver", "wr1"), ("qb", "qb1")])
def test_scouting_keeps_one_dossier_per_season(client, two_seasons, position, player_id):
    for season in (2024, 2025, 2025):
        assert client.post(f"/api/scout/{position}/{player_id}?season={season}").status_code == 200

    assert dossier_seasons(two_seasons, player_id) == [2024, 2025]


def test_batch_index_tags_dossiers_with_the_selected_season(client, two_seasons):
    assert client.post("/api/scout/batch-index?season=2024").json()["indexed_count"] == 3

    assert dossier_seasons(two_seasons, "wr1") == [2024]
    assert dossier_seasons(two_seasons, "qb1") == [2024]


def test_pdf_uses_the_selected_seasons_metrics_and_dossier(client, two_seasons, monkeypatch):
    for season in (2024, 2025):
        two_seasons.add(ScoutingDossier(player_id="wr1", season=season, dossier_text=f"dossier {season}"))
    two_seasons.commit()
    captured = {}
    real_pdf = main.generate_scouting_pdf

    def spy(**kwargs):
        captured.update(kwargs)
        return real_pdf(**kwargs)

    monkeypatch.setattr(main, "generate_scouting_pdf", spy)
    res = client.get("/api/scout/export-pdf/wr1?season=2025")

    assert res.content.startswith(b"%PDF")
    assert "2025" in res.headers["content-disposition"]
    assert captured["dossier_text"] == "dossier 2025"
    assert captured["player_data"]["separation"] == 4.0


@pytest.mark.parametrize("key, owner, can_index", [
    ("a key", True, True), ("a key", False, False), (None, True, False), ("your_gemini_api_key_here", True, False),
])
def test_status_says_who_can_build_the_index(client, monkeypatch, key, owner, can_index):
    monkeypatch.setenv("ADMIN_TOKEN", "secret")
    monkeypatch.setattr(main, "get_agent", lambda: OfflineAgent(api_key=key))
    headers = {"X-Admin-Token": "secret" if owner else "guess"}
    assert client.get("/api/system/status", headers=headers).json()["can_index"] is can_index


def rostered(db, player_id, team, status="ACT", last_season=2025):
    db.merge(FantasyPlayer(
        player_id=player_id, player_name="X", search_name="x", position="WR", team=team, roster_status=status,
        last_season=last_season,
    ))
    db.commit()


def now_team(client, kind="receivers", season=None):
    [row] = client.get(f"/api/analytics/{kind}", params={"season": season} if season else {}).json()["data"]
    return row["now_team"]


def test_a_traded_player_has_his_team_of_today(client, two_seasons):
    rostered(two_seasons, "wr1", "KC")
    rostered(two_seasons, "qb1", "ATL", "DEV")
    assert (now_team(client), now_team(client, season=2025), now_team(client, "qbs")) == ("KC", "KC", "ATL")
    assert {row["now_team"] for row in client.get("/api/analytics/receivers?season=2024").json()["data"]} == {None}


@pytest.mark.parametrize("then, roster", [
    ("CIN", None), ("CIN", ("CIN",)), ("CIN", (None,)), ("CIN", ("KC", "CUT")), ("CIN", ("KC", "ACT", 2024)),
    ("LA", ("LAR",)), ("WSH", ("WAS",)),
])
def test_no_team_of_today_when_it_is_the_same_or_unknown(client, two_seasons, then, roster):
    two_seasons.query(NGSRecipientMetric).update({"team": then})
    if roster:
        rostered(two_seasons, "wr1", *roster)
    assert now_team(client) is None


def test_the_leaderboards_work_without_the_fantasy_tables(client, two_seasons):
    FantasyPlayer.__table__.drop(two_seasons.connection())
    two_seasons.commit()
    assert now_team(client) is None and now_team(client, "qbs") is None
