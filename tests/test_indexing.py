import pytest
from fastapi.testclient import TestClient

import seed_index
from src.api import main
from src.db.models import ScoutingDossier
from src.db.session import get_db


@pytest.fixture
def client(session_factory, agent, monkeypatch):
    def override_db():
        with session_factory() as session:
            yield session

    monkeypatch.setattr(main, "get_agent", lambda: agent)
    monkeypatch.setattr(main.limits, "from_this_network", lambda request: True)
    main.app.dependency_overrides[get_db] = override_db
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


@pytest.fixture(params=["api", "seed_script"])
def reindex(request, client, session_factory, agent, monkeypatch):
    """Runs the same expectations against both code paths that build the index."""
    if request.param == "api":
        def run():
            response = client.post("/api/scout/batch-index")
            assert response.status_code == 200
            return response.json()["indexed_count"]
        return run

    monkeypatch.setattr(seed_index, "SessionLocal", session_factory)
    monkeypatch.setattr(seed_index, "ScoutingAgent", lambda: agent)
    return seed_index.seed


def indexed_ids(db):
    return [row.player_id for row in db.query(ScoutingDossier).order_by(ScoutingDossier.id)]


def test_indexes_six_most_targeted_receivers(db, add_receiver, reindex):
    for player_id, targets in [
        ("a", 20), ("b", 90), ("c", 30), ("d", 170), ("e", 60), ("f", 40), ("g", 150), ("h", 50),
    ]:
        add_receiver(player_id, targets=targets)

    reindex()

    assert indexed_ids(db) == ["d", "g", "b", "e", "h", "f"]


def test_indexes_four_highest_rated_quarterbacks(db, add_qb, reindex):
    for player_id, rating in [("a", 70.0), ("b", 101.5), ("c", 88.0), ("d", 119.6), ("e", 95.0)]:
        add_qb(player_id, passer_rating=rating)

    reindex()

    assert indexed_ids(db) == ["d", "b", "e", "c"]


def test_skips_quarterbacks_with_too_few_attempts(db, add_qb, reindex):
    add_qb("starter", passer_rating=90.0, attempts=20)
    add_qb("one_big_game", passer_rating=158.3, attempts=19)

    reindex()

    assert indexed_ids(db) == ["starter"]


def test_player_with_several_weekly_rows_takes_one_slot(db, add_receiver, reindex):
    for week in range(1, 7):
        add_receiver("star", week=week, targets=20)
    add_receiver("second", week=1, targets=16)

    reindex()

    assert indexed_ids(db) == ["star", "second"]


def test_ties_do_not_depend_on_insert_order(db, add_receiver, reindex):
    for player_id in ["g", "c", "a", "f", "b", "e", "d"]:
        add_receiver(player_id, targets=80)

    reindex()

    assert indexed_ids(db) == ["a", "b", "c", "d", "e", "f"]


def test_reindexing_replaces_instead_of_duplicating(db, add_receiver, reindex):
    add_receiver("a")

    reindex()
    reindex()

    assert indexed_ids(db) == ["a"]


def test_failed_embedding_skips_only_that_player(db, add_receiver, reindex, fake_ai):
    add_receiver("a", player_name="Broken Player", targets=90)
    add_receiver("b", targets=80)
    fake_ai.fail_for = "Broken Player"

    reindex()

    assert indexed_ids(db) == ["b"]


def test_api_reports_how_many_players_were_indexed(client, add_receiver, add_qb):
    add_receiver("wr")
    add_qb("qb")

    assert client.post("/api/scout/batch-index").json() == {"status": "complete", "indexed_count": 2}


def test_search_on_empty_index_returns_no_results(client):
    response = client.post("/api/analytics/semantic-search", json={"query": "vertical burner"})

    assert response.json() == {"results": [], "total_indexed": 0}


def test_search_rejects_query_that_cannot_be_embedded(client, fake_ai):
    fake_ai.fail_for = "vertical"

    response = client.post("/api/analytics/semantic-search", json={"query": "vertical burner"})

    assert response.status_code == 400


def test_percentiles_rank_player_within_cohort(client, add_receiver):
    for player_id, separation in [("a", 2.0), ("b", 3.0), ("c", 4.0), ("d", 5.0)]:
        add_receiver(player_id, avg_separation=separation)

    response = client.get("/api/analytics/player-percentiles/c")

    assert response.json()["percentiles"]["separation"] == 75.0


def test_percentiles_unknown_player_is_404(client):
    assert client.get("/api/analytics/player-percentiles/nobody").status_code == 404
