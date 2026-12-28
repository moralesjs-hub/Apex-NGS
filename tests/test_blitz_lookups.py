"""Blitz's lookups at ESPN, against made-up replies, and in this site's own data."""
import json

import httpx
import pytest

from src.blitz import espn, tools
from src.db.models import FantasyPlayer, PlayerStat, ScoutingDossier
from src.fantasy.lookups import LookupFailed
from tests.conftest import passer, receiver

TEAMS = {"sports": [{"leagues": [{"teams": [{"team": team} for team in (
    {"id": "1", "displayName": "Atlanta Falcons", "abbreviation": "ATL", "name": "Falcons"},
    {"id": "12", "displayName": "Kansas City Chiefs", "abbreviation": "KC", "name": "Chiefs"},
    {"id": "14", "displayName": "Los Angeles Rams", "abbreviation": "LAR", "name": "Rams", "location": "Los Angeles"},
    {"id": "24", "displayName": "Los Angeles Chargers", "abbreviation": "LAC", "name": "Chargers", "location": "Los Angeles"},
    {"id": "25", "displayName": "San Francisco 49ers", "abbreviation": "SF", "name": "49ers"},
    {"id": "../../x", "displayName": "Odd Team", "abbreviation": "ODD"},
)]}]}]}


def game(number, state, detail, away=("SF", "20"), home=("Chiefs", "17")):
    return {
        "id": str(number), "date": "2026-12-28T01:20Z", "status": {"type": {"state": state, "shortDetail": detail}},
        "competitions": [{"status": {"type": {"state": state, "shortDetail": detail}}, "broadcasts": [{"names": ["NBC"]}], "competitors": [
            {"homeAway": "home", "team": {"shortDisplayName": home[0]}, "score": home[1]},
            {"homeAway": "away", "team": {"shortDisplayName": away[0]}, "score": {"displayValue": away[1]}},
        ]}],
    }


@pytest.fixture(autouse=True)
def nothing_kept():
    espn._kept.clear()


class Espn:
    """Answers by the end of the address, and counts what was asked."""

    def __init__(self, **replies):
        self.replies, self.asked = {"teams": TEAMS, **replies}, []

    def __call__(self, url, params):
        self.asked.append((url, params))
        reply = self.replies[url.rsplit("/", 1)[-1]]
        if isinstance(reply, Exception):
            raise reply
        return reply


def test_scores_are_short_and_a_game_to_come_has_none():
    get = Espn(scoreboard={"events": [game(1, "post", "Final"), game(2, "pre", "12/28 - 8:15 PM EST"), {"id": 3}, "?"]})
    games = espn.get_live_scores(get, "nfl", "20261227")["games"]
    assert games[0] == {"gameId": "1", "matchup": "SF @ Chiefs", "score": "20\u201317", "status": "Final",
                        "start": "Sun Dec 27, 8:20 PM ET, 2026", "tv": "NBC"}
    assert "score" not in games[1] and games[2]["status"] == "Scheduled"
    assert get.asked == [("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard", {"dates": "20261227"})]


def test_an_answer_is_kept_and_a_failure_is_not():
    get = Espn(news=LookupFailed(espn.DOWN))
    for _ in range(2):
        with pytest.raises(LookupFailed):
            espn.get_sports_news(get, "nba")
    get.replies["news"] = {"articles": [{"headline": "Trade", "description": "A big one."}]}
    assert [espn.get_sports_news(get, "nba")["headlines"] for _ in range(2)] == [["Trade: A big one."]] * 2
    assert len(get.asked) == 3


@pytest.mark.parametrize("wanted, name", [("KC", "Kansas City Chiefs"), ("chiefs", "Kansas City Chiefs"), ("LA", "Los Angeles Rams"), ("Atlanta", "Atlanta Falcons"),
    ("LA Rams", "Los Angeles Rams"), ("la chargers", "Los Angeles Chargers"), ("Niners", "San Francisco 49ers"), ("Falc", "Atlanta Falcons"),
])
def test_a_team_is_found_by_its_whole_name_first(wanted, name):
    assert espn._team(Espn(), "nfl", wanted)[1] == name


def test_a_city_with_two_teams_is_asked_about():
    with pytest.raises(LookupFailed) as error:
        espn._team(Espn(), "nfl", "Los Angeles")
    assert str(error.value) == "Los Angeles could be: Los Angeles Rams, Los Angeles Chargers. Say which one."


def test_a_list_that_is_cut_says_so():
    events = [game(n, "pre", "x") for n in range(20)]
    assert espn.get_live_scores(Espn(scoreboard={"events": events}), "nba")["note"] == "Only the first 18 of 20 games."
    assert "note" not in espn.get_live_scores(Espn(scoreboard={"events": events[:18]}), "nhl")
    teams = [{"team": {"displayName": f"T{n}"}} for n in range(40)]
    table = espn.get_standings(Espn(standings={"children": [{"standings": {"entries": teams}}]}), "ncaab")
    assert table["note"] == "Only the first 32 of 40 teams." and len(table["standings"]) == 32


@pytest.mark.parametrize("unknown", ["Nobodies", "ODD", " ", "tlanta"])
def test_an_unknown_team_or_an_odd_id_never_reaches_an_address(unknown):
    get = Espn()
    with pytest.raises(LookupFailed):
        espn.get_team_roster(get, "nfl", unknown)
    assert len(get.asked) == 1


def test_a_schedule_shows_the_last_results_and_what_comes_next():
    events = [game(n, "post" if n <= 30 else "pre", "x") for n in range(1, 83)]
    shown = espn.get_team_schedule(Espn(schedule={"events": events}), "nba", "KC")["games"]
    assert [int(g["gameId"]) for g in shown] == list(range(26, 38))


def test_injuries_of_the_league_are_a_taste_and_of_a_team_are_a_list():
    hurt = [{"athlete": {"displayName": f"P{n}", "position": {"abbreviation": "WR"}}, "status": "Out"} for n in range(6)]
    hurt.append({"athlete": {"displayName": "Passer", "position": {"abbreviation": "QB"}}, "status": "Out"})
    get = Espn(injuries={"injuries": [{"displayName": name, "injuries": hurt} for name in ("Kansas City Chiefs", "Atlanta Falcons")]})
    assert [[injury["player"] for injury in report["injuries"]] for report in espn.get_injuries(get, "nfl")["reports"]] == [["Passer"]] * 2
    [report] = espn.get_injuries(get, "nfl", "KC")["reports"]
    assert report["team"] == "Kansas City Chiefs" and len(report["injuries"]) == 7
    assert "No injuries" in espn.get_injuries(get, "nfl", "Rams")["reports"]


def test_the_other_lookups_survive_what_espn_leaves_out():
    replies = {name: {} for name in ("scoreboard", "summary", "news", "standings", "schedule", "roster", "injuries", "rankings", "search", "12", "1", "14")}
    for name in tools.ESPN:
        args = {"league": "nfl", "team": "KC", "teamA": "KC", "teamB": "LA", "gameId": "1", "query": "Allen"}
        takes = tools.BY_NAME[name]["parameters"]["properties"]
        assert getattr(espn, name)(Espn(**replies), **{key: value for key, value in args.items() if key in takes})


def test_a_team_without_news_still_has_its_record():
    get = Espn(**{"12": {"team": {"record": {"items": [{"summary": "9-6"}]}}}, "news": LookupFailed(espn.DOWN)})
    assert espn.get_team_info(get, "nfl", "KC") == {"team": "Kansas City Chiefs", "record": "9-6"}


@pytest.mark.parametrize("reply", [
    httpx.Response(500, text="secret"), httpx.Response(200, text="<html>"), httpx.Response(200, json=[]),
    httpx.Response(302, headers={"Location": "http://127.0.0.1/"}), httpx.Response(200, content=b" " * 2000), httpx.ReadTimeout("slow"),
])
def test_a_bad_download_is_one_plain_sentence(monkeypatch, reply):
    monkeypatch.setattr(espn, "MOST_BYTES", 1000)

    def server(request):
        if isinstance(reply, Exception):
            raise reply
        return reply

    with pytest.raises(LookupFailed) as error:
        espn.download("https://site.api.espn.com/x", {}, httpx.MockTransport(server))
    assert str(error.value) == espn.DOWN


@pytest.mark.parametrize("name, args", [
    ("get_live_scores", {"league": "../../admin"}), ("get_live_scores", {"league": "nfl", "date": "2026-12-27"}),
    ("get_game_summary", {"league": "nfl", "gameId": "1/../2"}), ("get_rankings", {"league": "nfl"}),
    ("get_sports_news", {"league": "nfl", "url": "http://evil.example"}), ("get_team_info", {"league": "nfl"}),
    ("get_team_info", []), ("nothing", {}),
])
def test_arguments_are_checked_before_anything_is_asked(monkeypatch, name, args):
    monkeypatch.setattr(espn, "download", lambda *asked: pytest.fail("asked ESPN"))
    with pytest.raises(LookupFailed):
        tools.run(name, json.dumps(args), "ppr")


def test_a_broken_lookup_says_nothing_about_why(monkeypatch):
    def broken(url, params):
        raise RuntimeError("postgresql://user:password@host")

    monkeypatch.setattr(espn, "download", broken)
    for arguments, says in (('{"league": "nfl"}', tools.BROKEN), ("{oops", "The arguments must be a JSON object.")):
        with pytest.raises(LookupFailed) as error:
            tools.run("get_standings", arguments, "ppr")
        assert str(error.value) == says


# This site's own data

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
    return lambda name, **args: tools.run(name, json.dumps(args), "ppr")


def test_a_players_figures_come_with_the_average_of_his_position(look_up):
    found = look_up("query_ngs_metrics", player="jamarr chase")
    assert (found["player"], found["position"], found["season"]) == ("Ja'Marr Chase", "WR", 2025)
    assert found["figures"]["separation"] == 3.0 == found["average_at_his_position"]["separation"]
    assert look_up("query_ngs_metrics", player="Ja'Marr Chase", season=2024)["figures"]["separation"] == 1.0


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


def test_a_game_that_is_over_is_not_the_next_one():
    def info(state):
        espn._kept.clear()
        return espn.get_team_info(Espn(news={}, **{"12": {"team": {"nextEvent": [game(1, state, "x")]}}}), "nfl", "KC")

    assert info("post")["lastGame"]["gameId"] == "1" and "nextGame" not in info("post")
    assert info("pre")["nextGame"]["gameId"] == "1"
    assert info("in")["gameNow"]["gameId"] == "1"


def test_players_who_are_fit_are_not_injuries():
    listed = [{"athlete": {"displayName": name}, "status": status} for name, status in (("Fit", "Active"), ("Hurt", "Out"))]
    [report] = espn.get_injuries(Espn(injuries={"injuries": [{"displayName": "Kansas City Chiefs", "injuries": listed}]}), "nfl", "KC")["reports"]
    assert report["listed"] == 1 and [injury["player"] for injury in report["injuries"]] == ["Hurt"]


def test_standings_go_from_first_to_last_with_whole_season_figures():
    def entry(name, place, *more):
        stats = [("playoffSeed", place), ("streak", "W2"), ("points", "-4.5"), ("overall", "28-6-3, 59 PTS"), *more]
        return {"team": {"displayName": name}, "stats": [{"name": key, "displayValue": value} for key, value in stats]}

    replies = {"children": [{"name": "East", "standings": {"entries": [entry("Last", "15"), entry("First", "1", ("streak", "L9"))]}}]}
    table = espn.get_standings(Espn(standings=replies), "nba")["standings"]
    assert table[0] == {"group": "East", "place": 1, "team": "First", "record": "28-6-3", "streak": "W2"} and table[1]["team"] == "Last"
    assert espn.get_standings(Espn(standings=replies), "nhl")["standings"][0]["points"] == "-4.5"
