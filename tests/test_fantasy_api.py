"""The start/sit routes: validation, errors, saving and counting. The pick itself is tested in test_fantasy_picks.py."""
import json
from datetime import datetime

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from src.api import fantasy, limits, main
from src.db.models import AiUsage, FantasyFormula, FantasyPlayer
from src.db.session import get_db
from src.fantasy import picks, sleeper

NOW = datetime(2026, 12, 26, 2, 40)
PICK = {"season": 2026, "week": 16, "scoring": "ppr", "upcoming": True, "pick": "a", "runner_up": "b",
        "notice": "Results of week 15 aren't loaded yet."}


@pytest.fixture
def client(db, monkeypatch):
    monkeypatch.setenv("AI_GATEWAY_API_KEY", "key")
    monkeypatch.setattr(picks, "current_week", lambda db, now: (2026, 16))
    monkeypatch.setattr(picks, "examples", lambda db, now: [["a", "b"]])
    monkeypatch.setattr(picks, "weeks", lambda db, now: [{"week": w, "upcoming": w > 15} for w in (15, 16)])
    monkeypatch.setattr(picks, "make_pick", lambda db, ids, week, scoring, now: {**PICK, "week": week})
    monkeypatch.setattr(picks, "save_pick", lambda db, pick, now: True)
    db.add_all([
        FantasyPlayer(player_id=i, player_name=name, search_name=name, position="WR", team=team, last_season=season)
        for i, name, team, season in [
            ("b", "Bo", "CIN", 2025), ("a", "Al", None, 2026), ("old", "Cy", "CIN", 2024),
        ]
    ])
    db.commit()
    main.app.dependency_overrides[get_db] = lambda: db
    main.app.dependency_overrides[fantasy.get_now] = lambda: NOW
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def fail(error):
    def raise_it(*args):
        raise error
    return raise_it


def used(db):
    """Counts by kind, "all" being the whole site's. The site's own count of questions has to agree with that."""
    rows = db.query(AiUsage).all()
    site = {row.kind: row.count for row in rows if row.visitor == "site"}
    assert site.get("question") == site.get("all")
    return {**site, **{row.kind: row.count for row in rows if row.visitor != "site"}}


def test_ask_route_is_retired(client):
    assert client.post("/api/fantasy/ask", json={"question": "Who?"}).status_code in (404, 405)


def test_status(client, db):
    db.add(FantasyFormula(scoring="ppr", accuracy={}, updated_at=datetime(2026, 12, 26, 2)))
    db.commit()

    assert client.get("/api/fantasy/status").json() == {
        "loaded": True, "season": 2026, "week": 16,
        "weeks": [{"week": 15, "upcoming": False}, {"week": 16, "upcoming": True}],
        "updated_at": "2026-12-26T02:00:00Z", "questions": {"enabled": True, "left": 15, "limit": 15},
    }


@pytest.mark.parametrize("tables", [True, False])
def test_everything_explains_itself_before_data_is_loaded(db, monkeypatch, tables):
    empty = sessionmaker(bind=create_engine("sqlite://"))()
    main.app.dependency_overrides[get_db] = lambda: db if tables else empty
    try:
        client = TestClient(main.app)
        status = client.get("/api/fantasy/status")
        assert status.status_code == 200
        assert status.json() == {
            "loaded": False, "season": None, "week": None, "weeks": [], "updated_at": None,
            "questions": {"enabled": False, "left": 15, "limit": 15},
        }
        others = [
            client.get("/api/fantasy/players"), client.get("/api/fantasy/track-record"),
            client.post("/api/fantasy/pick", json={"player_ids": ["a", "b"]}),
        ]
        assert {(r.status_code, r.json()["detail"]) for r in others} == {(503, fantasy.NOT_LOADED)}
    finally:
        main.app.dependency_overrides.clear()
        empty.close()


def test_players_of_this_season_and_last_by_name(client):
    assert client.get("/api/fantasy/players").json()["players"] == [
        {"player_id": "a", "player_name": "Al", "position": "WR", "team": "FA"},
        {"player_id": "b", "player_name": "Bo", "position": "WR", "team": "CIN"},
    ]
    assert client.get("/api/fantasy/players").json()["examples"] == [["a", "b"]]


def test_example_lineup(client, monkeypatch):
    example = {"week": 17, "player_ids": ["a", "b"]}
    monkeypatch.setattr(picks, "example_lineup", lambda db, now: example)
    assert client.get("/api/fantasy/lineup/example").json() == example
    monkeypatch.setattr(picks, "example_lineup", lambda db, now: None)
    assert client.get("/api/fantasy/lineup/example").json() == {"week": None, "player_ids": []}


@pytest.mark.parametrize("path, body, says", [
    ("pick", {"player_ids": ["a"]}, "2 to 4"),
    ("pick", {"player_ids": ["a", "a"]}, "2 to 4"),
    ("pick", {"player_ids": list("abcde")}, "2 to 4"),
    ("pick", {"player_ids": ["a", "b\u0000"]}, "2 to 4"),
    ("pick", {"player_ids": ["a", "b"], "week": 19}, "week from 1 to 18"),
    ("pick", {"player_ids": ["a", "b"], "scoring": "superflex"}, "PPR"),
])
def test_bad_input_gets_a_sentence(client, db, path, body, says):
    response = client.post(f"/api/fantasy/{path}", json=body)

    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str) and says in response.json()["detail"]
    assert used(db) == {}


def test_other_routes_keep_their_own_validation_errors(client):
    assert isinstance(client.get("/api/analytics/receivers?season=x").json()["detail"], list)


def test_unknown_player_and_week_are_404(client, monkeypatch):
    assert client.post("/api/fantasy/pick", json={"player_ids": ["a", "b"], "week": 3}).status_code == 404
    monkeypatch.setattr(picks, "make_pick", fail(picks.UnknownPlayer("zz")))
    response = client.post("/api/fantasy/pick", json={"player_ids": ["a", "zz"]})
    assert (response.status_code, response.json()["detail"]) == (404, fantasy.UNKNOWN_PLAYER)


def test_pick_uses_the_current_week_and_is_saved(client, db, monkeypatch):
    saved = []
    monkeypatch.setattr(picks, "save_pick", lambda db, pick, now: saved.append((pick, now)))

    response = client.post("/api/fantasy/pick", json={"player_ids": ["a", "b"], "week": None, "scoring": "ppr"})
    assert response.json() == PICK
    assert saved == [(PICK, NOW)]
    assert used(db) == {"save": 1}  # and none of the AI limits


def test_a_failed_save_does_not_fail_the_pick(client, monkeypatch):
    monkeypatch.setattr(picks, "save_pick", fail(RuntimeError("disk full")))
    response = client.post("/api/fantasy/pick", json={"player_ids": ["a", "b"]})
    assert (response.status_code, response.json()) == (200, PICK)


def test_one_visitor_can_only_save_so_many_picks(client, monkeypatch):
    saved = []
    monkeypatch.setattr(limits, "SAVED_PICKS_PER_VISITOR", 2)
    monkeypatch.setattr(picks, "save_pick", lambda *args: saved.append(1))
    responses = [client.post("/api/fantasy/pick", json={"player_ids": ["a", "b"]}) for _ in range(4)]
    assert {r.status_code for r in responses} == {200} and len(saved) == 2


def test_track_record_with_a_label_nobody_got_in_a_season(client, db):
    labels = {"Toss-up": 52.0, "Lean": 60.0, "Good": 70.0, "Strong": 80.0}
    season = {"formula_close": 58.0, "average_close": 54.0, "labels": {**labels, "Strong": None}}
    accuracy = {
        "seasons": [2025], "pairs": 9, "close_pairs": 4, "formula": 64.0, "average": 62.0, "formula_close": 58.0,
        "average_close": 54.0, "labels": labels, "by_season": {"2025": season},
    }
    db.add(FantasyFormula(scoring="ppr", accuracy=accuracy, updated_at=NOW))
    db.commit()
    response = client.get("/api/fantasy/track-record")
    assert response.status_code == 200
    assert response.json()["accuracy"]["by_season"]["2025"]["labels"]["Strong"] is None



def test_another_websites_page_cannot_save_picks(client, db):
    body = json.dumps({"player_ids": ["a", "b"]})
    response = client.post("/api/fantasy/pick", content=body, headers={"Origin": "https://evil.example"})
    assert response.status_code == 403 and used(db) == {}
    assert client.post("/api/fantasy/pick", content=body, headers={"Origin": "http://testserver"}).status_code == 200


ROSTER = "gsis_id,sleeper_id,position\na,101,WR\nb,102.0,WR\nold,103,WR\nkicker,104,K\n,105,WR\nnobody,,TE\n"


def test_sleeper_ids_are_translated_kept_and_survive_a_failed_download(client, monkeypatch):
    monkeypatch.setattr(sleeper, "_kept", {})
    calls = []

    def answer(request):
        calls.append(str(request.url))
        return httpx.Response(200, text=ROSTER) if len(calls) == 1 else httpx.Response(500)

    real = sleeper.people
    monkeypatch.setattr(sleeper, "people", lambda season: real(season, httpx.MockTransport(answer)))
    first = client.get("/api/fantasy/sleeper-ids")
    # "old" last played in 2024, so there is nothing to project.
    assert first.json() == {"season": 2026, "players": {"101": "a", "102": "b"}, "others": {"103": "WR", "104": "K"}}
    assert "max-age=3600" in first.headers["cache-control"]
    assert client.get("/api/fantasy/sleeper-ids").json() == first.json()
    assert len(calls) == 1 and calls[0].endswith("/rosters/roster_2026.csv")
    sleeper._kept[2026] = (0.0, sleeper._kept[2026][1])
    # The old list outlives a failed download, and nobody waits for the next failure.
    for _ in range(3):
        assert client.get("/api/fantasy/sleeper-ids").json() == first.json()
    assert len(calls) == 2


def test_visitors_dont_wait_in_line_for_the_sleeper_list(monkeypatch):
    monkeypatch.setattr(sleeper, "_kept", {2026: (0.0, {"1": {}})})
    with sleeper._lock:  # someone else is downloading
        assert sleeper.people(2026) == {"1": {}}


def test_a_body_that_cannot_be_read_gets_a_sentence(client):
    response = client.post("/api/fantasy/lineup", content=b'{"player_ids":["\xff"]}', headers={"content-type": "application/json"})
    assert (response.status_code, response.json()["detail"]) == (400, "Something in that request wasn't filled in correctly.")


@pytest.mark.parametrize("answer", [httpx.Response(404), httpx.Response(200, text="gsis_id,position\na,WR\n")])
def test_sleeper_ids_say_so_when_there_are_none(client, monkeypatch, answer):
    monkeypatch.setattr(sleeper, "_kept", {})
    real = sleeper.people
    monkeypatch.setattr(sleeper, "people", lambda season: real(season, httpx.MockTransport(lambda request: answer)))
    calls = [client.get("/api/fantasy/sleeper-ids") for _ in range(2)]
    response = calls[-1]
    assert (response.status_code, response.json()["detail"]) == (
        503, "Teams can't be read from Sleeper right now. Try again later.")
