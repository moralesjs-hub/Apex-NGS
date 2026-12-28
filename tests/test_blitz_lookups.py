"""The lookups in this site's own data that the Blitz site asks for."""
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from src.api import blitz, limits, main
from src.blitz import tools
from src.db.models import AiUsage, FantasyGame, FantasyPlayer, PlayerStat, ScoutingDossier, TeamGame
from src.fantasy.lookups import LookupFailed
from tests.conftest import passer, receiver

@pytest.fixture
def look_up(db, session_factory, monkeypatch):
    monkeypatch.setattr(tools, "SessionLocal", session_factory)
    db.add_all([
        receiver("a", 2025, player_name="Ja'Marr Chase", avg_separation=3.0, targets=100),
        receiver("b", 2025, player_name="Brock Bowers", avg_separation=2.0, targets=80),
        receiver("c", 2025, player_name="Seldom Used", avg_separation=9.0, targets=6),
        receiver("a", 2024, player_name="Ja'Marr Chase", avg_separation=1.0),
        passer("q", 2025, player_name="Josh Allen"),
        PlayerStat(player_id="r", player_name="Braelon Allen", position="rb", team="NYJ", season=2025, week=0,
                   stats={"carries": 100, "yards_over_expected": 12.0}),
        FantasyPlayer(player_id="b", player_name="Brock Bowers", search_name="brock bowers", position="TE", team="LV", last_season=2025),
    ])
    db.commit()
    return lambda name, **args: tools.run(name, tools.check(name, args), "ppr")


def test_a_players_figures_come_with_the_average_of_his_position(look_up):
    found = look_up("query_ngs_metrics", player="jamarr chase")
    assert (found["player"], found["position"], found["season"]) == ("Ja'Marr Chase", "WR", 2025)
    assert found["figures"]["separation"] == 3.0 == found["average_at_his_position"]["separation"]
    assert look_up("query_ngs_metrics", player="Ja'Marr Chase", season=2024)["figures"]["separation"] == 1.0


def test_a_player_gets_his_place_in_the_box_score_and_in_what_it_misses(look_up, db):
    db.add_all([PlayerStat(player_id=f"c{n}", player_name=f"Corner {n}", position="cb", team="NYJ", season=2025, week=0,
                           stats={"def_interceptions": n, "yards_per_target_allowed": 5.0 + n}) for n in range(3)])
    db.commit()
    dots = look_up("query_ngs_metrics", player="Corner 2")["box_score_and_what_it_misses"]
    assert dots["box_score"] == {"stat": "def_interceptions", "value": 2, "rank": 1}
    assert dots["what_it_misses"] == {"stat": "yards_per_target_allowed", "value": 7.0, "rank": 3}
    assert dots["players_ranked"] == 3
    assert "box_score_and_what_it_misses" not in look_up("query_ngs_metrics", player="Josh Allen")  # nobody to rank him against


def test_a_team_gets_its_place_on_both_sides(look_up, db):
    for team, opponent, epa in (("CHI", "DET", 6.0), ("DET", "CHI", -3.0)):
        db.add(TeamGame(season=2025, game_id="g", team=team, week=1, opponent=opponent, plays=60, epa=epa, pass_plays=30, pass_epa=epa,
                        rush_plays=30, rush_epa=0.0, yards=300, turnovers=1))
    db.add(FantasyGame(game_id="g", season=2025, week=1, kickoff=datetime(2025, 9, 7, 17), home_team="CHI", away_team="DET", home_score=20, away_score=24))
    db.commit()
    bears = look_up("get_team_figures", team="Bears", season=2025)
    assert bears["offense"] == {"box_score": {"points_a_game": 20.0, "rank": 2},
                                "what_it_misses": {"points_per_60_plays_against_expected": 6.0, "rank": 1}}
    assert bears["defense"] == {"box_score": {"points_a_game": 24.0, "rank": 2},
                                "what_it_misses": {"points_per_60_plays_against_expected": 3.0, "rank": 1}}
    with pytest.raises(LookupFailed) as error:
        look_up("get_team_figures", team="Jets", season=2025)
    assert "New York Jets" in str(error.value)


def test_leaders_leave_out_who_hardly_played(look_up):
    assert [row["player"] for row in look_up("query_ngs_metrics", position="WR", metric="separation")["leaders"]] == ["Ja'Marr Chase"]
    assert [row["player"] for row in look_up("query_ngs_metrics", position="TE")["leaders"]] == ["Brock Bowers"]
    assert look_up("query_ngs_metrics", position="RB")["leaders"][0]["yards_over_expected"] == 12.0


def test_leaders_start_with_the_best_also_when_lower_is_better(look_up, db):
    db.add_all([PlayerStat(player_id=f"c{rating}", player_name=f"Corner {rating}", position="cb", team="NYJ", season=2025, week=0,
                           stats={"rating_allowed": float(rating)}) for rating in (90, 60, 120)])
    db.commit()

    def first(**args):
        return look_up("query_ngs_metrics", position="CB", metric="rating_allowed", **args)["leaders"][0]["player"]

    assert (first(), first(order="highest")) == ("Corner 60", "Corner 120")


def test_a_search_of_the_reports_may_be_a_sentence(look_up, monkeypatch):
    asked = []
    monkeypatch.setattr(tools.ScoutingAgent, "embed_text", lambda self, text: asked.append(text) or [])
    for length, says in ((200, "can't be searched"), (201, "up to 200")):
        with pytest.raises(LookupFailed) as error:
            look_up("search_scouting_reports", query="x" * length)
        assert says in str(error.value)
    assert asked == ["x" * 200]


@pytest.mark.parametrize("args, says", [
    ({"player": "Allen"}, "Josh Allen (QB, CIN)"), ({"player": "Nobody"}, "No player called Nobody"), ({}, "needs a player or a position"),
    ({"position": "QB", "metric": "player_id"}, "metric must be one of"), ({"position": "QB", "season": 1999}, "2025, 2024 only"),
])
def test_what_cannot_be_looked_up_is_explained(look_up, args, says):
    with pytest.raises(LookupFailed) as error:
        look_up("query_ngs_metrics", **args)
    assert says in str(error.value)


def test_reports_that_cannot_be_searched_and_missing_projections_are_explained(look_up, db):
    db.add(ScoutingDossier(player_id="a", player_name="A", season=2025, dossier_text="x", embedding=[0.02] * 768))
    db.commit()
    for name, args in (("search_scouting_reports", {"query": "deep threat"}), ("get_fantasy_outlook", {"players": ["Ja'Marr Chase"]})):
        with pytest.raises(LookupFailed) as error:
            look_up(name, **args)
        assert str(error.value) != tools.BROKEN


@pytest.fixture
def ask(look_up, session_factory, monkeypatch):
    monkeypatch.setattr(blitz, "SessionLocal", session_factory)
    client = TestClient(main.app)
    return lambda name, headers=None, **more: client.post("/api/blitz/lookup", json={"name": name, **more}, headers=headers)


def test_the_blitz_site_gets_a_result_or_a_sentence_for_its_model(ask, db):
    found = ask("query_ngs_metrics", arguments={"player": "Ja'Marr Chase"}, scoring="half")
    assert found.status_code == 200 and found.json()["result"]["figures"]["separation"] == 3.0
    assert "No player called Nobody" in ask("query_ngs_metrics", arguments={"player": "Nobody"}).json()["error"]
    assert ask("run").json() == {"error": "There is no such lookup."}
    assert "no argument called table" in ask("query_ngs_metrics", arguments={"table": "x"}).json()["error"]
    assert db.query(AiUsage).count() == 0


def test_a_broken_lookup_says_nothing_about_why(ask, monkeypatch):
    def broken(db):
        raise RuntimeError("postgresql://user:password@host")

    monkeypatch.setattr(tools, "available_seasons", broken)
    assert ask("query_ngs_metrics", arguments={"position": "WR"}).json() == {"error": tools.BROKEN}


def test_only_searches_of_the_reports_are_counted(ask, monkeypatch):
    monkeypatch.setenv("AI_LOOKUPS_PER_VISITOR", "1")
    monkeypatch.setattr(tools, "search_scouting_reports", lambda db, query: {"reports": []})
    search = {"arguments": {"query": "deep threat"}}
    assert ask("search_scouting_reports", arguments={}).json() == {"error": "search_scouting_reports needs query."}
    assert [ask("search_scouting_reports", **search).status_code for _ in range(2)] == [200, 429]
    assert ask("query_ngs_metrics", arguments={"position": "WR"}).status_code == 200


def test_other_websites_large_bodies_and_a_crowd_are_refused(ask, monkeypatch):
    assert ask("query_ngs_metrics", {"Origin": "https://evil.example"}).status_code == 403
    assert ask("query_ngs_metrics", arguments={"player": "x" * blitz.BODY_BYTES}).status_code == 413
    assert ask("query_ngs_metrics", scoring="best").status_code == 400
    monkeypatch.setitem(limits.AT_ONCE, "lookup", limits.threading.BoundedSemaphore(1))
    with limits.slot("lookup"):
        assert ask("query_ngs_metrics").status_code == 503
