import random
from datetime import datetime, timedelta
from itertools import combinations
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from src.api import fantasy, main
from src.db.models import FantasyGame, FantasyInjury, FantasyPick, FantasyProjection, FantasyWeek
from src.db.session import get_db
from src.fantasy import lineup, picks
from tests.test_fantasy_picks import MONDAY, NOW, SEASON, SUNDAY, WEEK, finish_week, league  # noqa: F401 (a fixture)

SLOTS = {"QB": 1, "RB": 2, "WR": 2, "TE": 1, "FLEX": 1, "SUPERFLEX": 0}
ELIGIBLE = {"QB": {"QB"}, "RB": {"RB"}, "WR": {"WR"}, "TE": {"TE"}, "FLEX": {"RB", "WR", "TE"},
            "SUPERFLEX": {"QB", "RB", "WR", "TE"}}


def slots(**counts):
    return {**dict.fromkeys(SLOTS, 0), **counts}


def build(league, *player_ids, week=WEEK, started=(), now=NOW, **counts):
    return lineup.build(league.db, player_ids, week, "ppr", slots(**counts) if counts else SLOTS, started, now)


def card(league, *player_ids, now=NOW, **counts):
    return lineup.report_card(league.db, player_ids, "ppr", slots(**counts) if counts else SLOTS, now)


def started_by(built):
    return [(row["slot"], row["player"] and row["player"]["player_id"]) for row in built["starters"]]


# Choosing

def person(number, position, points, kickoff=0, idle=None):
    return SimpleNamespace(
        player=SimpleNamespace(player_id=f"p{number:02}", position=position), points=points, idle=idle,
        game=SimpleNamespace(kickoff=kickoff), season=lambda season: [])


def seats(positions, counts):
    """Whether everyone gets a seat, found by trying every one of them."""
    if not positions:
        return True
    return any(
        left and positions[0] in ELIGIBLE[slot] and seats(positions[1:], {**counts, slot: left - 1})
        for slot, left in counts.items()
    )


def test_the_lineup_is_the_best_of_all_legal_ones():
    rng = random.Random(1)
    for _ in range(400):
        counts = {"QB": rng.randint(0, 2), "RB": rng.randint(0, 2), "WR": rng.randint(0, 2), "TE": rng.randint(0, 1),
                  "FLEX": rng.randint(0, 2), "SUPERFLEX": rng.randint(0, 2)}
        everyone = [
            person(number, rng.choice(["QB", "RB", "WR", "TE"]), rng.choice([-1, 0, 5, 5, 8, 12, 12, 20]),
                   rng.randint(1, 3), rng.choice([None, None, "idle"]))
            for number in range(rng.randint(0, 9))
        ]
        rng.shuffle(everyone)
        locked = [entry for entry in everyone if rng.random() < 0.2]
        ranked = lineup._ranked([entry for entry in everyone if entry not in locked], SEASON, "ppr")
        chosen = lineup.choose([*sorted(locked, key=lambda entry: -entry.points), *ranked], counts)

        def worth(entries):
            """Locked players first, then those who have been playing, then the rest, each by number and points."""
            groups = ([e for e in entries if e in locked], [e for e in entries if e not in locked and not e.idle],
                      [e for e in entries if e not in locked and e.idle])
            return [figure for group in groups for figure in (len(group), sum(e.points for e in group))]

        legal = [
            group for size in range(len(everyone) + 1) for group in combinations(everyone, size)
            if size <= sum(counts.values()) and seats([entry.player.position for entry in group], counts)
        ]
        assert worth(chosen) == max(map(worth, legal))

        placed = lineup.arrange(chosen, counts)
        assert [slot for slot, _ in placed] == [slot for slot in lineup.SLOTS for _ in range(counts[slot])]
        assert all(entry.player.position in ELIGIBLE[slot] for slot, entry in placed if entry)
        assert sorted(entry.player.player_id for _, entry in placed if entry) == sorted(e.player.player_id for e in chosen)
        for slot, entry in placed:  # nobody at a flex slot plays before someone he could trade places with
            for other_slot, other in placed:
                if entry and other and other_slot == entry.player.position == other.player.position and slot != other_slot:
                    assert entry.game.kickoff >= other.game.kickoff


# This week

@pytest.fixture
def roster(league):  # noqa: F811
    league.player("qb1", "Quinn One", 20.0, position="QB")
    league.player("qb2", "Quinn Two", 19.0, position="QB", team="KC")
    league.player("rb1", "Rob One", 16.0, position="RB", average=15.0)
    league.player("rb2", "Rob Two", 12.0, position="RB", team="KC")
    league.player("rb3", "Rob Three", 11.0, position="RB", team="SF")
    league.player("wr1", "Will One", 17.0, average=16.0)
    league.player("wr2", "Will Two", 13.0, team="KC")
    league.player("wr3", "Will Three", 9.5, team="SF", average=9.0)
    league.player("te1", "Ted One", 8.0, position="TE")
    return league


ROSTER = ("qb1", "qb2", "rb1", "rb2", "rb3", "wr1", "wr2", "wr3", "te1")


def test_the_best_lineup_with_the_closest_calls(roster):
    built = build(roster, *ROSTER)

    assert started_by(built) == [("QB", "qb1"), ("RB", "rb1"), ("RB", "rb2"), ("WR", "wr1"), ("WR", "wr2"),
                                 ("TE", "te1"), ("FLEX", "rb3")]
    assert [player["player_id"] for player in built["bench"]] == ["qb2", "wr3"]
    assert (built["season"], built["week"], built["scoring"], built["upcoming"]) == (SEASON, WEEK, "ppr", True)
    assert built["total"] == 97.0
    assert [(c["slot"], c["start"], c["over"], c["gap"], c["label"], c["chance"]) for c in built["calls"]] == [
        ("QB", "qb1", "qb2", 1.0, "Lean", 60), ("FLEX", "rb3", "wr3", 1.5, "Lean", 60),
        ("RB", "rb2", "wr3", 2.5, "Lean", 60),
    ]
    assert built["calls"][1]["reasons"] == [
        "Rob Three has averaged 10.0 PPR points over 4 games this season, against 9.0 for Will Three."
    ]
    assert built["notice"] is None
    assert built["starters"][0]["player"] == roster.pick("qb1", "qb2")["players"][0]
    assert roster.db.query(FantasyPick).count() == 0


def test_a_call_says_what_the_two_player_pick_says(roster):
    for call in build(roster, *ROSTER)["calls"]:
        pick = roster.pick(call["start"], call["over"])
        assert (pick["pick"], pick["label"], pick["chance"]) == (call["start"], call["label"], call["chance"])
        assert call["reasons"] == pick["reasons"][:2]
        assert call["comparable"]


def test_a_legal_swap_counts_even_when_it_moves_a_third_player(roster):
    # Will Three starts at receiver, and Rob Three could replace him because another receiver can move to FLEX.
    roster.db.get(FantasyProjection, ("wr3", SEASON, WEEK, "ppr")).points = 11.5
    roster.db.get(FantasyGame, f"{WEEK}_CIN").kickoff = SUNDAY + timedelta(hours=4)
    built = build(roster, "rb3", "wr1", "wr2", "wr3", WR=2, FLEX=1)

    assert started_by(built) == [("WR", "wr2"), ("WR", "wr3"), ("FLEX", "wr1")]
    assert (built["calls"][0]["slot"], built["calls"][0]["start"], built["calls"][0]["over"]) == ("WR", "wr3", "rb3")


def test_the_latest_game_goes_to_flex_but_quarterbacks_go_first(roster):
    roster.db.get(FantasyGame, f"{WEEK}_CIN").kickoff = SUNDAY + timedelta(days=1)

    built = build(roster, *ROSTER, QB=1, RB=1, WR=1, FLEX=1, SUPERFLEX=1)

    assert started_by(built) == [("QB", "qb2"), ("RB", "rb1"), ("WR", "wr2"), ("FLEX", "wr1"), ("SUPERFLEX", "qb1")]


def test_nobody_who_cannot_play_starts(roster):
    roster.player("bye", "Bye Guy", 30.0, team="GGG")
    roster.player("out", "Out Guy", 30.0)
    roster.add(FantasyInjury(player_id="out", season=SEASON, week=WEEK, injury="Ankle", game_status="Out"))
    roster.player("thursday", "Thursday Guy", 30.0, team="AAA")
    roster.player("rookie", "Rookie Guy", weeks=(), projected=())

    built = build(roster, "rookie", "out", "bye", "thursday", "wr3", WR=3)

    assert started_by(built) == [("WR", "wr3"), ("WR", None), ("WR", None)]
    assert [(p["player_id"], p["status"]) for p in built["bench"]] == [
        ("thursday", "started"), ("bye", "bye"), ("out", "out"), ("rookie", "no_data")]
    assert built["calls"] == []
    assert built["notice"] == "Nobody else on this roster can fill the WR slots."


def test_nobody_can_start(roster):
    roster.player("bye", "Bye Guy", 30.0, team="GGG")
    built = build(roster, "bye", WR=1)

    assert (built["total"], built["notice"]) == (None, "None of these players can start in week 5.")


def test_players_whose_game_began_keep_their_place(roster):
    roster.player("thursday", "Thursday Guy", 3.0, team="AAA")
    roster.play("thursday", WEEK, team="AAA", opponent="BBB", base_points=11.25)
    roster.player("absent", "Absent Guy", 3.0, team="BBB")
    roster.db.commit()

    built = build(roster, "thursday", "absent", "wr1", "wr2", "wr3", started=["thursday", "absent", "wr3"], WR=2, FLEX=1)

    # wr3 has not played yet, so he can still be benched.
    assert [(row["player"]["player_id"], row["locked"]) for row in built["starters"]] == [
        ("absent", True), ("thursday", True), ("wr1", False)]
    assert built["total"] == 31.25
    assert all(call["start"] == "wr1" for call in built["calls"])
    # Statistics of that game are only in for one of the two teams.
    assert built["notice"] == "The total uses the projection for Absent Guy until results are loaded."
    assert not any(row["absent"] for row in built["starters"])
    roster.play("filler BBB", WEEK, team="BBB", opponent="AAA", position="TE")
    roster.db.commit()
    built = build(roster, "thursday", "absent", "wr1", started=["thursday", "absent"], WR=2, FLEX=1)
    assert (built["total"], built["notice"]) == (28.25, "Absent Guy did not play, so the total counts zero for him.")
    assert [row["player"]["player_id"] for row in built["starters"] if row["absent"]] == ["absent"]


def test_a_running_game_counts_the_projection_and_too_many_locked_players_are_named(roster):
    now = SUNDAY + timedelta(hours=1)
    built = build(roster, "wr1", "wr2", started=["wr1", "wr2"], now=now, WR=1)

    assert started_by(built) == [("WR", "wr1")] and built["total"] == 17.0
    assert "Will Two already started but does not fit in these slots." in built["notice"]
    assert "The total uses the projection for Will One until results are loaded." in built["notice"]


def test_idle_players_start_only_if_nobody_else_can(roster):
    roster.player("benched", "Benched Guy", 25.0, team="KC", weeks=(1, 2))

    built = build(roster, "benched", "wr1", "wr2", WR=2)
    assert started_by(built) == [("WR", "wr1"), ("WR", "wr2")] and built["calls"] == []
    assert built["notice"] == (
        "Benched Guy has not played since week 2, so he ranks below players who have been playing.")

    built = build(roster, "benched", "wr1", WR=2)
    assert started_by(built) == [("WR", "benched"), ("WR", "wr1")]
    assert built["notice"] == (
        "Benched Guy has not played since week 2, but nobody else fits the slot, so check that he is playing.")


def test_players_without_a_line_yet_change_nobody_else(roster):
    before = build(roster, *ROSTER)
    roster.player("late", "Late Line", 18.5, team="SF", lines=False)
    built = build(roster, *ROSTER, "late")

    points = {row["player"]["player_id"]: row["player"]["points"] for row in before["starters"]}
    shown = {row["player"]["player_id"]: row["player"]["points"] for row in built["starters"]}
    assert shown.pop("late") == 17.5 and shown.items() <= points.items()
    assert built["notice"] == (
        "There is no betting line yet for one of these players, so that projection can still move.")
    for call in built["calls"]:
        pick = roster.pick(call["start"], call["over"])
        assert (pick["pick"], pick["label"]) == (call["start"], call["label"]) and call["comparable"]


def test_unknown_players_are_left_out_and_mentioned(past):
    assert build(past, *ROSTER, "x") == {
        **build(past, *ROSTER), "notice": "One player isn't in our data and was left out."}
    assert build(past, *ROSTER, "x", "y")["notice"] == "2 players aren't in our data and were left out."
    graded, known = card(past, *ROSTER, "x"), card(past, *ROSTER)
    assert graded == {**known, "notice": f"One player isn't in our data and was left out. {known['notice']}"}


def test_no_chance_where_a_pick_has_none(roster):
    roster.player("new", "New Guy", 18.0, weeks=(3, 4))
    [call] = build(roster, "new", "wr1", WR=1)["calls"]
    assert (call["start"], call["label"], call["chance"]) == ("new", "Lean", None)


# Past weeks

@pytest.fixture
def past(roster):
    """Projections for weeks 3 and 4 too, which are finished."""
    for week in (3, 4):
        for number, player_id in enumerate(ROSTER):
            roster.project(player_id, week, 20.0 - number, games=week - 1)
    roster.db.commit()
    return roster


def forget(league, player_id, week):  # noqa: F811
    """What the loader stores for a player who sat the week out: no game and no projection."""
    league.db.query(FantasyWeek).filter_by(player_id=player_id, week=week, season=SEASON).delete()
    league.db.query(FantasyProjection).filter_by(player_id=player_id, week=week).delete()
    league.db.commit()


def test_a_past_lineup_does_not_depend_on_the_results(past):
    before = build(past, *ROSTER, week=4)
    for number, player_id in enumerate(ROSTER):
        row = past.db.get(FantasyWeek, (player_id, SEASON, 4))
        row.base_points, row.snap_pct, row.attempts = number * 3, 1.0, 0
    past.db.commit()
    after = build(past, *ROSTER, week=4)
    assert started_by(after) == started_by(before)
    assert [call["reasons"] for call in after["calls"]] == [call["reasons"] for call in before["calls"]]
    assert after["total"] != before["total"]

    for player_id in ("rb1", "wr3", "qb1"):
        forget(past, player_id, 4)
    absent = build(past, *ROSTER, week=4)
    assert started_by(absent) == started_by(before)
    shown = {row["player"]["player_id"]: row["player"] for row in absent["starters"]}
    assert (shown["rb1"]["status"], shown["rb1"]["note"], shown["rb1"]["actual"]) == ("ok", "Did not play", None)
    assert absent["total"] == sum(player["actual"] or 0 for player in shown.values())
    for call in absent["calls"]:
        sat_out = {call["start"], call["over"]} & {"rb1", "wr3", "qb1"}
        assert (call["chance"] is None) == bool(sat_out)
        assert call["comparable"] == (not sat_out)
        assert not any("faced" in reason or "at home" in reason for reason in call["reasons"] if sat_out)


def test_later_weeks_do_not_change_a_past_lineup(past):
    before = build(past, *ROSTER, week=3), card(past, *ROSTER)["weeks"][1]
    for player_id in ROSTER:
        past.db.get(FantasyWeek, (player_id, SEASON, 4)).base_points = 90.0
        past.db.get(FantasyProjection, (player_id, SEASON, 4, "ppr")).points = -5.0
    past.add(FantasyInjury(player_id="rb1", season=SEASON, week=4, game_status="Out"))
    past.db.commit()
    assert (build(past, *ROSTER, week=3), card(past, *ROSTER)["weeks"][1]) == before


def test_a_past_week_ignores_who_is_marked_as_started(past):
    assert build(past, *ROSTER, week=4, started=["wr3"]) == build(past, *ROSTER, week=4)


def test_the_report_card_compares_three_lineups_from_the_same_players(past):
    past.db.get(FantasyWeek, ("wr2", SEASON, 4)).base_points = 30.0
    past.db.get(FantasyWeek, ("wr3", SEASON, 1)).base_points = 40.0
    past.db.commit()
    # In week 4 the formula has wr1 at 15, wr2 at 14 and wr3 at 13. wr3 has the best average, and wr2 scored most.
    graded = card(past, "wr1", "wr2", "wr3", WR=1)

    assert graded["weeks"][-1] == {"week": 4, "formula": 16.0, "average": 9.0, "best": 30.0}
    assert build(past, "wr1", "wr2", "wr3", week=4, WR=1)["total"] == 16.0
    assert [row["week"] for row in graded["weeks"]] == [2, 3, 4]
    assert graded["notice"] == "None of these players was available in week 1."  # nobody had played before
    totals = graded["totals"]
    assert totals["ahead"] + totals["behind"] + totals["level"] == totals["weeks"] == len(graded["weeks"])
    for line in ("formula", "average", "best"):
        assert totals[line] == sum(row[line] for row in graded["weeks"])


def test_ruled_out_before_kickoff_is_known_but_a_surprise_is_not(past):
    forget(past, "wr1", 4)
    assert card(past, "wr1", "wr2", WR=1)["weeks"][-1] == {"week": 4, "formula": 0.0, "average": 0.0, "best": 10.0}

    past.add(FantasyInjury(player_id="wr1", season=SEASON, week=4, game_status="Doubtful"))
    past.db.commit()
    assert card(past, "wr1", "wr2", WR=1)["weeks"][-1] == {"week": 4, "formula": 10.0, "average": 10.0, "best": 10.0}


def test_week_one_uses_last_season(league):  # noqa: F811
    for player_id, average in (("a", 5.0), ("b", 9.0)):
        league.player(player_id, f"Player {player_id}", projected=())
        league.play(player_id, 17, season=SEASON - 1, base_points=average)
        league.project(player_id, 1, 10.0 if player_id == "a" else 8.0, games=0, average=average)
    league.db.get(FantasyWeek, ("b", SEASON, 1)).base_points = 25.0
    league.db.commit()

    graded = card(league, "a", "b", WR=1)
    assert graded["weeks"][0] == {"week": 1, "formula": 10.0, "average": 25.0, "best": 25.0}
    assert graded["notice"] == (
        "Nobody had an average for this season before week 1, so earlier seasons stand in for it.")


def test_sitting_out_week_one_is_a_surprise_even_after_a_season_away(league):  # noqa: F811
    """His games are all from two seasons ago, which stored projections know about."""
    for player_id, points in (("a", 20.0), ("b", 9.0)):
        league.player(player_id, f"Player {player_id}", weeks=(1,), projected=())
        league.play(player_id, 17, season=SEASON - 2, base_points=points)
        league.project(player_id, 1, points, games=0, average=points)
    away = league.db.get(FantasyProjection, ("a", SEASON, 1, "ppr"))
    league.db.delete(away)
    league.db.delete(league.db.get(FantasyWeek, ("a", SEASON, 1)))
    league.db.commit()
    first = card(league, "a", "b", WR=1)["weeks"][0]
    assert (first["average"], first["formula"]) == (0.0, 0.0) and first["best"] > 0


def test_the_best_lineup_leaves_out_someone_who_lost_points(league):  # noqa: F811
    league.player("a", "Player a", projected=())
    league.project("a", 1, 10.0, games=0, average=10.0)
    row = league.db.get(FantasyWeek, ("a", SEASON, 1))
    row.base_points = -30.0
    league.db.commit()
    first = card(league, "a", WR=1)["weeks"][0]
    assert first["formula"] < 0 and first["best"] == 0


def test_the_card_without_weeks_and_with_late_results(league):  # noqa: F811
    league.player("a", "Player Ann", weeks=())
    graded = card(league, "a")
    assert (graded["weeks"], graded["totals"]) == ([], None)
    assert graded["notice"] == "None of these players was available in a finished week."

    league.player("b", "Player Bee")
    graded = card(league, "b", now=MONDAY + timedelta(days=5))
    assert WEEK not in [row["week"] for row in graded["weeks"]]
    assert "Results of week 5 are missing, so that week is left out." in graded["notice"]
    finish_week(league)
    assert card(league, "b", now=MONDAY + timedelta(days=5))["weeks"][-1]["week"] == WEEK


def test_the_season_has_not_begun(league):  # noqa: F811
    league.player("a", "Player Ann", weeks=())
    league.db.query(FantasyWeek).delete()
    graded = card(league, "a", now=datetime(2026, 9, 1))
    assert (graded["weeks"], graded["totals"], graded["notice"]) == (
        [], None, "No week of the 2026 season is finished yet.")


def test_the_number_of_queries_does_not_grow_with_the_roster(past):
    count = []
    listener = lambda *args: count.append(args[2])  # noqa: E731
    event.listen(past.db.get_bind(), "before_cursor_execute", listener)

    def queries(ask):
        past.db.expunge_all()
        count.clear()
        ask()
        return len(count)

    assert queries(lambda: card(past, "qb1")) == queries(lambda: card(past, *ROSTER)) == 8
    assert queries(lambda: build(past, *ROSTER)) <= 13


# The routes

@pytest.fixture
def client(past):
    main.app.dependency_overrides[get_db] = lambda: past.db
    main.app.dependency_overrides[fantasy.get_now] = lambda: NOW
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_the_routes_use_the_current_week_and_the_usual_slots(client, past):
    built = client.post("/api/fantasy/lineup", json={"player_ids": list(ROSTER)})
    assert (built.status_code, built.json()) == (200, build(past, *ROSTER))
    graded = client.post("/api/fantasy/lineup/history", json={"player_ids": list(ROSTER)})
    assert (graded.status_code, graded.json()) == (200, card(past, *ROSTER))


@pytest.mark.parametrize("path", ["lineup", "lineup/history"])
@pytest.mark.parametrize("change, says", [
    ({"player_ids": []}, "1 to 25"), ({"player_ids": ["a", "a"]}, "1 to 25"),
    ({"player_ids": [str(number) for number in range(26)]}, "1 to 25"),
    ({"slots": {"QB": 3}}, "2 QB"), ({"slots": {"RB": -1}}, "4 RB"), ({"slots": {"K": 1}}, "Choose up to"),
    ({"slots": slots()}, "at least one slot"), ({"slots": "many"}, "at least one slot"), ({"scoring": "x"}, "PPR"),
])
def test_bad_input_gets_a_sentence(client, path, change, says):
    response = client.post(f"/api/fantasy/{path}", json={"player_ids": ["wr1"], **change})
    assert response.status_code == 422 and says in response.json()["detail"]


def test_weeks_and_players_that_do_not_exist(client):
    def post(**body):
        response = client.post("/api/fantasy/lineup", json={"player_ids": ["wr1"], **body})
        return response.status_code, response.json()["detail"]

    assert post(week=19) == (422, "Choose a week from 1 to 18.")
    assert post(week=12) == (404, "There are no projections for week 12.")
    assert post(started=["wr2"]) == (422, "Only players on this roster can already be in the lineup.")
    assert post(player_ids=["nobody"]) == (404, fantasy.UNKNOWN_PLAYER)
    history = client.post("/api/fantasy/lineup/history", json={"player_ids": ["nobody"]})
    assert history.status_code == 404


@pytest.mark.parametrize("path", ["lineup", "lineup/history", "pick"])
@pytest.mark.parametrize("chunked", [False, True])
def test_a_huge_body_is_refused_before_it_is_parsed(client, path, chunked):
    body = b'{"player_ids": ["wr1"], "slots": {' + b",".join(b'"%d": 1' % n for n in range(300_000)) + b"}}"
    pieces = (body[start:start + 5000] for start in range(0, len(body), 5000))
    response = client.post(f"/api/fantasy/{path}", content=pieces if chunked else body)
    assert (response.status_code, response.json()["detail"]) == (413, fantasy.TOO_LARGE)


def test_the_largest_real_request_fits(client):
    ids = ["wr1", *(f"{number:020}" for number in range(24))]
    response = client.post("/api/fantasy/lineup", json={"player_ids": ids, "started": ids, "slots": SLOTS})
    assert response.status_code == 200


@pytest.mark.parametrize("path", ["lineup", "lineup/history"])
def test_only_for_our_own_pages_and_once_data_is_loaded(client, past, path):
    def post(**headers):
        return client.post(f"/api/fantasy/{path}", json={"player_ids": ["wr1"]}, headers=headers)

    assert post(Origin="https://evil.example").status_code == 403
    past.db.query(FantasyProjection).delete()
    past.db.commit()
    assert (post().status_code, post().json()["detail"]) == (503, fantasy.NOT_LOADED)


@pytest.mark.parametrize("path, field", [("/api/fantasy/ask", "history"), ("/api/analytics/semantic-search", "query")])
def test_other_huge_bodies_are_refused_without_repeating_them(client, path, field):
    response = client.post(path, content=b'{"%s": [' % field.encode() + b",".join([b"{}"] * 300_000) + b"]}")
    assert response.status_code == 413 and len(response.content) < 100
