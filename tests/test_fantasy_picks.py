from datetime import datetime, timedelta

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from src.db.models import (
    FantasyFormula, FantasyGame, FantasyInjury, FantasyPick, FantasyPlayer, FantasyProjection, FantasyWeek,
)
from src.fantasy import picks

SEASON = 2026
WEEK = 5
NOW = datetime(2026, 10, 9, 12)  # the Friday of week 5: AAA and BBB played on Thursday
SUNDAY = datetime(2026, 10, 11, 17)
# Everyone plays on Sunday in weeks 1 to 4 and in week 6. In week 5, GGG and HHH are on a bye.
TEAMS = ["CIN", "BAL", "KC", "SF", "AAA", "BBB", "GGG", "HHH"]
ACCURACY = {"labels": {"Toss-up": 52.4, "Lean": 60.2, "Good": 70.3, "Strong": 79.7}}


class League:
    """A small schedule, plus helpers that add players to it."""

    def __init__(self, db):
        self.db = db
        for week in range(1, 7):
            for home, away in zip(TEAMS[::2], TEAMS[1::2]):
                if week == WEEK and home == "GGG":
                    continue
                kickoff = SUNDAY + timedelta(days=7 * (week - WEEK))
                if week == WEEK and home == "AAA":
                    kickoff = datetime(2026, 10, 9, 0, 15)
                self.add(FantasyGame(
                    game_id=f"{week}_{home}", season=SEASON, week=week, kickoff=kickoff, home_team=home, away_team=away,
                    home_score=20 if kickoff < NOW else None, away_score=17 if kickoff < NOW else None,
                    total_line=50.0 if week <= WEEK else None, spread_line=4.0 if week <= WEEK else None,
                ))
                if week < WEEK:
                    for team, opponent in ((home, away), (away, home)):
                        self.play(f"filler {team}", week, team=team, opponent=opponent, position="TE", base_points=1.0)
        for scoring in ("ppr", "half", "standard"):
            self.add(FantasyFormula(scoring=scoring, accuracy=ACCURACY, updated_at=NOW))
        db.commit()

    def add(self, row):
        self.db.add(row)
        self.db.flush()
        return row

    def play(self, player_id, week, season=SEASON, **values):
        zeros = {
            column.name: 0 for column in FantasyWeek.__table__.columns
            if column.name not in ("player_id", "season", "week", "position", "team", "opponent")
        }
        defaults = {"position": "WR", "team": "CIN", "opponent": "BAL"}
        self.add(FantasyWeek(player_id=player_id, season=season, week=week, **{**zeros, **defaults, **values}))

    def project(self, player_id, week, points, lines=True, games=4, average=10.0, **groups):
        parts = {"scoring": 0.0, "role": 0.0, "opponent": 0.0, "game": 0.0, **groups}
        self.add(FantasyProjection(
            player_id=player_id, season=SEASON, week=week, scoring="ppr", games=games, season_average=average,
            points=points if lines else None, points_without_lines=points - 1,
            parts={"lines": parts if lines else None, "no_lines": parts},
        ))

    def player(self, player_id, name, points=10.0, team="CIN", position="WR", status="ACT", weeks=(1, 2, 3, 4),
               average=10.0, targets=5, lines=True, projected=(5, 6), passes=0, **groups):
        self.add(FantasyPlayer(
            player_id=player_id, player_name=name, search_name=name.lower(), position=position, team=team,
            roster_status=status, last_season=SEASON,
        ))
        for week in weeks:
            self.play(player_id, week, team=team, position=position, base_points=average, targets=targets, attempts=passes)
        for week in projected:
            self.project(player_id, week, points, lines=lines and week <= WEEK, games=len(weeks), average=average, **groups)
        self.db.commit()

    def pick(self, *player_ids, week=WEEK, scoring="ppr", now=NOW):
        return picks.make_pick(self.db, list(player_ids), week, scoring, now)


@pytest.fixture
def league(db):
    return League(db)


@pytest.fixture
def pair(league):
    league.player("chase", "Ja'Marr Chase", 18.0, average=19.0, targets=9, scoring=2.0, role=1.5)
    league.player("higgins", "Tee Higgins", 13.0, team="KC", average=14.0, targets=6)
    return league


def by_id(pick):
    return {player["player_id"]: player for player in pick["players"]}


def finish_week(league, week=WEEK, *, statistics=True):
    """Sunday is over: every game of the week has a score."""
    for game in league.db.query(FantasyGame).filter_by(week=week):
        game.home_score, game.away_score = 24, 10
        if statistics:
            for team, opponent in ((game.home_team, game.away_team), (game.away_team, game.home_team)):
                league.play(f"filler {team}", week, team=team, opponent=opponent, position="TE")
    league.db.commit()


MONDAY = SUNDAY + timedelta(days=1)


def test_the_higher_projection_is_picked_with_reasons_from_the_games(pair):
    pick = pair.pick("higgins", "chase")

    assert (pick["pick"], pick["runner_up"], pick["label"], pick["chance"]) == ("chase", "higgins", "Good", 70)
    assert pick["headline"] == "Start Ja'Marr Chase"
    assert pick["reasons"] == [
        "Ja'Marr Chase has averaged 19.0 PPR points over 4 games this season, against 14.0 for Tee Higgins.",
        "Chase has averaged 9.0 targets over his last 4 games, against 6.0 for Higgins.",
    ]
    assert pick["other_side"] == []
    assert pick["notice"] is None
    assert pick["upcoming"] is True
    assert pick["players"][0] == {
        "player_id": "chase", "player_name": "Ja'Marr Chase", "position": "WR", "team": "CIN", "opponent": "BAL",
        "home": True, "kickoff": "2026-10-11T17:00:00Z", "points": 18.0, "season_average": 19.0, "recent": None, "status": "ok",
        "note": None, "actual": None,
    }


def test_recent_points_stand_beside_what_the_chances_were_worth(league):
    league.player("a", "Player Ann")
    league.player("b", "Player Bob", weeks=(1,))
    for game in league.db.query(FantasyWeek).filter_by(player_id="a"):
        game.expected_base_points = 7.0
    league.db.commit()
    players = by_id(league.pick("a", "b"))
    assert players["a"]["recent"] == {"games": 4, "points": 10.0, "expected": 7.0}
    assert players["b"]["recent"] is None


@pytest.mark.parametrize("gap, label, chance", [(0.9, "Toss-up", 52), (1.0, "Lean", 60), (4.0, "Good", 70), (6.0, "Strong", 80)])
def test_label_follows_the_gap(league, gap, label, chance):
    league.player("a", "Player Ann", 10 + gap)
    league.player("b", "Player Bee", 10.0)

    pick = league.pick("a", "b")

    assert (pick["label"], pick["chance"]) == (label, chance)


def test_players_who_cannot_play_are_excluded_with_the_reason(pair):
    pair.player("bye", "Bye Guy", 30.0, team="GGG")
    pair.player("out", "Out Guy", 30.0)
    pair.add(FantasyInjury(player_id="out", season=SEASON, week=WEEK, injury="Ankle", game_status="Out"))

    pick = pair.pick("bye", "out", "higgins", "chase")

    assert (pick["pick"], pick["runner_up"]) == ("chase", "higgins")
    assert [(p["player_id"], p["status"], p["note"], p["points"]) for p in pick["players"][2:]] == [
        ("bye", "bye", "On a bye", None), ("out", "out", "Ruled out (ankle)", None),
    ]
    assert by_id(pick)["bye"]["opponent"] is None


@pytest.mark.parametrize("status, note", [
    ("RES", "On the reserve list"), ("PUP", "On the physically unable to perform list"), ("CUT", "Not on a roster"),
    ("RET", "Retired"),
])
def test_roster_status_excludes_a_player(pair, status, note):
    pair.player("gone", "Gone Guy", 30.0, status=status)

    pick = pair.pick("gone", "chase", "higgins")

    assert pick["pick"] == "chase"
    assert (by_id(pick)["gone"]["status"], by_id(pick)["gone"]["note"]) == ("out", note)


def test_doubtful_is_excluded_but_worth_checking_again(pair):
    pair.player("doubt", "Doubtful Guy", 25.0)
    pair.add(FantasyInjury(player_id="doubt", season=SEASON, week=WEEK, injury="Knee", game_status="Doubtful"))

    pick = pair.pick("doubt", "chase", "higgins")

    assert pick["pick"] == "chase"
    assert (by_id(pick)["doubt"]["status"], by_id(pick)["doubt"]["note"]) == ("out", "Doubtful (knee)")
    assert pick["would_change"] == [
        "Doubtful Guy is Doubtful but projects to 25.0 points, so check again if he is cleared to play."
    ]


def test_a_player_whose_game_has_started_is_never_picked(pair):
    pair.player("thursday", "Thursday Guy", 30.0, team="AAA")
    pair.play("thursday", WEEK, team="AAA", opponent="BBB", base_points=11.0, receptions=3)
    pair.player("live", "Live Guy", 30.0, team="CIN")

    before = pair.pick("thursday", "chase", "higgins", "live")
    during = pair.pick("live", "chase", now=SUNDAY + timedelta(hours=1))

    assert before["pick"] == "live"
    started = by_id(before)["thursday"]
    assert (started["status"], started["note"], started["actual"]) == ("started", "Already played", 14.0)
    assert during["pick"] is None
    assert {p["note"] for p in during["players"]} == {"Game has already started"}


def test_questionable_stays_in_and_says_what_would_change(pair):
    pair.add(FantasyInjury(player_id="chase", season=SEASON, week=WEEK, injury="right Shoulder", game_status="Questionable"))

    pick = pair.pick("chase", "higgins")

    assert pick["pick"] == "chase"
    assert (pick["players"][0]["status"], pick["players"][0]["note"]) == ("ok", "Questionable (right shoulder)")
    assert pick["would_change"] == ["Chase is Questionable. If he is ruled out, start Higgins."]


def test_an_injury_without_a_game_status_yet_is_flagged(pair):
    pair.player("sat", "Sat Guy", 30.0, weeks=(1, 2, 3))
    pair.add(FantasyInjury(player_id="sat", season=SEASON, week=4, injury="Calf", game_status="Out"))
    note = lambda: by_id(pair.pick("sat", "chase"))["sat"]["note"]

    assert note() == "Missed week 4 (calf)"

    report = pair.add(FantasyInjury(
        player_id="sat", season=SEASON, week=WEEK, injury="Calf", practice="Did Not Participate In Practice"))
    assert note() == "Did not practice (calf)"
    assert pair.pick("sat", "chase")["would_change"][0] == (
        "Guy did not practice on the latest injury report (calf). If he is ruled out, start Chase.")

    report.practice = "Full Participation in Practice"
    pair.db.commit()
    assert note() is None


def test_a_rest_day_is_not_an_injury(pair):
    pair.add(FantasyInjury(player_id="chase", season=SEASON, week=WEEK, injury="Not injury related - resting player",
                           practice="Did Not Participate In Practice"))

    assert pair.pick("chase", "higgins")["players"][0]["note"] is None


def test_a_line_counts_even_when_the_other_player_has_none_yet(pair):
    # 18.0 with his line, against 17.5 without one. Leaving lines out for both would give 17.0 against 17.5.
    pair.player("late", "Late Line", 18.5, team="SF", lines=False, game=5.0)
    pair.db.get(FantasyGame, f"{WEEK}_KC").total_line = None
    pair.db.commit()

    pick = pair.pick("chase", "late")

    assert [(p["player_id"], p["points"]) for p in pick["players"]] == [("chase", 18.0), ("late", 17.5)]
    assert not any("betting line has" in sentence for sentence in pick["reasons"] + pick["other_side"])
    assert pick["would_change"][0] == (
        "There is no betting line yet for the 49ers, so that projection can still move.")
    assert pair.pick("chase", "higgins")["players"][0]["points"] == 18.0


def test_examples_are_healthy_players_who_can_still_play(pair):
    assert picks.examples(pair.db, NOW) == [["chase", "higgins"]]
    pair.player("hurt", "Hurt Guy", 30.0, team="SF")
    pair.add(FantasyInjury(player_id="hurt", season=SEASON, week=WEEK, game_status="Questionable", injury="Knee"))
    pair.player("mate", "Team Mate", 17.0)
    pair.player("idle", "Idle Guy", 29.0, team="SF", weeks=(1, 2))
    pair.db.commit()
    assert picks.examples(pair.db, NOW) == [["chase", "higgins"]]

    pair.db.get(FantasyGame, f"{WEEK}_KC").kickoff = NOW
    pair.db.commit()
    assert picks.examples(pair.db, NOW) == []


def test_the_example_lineup_opens_a_week_without_finished_games(league, monkeypatch):
    monkeypatch.setattr(picks, "EXAMPLE_ROSTER", {"QB": 1, "WR": 2})
    league.player("qb", "Good Passer", 20.0, position="QB", team="KC", passes=30)
    league.player("lost", "Lost Job", 25.0, position="QB", team="KC", passes=5)
    for number, team in enumerate(("CIN", "KC", "GGG", "HHH")):
        league.player(f"w{number}", f"Receiver {number}", 20.0 - number, team=team, projected=(4, 5, 6))
    league.player("out", "Out Guy", 30.0, status="RES")

    def example(now):
        example = picks.example_lineup(league.db, now)
        return example and (example["week"], example["player_ids"])

    # Before the first game of week 5, two teams are on a bye.
    assert example(NOW - timedelta(days=1)) == (5, ["qb", "w0", "w1"])
    # Two teams have played. Next week everyone is back, and it takes the first and the third of four.
    assert example(NOW) == (6, ["qb", "w0", "w2"])
    # The season ends with week 6. Nobody can play, and its results aren't there yet.
    league.project("qb", 4, 20.0)
    league.db.commit()
    assert example(SUNDAY + timedelta(days=8)) == (4, ["qb", "w0", "w2"])


def test_a_player_out_without_a_line_does_not_drop_the_lines(pair):
    pair.player("out", "Out Guy", 30.0, team="SF", lines=False, status="RES")

    assert pair.pick("out", "chase", "higgins")["players"][0]["points"] == 18.0


def test_under_three_games_gives_no_chance_and_at_most_a_lean(pair):
    pair.player("new", "New Guy", 40.0, weeks=(3, 4))

    pick = pair.pick("new", "higgins")

    assert (pick["pick"], pick["label"], pick["chance"]) == ("new", "Lean", None)
    assert pick["notice"] == "There is no percentage because New Guy has played only 2 games this season."


def test_a_third_player_takes_the_chance_away(pair):
    pair.player("new", "New Guy", 2.0, weeks=(4,))
    pair.player("cut", "Cut Guy", status="CUT")

    three = pair.pick("new", "chase", "higgins")

    assert (three["label"], three["chance"]) == ("Good", None)
    assert three["notice"] == "There is no percentage because our tests compare two players at a time."
    # Someone who cannot play is not part of the comparison.
    assert pair.pick("cut", "chase", "higgins")["chance"] == 70


def test_the_last_week_of_the_season_was_not_tested(pair):
    for week in (5, 6):
        finish_week(pair, week)
    pair.add(FantasyGame(game_id="18", season=SEASON, week=18, kickoff=SUNDAY + timedelta(days=90), home_team="CIN",
                         away_team="KC"))
    pair.project("chase", 18, 18.0)
    pair.project("higgins", 18, 13.0)
    for week in (5, 6):
        pair.play("chase", week)
        pair.play("higgins", week, team="KC")
    pair.db.commit()

    pick = pair.pick("chase", "higgins", week=18, now=SUNDAY + timedelta(days=60))

    assert (pick["label"], pick["chance"]) == ("Good", None)
    assert pick["notice"] == (
        "There is no percentage because our tests leave out week 18, when teams often rest starters.")


def test_a_single_candidate_is_picked_without_a_label(pair):
    pair.player("bye", "Bye Guy", team="GGG")

    pick = pair.pick("bye", "chase")

    assert (pick["pick"], pick["runner_up"], pick["label"], pick["chance"], pick["reasons"]) == ("chase", None, None, None, [])
    assert pick["headline"] == "Start Ja'Marr Chase, the only one of these players who can start in week 5"


def test_nobody_available(league):
    league.player("bye", "Bye Guy", team="GGG")
    league.player("cut", "Cut Guy", status="CUT")

    pick = league.pick("bye", "cut")

    assert (pick["pick"], pick["runner_up"], pick["label"]) == (None, None, None)
    assert pick["headline"] == "None of these players can start in week 5"


def test_four_players_are_ranked_and_the_top_two_compared(pair):
    pair.player("third", "Third Guy", 12.0)
    pair.player("fourth", "Fourth Guy", 11.0)

    pick = pair.pick("fourth", "third", "higgins", "chase")

    assert [p["player_id"] for p in pick["players"]] == ["chase", "higgins", "third", "fourth"]
    assert not any("Third" in s or "Fourth" in s for s in pick["reasons"])


def test_unknown_player_and_wrong_number_of_players(pair):
    with pytest.raises(picks.UnknownPlayer):
        pair.pick("chase", "nobody")
    with pytest.raises(ValueError):
        pair.pick("chase", "chase")


# Who has been playing

def test_a_player_who_has_not_played_lately_ranks_last(pair):
    pair.player("benched", "Benched Guy", 25.0, team="KC", weeks=(1, 2), average=12.0)
    pair.player("third", "Third Guy", 5.0)

    pick = pair.pick("benched", "higgins")

    assert (pick["pick"], pick["runner_up"], pick["label"], pick["chance"]) == ("higgins", "benched", None, None)
    assert pick["headline"] == "Start Tee Higgins"
    assert pick["notice"] == (
        "Benched Guy has not played since week 2, so he ranks below players who have been playing. "
        "There is no percentage because our tests only cover players who took the field.")
    assert pick["reasons"] == ["Benched Guy has not played since week 2, while Tee Higgins last played in week 4."]
    assert pick["would_change"] == [
        "If Guy is confirmed to play, compare them again: he projects to 25.0 points, against 13.0 for Higgins."]
    assert (pick["players"][1]["status"], pick["players"][1]["note"]) == ("ok", "Has not played since week 2")
    assert picks.save_pick(pair.db, pick, NOW) is False

    three = pair.pick("benched", "third", "higgins")
    assert [p["player_id"] for p in three["players"]] == ["higgins", "third", "benched"]
    assert three["label"] is None


def test_nobody_has_been_playing(league):
    league.player("a", "Player Ann", 15.0, weeks=(1, 2))
    league.player("b", "Player Bee", 10.0, weeks=())
    league.player("cut", "Cut Guy", status="CUT")

    both, one = league.pick("a", "b"), league.pick("a", "cut")

    assert (both["pick"], both["label"], both["chance"]) == ("a", None, None)
    assert both["headline"] == "Start Player Ann only if he is confirmed to play"
    assert both["notice"].startswith(
        "Player Ann has not played since week 2 and Player Bee has not played this season, "
        "so check that the one you start is playing. ")
    assert both["would_change"][0] == "If Ann is not confirmed to play, nobody else here has been playing."
    assert one["notice"] == "Player Ann has not played since week 2, so check that he is playing."


def test_only_games_he_could_have_played_count_as_missed(league):
    league.player("bye", "Bye Guy", team="GGG", weeks=(1, 2, 3))
    league.player("hurt", "Hurt Guy", weeks=(1, 2, 3))
    # Both came from a team that had its bye in week 5. The first may have joined after that week.
    league.player("traded", "Traded Guy", weeks=(), projected=(6,))
    league.player("signed", "Signed Guy", weeks=(), projected=(6,))
    for week in (1, 2, 3):
        league.play("traded", week, team="GGG", opponent="HHH")
    league.play("signed", 1, team="GGG", opponent="HHH")
    finish_week(league)
    league.db.commit()

    pick = league.pick("bye", "hurt", "traded", "signed", week=6, now=MONDAY)

    assert {player_id: player["note"] for player_id, player in by_id(pick).items()} == {
        "bye": None, "hurt": "Has not played since week 3", "traded": None, "signed": "Has not played since week 1",
    }


def quarterback(league, player_id, name, points, attempts, team="KC", **values):
    """`attempts` by week."""
    league.player(player_id, name, points, team=team, position="QB", weeks=(), **values)
    for week, thrown in attempts.items():
        league.play(player_id, week, team=team, position="QB", attempts=thrown, base_points=15.0)
    for week in (5, 6):
        league.db.get(FantasyProjection, (player_id, SEASON, week, "ppr")).games = len(attempts)
    league.db.commit()


def test_a_quarterback_who_lost_his_job_last_week_is_flagged(league):
    quarterback(league, "old", "Old Starter", 25.0, {1: 30, 2: 30, 3: 30})
    quarterback(league, "new", "New Starter", 15.0, {3: 2, 4: 30})
    quarterback(league, "backup", "Backup Guy", 20.0, {2: 1, 3: 1, 4: 5}, team="CIN")
    quarterback(league, "main", "Main Guy", 10.0, {1: 30, 2: 30, 3: 30, 4: 28}, team="CIN")

    first, second = league.pick("old", "new"), league.pick("backup", "main")

    assert (first["pick"], by_id(first)["old"]["note"]) == ("new", "Did not play in week 4")
    assert first["notice"].startswith(
        "Old Starter did not play in week 4 (New Starter threw the most passes for the Chiefs in week 4), ")
    assert first["would_change"][0].startswith("If Old Starter is confirmed as the starter, compare them again")
    assert (second["pick"], by_id(second)["backup"]["note"]) == ("main", "Was not the main quarterback in week 4")
    assert second["reasons"][0] == "Backup Guy was not the main quarterback in week 4."


def test_a_quarterback_who_started_for_his_old_team_last_week_is_not_flagged(league):
    quarterback(league, "local", "Local Starter", 15.0, {1: 30, 2: 30, 3: 30, 4: 30})
    quarterback(league, "traded", "Traded Starter", 20.0, {1: 30, 2: 30, 3: 30, 4: 30}, team="CIN")
    league.db.get(FantasyPlayer, "traded").team = "KC"
    league.db.commit()

    pick = league.pick("traded", "local")

    assert (pick["pick"], pick["notice"]) == ("traded", None)


def test_a_starting_quarterback_back_from_one_missed_game_is_not_flagged(league):
    quarterback(league, "star", "Star Starter", 25.0, {1: 30, 2: 30, 3: 30})
    quarterback(league, "sub", "Sub Guy", 10.0, {4: 30})
    quarterback(league, "other", "Other Guy", 15.0, {1: 30, 2: 30, 3: 30, 4: 30}, team="CIN")
    league.add(FantasyInjury(player_id="star", season=SEASON, week=4, injury="Concussion", game_status="Out"))
    report = league.add(FantasyInjury(player_id="star", season=SEASON, week=WEEK, injury="Concussion",
                                      practice="Full Participation in Practice"))
    league.db.commit()

    assert league.pick("star", "other")["pick"] == "star"
    assert by_id(league.pick("star", "other", week=6))["star"]["note"] is None

    report.practice = "Limited Participation in Practice"
    league.db.commit()
    assert league.pick("star", "other")["pick"] == "other"


def test_a_starting_quarterback_who_left_his_last_game_early_is_not_flagged_once_he_practices_in_full(league):
    quarterback(league, "star", "Star Starter", 25.0, {1: 30, 2: 30, 3: 30, 4: 5})
    quarterback(league, "sub", "Sub Guy", 10.0, {4: 25})
    quarterback(league, "other", "Other Guy", 15.0, {1: 30, 2: 30, 3: 30, 4: 30}, team="CIN")
    flagged = league.pick("star", "other")
    assert flagged["pick"] == "other"
    assert "below players with a steadier job" in flagged["notice"]
    assert "can't tell who will start" in flagged["notice"]

    league.add(FantasyInjury(player_id="star", season=SEASON, week=WEEK, injury="Elbow",
                             practice="Full Participation in Practice"))
    league.db.commit()
    assert (league.pick("star", "other")["pick"], league.pick("star", "other")["notice"]) == ("star", None)


def test_a_replay_does_not_warn_about_who_had_been_playing(pair):
    pair.player("back", "Back Again", 25.0, weeks=(1, 2, 3))
    for row in pair.db.query(FantasyWeek).filter_by(player_id="back", week=3):
        pair.db.delete(row)
    pair.play("back", WEEK, base_points=9.0)
    pair.play("higgins", WEEK, team="KC", base_points=20.0)
    finish_week(pair)

    pick = pair.pick("back", "higgins", now=MONDAY)

    assert (pick["pick"], pick["players"][0]["note"]) == ("back", None)


# Results that are missing

def test_looking_ahead_says_the_numbers_will_change(pair):
    def load(*teams):
        for team in teams:
            pair.play(f"filler {team}", WEEK, team=team, position="TE")
        pair.db.commit()

    load("AAA", "BBB")  # Thursday's game
    notice = lambda now: pair.pick("chase", "higgins", week=6, now=now)["notice"].split(". ")[0]

    assert notice(NOW) == "Week 5 is not over yet, so these numbers will change before week 6"
    assert notice(SUNDAY + timedelta(hours=8)) == (
        "Some results of week 5 are not loaded yet, so these numbers will still change")
    assert notice(SUNDAY + timedelta(days=2)) == (
        "Results of week 5 are missing, so these projections are out of date and may miss recent injuries")
    pick = pair.pick("chase", "higgins", week=6, now=SUNDAY + timedelta(days=2))
    assert (pick["chance"], pick["notice"].split(". ")[1]) == (
        None, "There is no percentage because our tests always had the results of every earlier week.")

    for game in pair.db.query(FantasyGame).filter_by(week=WEEK):
        game.home_score, game.away_score = 24, 10
    load("CIN", "BAL", "KC", "SF")
    pick = pair.pick("chase", "higgins", week=6, now=SUNDAY + timedelta(days=2))
    assert (pick["chance"], pick["notice"]) == (70, None)


def test_missing_results_and_a_benched_player_fit_in_two_sentences(pair):
    pair.player("benched", "Benched Guy", 25.0, team="KC", weeks=(1, 2))

    pick = pair.pick("benched", "chase", week=6, now=SUNDAY + timedelta(days=2))

    assert pick["notice"] == (
        "Results of week 5 are missing, so these projections are out of date and may miss recent injuries. "
        "Benched Guy has not played since week 2, so he ranks below players who have been playing, "
        "and there is no percentage.")


def test_after_the_season_without_its_last_results(pair):
    summer = SUNDAY + timedelta(days=250)

    pick = pair.pick("chase", "higgins", week=picks.current_week(pair.db, summer)[1], now=summer)

    assert pick["headline"] == "Week 6 is over, but its results are not loaded yet"
    assert pick["notice"] == "Results of week 5 are missing."
    assert {p["note"] for p in pick["players"]} == {"Already played"}


def test_after_the_season_the_last_week_is_a_replay(pair):
    for week in (5, 6):
        for player_id, team in (("chase", "CIN"), ("higgins", "KC")):
            pair.play(player_id, week, team=team, base_points=8.0)
        finish_week(pair, week)
    summer = SUNDAY + timedelta(days=250)

    pick = pair.pick("chase", "higgins", week=picks.current_week(pair.db, summer)[1], now=summer)

    assert (pick["week"], pick["upcoming"], pick["pick"], pick["notice"]) == (6, False, "chase", None)
    assert {(p["status"], p["actual"]) for p in pick["players"]} == {("ok", 8.0)}


def test_a_week_still_to_come_has_not_been_missed(pair):
    pair.add(FantasyInjury(player_id="chase", season=SEASON, week=WEEK, injury="Ankle", game_status="Out"))
    pair.db.commit()

    pick = pair.pick("chase", "higgins", week=6)

    assert by_id(pick)["chase"]["note"] == "Was ruled out of week 5 (ankle)"
    assert "Chase was ruled out of week 5 (ankle). If he is ruled out again, start Higgins." in pick["would_change"]


# Sentences

def test_defenses_with_equal_averages_share_a_place(league):
    for week in (1, 2, 3):
        for defense, points in {"BAL": 30.0, "CIN": 0.1 * 3, "KC": 0.3, "SF": 0.0}.items():
            league.play(f"rb against {defense}", week, position="RB", opponent=defense, base_points=points)

    ranks = picks.defense_ranks(league.db, SEASON, WEEK, "ppr", "RB")

    assert {team: ranks[team].place for team in ("BAL", "CIN", "KC", "SF")} == {"BAL": 1, "CIN": 2, "KC": 2, "SF": 4}
    assert ranks["BAL"].games == 4  # a game in which no back played counts as zero


def test_later_games_change_nothing(pair):
    before = pair.pick("chase", "higgins")
    pair.play("higgins", 6, team="KC", base_points=80.0, targets=40)
    pair.play("filler CIN", 6, opponent="BAL", base_points=80.0)

    assert pair.pick("chase", "higgins") == before


def test_the_picked_week_is_not_used_as_a_fact_in_a_replay(pair):
    pair.play("chase", WEEK, base_points=0.0, targets=1)
    pair.play("higgins", WEEK, team="KC", base_points=60.0, targets=30)
    finish_week(pair)

    pick = pair.pick("chase", "higgins", now=MONDAY)

    assert pick["reasons"] == [
        "Ja'Marr Chase averaged 19.0 PPR points over 4 games before week 5, against 14.0 for Tee Higgins.",
        "Chase averaged 9.0 targets over his last 4 games before week 5, against 6.0 for Higgins.",
    ]


def test_no_sentence_when_the_figures_favor_the_other_player(league):
    # The formula credits a's scoring and role, but every figure we could show is better for b.
    league.player("a", "Player Ann", 15.0, average=10.0, targets=4, scoring=3.0, role=2.0)
    league.player("b", "Player Bee", 12.0, average=12.0, targets=8)

    pick = league.pick("a", "b")

    assert pick["reasons"] == ["Player Ann projects to 15.0 PPR points, against 12.0 for Player Bee."]
    assert pick["other_side"] == ["Bee has averaged 12.0 PPR points over 4 games this season, against 10.0 for Ann."]


def test_the_betting_line_goes_to_the_side_it_favors(pair):
    pair.player("away", "Away Guy", 17.9, team="BAL", average=18.8, game=-1.5)

    pick = pair.pick("chase", "away")

    # CIN is favored by 4 with a total of 50.
    assert "The betting line has Chase's Bengals scoring about 27 points, against about 23 for Guy's Ravens." in [
        s for s in pick["reasons"] if "betting" in s]
    assert pair.pick("away", "chase")["other_side"] == []


def test_opponent_rank_is_per_game_and_by_position(league):
    points_allowed = {"BAL": 30.0, "CIN": 25.0, "KC": 20.0, "SF": 15.0, "AAA": 12.0, "BBB": 9.0, "GGG": 6.0, "HHH": 3.0}
    for week in range(1, 5):
        for defense, points in points_allowed.items():
            league.play(f"rb against {defense}", week, position="RB", opponent=defense, base_points=points)
            league.play(f"wr against {defense}", week, position="WR", opponent=defense, base_points=33 - points)
    # Facing the Ravens, who allow the most to backs, against BBB, who allow the 3rd fewest.
    league.player("a", "Runner Ann", 15.0, team="CIN", position="RB", opponent=2.0, weeks=())
    league.player("b", "Runner Bee", 13.0, team="AAA", position="RB", weeks=())

    pick = league.pick("a", "b", now=NOW - timedelta(days=2))

    assert pick["reasons"] == [
        "Runner Ann faces the Ravens, who have allowed the most PPR points per game to running backs this season. "
        "Runner Bee faces the BBB, who have allowed the 3rd fewest."
    ]


def test_players_at_different_positions_are_not_compared_by_targets(pair):
    pair.player("back", "Running Guy", 12.0, position="RB", average=9.0, targets=1)

    sentences = pair.pick("chase", "back")["reasons"]

    assert sentences and not any("targets" in sentence for sentence in sentences)


def test_players_with_the_same_last_name_keep_full_names(league):
    league.player("a", "Jameson Williams", 18.0, average=18.0, targets=9, scoring=2.0, role=1.0)
    league.player("b", "Kyren Williams", 10.0, average=10.0, targets=5)

    pick = league.pick("a", "b")

    assert len(pick["reasons"]) == 2
    assert all("Jameson Williams" in s and "Kyren Williams" in s for s in pick["reasons"])


# Replays

def test_a_finished_week_is_a_replay_with_actual_points(pair):
    pair.player("absent", "Absent Guy", 30.0, status="RES", projected=(6,))
    pair.play("chase", WEEK, base_points=12.4, receptions=7)
    pair.play("higgins", WEEK, team="KC", base_points=20.0, receptions=2)
    finish_week(pair)

    pick = pair.pick("absent", "chase", "higgins", now=MONDAY)

    assert pick["upcoming"] is False
    assert (pick["pick"], pick["would_change"]) == ("chase", [])
    assert [(p["player_id"], p["status"], p["note"], p["actual"]) for p in pick["players"]] == [
        ("chase", "ok", None, 19.4), ("higgins", "ok", None, 22.0), ("absent", "no_data", "Did not play", None),
    ]
    assert pair.pick("chase", "higgins", scoring="ppr", now=MONDAY)["season"] == SEASON


def test_a_roster_move_made_later_does_not_rewrite_a_replay(pair):
    pair.play("chase", WEEK, base_points=12.4)
    pair.play("higgins", WEEK, team="KC", base_points=20.0)
    pair.db.get(FantasyPlayer, "chase").roster_status = "RES"
    pair.db.get(FantasyPlayer, "chase").team = "GGG"
    finish_week(pair)

    chase = by_id(pair.pick("chase", "higgins", now=MONDAY))["chase"]

    assert (chase["status"], chase["team"], chase["opponent"]) == ("ok", "CIN", "BAL")


def test_scores_without_statistics_do_not_finish_a_week(pair):
    finish_week(pair, statistics=False)

    pick = pair.pick("chase", "higgins", now=MONDAY)

    assert pick["upcoming"] is True
    assert {p["status"] for p in pick["players"]} == {"started"}


# Weeks

def test_current_week_is_the_first_with_a_game_to_come(pair):
    assert picks.current_week(pair.db, NOW) == (SEASON, WEEK)
    assert picks.current_week(pair.db, MONDAY) == (SEASON, 6)
    assert picks.current_week(pair.db, NOW + timedelta(days=60)) == (SEASON, 6)


def test_weeks_lists_projected_weeks_and_whether_they_are_over(pair):
    pair.project("chase", 4, 12.0)
    pair.db.commit()

    assert picks.weeks(pair.db, NOW) == [
        {"week": 4, "upcoming": False}, {"week": 5, "upcoming": True}, {"week": 6, "upcoming": True},
    ]


CALLS = {
    "current_week": lambda db: picks.current_week(db, NOW),
    "weeks": lambda db: picks.weeks(db, NOW),
    "make_pick": lambda db: picks.make_pick(db, ["a", "b"], WEEK, "ppr", NOW),
    "track_record": lambda db: picks.track_record(db, "ppr"),
}


@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS)
def test_not_loaded(db, call):
    with pytest.raises(picks.NotLoaded):
        call(db)
    with Session(create_engine("sqlite://")) as no_tables, pytest.raises(picks.NotLoaded):
        call(no_tables)


def test_a_pick_takes_a_handful_of_queries(pair):
    statements = []
    event.listen(pair.db.get_bind(), "before_cursor_execute", lambda *args: statements.append(args[2]))

    pair.pick("chase", "higgins")

    assert len(statements) <= 10


# Keeping score

def test_a_pick_is_saved_once_and_updated_until_kickoff(pair):
    kickoff = SUNDAY
    assert picks.save_pick(pair.db, pair.pick("higgins", "chase"), NOW) is True
    pair.db.get(FantasyProjection, ("higgins", SEASON, WEEK, "ppr")).points = 30.0
    pair.db.commit()
    changed = pair.pick("chase", "higgins")
    just_before = kickoff - timedelta(minutes=1)

    assert picks.save_pick(pair.db, changed, just_before) is True
    pair.db.expire_all()
    saved = pair.db.query(FantasyPick).one()
    assert (saved.players, saved.pick, saved.runner_up, saved.average_rule_pick) == (
        "chase,higgins", "higgins", "chase", "chase")
    assert saved.updated_at == just_before

    assert picks.save_pick(pair.db, pair.pick("chase", "higgins"), kickoff) is False
    assert picks.save_pick(pair.db, pair.pick("chase", "higgins", now=kickoff), kickoff) is False


def test_nothing_is_saved_when_a_player_has_started_or_there_is_no_comparison(pair):
    pair.player("thursday", "Thursday Guy", 30.0, team="AAA")
    pair.player("bye", "Bye Guy", team="GGG")

    assert picks.save_pick(pair.db, pair.pick("thursday", "chase", "higgins"), NOW) is False
    assert picks.save_pick(pair.db, pair.pick("bye", "chase"), NOW) is False
    assert pair.db.query(FantasyPick).count() == 0


def test_making_a_pick_writes_nothing(pair):
    pair.pick("chase", "higgins")
    assert pair.db.query(FantasyPick).count() == 0


def test_track_record_grades_only_pairs_who_both_played(league):
    scores = {"a": 20.0, "b": 10.0, "c": 10.0, "d": None}
    for player_id, points in scores.items():
        league.player(player_id, f"Player {player_id.upper()}", weeks=())
        if points is not None:
            league.play(player_id, 4, base_points=points)

    def saved(week, pick, runner_up, average, minute):
        league.add(FantasyPick(
            season=SEASON, week=week, scoring="ppr", players=f"{pick},{runner_up}", pick=pick, runner_up=runner_up,
            average_rule_pick=average, label="Lean", updated_at=NOW + timedelta(minutes=minute),
        ))

    saved(4, "a", "b", "b", 1)  # formula right, average wrong
    saved(4, "c", "a", "a", 2)  # formula wrong, average right
    saved(4, "b", "c", "b", 3)  # tie
    saved(4, "a", "d", "a", 4)  # d sat out: dropped
    saved(5, "a", "b", "a", 5)  # not played yet
    league.db.commit()

    record = picks.track_record(league.db, "ppr")

    assert (record["graded"], record["formula_right"], record["average_right"], record["waiting"]) == (2, 1, 1, 1)
    assert record["accuracy"] == ACCURACY
    assert [(p["week"], p["pick"], p["over"], p["pick_points"], p["over_points"], p["right"]) for p in record["picks"]] == [
        (5, "Player A", "Player B", None, None, None),
        (4, "Player B", "Player C", 10.0, 10.0, None),
        (4, "Player C", "Player A", 10.0, 20.0, False),
        (4, "Player A", "Player B", 20.0, 10.0, True),
    ]
    assert picks.track_record(league.db, "half")["picks"] == []


def test_track_record_counts_a_pair_once_however_often_it_was_saved(league):
    for player_id, points in {"a": 20.0, "b": 10.0, "c": 5.0}.items():
        league.player(player_id, f"Player {player_id.upper()}", weeks=())
        league.play(player_id, 4, base_points=points)

    def saved(week, players, pick, runner_up, minute, label="Lean", scoring="ppr"):
        league.add(FantasyPick(
            season=SEASON, week=week, scoring=scoring, players=players, pick=pick, runner_up=runner_up,
            average_rule_pick=pick, label=label, updated_at=NOW + timedelta(minutes=minute),
        ))

    for week in (4, 5):
        for number in range(200):
            saved(week, f"a,b,filler{number:03}", "a", "b", number % 50)
        saved(week, "a,b", "b", "a", 60, "Toss-up")  # the latest, and the other way round
        saved(week, "a,b,z", "a", "b", 60)  # just as late: the first set of players counts
    saved(4, "a,c", "a", "c", 0)
    saved(4, "a,b", "a", "b", 90, scoring="half")
    league.db.commit()

    record = picks.track_record(league.db, "ppr")

    assert (record["graded"], record["formula_right"], record["average_right"], record["waiting"]) == (2, 1, 1, 1)
    assert [(p["week"], p["pick"], p["over"], p["label"], p["right"]) for p in record["picks"]] == [
        (5, "Player B", "Player A", "Toss-up", None),
        (4, "Player B", "Player A", "Toss-up", False),
        (4, "Player A", "Player C", "Lean", True),
    ]
