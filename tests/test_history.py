"""The tables behind the History page: made from nflverse's files, and from the database for the seasons after those."""
import json
import re
import sys
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from src.analytics.teams import find_team_stats
from src.api import main
from src.db.models import FantasyGame, FantasyPlayer, FantasyVenue, FantasyWeek, PlayerStat, PlayoffGame, TeamGame
from src.db.session import Base, get_db
from src.ingestion import history
from src.ingestion.team_stats import COLUMNS as TEAM_FILES
from tests.conftest import passer, receiver

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web" / "src" / "history"


def rows(table):
    """Rows by column, from a packed table."""
    return [dict(zip(table["columns"], row)) for row in table["rows"]]


def made(name, table):
    return rows(history.pack(name, table))


# nflverse's files

def game(season, week, home, away, score=(None, None), type="REG", coaches=("Home Coach", "Away Coach"), location="Home"):
    return {"game_id": f"{season}_{week:02}_{away}_{home}", "season": season, "week": week, "game_type": type, "gameday": f"{season}-10-{week:02}",
            "home_team": home, "away_team": away, "home_score": score[0], "away_score": score[1], "home_coach": coaches[0],
            "away_coach": coaches[1], "location": location}


def box(player, week, team, position="WR", season=2019, season_type="REG", **figures):
    counts = dict.fromkeys(["completions", *history.STATS], 0)
    return {"player_id": player, "player_display_name": player.title(), "position": position, "season": season, "week": week,
            "season_type": season_type, "team": team, **counts, **figures}


def rated(game_id, week, team, opponent, epa, plays=10, season=2019):
    return {"season": season, "game_id": game_id, "week": week, "team": team, "opponent": opponent, "plays": plays, "epa": epa,
            "pass_plays": plays, "pass_epa": epa, "rush_plays": 0, "rush_epa": 0.0, "yards": 300, "turnovers": 0}


def schedule_of(*games):
    return history.tidy_schedule(pd.DataFrame(games))


def weeks_of(*boxes):
    return history.tidy_weeks(pd.DataFrame(boxes))


NOBODY = weeks_of(box("nobody", 1, "KC"))
FIELD = ["BYE", "KC", "LV", "DEN", "SF", "LA", "SEA", "DAL"]


def test_a_team_has_its_record_its_points_and_its_coach():
    schedule = schedule_of(
        game(2015, 1, "STL", "KC", (24, 10), coaches=("Early", "Reid")), game(2015, 2, "KC", "STL", (20, 20), coaches=("Reid", "Late")),
        game(2015, 3, "STL", "KC", (0, 3), coaches=("Late", "Reid")), game(2015, 4, "KC", "STL"))
    plays = pd.DataFrame([rated("g1", 1, "LA", "KC", 2.0, season=2015), rated("g1", 1, "KC", "LA", -1.0, season=2015)])
    weeks = weeks_of(box("starter", 1, "LA", "QB", 2015, attempts=20), box("backup", 2, "LA", "QB", 2015, attempts=15),
                     box("backup", 3, "LA", "QB", 2015, attempts=15), box("starter", 5, "KC", "QB", 2015, attempts=40))

    kc, rams = made("teams", history.teams(schedule, weeks, plays))

    assert rams == {"season": 2015, "team": "LA", "wins": 1, "losses": 1, "ties": 1, "points": 44, "allowed": 33, "offense": 0.2,
                    "defense": 0.1, "coach": "Late", "qb": "Backup", "finish": None}
    assert (kc["wins"], kc["points"], kc["coach"], kc["qb"]) == (1, 33, "Reid", "Starter")


def test_a_teams_strength_is_what_the_teams_page_shows(db):
    plays = [rated("g1", 1, "KC", "LV", 2.123, 61), rated("g1", 1, "LV", "KC", -3.3, 57), rated("g2", 2, "DEN", "KC", 9.4, 70),
             rated("g2", 2, "KC", "DEN", 1.7, 66)]
    db.add_all([TeamGame(**row) for row in plays])
    db.commit()

    shown = {(2019, team["team"]): (team["offense"]["epa"], team["defense"]["epa"]) for team in find_team_stats(db, 2019)}
    assert history.strength(pd.DataFrame(plays)) == shown


def ends(*playoffs):
    """How the year of each team in FIELD, and of one more, ended or goes on after these playoff games."""
    teams = [*FIELD, "OUT"]
    schedule = schedule_of(*(game(2019, 1, team, "NYJ", (20, 10)) for team in teams), *playoffs)
    table = history.teams(schedule, NOBODY, pd.DataFrame([rated(team, 1, team, "NYJ", 1.0) for team in teams]))
    return {row["team"]: row["finish"] for row in made("teams", table) if row["team"] in teams}


def test_nobody_is_out_before_it_is_known_who_plays_on():
    first = [game(2019, 18, "KC", "SEA", (30, 10), "WC"), game(2019, 18, "LV", "DAL", type="WC")]
    # A team that skips the first round has no game yet, just like one that missed the playoffs.
    assert ends(*first) == {**dict.fromkeys([*FIELD, "OUT"]), "SEA": "WC"}

    second = [game(2019, 19, home, away, type="DIV") for home, away in (("BYE", "KC"), ("LV", "DEN"), ("SF", "LA"), ("SEA", "DAL"))]
    assert ends(*second[:3]) == dict.fromkeys([*FIELD, "OUT"])
    assert ends(*second) == {**dict.fromkeys(FIELD), "OUT": ""}


def test_a_year_ends_with_the_round_that_was_lost_or_the_title():
    finishes = ends(
        game(2019, 19, "BYE", "KC", (20, 10), "DIV"), game(2019, 19, "LV", "DEN", (20, 10), "DIV"), game(2019, 19, "SF", "LA", (20, 10), "DIV"),
        game(2019, 19, "SEA", "DAL", (20, 10), "DIV"), game(2019, 20, "BYE", "LV", (20, 10), "CON"), game(2019, 20, "SF", "SEA", (20, 10), "CON"),
        game(2019, 21, "BYE", "SF", (17, 31), "SB", location="Neutral"))

    assert finishes == {"BYE": "SB", "SF": "champion", "LV": "CON", "SEA": "CON", "KC": "DIV", "DEN": "DIV", "LA": "DIV", "DAL": "DIV", "OUT": ""}


def test_games_have_todays_team_codes_and_only_the_finished_ones_count():
    games = made("games", history.finished(schedule_of(
        game(2016, 2, "OAK", "SD", (28, 31)), game(2016, 1, "STL", "SF", (0, 28), location="Neutral"), game(2016, 3, "SD", "KC"))))

    assert games == [
        {"season": 2016, "week": 1, "type": "REG", "date": "2016-10-01", "away": "SF", "away_score": 28, "home": "LA", "home_score": 0,
         "neutral": True},
        {"season": 2016, "week": 2, "type": "REG", "date": "2016-10-02", "away": "LAC", "away_score": 31, "home": "LV", "home_score": 28,
         "neutral": False},
    ]


def test_a_player_has_a_row_for_each_season_with_the_sums_of_his_games():
    weeks = weeks_of(
        box("back", 9, "DEN", "RB", targets=3, receptions=2, receiving_yards=9),
        box("back", 1, "KC", "RB", carries=20, rushing_yards=101, rushing_tds=1),
        box("back", 10, "SF", "RB"),  # on the field, but the ball never came to him
        box("back", 19, "DEN", "RB", season_type="POST", carries=30, rushing_yards=300),
        box("back", 1, "DEN", "RB", 2020, carries=1), box("fullback", 1, "KC", "FB", targets=1), box("blocker", 1, "KC", "RB"),
        box("lost", 1, None, "RB", carries=5))
    tracked = pd.DataFrame([{"player_id": "back", "season": 2019, "over_expected_per_carry": 0.456, "stacked_box_pct": 23.45}])

    first, fullback, second = made("rb", history.player_seasons("rb", weeks, tracked))

    assert first == {"player_id": "back", "season": 2019, "team": "DEN", "games": 2, "carries": 20, "yards": 101, "tds": 1, "receptions": 2,
                     "rec_yards": 9, "over_expected_per_carry": 0.46, "stacked_box_pct": 23.4}
    assert (fullback["player_id"], fullback["games"], fullback["over_expected_per_carry"]) == ("fullback", 1, None)
    assert (second["season"], second["carries"]) == (2020, 1)  # tiny, but his career has no hole


def test_a_quarterback_needs_a_pass_and_a_receiver_a_target():
    weeks = weeks_of(
        box("thrower", 1, "KC", "QB", attempts=1), box("holder", 1, "KC", "QB", carries=1, rushing_yards=-1), box("target", 1, "KC", targets=1),
        box("end", 1, "KC", "TE", targets=4, receptions=3), box("runner", 1, "KC", carries=1), box("corner", 1, "KC", "CB", targets=1, receptions=1))

    passers = made("qb", history.player_seasons("qb", weeks, NO_TRACKING["qb"]))
    assert [(p["player_id"], p["completions"], p["games"]) for p in passers] == [("thrower", 0, 1)]
    catchers = made("wr", history.player_seasons("wr", weeks, NO_TRACKING["wr"]))
    assert [(p["player_id"], p["position"], p["receptions"]) for p in catchers] == [("end", "TE", 3), ("target", "WR", 0)]


def test_targets_that_nobody_counted_are_unknown():
    weeks = weeks_of(*(box("end", week, "KC", "TE", season, receptions=catches)
                       for season in (2002, 2003, 2008, 2009) for week, catches in ((1, 5), (2, 0))))

    ends = made("wr", history.player_seasons("wr", weeks, NO_TRACKING["wr"]))
    assert [(p["targets"], p["games"]) for p in ends] == [(0, 1), (None, 1), (None, 1), (0, 1)]


def test_someone_listed_as_a_cornerback_can_be_a_receiver():
    hunter = weeks_of(box("00-0040718", 1, "JAX", "CB", 2025, targets=8, receptions=6))

    assert made("wr", history.player_seasons("wr", hunter, NO_TRACKING["wr"]))[0]["position"] == "WR"


def test_vick_has_the_name_that_fans_know():
    assert weeks_of(box("00-0020245", 1, "ATL", "QB", 2004)).name.tolist() == ["Michael Vick"]


def ngs(**columns):
    return pd.DataFrame([{"season": 2019, "week": week, "player_gsis_id": "p", **{name: value * (week + 1) for name, value in columns.items()}}
                         for week in (0, 1)])


TRACKING = {
    "passing": ngs(avg_time_to_throw=2.7123, completion_percentage_above_expectation=-1.256),
    "rushing": ngs(rush_yards_over_expected=50.0, rush_attempts=200, percent_attempts_gte_eight_defenders=21.26),
    "receiving": ngs(avg_separation=2.916, avg_cushion=6.244),
}
NO_TRACKING = history.tidy_tracking(*(table[table.week > 1] for table in TRACKING.values()))


def test_next_gen_stats_come_from_the_season_rows():
    tables = history.tidy_tracking(*TRACKING.values())

    assert {name: len(table) for name, table in tables.items()} == {"qb": 1, "rb": 1, "wr": 1}
    # As the running backs page works it out, from the season's total.
    assert tables["rb"].over_expected_per_carry.tolist() == [0.25]


def test_everyone_is_listed_once_with_all_his_years():
    weeks = weeks_of(box("1", 1, "KC", "RB", 2019, carries=9, player_display_name="Zack"),
                     box("1", 1, "DEN", "RB", 2021, carries=9, player_display_name="Zack"),
                     box("2", 1, "SF", "QB", attempts=9, player_display_name="Abe"))

    everyone = history.people([history.player_seasons(name, weeks) for name in history.KINDS])
    assert history.pack("players", everyone) == {"through": 2021, "columns": history.COLUMNS["players"],
                                                 "rows": [["2", "Abe", "QB", 2019, 2019, "SF"], ["1", "Zack", "RB", 2019, 2021, "DEN"]]}


# The files of the web app

def fields(interface):
    """The columns that types.ts gives a table, those of what it extends first."""
    code = re.sub(r"/\*.*?\*/", "", (WEB / "types.ts").read_text(encoding="utf-8"), flags=re.S)
    parent, body = re.search(rf"interface {interface}(?: extends (\w+))? {{(.*?)}}", code, flags=re.S).groups()
    return {**(fields(parent) if parent else {}), **dict(re.findall(r"(\w+): (\w+)?", body))}


def test_the_files_and_the_types_have_the_same_columns():
    tables = fields("Tables")

    assert list(tables) == list(history.COLUMNS)
    for name, interface in tables.items():
        file = json.loads((WEB / "data" / f"{name}.json").read_text(encoding="utf-8"))
        assert list(fields(interface)) == file["columns"] == history.COLUMNS[name]
        assert file["through"] == json.loads((WEB / "data" / "about.json").read_text(encoding="utf-8"))["through"]


def test_the_files_have_what_fans_remember():
    file = {name: rows(json.loads((WEB / "data" / f"{name}.json").read_text(encoding="utf-8"))) for name in history.COLUMNS}
    team = {(t["season"], t["team"]): t for t in file["teams"]}
    names = {p["player_id"]: p["name"] for p in file["players"]}

    def leader(name, season, column):
        best = max((p for p in file[name] if p["season"] == season), key=lambda p: p[column])
        return names[best["player_id"]], best[column]

    assert leader("qb", 2013, "yards") == ("Peyton Manning", 5477) and leader("qb", 2013, "tds") == ("Peyton Manning", 55)
    assert leader("rb", 2012, "yards") == ("Adrian Peterson", 2097) and leader("rb", 2006, "tds") == ("LaDainian Tomlinson", 28)
    assert leader("wr", 2007, "tds") == ("Randy Moss", 23) and leader("wr", 2021, "yards") == ("Cooper Kupp", 1947)
    assert (team[2007, "NE"]["wins"], team[2007, "NE"]["losses"], team[2007, "NE"]["finish"]) == (16, 0, "SB")
    assert (team[2017, "CLE"]["wins"], team[2017, "CLE"]["losses"]) == (0, 16)
    assert (team[2000, "BAL"]["allowed"], team[2000, "BAL"]["finish"]) == (165, "champion")
    assert "Michael Vick" in names.values()


def test_the_same_downloads_give_the_same_files(monkeypatch, tmp_path, capsys):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    import build_history
    cache, out = tmp_path / "cache", tmp_path / "out"
    cache.mkdir()
    out.mkdir()
    plays = [dict(zip(TEAM_FILES["plays"], ("1999_01_KC_STL", kind, 1, team, against, 1.0, 0.0, 0.5)))
             for kind, team, against in (("REG", "LA", "KC"), ("REG", "KC", "LA"), ("POST", "KC", "LA"))]
    totals = [{**dict.fromkeys(TEAM_FILES["totals"], 0), "game_id": "1999_01_KC_STL", "season_type": "REG", "team": team} for team in ("LA", "KC")]
    files = {
        "games": [game(1999, 1, "STL", "KC", (20, 10)), game(1999, 21, "STL", "KC", (23, 16), "SB"),
                  game(2000, 1, "KC", "STL", (17, 14))],  # under way, so it stays out
        "stats_player_week_1999": [box("arm", 1, "LA", "QB", 1999, attempts=30, completions=20), box("end", 1, "LA", "TE", 1999, receptions=2)],
        "play_by_play_1999": plays, "stats_team_week_1999": totals, **{f"ngs_{kind}": table for kind, table in TRACKING.items()},
    }
    for name, content in files.items():
        pd.DataFrame(content).to_parquet(cache / f"{name}.parquet")
    monkeypatch.setattr(build_history, "OUT", out)
    monkeypatch.setattr(sys, "argv", ["build_history.py", "--cache", str(cache)])

    written = []
    for _ in range(2):
        build_history.main()
        written.append({path.name: path.read_bytes() for path in out.iterdir()})

    assert written[0] == written[1] and "through 1999" in capsys.readouterr().out
    assert json.loads(written[0]["about.json"]) == {"through": 1999}
    assert [(g["season"], g["type"]) for g in rows(json.loads(written[0]["games.json"]))] == [(1999, "REG"), (1999, "SB")]
    assert written[0]["teams.json"].decode().splitlines()[2] == '[1999,"LA",1,0,0,20,10,0.5,-0.5,"Home Coach","Arm","champion"]'
    assert rows(json.loads(written[0]["wr.json"]))[0]["receptions"] == 2


# The seasons after them, from the database

def stored_game(model, season, week, home, away, score=(None, None), **more):
    return model(game_id=f"{season}_{week:02}_{away}_{home}", season=season, week=week, kickoff=datetime(season, 9, 1 + week, 0, 20), home_team=home,
                 away_team=away, home_score=score[0], away_score=score[1], **more)


def stored_week(player_id, week, team, season=2026, **figures):
    zeros = {column.name: 0 for column in FantasyWeek.__table__.columns if not column.primary_key}
    return FantasyWeek(player_id=player_id, season=season, week=week, **{**zeros, "position": "WR", "team": team, "opponent": "NYJ", **figures})


def person(player_id, position):
    return FantasyPlayer(player_id=player_id, player_name=player_id.title(), search_name=player_id, position=position, last_season=2026)


@pytest.fixture
def season(db):
    """The first weeks of 2026, with a season before it. The plays of the second game aren't rated yet."""
    db.add_all([
        stored_game(FantasyGame, 2025, 1, "KC", "LV", (3, 0)), stored_game(FantasyGame, 2026, 1, "KC", "LV", (27, 10)),
        stored_game(FantasyGame, 2026, 2, "SF", "LA", (7, 13)), stored_game(FantasyGame, 2026, 3, "LV", "KC"),
        FantasyVenue(game_id="2026_01_LV_KC", season=2026, stadium_id="KAN00"),
        TeamGame(**rated("g1", 1, "KC", "LV", 2.0, season=2026)), TeamGame(**rated("g1", 1, "LV", "KC", -1.0, season=2026)),
        person("arm", "QB"), person("wildcat", "QB"), person("back", "RB"), person("end", "TE"),
        stored_week("arm", 1, "KC", attempts=30, pass_yards=300, pass_tds=3, interceptions=1, rush_yards=5, carries=1),
        stored_week("arm", 2, "KC", attempts=20, pass_yards=100), stored_week("arm", 1, "KC", season=2025, attempts=30),
        stored_week("wildcat", 1, "LV", attempts=1, pass_yards=20),
        stored_week("back", 1, "LV", carries=10, rush_yards=55, rush_tds=1), stored_week("back", 2, "LV"),
        stored_week("end", 1, "LV", targets=5, receptions=4, rec_yards=40, rec_tds=1),
        passer("arm", 2026, avg_time_to_throw=2.714, completion_pct_over_expected=3.456, completions=33), passer("arm", 2026, week=1),
        receiver("end", 2026, avg_separation=3.333, avg_cushion=5.0), receiver("end", 2026, week=1),
        *(PlayerStat(position="rb", player_id="back", season=2026, week=week, player_name="Back", team="LV",
                     stats={"over_expected_per_carry": 0.5 + week, "stacked_box_pct": 20.1, "carries": 10}) for week in (0, 1)),
    ])
    db.commit()


@pytest.fixture
def client(db):
    main.app.dependency_overrides[get_db] = lambda: db
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def ask(client, table, after=2025):
    return client.get(f"/api/analytics/history/{table}?after={after}")


@pytest.mark.parametrize("table, expected", [
    ("teams", [[2026, "KC", 1, 0, 0, 27, 10, 0.2, 0.1, None, "Arm", None], [2026, "LV", 0, 1, 0, 10, 27, -0.1, -0.2, None, "Wildcat", None]]),
    # A kickoff at 8:20 PM in New York is on the next day in UTC. The second game has no venue, because nobody is at home.
    ("games", [[2026, 1, "REG", "2026-09-01", "LV", 10, "KC", 27, False], [2026, 2, "REG", "2026-09-02", "LA", 13, "SF", 7, True]]),
    ("qb", [["arm", 2026, "KC", 2, 50, 33, 400, 3, 1, 5, 0, 2.71, 3.46], ["wildcat", 2026, "LV", 1, 1, None, 20, 0, 0, 0, 0, None, None]]),
    ("rb", [["back", 2026, "LV", 1, 10, 55, 1, 0, 0, 0.5, 20.1]]),
    ("wr", [["end", 2026, "LV", 1, "TE", 4, 5, 40, 1, 3.33, 5.0]]),
    ("players", [["arm", "Arm", "QB", 2026, 2026, "KC"], ["back", "Back", "RB", 2026, 2026, "LV"], ["end", "End", "TE", 2026, 2026, "LV"],
                 ["wildcat", "Wildcat", "QB", 2026, 2026, "LV"]]),
])
def test_the_seasons_after_the_files_come_in_the_same_columns(client, season, table, expected):
    response = ask(client, table)

    assert response.json() == {"through": 2026, "columns": history.COLUMNS[table], "rows": expected}
    assert response.headers["Cache-Control"] == "public, max-age=600, s-maxage=1800"


def test_playoff_games_count_for_the_end_of_the_year_and_nothing_else(client, db, season):
    db.add_all([stored_game(PlayoffGame, 2026, 19, "KC", "LV", (20, 17), round="WC", neutral=False),
                stored_game(PlayoffGame, 2026, 20, "KC", "DEN", round="DIV", neutral=False)])
    db.commit()

    kc, lv = rows(ask(client, "teams").json())
    assert (kc["finish"], kc["points"], lv["finish"], lv["losses"]) == (None, 27, "WC", 1)
    assert [(g["type"], g["home"]) for g in rows(ask(client, "games").json())] == [("REG", "KC"), ("REG", "SF"), ("WC", "KC")]


def test_a_season_that_is_in_the_files_stays_out(client, season):
    assert ask(client, "games", 2026).json() == {"through": None, "columns": history.COLUMNS["games"], "rows": []}
    assert len(ask(client, "games", 2024).json()["rows"]) == 3


def test_a_game_isnt_neutral_just_because_no_venues_are_loaded(client, season):
    assert [(g["season"], g["neutral"]) for g in rows(ask(client, "games", 2024).json())] == [(2025, False), (2026, False), (2026, True)]


@pytest.mark.parametrize("table", history.COLUMNS)
def test_a_new_database_has_nothing_yet(client, db, table):
    empty = {"through": None, "columns": history.COLUMNS[table], "rows": []}
    assert ask(client, table).json() == empty
    Base.metadata.drop_all(db.get_bind())  # the site can be up before a refresh has made the tables
    response = ask(client, table)
    assert response.json() == empty and "Cache-Control" not in response.headers


@pytest.mark.parametrize("address, status", [
    ("punters?after=2025", 404), ("teams", 422), ("teams?after=last", 422), ("teams?after=99999999999", 422)])
def test_an_address_with_nonsense_in_it_is_refused(client, address, status):
    assert client.get(f"/api/analytics/history/{address}").status_code == status
