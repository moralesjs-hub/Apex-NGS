"""The games of a week, as the This week page gets them."""
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from src.analytics.week import find_week
from src.api import fantasy, main, web
from src.db.models import FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, TeamGame
from src.db.session import get_db

SUNDAY = datetime(2026, 9, 20, 12)


def game(game_id, week, day, home, away, score=(None, None), spread=None, total=None):
    return FantasyGame(game_id=game_id, season=2026, week=week, kickoff=datetime(2026, 9, day, 17), home_team=home,
                       away_team=away, home_score=score[0], away_score=score[1], spread_line=spread, total_line=total)


def player(db, player_id, team, average, status, week=3, injury="Knee"):
    db.add(FantasyPlayer(player_id=player_id, player_name=player_id.title(), search_name=player_id, position="WR",
                         team=team, last_season=2026))
    db.add(FantasyInjury(player_id=player_id, season=2026, week=week, injury=injury, game_status=status))
    if average is not None:
        db.add(FantasyProjection(player_id=player_id, season=2026, week=week, scoring="ppr", games=2,
                                 season_average=average, points_without_lines=average, parts={}))


def figures(game_id, team, opponent, epa):
    return TeamGame(season=2026, game_id=game_id, team=team, opponent=opponent, week=1, plays=10, epa=epa, pass_plays=5,
                    pass_epa=epa, rush_plays=5, rush_epa=0, yards=300, turnovers=1)


@pytest.fixture
def league(db):
    db.add_all([
        game("g1", 1, 6, "KC", "LV", (27, 10)),
        game("g2", 2, 13, "DEN", "KC", (20, 20)),
        game("g3", 3, 20, "KC", "LV", spread=6.5, total=44.5),
        game("g4", 3, 21, "DEN", "NYJ"),
        figures("g1", "KC", "LV", 2.0), figures("g1", "LV", "KC", -1.0),
    ])
    player(db, "star", "KC", 20.0, "Questionable")
    player(db, "backup", "KC", 2.0, "Out")
    player(db, "unranked", "KC", None, "Doubtful", injury="Not injury related - resting player")
    player(db, "fine", "KC", 30.0, None)  # practiced, and will play
    player(db, "earlier", "LV", 9.0, "Out", week=2)
    db.commit()


def test_the_week_now_on_with_records_ranks_and_the_line(db, league):
    found = find_week(db, None, SUNDAY)

    assert (found["season"], found["week"], found["current_week"], found["weeks"]) == (2026, 3, 3, [1, 2, 3])
    first, second = found["games"]
    assert (first["kickoff"], first["spread"], first["total"], first["home_score"]) == ("2026-09-20T17:00:00Z", 6.5, 44.5, None)
    home, away = first["home"], first["away"]
    assert (home["team"], home["wins"], home["losses"], home["ties"]) == ("KC", 1, 0, 1)
    assert (away["team"], away["wins"], away["losses"]) == ("LV", 0, 1)
    # KC added more, and its defense took away what LV's offense lost.
    assert (home["offense_rank"], home["defense_rank"], away["offense_rank"], away["defense_rank"]) == (1, 1, 2, 2)
    assert (second["home"]["offense_rank"], second["home"]["wins"], second["home"]["ties"]) == (None, 0, 1)


def test_only_those_who_may_sit_are_listed_those_who_score_most_first(db, league):
    home, away = (find_week(db, None, SUNDAY)["games"][0][side]["injured"] for side in ("home", "away"))

    assert [(p["name"], p["status"], p["injury"]) for p in home] == [
        ("Star", "Questionable", "knee"), ("Backup", "Out", "knee"), ("Unranked", "Doubtful", "rest")]
    assert away == []  # last week's report says nothing about this week


def test_another_week_can_be_asked_for_and_one_that_is_not_there_gives_this_week(db, league):
    past = find_week(db, 1, SUNDAY)
    assert (past["week"], past["current_week"], past["games"][0]["home_score"]) == (1, 3, 27)
    assert find_week(db, 40, SUNDAY)["week"] == 3


def test_it_works_before_the_team_figures_are_loaded(db, league):
    TeamGame.__table__.drop(db.get_bind())

    home = find_week(db, None, SUNDAY)["games"][0]["home"]
    assert (home["offense_rank"], home["defense_rank"], home["wins"]) == (None, None, 1)


@pytest.fixture
def client(db):
    main.app.dependency_overrides[get_db] = lambda: db
    main.app.dependency_overrides[fantasy.get_now] = lambda: SUNDAY
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_the_route_serves_the_week_and_lets_a_cdn_keep_it(client, league):
    response = client.get("/api/analytics/week?week=2")

    assert (response.json()["week"], len(response.json()["games"])) == (2, 1)
    assert response.headers["Cache-Control"] == "public, max-age=600, s-maxage=1800"


def test_before_anything_is_loaded_it_is_empty_and_not_cached(client):
    response = client.get("/api/analytics/week")

    assert response.json() == {"season": None, "week": None, "current_week": None, "weeks": [], "games": []}
    assert "Cache-Control" not in response.headers


def test_a_shared_link_to_the_page_has_its_title():
    assert web.PAGES["/this-week"][0] == "This week"
