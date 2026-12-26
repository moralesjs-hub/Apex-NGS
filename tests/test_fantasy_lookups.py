from datetime import datetime, timedelta

import pandas as pd
import pytest

from src.db.models import FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyWeek
from src.fantasy import lookups, picks
from src.fantasy.lookups import DECLARATIONS, Context, LookupFailed, run
from src.fantasy.sources import plain_name

SEASON = 2026
NOW = datetime(2026, 10, 24, 12)  # week 7: Kansas City and Buffalo have played, Cincinnati has not


def player(player_id, name, position, team, **values):
    return FantasyPlayer(player_id=player_id, player_name=name, search_name=plain_name(name), position=position,
                         team=team, **{"roster_status": "ACT", "last_season": SEASON, **values})


def played(player_id, week, position, team, opponent, base, receptions=0, **stats):
    zero = dict.fromkeys(
        ["attempts", "pass_yards", "pass_tds", "interceptions", "carries", "rush_yards", "rush_tds", "targets",
         "rec_yards", "rec_tds", "target_share", "air_yards_share", "expected_receptions", "expected_base_points"], 0)
    return FantasyWeek(player_id=player_id, week=week, position=position, team=team, opponent=opponent,
                       base_points=base, receptions=receptions,
                       **{"season": SEASON, "snap_pct": 80.0, **zero, **stats})


def game(week, home, away, kickoff=None, **values):
    kickoff = kickoff or datetime(2026, 9, 13, 17) + timedelta(weeks=week - 1)
    if week < 7:
        values = {"home_score": 20, "away_score": 17, **values}
    return FantasyGame(game_id=f"{SEASON}_{week}_{away}_{home}", season=SEASON, week=week, kickoff=kickoff,
                       home_team=home, away_team=away, **values)


@pytest.fixture
def league(db):
    """Four teams. Odd weeks: BAL at CIN and BUF at KC. Even weeks: CIN at KC and BAL at BUF.

    PPR points: Chase 15, 15, 15, 25, 25, 35. Higgins 8 in weeks 1, 2, 3 and 6. Flowers 11 a week.
    Allen 10 in weeks 1 to 3 and 20 in weeks 4 to 7. Back 40 in weeks 1 to 4, then hurt.
    """
    db.add_all([
        player("chase", "Ja'Marr Chase", "WR", "CIN"), player("higgins", "Tee Higgins", "WR", "CIN"),
        player("flowers", "Zay Flowers", "WR", "BAL"), player("allen", "Josh Allen", "QB", "BUF"),
        player("kelce", "Travis Kelce", "TE", "KC"), player("back", "Hurt Back", "RB", "CIN", roster_status="RES"),
        player("rico", "Rico Moved", "WR", "CIN"), player("rookie", "New Rookie", "WR", "BAL"),
        player("harrison", "Marvin Harrison Jr.", "WR", "ARI"), player("walker", "Kenneth Walker III", "RB", "KC"),
        player("will_wr", "Antonio Williams", "WR", "WAS"), player("will_rb", "Antonio Williams", "RB", "NYG"),
        player("kyren", "Kyren Williams", "RB", "LA"), player("kwhite", "Kevin White", "WR", "NO"),
    ])
    for week in range(1, 7):
        odd = week % 2 == 1
        cin, kc, bal, buf = ("BAL", "BUF", "CIN", "KC") if odd else ("KC", "CIN", "BUF", "BAL")
        db.add_all([
            game(week, "CIN", "BAL") if odd else game(week, "KC", "CIN"),
            game(week, "KC", "BUF") if odd else game(week, "BUF", "BAL"),
            played("chase", week, "WR", "CIN", cin, [10, 10, 10, 20, 20, 30][week - 1], 5, targets=8,
                   target_share=20.0 + week, rec_yards=100, expected_base_points=9, expected_receptions=5),
            played("flowers", week, "WR", "BAL", bal, 7, 4),
            played("allen", week, "QB", "BUF", buf, 10 if week < 4 else 20, attempts=30, pass_yards=250),
            played("kelce", week, "TE", "KC", kc, 4, 4),
        ])
        if week in (1, 2, 3, 6):
            db.add(played("higgins", week, "WR", "CIN", cin, 5, 3))
        if week <= 4:
            db.add(played("back", week, "RB", "CIN", cin, 40, carries=20))
        if week <= 2:
            db.add(played("rico", week, "WR", "BUF", buf, 0))
        elif odd:
            db.add(played("rico", week, "WR", "CIN", cin, 0))
    db.add_all([
        game(7, "KC", "BUF", datetime(2026, 10, 23, 0, 15), total_line=50.0, spread_line=2.0),
        played("allen", 7, "QB", "BUF", "KC", 20, attempts=30, pass_yards=250),
        game(7, "CIN", "BAL", total_line=47.5, spread_line=3.5),
        game(8, "KC", "BUF"),
        game(9, "KC", "CIN", datetime(2026, 11, 8, 18)),
        played("chase", 1, "WR", "CIN", "BAL", 2, 1, season=2025),
        FantasyGame(game_id="old", season=2025, week=1, kickoff=datetime(2025, 9, 7, 17), home_team="BAL",
                    away_team="CIN"),
        FantasyInjury(player_id="chase", season=SEASON, week=7, injury="Knee", game_status="Questionable",
                      practice="Limited Participation in Practice"),
        FantasyInjury(player_id="higgins", season=SEASON, week=5, injury="Ankle", game_status="Out",
                      practice="Did Not Participate In Practice"),
        FantasyInjury(player_id="rico", season=SEASON, week=7, injury="Hip", practice="\n   "),
    ])
    db.commit()
    return db


def ctx(week=7, scoring="ppr", player_ids=()):
    return Context(season=SEASON, week=week, scoring=scoring, player_ids=tuple(player_ids), now=NOW)


def rows_by_name(table):
    return {row[0]: row[1:] for row in table["rows"]}


# Names

@pytest.mark.parametrize("name, expected", [
    ("chase", "Ja'Marr Chase (WR, CIN)"),  # the id
    ("JaMarr Chase", "Ja'Marr Chase (WR, CIN)"),
    ("ja’marr chase", "Ja'Marr Chase (WR, CIN)"),
    ("Chase", "Ja'Marr Chase (WR, CIN)"),
    ("Marvin Harrison", "Marvin Harrison Jr. (WR, ARI)"),
    ("Marvin Harrison Jr", "Marvin Harrison Jr. (WR, ARI)"),
    ("Ken Walker", "Kenneth Walker III (RB, KC)"),
    ("Jamar Chase", "Ja'Marr Chase (WR, CIN)"),
    ("Travis Kelcey", "Travis Kelce (TE, KC)"),
    ("Antonio Williams (WR, WAS)", "Antonio Williams (WR, WAS)"),
    ("Antonio Williams (RB)", "Antonio Williams (RB, NYG)"),
])
def test_names_lead_to_the_right_player(league, name, expected):
    assert run(league, "injury_status", {"player": name}, ctx())["title"].startswith(f"Injury status of {expected}")


def test_two_players_with_one_name_are_listed_not_guessed(league):
    with pytest.raises(LookupFailed) as failed:
        run(league, "injury_status", {"player": "Antonio Williams"}, ctx())
    assert "Antonio Williams (WR, WAS)" in str(failed.value) and "Antonio Williams (RB, NYG)" in str(failed.value)
    assert "Kyren" not in str(failed.value)
    with pytest.raises(LookupFailed, match="Kyren Williams"):
        run(league, "injury_status", {"player": "Williams"}, ctx())


def test_a_selected_player_settles_a_shared_name_only_when_he_is_the_only_one(league):
    table = run(league, "injury_status", {"player": "Williams"}, ctx(player_ids=["will_rb", "chase"]))
    assert "Antonio Williams (RB, NYG)" in table["title"]
    with pytest.raises(LookupFailed):
        run(league, "injury_status", {"player": "Williams"}, ctx(player_ids=["will_rb", "kyren"]))


def test_someone_elses_name_is_not_taken_for_a_typo(league):
    with pytest.raises(LookupFailed, match=r"Closest names: Kevin White \(WR, NO\)"):
        run(league, "injury_status", {"player": "Devin White"}, ctx())


@pytest.mark.parametrize("text, team", [
    ("Bengals", "CIN"), ("cincinnati", "CIN"), ("cin", "CIN"), ("the Bengals defense", "CIN"), ("LA Rams", "LA"),
    ("Los Angeles Chargers", "LAC"), ("LAR", "LA"), ("NY Giants", "NYG"), ("49ers", "SF"), ("Washington", "WAS"),
])
def test_team_names(text, team):
    assert lookups._team(text) == team


@pytest.mark.parametrize("text", ["New York", "Los Angeles", "Sooners", ""])
def test_unclear_teams_are_refused(text):
    with pytest.raises(LookupFailed):
        lookups._team(text)


# Arguments

@pytest.mark.parametrize("name, args", [
    ("best_player", {}), (None, {}), ("recent_games", {}), ("recent_games", "chase"),
    ("recent_games", {"player": 7}), ("recent_games", {"player": "  "}), ("recent_games", {"player": "x" * 5000}),
    ("recent_games", {"player": "chase", "games": 0}), ("recent_games", {"player": "chase", "games": 18}),
    ("recent_games", {"player": "chase", "games": "many"}), ("recent_games", {"player": "chase", "games": 2.5}),
    ("recent_games", {"player": "chase", "games": True}), ("recent_games", {"player": "chase", "games": float("inf")}),
    ("recent_games", {"player": "chase", "season": 1999}), ("recent_games", {"player": "chase", "season": 2027}),
    ("recent_games", {"player": "chase", "sql": "1"}), ("recent_games", {"player": "chase' OR 1=1 --"}),
    ("opponent_allowed", {"team": "CIN", "position": "K"}), ("opponent_allowed", {"team": "CIN"}),
    ("leaders", {"stat": "base_points"}), ("leaders", {"stat": ["targets"]}),
    ("leaders", {"stat": "targets", "season": 2024}), ("leaders", {"stat": "targets", "season": 2027}),
    ("leaders", {"stat": "target_share", "sort": "total"}),
    ("opponent_allowed", {"team": "CIN", "position": "WR", "season": 2024}),
    ("compare_players", {"players": [" "]}),
    ("compare_players", {"players": ["chase", "allen", "higgins", "flowers", "kelce"]}),
    ("compare_players", {"players": ["chase", {"id": 1}]}),
    ("compare_players", {"players": ["chase", "allen"], "week": 40}),
    ("injury_status", {}), ("schedule", {}), ("schedule", {"team": "CIN", "weeks": -1}),
    ("with_without_teammate", {"player": "chase", "teammate": "chase"}),
    ("with_without_teammate", {"player": "chase", "teammate": "allen"}),
])
def test_bad_arguments_are_explained_not_crashed_on(league, name, args):
    with pytest.raises(LookupFailed) as failed:
        run(league, name, args, ctx())
    assert 10 < len(str(failed.value)) < 500


def test_sloppy_but_clear_arguments_are_accepted(league):
    table = run(league, "recent_games", {"player": " chase ", "games": "2", "season": 2026.0}, ctx())
    assert len(table["rows"]) == 2 + 2  # with the average and the total
    table = run(league, "opponent_allowed", {"team": "bengals", "position": "wide receivers"}, ctx())
    assert "to WRs" in table["title"]
    assert run(league, "leaders", {"stat": "Fantasy Points", "window": "last 4", "position": None}, ctx())["rows"]


def test_declarations_match_the_functions():
    import inspect

    allowed = {"type", "description", "enum", "items", "properties", "required"}

    def keys(schema):
        assert set(schema) <= allowed
        for child in schema.get("properties", {}).values():
            keys(child)

    assert [declared["name"] for declared in DECLARATIONS] == list(lookups.LOOKUPS) and len(DECLARATIONS) == 10
    for declared in DECLARATIONS:
        signature = list(inspect.signature(lookups.LOOKUPS[declared["name"]]).parameters.values())[1:]
        parameters = declared["parameters"]
        keys(parameters)
        assert list(parameters["properties"]) == [parameter.name for parameter in signature]
        if declared["name"] not in ("injury_status", "schedule"):
            assert parameters["required"] == [p.name for p in signature if p.default is inspect.Parameter.empty]


# The lookups

def test_find_player(league):
    table = run(league, "find_player", {"name": "williams"}, ctx())
    assert {row[0] for row in table["rows"]} == {"Antonio Williams", "Kyren Williams"} and len(table["rows"]) == 3
    [row] = run(league, "find_player", {"name": "Jamar Chase"}, ctx())["rows"]
    assert row == ["Ja'Marr Chase", "WR", "CIN", "Active", 6, 130.0, 21.7, 2026]


def test_recent_games(league):
    table = run(league, "recent_games", {"player": "chase", "games": 3}, ctx())
    shown = [dict(zip(table["columns"], row)) for row in table["rows"]]
    assert [row["Week"] for row in shown] == [6, 5, 4, "Average", "Total"]
    assert [row["Opponent"] for row in shown] == ["at KC", "vs BAL", "at KC", None, None]
    assert [row["Fantasy points"] for row in shown] == [35.0, 25.0, 25.0, 28.3, 85.0]
    assert [row["Targets"] for row in shown] == [8, 8, 8, 8.0, 24]
    assert [row["Team target share (%)"] for row in shown] == [26.0, 25.0, 24.0, 25.0, None]
    assert "Carries" not in table["columns"] and "weeks 4 to 6 (PPR)" in table["title"]


def test_points_follow_the_scoring_format(league):
    half = run(league, "recent_games", {"player": "chase", "games": 1}, ctx(scoring="half"))
    assert half["rows"][0][2] == 32.5 and "(half PPR)" in half["title"]
    assert run(league, "recent_games", {"player": "chase", "games": 1}, ctx(scoring="standard"))["rows"][0][2] == 30.0


def test_recent_games_of_an_earlier_season(league):
    table = run(league, "recent_games", {"player": "chase", "season": 2025}, ctx())
    assert table["rows"][0][:3] == [1, "at BAL", 3.0] and "2025" in table["title"]


def test_a_replay_only_uses_earlier_games(league):
    week_4 = ctx(week=4)
    assert run(league, "recent_games", {"player": "chase"}, week_4)["rows"][0][0] == 3
    assert run(league, "find_player", {"name": "chase"}, week_4)["rows"][0][4:7] == [3, 45.0, 15.0]
    assert rows_by_name(run(league, "opponent_allowed", {"team": "KC", "position": "WR"}, week_4)) == {
        "This season (weeks 1 to 3)": [3, 7.7, 8.5, -0.8, 2],
        "Week 3 against BUF": [1, 0.0, 8.5, -8.5, None], "Week 2 against CIN": [1, 23.0, 8.5, 14.5, None],
        "Week 1 against BUF": [1, 0.0, 8.5, -8.5, None],
    }
    assert "weeks 1 to 3" in run(league, "leaders", {"stat": "targets"}, week_4)["title"]
    assert run(league, "injury_status", {"player": "higgins"}, week_4)["rows"][0][2] is None


def test_games_already_played_this_week_count_with_their_week(league):
    table = run(league, "recent_games", {"player": "allen"}, ctx())
    assert table["rows"][0][0] == 7
    table = run(league, "recent_games", {"player": "kelce"}, ctx())
    assert table["rows"][0][0] == 6
    assert "Statistics for the week 7 game vs BUF are not in yet." in table["note"]


def test_a_player_with_no_games_this_season(league):
    for name in ("recent_games", "role_trend"):
        with pytest.raises(LookupFailed, match="no games in 2026"):
            run(league, name, {"player": "rookie"}, ctx())
    for name, args in [("recent_games", {"player": "chase"}), ("role_trend", {"player": "chase"}),
                       ("leaders", {"stat": "targets"}), ("opponent_allowed", {"team": "KC", "position": "WR"})]:
        with pytest.raises(LookupFailed, match="before week 1"):
            run(league, name, args, ctx(week=1))


def test_role_trend(league):
    table = run(league, "role_trend", {"player": "chase"}, ctx())
    assert table["columns"][1:] == ["Last 4 games (weeks 3 to 6)", "Earlier in 2026 (weeks 1 to 2)", "Change"]
    rows = rows_by_name(table)
    assert rows["Number of games"] == [4, 2, None]
    assert rows["Fantasy points"] == [25.0, 15.0, 10.0]
    assert rows["Expected fantasy points"] == [14.0, 14.0, 0.0]
    assert rows["Team target share (%)"] == [24.5, 21.5, 3.0]
    assert "only 2 earlier games" in table["note"]
    assert "Carries" not in rows
    assert "His role is " in table["note"]


@pytest.mark.parametrize("position, recent, earlier, says", [
    ("RB", (18.2, 5.0), (18.5, 4.5), "about the same"),  # Bijan Robinson, 2026 week 16
    ("WR", (0, 13.0), (0, 9.6), "growing"), ("WR", (0, 5.0), (0, 8.0), "shrinking"),
    ("WR", (0, 2.0), (0, 1.5), "about the same"),  # a large part of very little
    ("QB", (9.0, 0), (2.0, 0), "about the same"),  # runs more, throws as much
])
def test_the_verdict_on_a_role(position, recent, earlier, says):
    def games(chances):
        return pd.DataFrame([{"carries": chances[0], "targets": chances[1], "pass_attempts": 30.0}] * 4)

    assert f"His role is {says}" in lookups._verdict(position, games(recent), games(earlier))
    assert lookups._verdict(position, games(recent), games(earlier).iloc[:0]) is None


def test_role_trend_without_earlier_games_and_after_an_injury(league):
    table = run(league, "role_trend", {"player": "back"}, ctx())
    assert rows_by_name(table)["Carries"] == [20.0, None, None]
    assert "nothing earlier" in table["note"]
    assert "has not played since week 4 and missed 2 games of CIN" in table["note"]


def test_opponent_allowed(league):
    # Points to receivers by week. KC: 0, 23, 0, 25, 0, 43. BAL: 23, 0, 23, 0, 25, 0. CIN and BUF: 11 every other week.
    table = run(league, "opponent_allowed", {"team": "Chiefs", "position": "WR"}, ctx())
    rows = rows_by_name(table)
    assert rows["This season (weeks 1 to 6)"] == [6, 15.2, 9.5, 5.7, 1]
    assert rows["Last 5 games (weeks 2 to 6)"][:2] == [5, 18.2]
    assert rows["Week 6 against CIN"][1] == 43.0 and rows["Week 5 against BUF"][1] == 0.0
    assert "Rank 1 allows the most points" in table["note"]
    ranks = [run(league, "opponent_allowed", {"team": team, "position": "WR"}, ctx())["rows"][0][5]
             for team in ("KC", "BAL", "CIN", "BUF")]
    assert ranks == [1, 2, 3, 3]


def test_ranks_and_replays_are_the_ones_of_a_pick(league):
    ranks = picks.defense_ranks(league, SEASON, 7, "ppr", "WR")
    for team, rank in ranks.items():
        row = run(league, "opponent_allowed", {"team": team, "position": "WR"}, ctx())["rows"][0]
        assert (row[1], row[5]) == (rank.games, rank.place)

    # Week 6 has been played, but one score is missing: not a replay yet, for a pick and for a lookup.
    week_6 = ctx(week=6)
    assert run(league, "recent_games", {"player": "chase"}, week_6)["rows"][0][0] == 5
    league.get(FantasyGame, "2026_6_CIN_KC").home_score = None
    league.commit()
    assert not picks.is_replay(league, SEASON, 6, NOW)
    assert run(league, "recent_games", {"player": "chase"}, week_6)["rows"][0][0] == 6


def test_injury_status_of_a_player(league):
    [row] = run(league, "injury_status", {"player": "chase"}, ctx())["rows"]
    assert row == ["Ja'Marr Chase", "WR", 7, "Knee", "Questionable", "Limited Participation in Practice", "Active"]
    table = run(league, "injury_status", {"player": "higgins"}, ctx())
    # An old injury is only in the note, so that it can't be taken for one of this week.
    assert table["rows"][0][2:6] == [None, "Not on the report", None, None]
    assert "not on the week 7 injury report. His last one was in week 5 (Ankle, Out" in table["note"]
    table = run(league, "injury_status", {"player": "kelce"}, ctx())
    assert table["rows"][0][3] is None and "No week 7 injury report for his team" in table["note"]


def test_injury_status_of_a_team(league):
    rows = run(league, "injury_status", {"team": "Bengals"}, ctx())["rows"]
    assert [row[0] for row in rows] == ["Hurt Back", "Ja'Marr Chase", "Rico Moved"]
    assert rows[0][2:] == [None, None, None, None, "On the reserve list"]
    assert rows[2][3:6] == ["Hip", "No designation", None]
    table = run(league, "injury_status", {"team": "Bengals"}, ctx(week=9))
    assert len(table["rows"]) == 3 and "These are from week 7." in table["note"]
    # Today's reserve list says nothing about an earlier week.
    assert run(league, "injury_status", {"team": "Bengals"}, ctx(week=4))["rows"] == []


def test_schedule(league):
    table = run(league, "schedule", {"player": "chase"}, ctx())
    assert table["rows"] == [
        [7, "BAL", "Home", "Sun Oct 25, 1:00 PM", 25.5, 22.0, 2, 11.8],
        [8, "Bye", None, None, None, None, None, None],
        [9, "KC", "Away", "Sun Nov 8, 1:00 PM", None, None, 1, 15.2],  # after the clocks change
    ]
    [row] = run(league, "schedule", {"team": "Buffalo", "weeks": 1}, ctx())["rows"]
    assert row == [7, "KC", "Away", "Thu Oct 22, 8:15 PM (over)", 24.0, 26.0]


def test_with_without_teammate(league):
    table = run(league, "with_without_teammate", {"player": "chase", "teammate": "higgins"}, ctx())
    rows = rows_by_name(table)
    assert rows["Number of games"] == [4, 2, None]
    assert rows["Fantasy points"] == [20.0, 25.0, -5.0]
    assert "Small sample" in table["note"] and "4, 5." in table["note"]


def test_games_on_different_teams_do_not_count_as_missed(league):
    table = run(league, "with_without_teammate", {"player": "chase", "teammate": "rico"}, ctx())
    rows = rows_by_name(table)
    assert rows["Number of games"] == [2, 2, None]
    assert rows["Fantasy points"] == [20.0, 30.0, -10.0]
    assert "2 games when they were on different teams are left out." in table["note"]


def test_leaders(league):
    table = run(league, "leaders", {"stat": "fantasy_points"}, ctx())
    assert [row[1] for row in table["rows"]][:3] == ["Hurt Back", "Ja'Marr Chase", "Josh Allen"]
    assert table["rows"][1] == [2, "Ja'Marr Chase", "WR", "CIN", 21.7, 130.0, 6]
    assert "Tee Higgins" in [row[1] for row in table["rows"]]  # exactly the 4 games asked for
    # His last four games ended too long ago to be the last four games of anything.
    recent = run(league, "leaders", {"stat": "fantasy_points", "window": "last4"}, ctx())
    assert recent["rows"][0] == [1, "Ja'Marr Chase", "WR", "CIN", 25.0, 100.0, 4]
    assert "Hurt Back" not in [row[1] for row in recent["rows"]]
    rising = run(league, "leaders", {"stat": "fantasy_points", "sort": "rising"}, ctx())
    assert rising["rows"] == [[1, "Josh Allen", "QB", "BUF", 20.0, 10.0, 10.0, 7]]
    with pytest.raises(LookupFailed, match="Nobody qualifies"):  # not ten receivers with 0 passing yards
        run(league, "leaders", {"stat": "passing_yards", "position": "WR"}, ctx())
    assert "Total" not in run(league, "leaders", {"stat": "target_share", "position": "WR"}, ctx())["columns"]


def test_leaders_in_total_and_of_a_past_season(league):
    # Back has the most per game, but missed two games.
    table = run(league, "leaders", {"stat": "fantasy_points", "sort": "total"}, ctx())
    assert [row[1] for row in table["rows"]][:2] == ["Hurt Back", "Ja'Marr Chase"]
    assert table["rows"][1] == [2, "Ja'Marr Chase", "WR", "CIN", 130.0, 21.7, 6]
    assert table["title"] == "Leaders in total fantasy points, all positions, 2026 weeks 1 to 7 (PPR)"
    assert "Ranked by total" in table["note"] and "Week 7 is still being played." in table["note"]
    assert "Ranked per game" in run(league, "leaders", {"stat": "targets"}, ctx())["note"]

    league.add_all([played("higgins", 18, "WR", "CIN", "BAL", 5, 3, season=2025, targets=9)])
    league.commit()
    past = run(league, "leaders", {"stat": "fantasy_points", "sort": "total", "season": 2025}, ctx(week=4))
    assert past["rows"] == [[1, "Tee Higgins", "WR", "CIN", 8.0, 8.0, 1], [2, "Ja'Marr Chase", "WR", "CIN", 3.0, 3.0, 1]]
    assert "2025 weeks 1 to 18" in past["title"] and "2026" not in str(past)
    assert "These are final numbers of the 2025 season." in past["note"]


def test_opponent_allowed_in_a_past_season(league):
    table = run(league, "opponent_allowed", {"team": "BAL", "position": "WR", "season": 2025}, ctx(week=1))
    assert table["rows"][0] == ["All of 2025 (week 1)", 1, 3.0, 3.0, 0.0, 1]
    assert "2025 (PPR)" in table["title"] and "final numbers of the 2025 season" in table["note"]
    with pytest.raises(LookupFailed, match="No games of 2025 are loaded"):
        run(league, "opponent_allowed", {"team": "KC", "position": "WR", "season": 2025}, ctx())


def test_the_projection_of_one_player(league):
    for player_id, week in [("chase", 7), ("higgins", 5), ("allen", 7), ("back", 7)]:
        league.add(FantasyProjection(player_id=player_id, season=SEASON, week=week, scoring="ppr", games=6,
                                     season_average=21.7, points=24.04, points_without_lines=20.0, parts={}))
    league.commit()

    def one(name, week=None):
        table = run(league, "compare_players", {"players": [name], "week": week}, ctx())
        assert len(table["rows"]) == 1 and "Behind the pick" not in table["columns"]
        assert "Start" not in table["title"] + (table["note"] or "")
        return dict(zip(table["columns"], table["rows"][0])), table

    row, table = one("chase")
    assert table["title"] == "Projection for Ja'Marr Chase, 2026 week 7 (PPR)"
    assert (row["Projected points"], row["Season average"], row["Above or below season average"]) == (24.0, 21.7, 2.3)
    assert row["Status"] == "Available" and "Questionable (knee)" in table["note"]
    row, _ = one("allen")  # his game is over
    assert (row["Projected points"], row["Points scored"], row["Status"]) == (24.0, 20.0, "Game started or over")
    for name, week, status, note in [("chase", 8, "On a bye", "On a bye"), ("back", 7, "Out", "On the reserve list"),
                                     ("higgins", 5, "No projection", "Did not play"),
                                     ("rookie", 7, "No projection", "Not enough games to project")]:
        row, table = one(name, week)
        assert (row["Projected points"], row["Above or below season average"], row["Status"]) == (None, None, status)
        assert f"{row['Player']} has no projection for week {week}. " in table["note"] and note in table["note"]


def test_a_projection_without_the_tables(league):
    FantasyProjection.__table__.drop(league.get_bind())
    with pytest.raises(LookupFailed, match="tables have not been created"):
        run(league, "compare_players", {"players": ["chase"]}, ctx())


def test_a_projection_is_the_same_alone_as_in_a_comparison(league):
    league.add_all([
        FantasyProjection(player_id=player_id, season=SEASON, week=7, scoring="ppr", games=6, season_average=20.0,
                          points=points, points_without_lines=10.0, parts={"lines": {}, "no_lines": {}})
        for player_id, points in [("chase", 24.0), ("flowers", 11.0), ("higgins", 9.0)]
    ])
    league.commit()
    names = ["chase", "flowers", "higgins"]
    together = run(league, "compare_players", {"players": names}, ctx())["rows"]
    alone = [run(league, "compare_players", {"players": [name]}, ctx())["rows"][0] for name in names]
    assert sorted(row[:5] + row[6:] for row in together) == sorted(row[:5] + row[6:] for row in alone)


def test_compare_players(league, monkeypatch):
    asked = {}

    def make_pick(db, player_ids, week, scoring, now):
        asked.update(ids=player_ids, week=week, scoring=scoring, now=now)

        def entry(player_id, name, points, status="ok", note=None):
            return {"player_id": player_id, "player_name": name, "position": "WR", "team": "CIN", "opponent": "BAL",
                    "home": True, "kickoff": "2026-10-25T17:00:00Z", "points": points, "season_average": 21.7,
                    "status": status, "note": note, "actual": None}

        return {"season": SEASON, "week": week, "scoring": scoring, "upcoming": True, "pick": "chase",
                "runner_up": "higgins", "label": "Good", "chance": 68, "headline": "Start Ja'Marr Chase",
                "notice": "There is a notice.",
                "reasons": [], "other_side": [], "would_change": [],
                "players": [entry("chase", "Ja'Marr Chase", 17.4, note="Questionable (knee)"),
                            entry("higgins", "Tee Higgins", 12.2), entry("back", "Hurt Back", None, "out")]}

    monkeypatch.setattr(picks, "make_pick", make_pick)
    table = run(league, "compare_players",
                {"players": ["Ja'Marr Chase", "Tee Higgins", "Hurt Back"], "scoring": "half-PPR"}, ctx())
    assert asked == {"ids": ["chase", "higgins", "back"], "week": 7, "scoring": "half", "now": NOW}
    assert table["rows"][0] == ["Ja'Marr Chase", "WR", "CIN", "vs BAL", 17.4, 0.0, 21.7, "Available",
                                "Questionable (knee)"]
    assert table["rows"][1][4:6] == [12.2, 5.2] and table["rows"][2][4:8] == [None, None, 21.7, "Out"]
    assert "Good: projected 5.2 points ahead of Tee Higgins" in table["note"] and "68%" in table["note"]
    assert "There is a notice. Ja'Marr Chase: Questionable (knee)." in table["note"]
    run(league, "compare_players", {"players": "chase, Tee Higgins or Antonio Williams (WR, WAS)", "week": "9"}, ctx())
    assert asked["ids"] == ["chase", "higgins", "will_wr"] and asked["week"] == 9 and asked["scoring"] == "ppr"

    def nothing(*args):
        raise picks.NotLoaded("There are no projections.")

    monkeypatch.setattr(picks, "make_pick", nothing)
    with pytest.raises(LookupFailed, match="no projections"):
        run(league, "compare_players", {"players": ["chase", "higgins"]}, ctx())


def test_track_record(league, monkeypatch):
    labels = {"Toss-up": 51.0, "Lean": 60.0, "Good": 68.0, "Strong": 77.0}
    record = {
        "scoring": "ppr", "graded": 8, "formula_right": 5, "average_right": 4, "waiting": 1, "picks": [],
        "accuracy": {"seasons": [2025, 2026], "pairs": 900, "close_pairs": 300, "formula": 64.24, "average": 62.0,
                     "formula_close": 58.0, "average_close": 54.5, "labels": labels,
                     "by_season": {"2025": {"formula_close": 58.5, "average_close": 54.0, "labels": labels}}},
    }
    monkeypatch.setattr(picks, "track_record", lambda db, scoring: record)
    table = run(league, "track_record", None, ctx())
    rows = rows_by_name(table)
    assert rows["All pairs, past seasons"] == [900, 64.2, 62.0, 2.2]
    assert rows["Close calls in 2025"] == [None, 58.5, 54.0, 4.5]
    assert rows["Picks given on this site"] == [8, 62.5, 50.0, 12.5]
    assert "5 of 8" in table["note"] and "1 pick waiting" in table["note"]
    record.update(graded=0, formula_right=0, average_right=0)
    assert "have been graded yet" in run(league, "track_record", {}, ctx())["note"]
