from datetime import datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from src.api import fantasy, main
from src.db.models import FantasyGame, FantasyVenue
from src.db.session import get_db
from src.fantasy import picks, weather

NOW = datetime(2026, 12, 26, 12)
SUNDAY = datetime(2026, 12, 27, 18)


@pytest.fixture(autouse=True)
def empty(monkeypatch):
    monkeypatch.setattr(weather, "_kept", {})


def game(home, stadium, kickoff=SUNDAY, roof="outdoors"):
    return weather.Game(f"16_{home}", (home, "CAR"), kickoff, stadium, roof)


def hours(**values):
    calm = {"temperature_2m": 50.0, "precipitation": 0.0, "precipitation_probability": 0, "snowfall": 0.0, "wind_speed_10m": 5.0}
    return {name: [value] * 4 for name, value in {**calm, **values}.items()}


@pytest.mark.parametrize("values, kind, text", [
    ({}, "fair", "50°F, wind 5 mph"),
    ({"wind_speed_10m": 14.4}, "fair", "50°F, wind 14 mph"),
    ({"wind_speed_10m": 14.6}, "wind", "50°F, wind 15 mph"),
    ({"precipitation": 0.1, "precipitation_probability": 80}, "rain", "50°F, wind 5 mph, rain likely"),
    ({"precipitation": 0.1, "precipitation_probability": 40}, "fair", "50°F, wind 5 mph"),
    ({"precipitation": 0.01, "precipitation_probability": 90}, "fair", "50°F, wind 5 mph"),
    ({"precipitation": 0.1, "snowfall": 0.4, "precipitation_probability": 80}, "snow", "50°F, wind 5 mph, snow likely"),
    ({"precipitation": 0.1, "snowfall": 0.4, "precipitation_probability": 80, "wind_speed_10m": 20.0,
      "temperature_2m": -3.0}, "wind", "−3°F, wind 20 mph, snow likely"),
    ({"temperature_2m": 20.0}, "cold", "20°F, wind 5 mph"),
])
def test_the_kind_is_what_matters_most_and_the_text_has_it_all(values, kind, text):
    assert weather.describe(hours(**values)) == (kind, text)


def answer_for(*winds):
    """A forecast for every place asked about, from noon on Sunday (UTC) for a day."""
    calls = []

    def answer(request):
        calls.append(request.url.params)
        times = [(SUNDAY + timedelta(hours=n - 6)).strftime("%Y-%m-%dT%H:%M") for n in range(24)]
        places = [{"hourly": {"time": times, **{k: v * 6 for k, v in hours().items()}, "wind_speed_10m": wind}} for wind in winds]
        return httpx.Response(200, json=places if len(places) > 1 else places[0])
    return httpx.MockTransport(answer), calls


def test_each_game_gets_the_hours_and_the_stadium_it_is_played_in():
    early, late = [0.0] * 6 + [20.0] * 4 + [0.0] * 14, [0.0] * 9 + [16.0] * 4 + [0.0] * 11
    transport, calls = answer_for(early, late)  # by stadium: CHI98, PIT00
    games = (game("PIT", "PIT00", SUNDAY + timedelta(hours=3, minutes=25)), game("CHI", "CHI98"))
    found = weather.describe_all(games, NOW, transport)
    assert found == ([{"teams": ["PIT", "CAR"], "kind": "wind", "text": "50°F, wind 16 mph"},
                      {"teams": ["CHI", "CAR"], "kind": "wind", "text": "50°F, wind 20 mph"}], True)
    assert calls[0]["latitude"] == "41.862,40.447"
    assert (calls[0]["start_hour"], calls[0]["end_hour"]) == ("2026-12-27T18:00", "2026-12-28T00:00")
    assert weather.describe_all(games, NOW, transport) == found and len(calls) == 1


def test_games_without_a_forecast_say_why():
    transport, calls = answer_for([10.0] * 24)
    found, complete = weather.describe_all((
        game("PIT", "PIT00"), game("DET", "DET00", roof="dome"), game("DAL", "DAL00", roof="closed"),
        game("IND", "IND00", roof=None), game("DEN", "DEN00", NOW + timedelta(days=8)), game("X", "elsewhere"),
    ), NOW, transport)
    assert {row["teams"][0]: row["kind"] for row in found} == {
        "PIT": "fair", "DET": "indoors", "DAL": "indoors", "IND": "roof", "DEN": "later"}
    assert complete and calls[0]["latitude"] == "40.447"
    assert weather.describe_all((), NOW) == ([], True)


@pytest.mark.parametrize("response", [
    httpx.Response(500), httpx.Response(200, text="no"), httpx.Response(200, json={}), httpx.Response(200, json=[]),
    httpx.Response(200, json={"hourly": {"time": []}}),
])
def test_without_an_answer_the_rest_stays_and_nobody_waits_twice(response):
    calls = []

    def answer(request):
        calls.append(1)
        return response
    for _ in range(2):
        found, complete = weather.describe_all(
            (game("PIT", "PIT00"), game("DET", "DET00", roof="dome")), NOW, httpx.MockTransport(answer))
        assert [row["kind"] for row in found] == ["indoors"] and not complete
    assert len(calls) == 1


def test_the_route(db, monkeypatch):
    for number, (home, stadium, kickoff, roof) in enumerate([
        ("PIT", "PIT00", SUNDAY, "outdoors"), ("CHI", "CHI98", NOW - timedelta(hours=1), "outdoors"),
        ("DET", "DET00", SUNDAY, "dome"), ("SF", None, SUNDAY, None),
    ]):
        db.add(FantasyGame(game_id=str(number), season=2026, week=16, kickoff=kickoff, home_team=home, away_team="CAR"))
        if stadium:
            db.add(FantasyVenue(game_id=str(number), season=2026, stadium_id=stadium, roof=roof))
    db.commit()
    real = weather.describe_all
    monkeypatch.setattr(weather, "describe_all", lambda games, now: real(games, now, transport))
    monkeypatch.setattr(picks, "current_week", lambda db, now: (2026, 16))
    main.app.dependency_overrides[get_db] = lambda: db
    main.app.dependency_overrides[fantasy.get_now] = lambda: NOW
    indoors = {"teams": ["DET", "CAR"], "kind": "indoors", "text": "Indoors"}
    try:
        client = TestClient(main.app)
        transport, _ = answer_for([20.0] * 24)
        first = client.get("/api/fantasy/weather?week=16")
        assert first.json() == {"week": 16, "games": [
            indoors, {"teams": ["PIT", "CAR"], "kind": "wind", "text": "50°F, wind 20 mph"}]}
        assert "s-maxage=1800" in first.headers["cache-control"]
        weather._kept.clear()
        transport = httpx.MockTransport(lambda request: httpx.Response(429))
        failed = client.get("/api/fantasy/weather?week=16")
        assert failed.json()["games"] == [indoors] and "s-maxage=300" in failed.headers["cache-control"]
        assert client.get("/api/fantasy/weather?week=17").json()["games"] == []
        assert client.get("/api/fantasy/weather?week=19").status_code == 422
        # Until the first load after an update there is no such table.
        FantasyVenue.__table__.drop(db.get_bind())
        assert client.get("/api/fantasy/weather?week=16").json() == {"week": 16, "games": []}
    finally:
        main.app.dependency_overrides.clear()
