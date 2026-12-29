"""The games of a week, as the This week page gets them."""
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from src.analytics.week import find_week
from src.api import fantasy, main, web
from src.db.models import (
    FantasyFormula, FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyVenue, FantasyWeek,
    NGSPassingMetric, PlayerStat, PlayoffGame, TeamGame,
)
from src.db.session import get_db

SUNDAY = datetime(2026, 9, 20, 12)


def game(game_id, week, day, home, away, score=(None, None), spread=None, total=None, hour=17):
    return FantasyGame(game_id=game_id, season=2026, week=week, kickoff=datetime(2026, 9, day, hour), home_team=home,
                       away_team=away, home_score=score[0], away_score=score[1], spread_line=spread, total_line=total)


def playoff(game_id, week, round, day, home, away, score=(None, None), neutral=False):
    return PlayoffGame(game_id=game_id, season=2026, week=week, round=round, kickoff=datetime(2026, 10, day, 17),
                       home_team=home, away_team=away, home_score=score[0], away_score=score[1], neutral=neutral)


def person(player_id, position, team, **extra):
    return FantasyPlayer(player_id=player_id, player_name=player_id.title(), search_name=player_id, position=position,
                         team=team, last_season=2026, **extra)


def report(player_id, status, week=3, injury="Knee", practice=None):
    return FantasyInjury(player_id=player_id, season=2026, week=week, injury=injury, game_status=status, practice=practice)


def injured(db, player_id, team, average, status, week=3, injury="Knee"):
    db.add_all([person(player_id, "WR", team), report(player_id, status, week, injury)])
    if average is not None:
        db.add(FantasyProjection(player_id=player_id, season=2026, week=week, scoring="ppr", games=2,
                                 season_average=average, points_without_lines=average, parts={}))


def played(player_id, position, team, week, **stats):
    blank = dict.fromkeys((c.name for c in FantasyWeek.__table__.columns if not c.primary_key), 0)
    return FantasyWeek(player_id=player_id, season=2026, week=week,
                       **{**blank, "position": position, "team": team, "opponent": "NYJ", **stats})


def figures(game_id, team, opponent, epa):
    return TeamGame(season=2026, game_id=game_id, team=team, opponent=opponent, week=1, plays=10, epa=epa, pass_plays=5,
                    pass_epa=epa, rush_plays=5, rush_epa=0, yards=300, turnovers=1)


@pytest.fixture
def league(db):
    db.add_all([
        game("g1", 1, 6, "KC", "LV", (27, 10)),
        game("g2", 2, 13, "DEN", "KC", (20, 20)),
        game("g3", 3, 20, "KC", "LV", spread=6.5, total=44.5),
        game("g4", 3, 22, "DEN", "NYJ", hour=0),  # Monday evening in New York
        figures("g1", "KC", "LV", 2.0), figures("g1", "LV", "KC", -1.0),
        FantasyFormula(scoring="ppr", accuracy={}, updated_at=datetime(2026, 9, 20, 10, 0, 5, 123)),
    ])
    injured(db, "star", "KC", 20.0, "Questionable")
    injured(db, "backup", "KC", 2.0, "Out")
    injured(db, "unranked", "KC", None, "Doubtful", injury="Not injury related - resting player")
    injured(db, "fine", "KC", 30.0, None)  # practiced, and will play
    injured(db, "earlier", "LV", 9.0, "Out", week=2)
    db.commit()


def record(side):
    return side["team"], side["wins"], side["losses"], side["ties"]


def test_the_week_now_on_with_records_and_the_line(db, league):
    found = find_week(db, None, SUNDAY)

    assert (found["season"], found["week"], found["current_week"]) == (2026, 3, 3)
    assert found["weeks"] == [{"week": 1, "round": None}, {"week": 2, "round": None}, {"week": 3, "round": None}]
    assert found["updated_at"] == "2026-09-20T10:00:05Z"
    first, second = found["games"]
    assert (first["kickoff"], first["spread"], first["total"], first["home_score"]) == ("2026-09-20T17:00:00Z", 6.5, 44.5, None)
    assert [record(first["home"]), record(first["away"])] == [("KC", 1, 0, 1), ("LV", 0, 1, 0)]
    assert [record(second["home"]), record(second["away"])] == [("DEN", 0, 0, 1), ("NYJ", 0, 0, 0)]


def test_a_past_week_has_the_records_of_that_time(db, league):
    assert record(find_week(db, 1, SUNDAY)["games"][0]["home"]) == ("KC", 1, 0, 0)
    assert record(find_week(db, 2, SUNDAY)["games"][0]["away"]) == ("KC", 1, 0, 1)


@pytest.mark.parametrize("now,week", [
    (datetime(2026, 9, 14, 15, 59), 2), (datetime(2026, 9, 14, 16), 3),  # noon in New York on the day after
    (datetime(2026, 9, 22, 15, 59), 3), (datetime(2026, 9, 22, 16), 4),  # the last game was on Monday evening
    (datetime(2027, 3, 1), 4),
])
def test_a_week_stays_until_its_last_result_is_in(db, league, now, week):
    db.add(game("g5", 4, 27, "NYJ", "LV"))
    db.commit()

    assert find_week(db, None, now)["week"] == week


def test_ranks_wait_until_every_team_has_played_three_games(db, league):
    def ranks():
        first = find_week(db, None, SUNDAY)["games"][0]
        return [first[side][rank] for side in ("home", "away") for rank in ("offense_rank", "defense_rank")]

    db.add_all([figures("a", "KC", "LV", 2.0), figures("a", "LV", "KC", -1.0), figures("b", "KC", "LV", 2.0)])
    db.commit()
    assert ranks() == [None] * 4
    db.add(figures("b", "LV", "KC", -1.0))
    db.commit()
    # KC added more, and its defense took away what LV's offense lost.
    assert ranks() == [1, 1, 2, 2]


def test_only_those_who_may_sit_are_listed_those_who_score_most_first(db, league):
    home, away = (find_week(db, None, SUNDAY)["games"][0][side]["injured"] for side in ("home", "away"))

    assert [(p["player_id"], p["name"], p["status"], p["injury"]) for p in home] == [
        ("star", "Star", "Questionable", "knee"), ("backup", "Backup", "Out", "knee"), ("unranked", "Unranked", "Doubtful", "rest")]
    assert away == []  # last week's report says nothing about this week


def test_another_week_can_be_asked_for_and_one_that_is_not_there_gives_this_week(db, league):
    past = find_week(db, 1, SUNDAY)
    assert (past["week"], past["current_week"], past["games"][0]["home_score"]) == (1, 3, 27)
    assert find_week(db, 40, SUNDAY)["week"] == 3


@pytest.mark.parametrize("model", [TeamGame, PlayoffGame, FantasyVenue, PlayerStat])
def test_it_works_before_the_other_tables_are_there(db, league, model):
    model.__table__.drop(db.get_bind())

    home = find_week(db, None, SUNDAY)["games"][0]["home"]
    assert (home["offense_rank"], home["defense_rank"], home["wins"]) == (None, None, 1)


def test_the_playoffs_follow_the_last_week_and_leave_the_records_alone(db, league):
    db.add_all([playoff("p1", 4, "WC", 3, "KC", "DEN", (30, 3)), playoff("p2", 5, "SB", 10, "NYJ", "KC", neutral=True)])
    db.commit()

    assert find_week(db, None, datetime(2026, 9, 23))["week"] == 4
    found = find_week(db, None, datetime(2026, 10, 4, 16))
    assert (found["week"], found["headline"]) == (5, None)
    assert found["weeks"][2:] == [{"week": 3, "round": None}, {"week": 4, "round": "WC"}, {"week": 5, "round": "SB"}]
    assert (found["games"][0]["neutral"], record(found["games"][0]["away"])) == (True, ("KC", 1, 0, 1))


def test_a_game_away_from_both_stadiums_is_on_a_neutral_field(db, league):
    def neutral():
        return [g["neutral"] for g in find_week(db, None, SUNDAY)["games"]]

    assert neutral() == [False, False]  # no venue is loaded yet
    db.add(FantasyVenue(game_id="g3", season=2026, stadium_id="KAN00"))
    db.commit()
    assert neutral() == [False, True]


def test_the_headline_goes_to_the_two_best_teams_that_have_yet_to_play(db):
    results = [("KC", "DEN"), ("LV", "NYJ"), ("KC", "LV"), ("DEN", "NYJ"), ("KC", "NYJ"), ("DEN", "LV")]  # the winner first
    db.add_all(game(f"r{i}", 1 + i // 2, 1 + i, *teams, (20, 10)) for i, teams in enumerate(results))
    best, other = game("best", 4, 20, "DEN", "KC"), game("other", 4, 20, "NYJ", "LV")
    db.add_all([best, other, person("a", "WR", "KC"), FantasyProjection(
        player_id="a", season=2026, week=4, scoring="ppr", games=1, season_average=1, points_without_lines=1, parts={})])
    db.commit()
    assert find_week(db, 4, SUNDAY)["headline"] == "best"

    best.home_score, best.away_score = 3, 3
    db.commit()
    assert find_week(db, 4, SUNDAY)["headline"] is None  # neither of the others has won most of its games
    other.home_score, other.away_score = 3, 6
    db.commit()
    assert find_week(db, 4, SUNDAY)["headline"] == "best"
    assert find_week(db, 1, SUNDAY)["headline"] is None  # the same two teams, but nobody had played yet

    db.add(playoff("final", 5, "SB", 10, "KC", "DEN"))
    db.commit()
    assert find_week(db, 5, SUNDAY)["headline"] is None  # whoever is still playing is good


def test_a_finished_game_names_who_had_the_most_yards(db, league):
    db.add_all([
        person("mahomes", "QB", "KC"), person("carr", "QB", "NYJ"), person("adams", "WR", "LV"), person("hunt", "RB", "KC"),
        played("mahomes", "QB", "KC", 1, pass_yards=290, pass_tds=2, interceptions=1, rush_yards=30, carries=4),
        played("carr", "QB", "LV", 1, pass_yards=250),  # he plays for another team now
        played("adams", "WR", "LV", 1, rec_yards=101, receptions=7), played("hunt", "RB", "KC", 1, rush_yards=88, rush_tds=1, carries=20),
        played("mahomes", "QB", "KC", 2, pass_yards=200),
    ])
    db.commit()

    leaders = find_week(db, 1, SUNDAY)["games"][0]["leaders"]
    assert leaders == {
        "passing": {"player_id": "mahomes", "name": "Mahomes", "position": "QB", "team": "KC", "yards": 290, "tds": 2, "interceptions": 1},
        "receiving": {"player_id": "adams", "name": "Adams", "position": "WR", "team": "LV", "yards": 101, "tds": 0, "receptions": 7},
        "running": {"player_id": "hunt", "name": "Hunt", "position": "RB", "team": "KC", "yards": 88, "tds": 1, "carries": 20},
    }
    assert find_week(db, 2, SUNDAY)["games"][0]["leaders"] is None  # the other team's statistics are not in yet


def test_who_to_watch_leaves_out_who_cannot_play(db, league):
    db.add_all([
        person("usual", "QB", "KC"), person("second", "QB", "KC"), person("runner", "RB", "KC"), person("reserve", "RB", "KC", roster_status="RES"),
        played("usual", "QB", "KC", 1, attempts=40, pass_yards=310, pass_tds=3), played("second", "QB", "KC", 2, attempts=30, pass_yards=200),
        played("star", "WR", "KC", 1, targets=5, rec_yards=60, rec_tds=1), played("star", "WR", "KC", 2, targets=5, rec_yards=20),
        played("backup", "WR", "KC", 1, targets=9, rec_yards=150),  # ruled out
        played("reserve", "RB", "KC", 1, carries=20, rush_yards=130), played("runner", "RB", "KC", 1, carries=9, rush_yards=40),
        NGSPassingMetric(player_id="usual", season=2026, week=0, completion_pct_over_expected=2.34567),
        PlayerStat(position="rb", player_id="runner", season=2026, week=0, player_name="Runner", team="KC", stats={"over_expected_per_carry": 0.5}),
        report("usual", None, week=2, practice="Full Participation in Practice"),
    ])
    db.commit()

    def watch():
        return find_week(db, None, SUNDAY)["games"][0]["home"]["watch"]

    assert [p["player_id"] for p in watch()] == ["second", "star", "runner"]  # the passer of the last game
    assert watch()[1]["figures"] == {"yards": 80, "tds": 1, "separation": None}
    assert watch()[2]["figures"] == {"yards": 40, "tds": 0, "over_expected_per_carry": 0.5}

    db.add(report("usual", None, practice="Full Participation in Practice"))  # he has recovered since
    db.commit()
    assert watch()[0] == {"player_id": "usual", "name": "Usual", "position": "QB",
                          "figures": {"yards": 310, "tds": 3, "interceptions": 0, "cpoe": 2.346}}
    everyone = find_week(db, None, SUNDAY)["everyone"]
    assert {position: len(players) for position, players in everyone.items()} == {"QB": 2, "RB": 2, "WR": 2, "TE": 0}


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

    assert response.json() == {
        "season": None, "week": None, "current_week": None, "weeks": [], "updated_at": None, "headline": None, "games": [],
        "everyone": {"QB": [], "RB": [], "WR": [], "TE": []},
    }
    assert "Cache-Control" not in response.headers


def test_a_shared_link_to_the_page_has_its_title():
    assert web.PAGES["/this-week"][0] == "This week"
