"""Figures by position: how they are made, stored and served."""
import httpx
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from src.api import main
from src.db.models import FantasyPlayer, PlayerStat
from src.db.session import get_db
from src.ingestion import player_stats
from tests.conftest import receiver

BOX = ["carries", "rushing_yards", "rushing_tds", "targets", "receptions", "receiving_yards", "def_tackles_solo",
       "def_tackles_with_assist", "def_tackle_assists", "def_tackles_for_loss", "def_sacks", "def_qb_hits", "def_pass_defended",
       "def_interceptions", "def_fumbles_forced", "fg_made", "fg_att", "fg_long", "fg_made_50_59", "fg_made_60_",
       "fg_made_distance", "fg_missed_distance", "fg_blocked_distance", "pat_made", "pat_att", "pt_att", "pt_yards",
       "pt_net_yards", "pt_long", "pt_inside_20", "pt_touchback"]
CHARTED = ["def_pressures", "def_targets", "def_completions_allowed", "def_yards_allowed", "def_receiving_td_allowed", "def_ints",
           "def_tackles_combined", "def_missed_tackles"]


def box(player_id, week, team="KC", **figures):
    return {"player_id": player_id, "week": week, "team": team, "position": "X", **dict.fromkeys(BOX, None), **figures}


def snap(player_id, week, position, snaps=60, team="KC"):
    return {"pfr_player_id": f"pfr-{player_id}", "week": week, "team": team, "position": position, "defense_snaps": snaps}


def charted(player_id, week, team="KC", **figures):
    return {"pfr_player_id": f"pfr-{player_id}", "week": week, "team": team, **dict.fromkeys(CHARTED, 0), **figures}


def player(player_id, ngs_position=None, latest_team="KC", status="ACT"):
    return {"gsis_id": player_id, "pfr_id": f"pfr-{player_id}", "display_name": player_id.title(), "ngs_position": ngs_position,
            "latest_team": latest_team, "status": status}


@pytest.fixture
def files():
    """Weeks 1 and 2 of a season, and a playoff game. Week 2 isn't charted yet."""
    return {
        "stats": pd.DataFrame([
            box("back", 1, carries=20, rushing_yards=100, rushing_tds=1),
            box("back", 2, "LV", carries=10, rushing_yards=20),
            box("back", 19, "LV", carries=30, rushing_yards=300),
            box("fullback", 1, carries=1, rushing_yards=2),
            box("edge", 1, def_sacks=1.5, def_tackles_solo=2, def_tackles_with_assist=1, def_tackle_assists=1),
            box("edge", 2, def_sacks=1, def_tackles_solo=1),
            box("edge", 3, def_tackles_solo=1),  # on a kick
            box("corner", 1, def_pass_defended=2, def_interceptions=1),
            box("kicker", 1, fg_made=2, fg_att=3, fg_long=55, fg_made_50_59=1, fg_made_distance=85, fg_missed_distance=50, pat_made=1, pat_att=2),
            box("punter", 2, pt_att=4, pt_yards=200, pt_net_yards=170, pt_long=61, pt_inside_20=1, pt_touchback=1),
        ]),
        "snaps": pd.DataFrame([
            snap("edge", 1, "LB"), snap("edge", 2, "LB"), snap("corner", 1, "CB"), snap("corner", 2, "CB"),
            snap("hybrid", 1, "S"), snap("rookie", 1, "DT"), snap("backup", 1, "DT", snaps=20),
        ]),
        "charting": pd.DataFrame([
            charted("edge", 1, def_pressures=5, def_tackles_combined=4, def_missed_tackles=1),
            charted("corner", 1, def_targets=5, def_completions_allowed=2, def_yards_allowed=30, def_ints=1),
            charted("hybrid", 1, def_targets=5, def_completions_allowed=5, def_yards_allowed=None),
        ]),
        "rushing": pd.DataFrame([
            {"player_gsis_id": "back", "season": season, "week": week, "rush_attempts": 30, "rush_yards_over_expected": 15.0,
             "percent_attempts_gte_eight_defenders": 25.04, "avg_time_to_los": 2.756, "efficiency": 3.5}
            for season, week in ((2026, 0), (2026, 1), (2025, 0))
        ]),
        "players": pd.DataFrame([
            player("back", latest_team="LV"), player("fullback"), player("edge", "EDGE"), player("corner", "SLOT_CB"),
            player("hybrid", "OLB"), player("rookie"), player("backup"), player("kicker", status="CUT"), player("punter"),
        ]),
    }


@pytest.fixture
def rows(files):
    return {(row["position"], row["player_id"], row["week"]): row for row in player_stats.tidy(2026, files)}


def test_players_are_listed_where_they_line_up_if_they_played_enough(rows):
    listed = {(position, player_id) for position, player_id, week in rows if week == 0}
    assert listed == {("rb", "back"), ("edge", "edge"), ("cb", "corner"), ("s", "hybrid"), ("dt", "rookie"), ("k", "kicker"), ("p", "punter")}


def test_season_totals_leave_out_the_playoffs_and_belong_to_the_team_of_most_carries(rows):
    back = rows["rb", "back", 0]
    assert (back["team"], back["latest_team"]) == ("KC", "LV")
    assert back["stats"].items() >= {"carries": 30, "rush_yards": 120, "yards_per_carry": 4.0, "rush_yards_per_game": 60.0,
                                     "over_expected_per_carry": 0.5, "stacked_box_pct": 25.0}.items()
    assert rows["rb", "back", 19]["stats"] == {"rush_yards": 300, "carries": 30}


def test_neither_a_week_not_charted_yet_nor_one_only_on_kicks_lowers_the_averages(rows):
    edge = rows["edge", "edge", 0]["stats"]
    assert edge.items() >= {"sacks": 2.5, "tackles": 6, "games": 2, "tackles_per_game": 2.5, "pressures_per_game": 5.0, "missed_tackle_pct": 20.0}.items()
    assert [rows["edge", "edge", week]["stats"]["pressures"] for week in (1, 2)] == [5, None]
    assert ("edge", "edge", 3) not in rows


def test_what_a_corner_allows(rows):
    corner = rows["cb", "corner", 0]["stats"]
    assert corner.items() >= {"targets_allowed": 5, "completion_allowed_pct": 40.0, "yards_per_target_allowed": 6.0,
                              "yards_allowed_per_game": 30.0, "def_interceptions": 1}.items()


@pytest.mark.parametrize("line, rating", [((20, 16, 250, 3, 0), 158.3), ((30, 20, 300, 3, 0), 132.6), ((10, 0, 0, 0, 0), 39.6), ((0, 0, 0, 0, 0), 0.0)])
def test_the_rating_allowed_is_the_standard_passer_rating(line, rating):
    assert player_stats.rating_allowed(*line) == pytest.approx(rating, abs=0.05)


def test_kickers_and_punters(rows):
    kicker, punter = rows["k", "kicker", 0], rows["p", "punter", 0]["stats"]
    assert kicker["latest_team"] is None  # let go
    assert kicker["stats"].items() >= {"fg_pct": 66.7, "fg_distance": 45.0, "fg_made_50": 1, "fg_long": 55, "extra_point_pct": 50.0}.items()
    assert punter.items() >= {"punt_average": 50.0, "punt_net_average": 42.5, "inside_20_pct": 25.0, "touchback_pct": 25.0}.items()


def test_a_download_that_lost_a_week_or_position_changes_nothing(db, files):
    rows = player_stats.tidy(2026, files)
    player_stats.save(db, 2026, rows)
    player_stats.save(db, 2026, rows)  # replaces
    assert db.query(PlayerStat).count() == len(rows)
    for fewer in ([], [row for row in rows if row["position"] != "k"], [row for row in rows if row["week"] != 2]):
        with pytest.raises(ValueError, match="Nothing was changed"):
            player_stats.save(db, 2026, fewer)
    assert db.query(PlayerStat).count() == len(rows)


def test_a_season_without_files_is_not_published():
    with pytest.raises(player_stats.NotPublished):
        player_stats.fetch(2027, httpx.MockTransport(lambda request: httpx.Response(404)))
    with pytest.raises(httpx.HTTPStatusError):
        player_stats.fetch(2027, httpx.MockTransport(lambda request: httpx.Response(500)))


@pytest.fixture
def refreshed(session_factory, monkeypatch):
    monkeypatch.setattr(player_stats, "SessionLocal", session_factory)
    monkeypatch.setattr(player_stats, "init_db", lambda: None)
    monkeypatch.setattr(player_stats, "date", type("Day", (), {"today": staticmethod(lambda: pd.Timestamp("2026-09-05"))}))
    monkeypatch.setattr(player_stats, "tidy", lambda season, files: [
        dict(position="k", player_id="1", season=season, week=0, player_name="K", team="KC", latest_team=None, stats={})])
    asked = []

    def fetch(season):
        asked.append(season)
        if season == 2026:
            raise player_stats.NotPublished("not yet")

    monkeypatch.setattr(player_stats, "fetch", fetch)
    return asked


def test_refresh_loads_missing_seasons_once_and_waits_for_a_new_one(refreshed, db):
    player_stats.refresh()
    player_stats.refresh()
    assert refreshed == [2024, 2025, 2026, 2026]
    assert sorted(player_stats.loaded_seasons(db)) == [2024, 2025]
    with pytest.raises(player_stats.NotPublished):  # a stored season can't go missing
        refreshed.clear()
        db.add(PlayerStat(position="k", player_id="1", season=2026, week=0, player_name="K", team="KC", stats={}))
        db.commit()
        player_stats.refresh()


@pytest.fixture
def client(db, files):
    db.add_all([receiver("wr1", 2026), receiver("te1", 2026), receiver("new", 2026)])
    for player_id, position in (("wr1", "WR"), ("te1", "TE")):
        db.add(FantasyPlayer(player_id=player_id, player_name=player_id, search_name=player_id, position=position, last_season=2026))
    db.commit()
    player_stats.save(db, 2026, player_stats.tidy(2026, files))
    main.app.dependency_overrides[get_db] = lambda: db
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_the_api_lists_a_position(client):
    answer = client.get("/api/analytics/positions/rb").json()
    assert (answer["season"], answer["count"]) == (2026, 1)
    assert answer["data"][0].items() >= {"player_id": "back", "player_name": "Back", "team": "KC", "now_team": "LV", "rush_yards": 120}.items()
    assert client.get("/api/analytics/positions/rb?season=2025").json()["data"] == []
    assert client.get("/api/analytics/positions/ol").status_code == 422


def test_the_api_has_a_players_weeks_and_seasons(client):
    trend = client.get("/api/analytics/positions/edge/edge").json()
    assert [(week["week"], week["sacks"]) for week in trend["weeks"]] == [(1, 1.5), (2, 1)]
    assert [(season["season"], season["sacks"]) for season in trend["seasons"]] == [(2026, 2.5)]


def test_a_database_without_the_table_has_no_figures_rather_than_an_error(client, db):
    PlayerStat.__table__.drop(db.get_bind())
    assert client.get("/api/analytics/positions/rb").json()["data"] == []
    assert client.get("/api/analytics/positions/rb/back").json()["weeks"] == []


def test_receivers_come_with_their_position(client):
    listed = client.get("/api/analytics/receivers").json()["data"]
    assert {row["player_id"]: row["position"] for row in listed} == {"wr1": "WR", "te1": "TE", "new": None}
