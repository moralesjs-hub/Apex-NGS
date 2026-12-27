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


def game(home, stadium, kickoff=SUNDAY, away="CAR"):
    return weather.Game(f"16_{home}", (home, away), kickoff, stadium)


def hours(**values):
    calm = {"temperature_2m": 50.0, "precipitation": 0.0, "precipitation_probability": 0, "snowfall": 0.0, "wind_speed_10m": 5.0}
    return {name: [value] * 4 for name, value in {**calm, **values}.items()}


@pytest.mark.parametrize("values, text, windy", [
    ({}, None, False),
    ({"wind_speed_10m": 14.4}, None, False),
    ({"wind_speed_10m": 14.6}, "Wind about 15 mph", True),
    ({"precipitation": 0.1, "precipitation_probability": 80}, "Rain likely", False),
    ({"precipitation": 0.1, "precipitation_probability": 40}, None, False),
    ({"precipitation": 0.01, "precipitation_probability": 90}, None, False),
    ({"precipitation": 0.1, "snowfall": 0.4, "precipitation_probability": 80, "wind_speed_10m": 20.0,
      "temperature_2m": -3.0}, "Wind about 20 mph, snow likely, down to −3°F", True),
    ({"temperature_2m": 20.0}, "Down to 20°F", False),
])
def test_only_weather_that_matters_is_described(values, text, windy):
    assert weather.describe(hours(**values)) == (text, windy)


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
    found = weather.warnings(games, transport)
    assert found == [{"teams": ["PIT", "CAR"], "text": "Wind about 16 mph", "windy": True},
                     {"teams": ["CHI", "CAR"], "text": "Wind about 20 mph", "windy": True}]
    assert calls[0]["latitude"] == "41.862,40.447"
    assert (calls[0]["start_hour"], calls[0]["end_hour"]) == ("2026-12-27T18:00", "2026-12-28T00:00")
    assert weather.warnings(games, transport) == found and len(calls) == 1


def test_one_game_on_its_own():
    transport, _ = answer_for([30.0] * 24)
    assert weather.warnings((game("PIT", "PIT00"),), transport)[0]["text"] == "Wind about 30 mph"
    assert weather.warnings(()) == []


@pytest.mark.parametrize("response", [
    httpx.Response(500), httpx.Response(200, text="no"), httpx.Response(200, json={}), httpx.Response(200, json=[]),
    httpx.Response(200, json={"hourly": {"time": []}}),
])
def test_without_a_forecast_there_are_no_warnings_and_nobody_waits_twice(response):
    calls = []

    def answer(request):
        calls.append(1)
        return response
    for _ in range(2):
        assert weather.warnings((game("PIT", "PIT00"),), httpx.MockTransport(answer)) is None
    assert len(calls) == 1


def test_the_route(db, monkeypatch):
    for number, (home, stadium, kickoff) in enumerate([
        ("PIT", "PIT00", SUNDAY), ("CHI", "CHI98", NOW - timedelta(hours=1)), ("DEN", "DEN00", NOW + timedelta(days=8)),
        ("SF", "elsewhere", SUNDAY), ("MIN", None, SUNDAY),
    ]):
        db.add(FantasyGame(game_id=str(number), season=2026, week=16, kickoff=kickoff, home_team=home, away_team="CAR"))
        if stadium:
            db.add(FantasyVenue(game_id=str(number), season=2026, stadium_id=stadium))
    db.commit()
    real, asked = weather.warnings, []

    def warnings(games):
        asked.append([game.teams[0] for game in games])
        return real(games, transport)
    monkeypatch.setattr(weather, "warnings", warnings)
    monkeypatch.setattr(picks, "current_week", lambda db, now: (2026, 16))
    main.app.dependency_overrides[get_db] = lambda: db
    main.app.dependency_overrides[fantasy.get_now] = lambda: NOW
    try:
        client = TestClient(main.app)
        transport, _ = answer_for([20.0] * 24)
        first = client.get("/api/fantasy/weather?week=16")
        assert first.json() == {"week": 16, "checked": ["CAR", "PIT"], "games": [
            {"teams": ["PIT", "CAR"], "text": "Wind about 20 mph", "windy": True}]}
        assert "s-maxage=1800" in first.headers["cache-control"] and asked == [["PIT"]]
        weather._kept.clear()
        transport = httpx.MockTransport(lambda request: httpx.Response(429))
        assert client.get("/api/fantasy/weather?week=16").json() == {"week": 16, "checked": [], "games": []}
        assert client.get("/api/fantasy/weather?week=17").json()["games"] == []
        assert client.get("/api/fantasy/weather?week=19").status_code == 422
        # Until the first load after an update there is no such table.
        FantasyVenue.__table__.drop(db.get_bind())
        assert client.get("/api/fantasy/weather?week=16").json() == {"week": 16, "checked": [], "games": []}
    finally:
        main.app.dependency_overrides.clear()
