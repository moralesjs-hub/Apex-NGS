"""Figures by team: how they are made, stored and served."""
from datetime import datetime

import httpx
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from src.analytics.teams import find_team_stats
from src.api import main, web
from src.db.models import FantasyGame, TeamGame
from src.db.session import get_db
from src.ingestion import team_stats


def play(game, team, against, epa, kind="pass", week=1, season_type="REG"):
    return {"game_id": game, "season_type": season_type, "week": week, "posteam": team, "defteam": against,
            "pass": float(kind == "pass"), "rush": float(kind == "rush"), "epa": epa}


def totals(game, team, passing=200, sacked=-10, rushing=100, picks=1, fumbles=0, season_type="REG"):
    return {"game_id": game, "season_type": season_type, "team": team, "passing_yards": passing, "sack_yards_lost": sacked,
            "rushing_yards": rushing, "passing_interceptions": picks, "sack_fumbles_lost": fumbles, "rushing_fumbles_lost": None,
            "receiving_fumbles_lost": 0}


@pytest.fixture
def files():
    return {
        "plays": pd.DataFrame([
            play("g1", "KC", "LV", 0.5),
            play("g1", "KC", "LV", -0.1, "rush"),
            play("g1", "KC", "LV", 3.0, "kickoff"),  # neither a pass nor a run
            play("g1", "KC", "LV", None),  # not rated
            play("g1", None, None, 0.2),  # nobody's play
            play("g1", "LV", "KC", -0.6),
            play("g9", "KC", "LV", 5.0, week=19, season_type="POST"),
            play("g8", "KC", "LV", 1.0, week=2),  # no totals for this game yet
        ]),
        "totals": pd.DataFrame([totals("g1", "KC"), totals("g1", "LV", fumbles=2), totals("g9", "KC", season_type="POST")]),
    }


def test_a_row_is_one_teams_passes_and_runs_in_one_game(files):
    kc, lv = sorted(team_stats.tidy(2026, files), key=lambda r: r["team"])

    assert kc == {"season": 2026, "game_id": "g1", "week": 1, "team": "KC", "opponent": "LV", "plays": 2, "epa": pytest.approx(0.4),
                  "pass_plays": 1, "pass_epa": 0.5, "rush_plays": 1, "rush_epa": -0.1, "yards": 290, "turnovers": 1}
    assert (lv["team"], lv["opponent"], lv["epa"], lv["turnovers"]) == ("LV", "KC", -0.6, 3)


def row(game, team, opponent, week=1, plays=10, epa=1.0, season=2026, **figures):
    return {"season": season, "game_id": game, "week": week, "team": team, "opponent": opponent, "plays": plays, "epa": epa,
            "pass_plays": 6, "pass_epa": epa, "rush_plays": 4, "rush_epa": 0.0, "yards": 300, "turnovers": 1, **figures}


def test_a_new_load_replaces_the_season_but_never_loses_a_game(db):
    team_stats.save(db, 2025, [row("old", "KC", "LV", season=2025)])
    team_stats.save(db, 2026, [row("g1", "KC", "LV"), row("g1", "LV", "KC")])
    team_stats.save(db, 2026, [row("g1", "KC", "LV", epa=2.0), row("g1", "LV", "KC"), row("g2", "KC", "DEN", week=2)])
    assert sorted((r.game_id, r.team, r.epa) for r in db.query(TeamGame)) == [
        ("g1", "KC", 2.0), ("g1", "LV", 1.0), ("g2", "KC", 1.0), ("old", "KC", 1.0)]

    for short in ([row("g1", "KC", "LV")], []):
        with pytest.raises(ValueError, match="missing games"):
            team_stats.save(db, 2026, short)
    assert db.query(TeamGame).count() == 4


def serving(statuses):
    def answer(request):
        name = str(request.url).rsplit("/", 1)[-1]
        return httpx.Response(statuses.get(name, 200), content=b"")
    return httpx.MockTransport(answer)


def test_a_file_that_is_not_there_yet_says_so():
    with pytest.raises(team_stats.NotPublished):
        team_stats.fetch(2027, serving({"play_by_play_2027.parquet": 404}))
    with pytest.raises(httpx.HTTPStatusError):
        team_stats.fetch(2027, serving({"play_by_play_2027.parquet": 500}))


@pytest.fixture
def refreshed(monkeypatch, session_factory):
    """refresh() on an empty database, in September 2026, with 2026 not published. Lists the seasons it asked for."""
    asked = []

    def fetch(season):
        asked.append(season)
        if season == 2026:
            raise team_stats.NotPublished("not yet")
        return season

    class Autumn(team_stats.date):
        @classmethod
        def today(cls):
            return cls(2026, 9, 10)

    monkeypatch.setattr(team_stats, "date", Autumn)
    monkeypatch.setattr(team_stats, "fetch", fetch)
    monkeypatch.setattr(team_stats, "tidy", lambda season, files: [row(f"{season}", "KC", "LV", season=season)])
    monkeypatch.setattr(team_stats, "init_db", lambda: None)
    monkeypatch.setattr(team_stats, "SessionLocal", session_factory)
    return asked


def test_refresh_loads_missing_seasons_once_and_waits_for_a_new_one(refreshed, db):
    team_stats.refresh()
    team_stats.refresh()

    assert refreshed == [2024, 2025, 2026, 2026]
    assert sorted(team_stats.loaded_seasons(db)) == [2024, 2025]


def game(game_id, week, home, away, score=(None, None), day=6):
    return FantasyGame(game_id=game_id, season=2026, week=week, kickoff=datetime(2026, 9, day, 17), home_team=home,
                       away_team=away, home_score=score[0], away_score=score[1])


@pytest.fixture
def league(db):
    """KC has beaten LV and tied DEN, and hosts LV next. DEN's figures for the tie aren't here."""
    team_stats.save(db, 2026, [
        row("g1", "KC", "LV", epa=2.0, pass_epa=3.0, rush_epa=-1.0, yards=400, turnovers=0),
        row("g1", "LV", "KC", epa=-1.0, turnovers=2),
        row("g2", "KC", "DEN", week=2, plays=30, epa=0.0, yards=200),
    ])
    db.add_all([game("g1", 1, "KC", "LV", (27, 10)), game("g2", 2, "DEN", "KC", (20, 20), day=13),
                game("g4", 4, "DEN", "KC", day=27), game("g3", 3, "KC", "LV", day=20)])
    db.commit()


def test_a_teams_defense_is_what_its_opponents_did_turned_round(db, league):
    kc, lv = find_team_stats(db, 2026, datetime(2026, 9, 15))

    assert (kc["team"], kc["wins"], kc["losses"], kc["ties"], kc["points"], kc["points_allowed"]) == ("KC", 1, 0, 1, 23.5, 15.0)
    # Per play over all of them, not the average of the two games.
    assert kc["offense"] == {"epa": 0.05, "pass": 0.25, "rush": -0.125, "yards": 300.0, "turnovers": 1}
    assert kc["defense"] == {"epa": 0.1, "pass": 0.167, "rush": 0.0, "yards": 300.0, "turnovers": 2}
    assert kc["weeks"] == [
        {"week": 1, "opponent": "LV", "home": True, "points": 27, "points_allowed": 10, "offense": 0.2, "defense": 0.1},
        {"week": 2, "opponent": "DEN", "home": False, "points": 20, "points_allowed": 20, "offense": 0.0, "defense": None},
    ]
    assert kc["next"] == {"week": 3, "home": True, "opponent": "LV", "kickoff": "2026-09-20T17:00:00Z"}
    assert (lv["team"], lv["losses"], lv["next"]["home"]) == ("LV", 1, False)


@pytest.mark.parametrize("now, week", [(datetime(2026, 9, 20, 20), 3), (datetime(2026, 9, 20, 22), 4)])
def test_a_game_being_played_is_still_the_next_one(db, league, now, week):
    assert find_team_stats(db, 2026, now)[0]["next"]["week"] == week


def test_there_is_nothing_to_show_before_the_first_load(db):
    assert find_team_stats(db, 2026) == []
    TeamGame.__table__.drop(db.get_bind())  # the site can be up before a refresh has made the table
    assert find_team_stats(db, 2026) == []


@pytest.fixture
def client(db):
    main.app.dependency_overrides[get_db] = lambda: db
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_the_route_serves_the_teams_and_lets_a_cdn_keep_them(client, db, league):
    response = client.get("/api/analytics/teams?season=2026")

    body = response.json()
    assert (body["season"], body["through_week"], body["count"], body["data"][0]["team"]) == (2026, 2, 2, "KC")
    assert response.headers["Cache-Control"] == "public, max-age=600, s-maxage=1800"


def test_a_season_without_figures_is_empty_and_not_cached(client):
    response = client.get("/api/analytics/teams?season=2026")

    assert response.json() == {"season": 2026, "through_week": None, "count": 0, "data": []}
    assert "Cache-Control" not in response.headers


def test_a_shared_link_to_the_page_has_its_title():
    assert web.PAGES["/teams"][0] == "Teams"
