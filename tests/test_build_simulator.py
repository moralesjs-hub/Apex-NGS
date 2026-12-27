import importlib.util
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_simulator.py"
spec = importlib.util.spec_from_file_location("build_simulator", SCRIPT)
simulator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(simulator)

DEPTHS = {route: {"mean": 10.0, "far": 15, "from": -5, "to": 40} for route in simulator.ROUTES}
NOBODY = pd.DataFrame(columns=["separation", "airYards", "manShare"], index=pd.MultiIndex.from_tuples([], names=["season", "player_gsis_id"]))


def team(side, positions):
    return {f"{side}_players": ";".join(f"{side}{i}" for i in range(11)),
            f"{side}_names": ";".join(f"{side.title()} Man{'abcdefghijk'[i]}" for i in range(11)),
            f"{side}_positions": ";".join(positions), f"{side}_numbers": ";".join(str(10 + i) for i in range(11))}


TEAMS = {**team("offense", ["C", "G", "G", "QB", "RB", "T", "T", "TE", "WR", "WR", "WR"]), **team("defense", ["CB"] * 4 + ["DE"] * 4 + ["LB"] * 2 + ["FS"])}


def throw(**more):
    """A caught curl, as `join` leaves it."""
    return {
        "game_id": "2025_01_AAA_BBB", "play_id": 1.0, "season": 2025, "week": 1, "home_team": "BBB", "posteam": "AAA", "defteam": "BBB",
        "qtr": 2, "time": "05:56", "posteam_score": 7.0, "defteam_score": 3.0, "down": 1.0, "ydstogo": 10.0, "yardline_100": 60.0,
        "play_type": "pass", "qb_dropback": 1.0, "pass_attempt": 1.0, "sack": 0.0, "qb_spike": 0.0, "two_point_attempt": 0.0, "air_yards": 6.0, "pass_location": "left",
        "complete_pass": 1.0, "interception": 0.0, "interception_player_id": None, "interception_player_name": None, "pass_touchdown": 0.0,
        "return_touchdown": 0.0, "td_team": None, "yards_gained": 9.0, "wp": 0.6248, "wpa": 0.05, "cp": 0.7, "penalty": 0.0, "fumble": 0.0,
        "lateral_reception": 0.0, "receiver_player_id": "offense8", "receiver_player_name": "O.Mani", "passer_player_id": "offense3",
        "passer_player_name": "O.Mand", "offense_formation": "SHOTGUN", "number_of_pass_rushers": 4.0, "time_to_throw": 2.5, "was_pressure": 0.0, "route": "HITCH/CURL",
        "defense_coverage_type": "COVER_3", "is_play_action": False, "is_qb_out_of_pocket": False, "is_throw_away": False, "is_trick_play": False, "man": 0.0, "pressure": 0.0,
        "n_offense_backfield": 1.0, "defenders_in_box": 6.0, **TEAMS, **more}


def throws(*changes):
    return pd.DataFrame([throw(**{"play_id": float(i + 1), **change}) for i, change in enumerate(changes)])


def test_keeps_only_throws_with_everything_the_model_asks_for():
    changes = [{}, {"sack": 1.0}, {"qb_spike": 1.0}, {"two_point_attempt": 1.0}, {"air_yards": np.nan}, {"receiver_player_id": None}, {"route": ""},
               {"defense_coverage_type": "BLOWN"}, {"time_to_throw": np.nan}, {"number_of_pass_rushers": 0.0}, {"route": "GO", "air_yards": -1.0},
               {"defense_coverage_type": "2_MAN"}, {}]
    all_of_it = throws(*changes)
    seen = ["game_id", "play_id", "offense_formation", "number_of_pass_rushers", "time_to_throw", "was_pressure", "route", "defense_coverage_type", "defenders_in_box", *TEAMS]
    charted = ["is_play_action", "is_qb_out_of_pocket", "is_throw_away", "is_trick_play", "n_offense_backfield"]
    chart = all_of_it[["game_id", "play_id", *charted]].rename(columns={"game_id": "nflverse_game_id", "play_id": "nflverse_play_id"}).astype({"nflverse_play_id": int})
    # The first is thrown away, and the one before the last isn't charted.
    chart.loc[0, "is_throw_away"] = True
    plays, part = all_of_it.drop(columns=[*seen[2:], *charted, "man", "pressure"]), all_of_it[seen].rename(columns={"game_id": "nflverse_game_id"})
    joined = simulator.join(plays, part, chart.drop(index=11))
    assert joined.play_id.tolist() == [12.0, 13.0]
    assert joined.man.tolist() == [1.0, 0.0]
    assert not joined.is_play_action.any()
    # Nobody counted the backfield of the one that isn't charted, which is not the same as an empty one.
    assert joined.n_offense_backfield.isna().tolist() == [True, False]


def test_depth_ends_at_the_goal_line_and_wild_numbers_are_pulled_in():
    groups = simulator.features(throws({"route": "POST", "air_yards": 60.0, "yardline_100": 60.0, "number_of_pass_rushers": 9.0, "time_to_throw": 12.0},
                                       {"air_yards": 5.0, "yardline_100": 7.0, "pass_location": "middle", "pressure": 1.0, "down": 3.0, "ydstogo": 5.0}), DEPTHS)
    x = simulator.table(groups)
    assert list(groups) == simulator.GROUPS and x.columns.is_unique
    deep, close = x.iloc[0], x.iloc[1]
    assert (deep["depth"], deep["depth>40"], deep["POST depth"], deep["POST far"], deep["GO depth"]) == (50, 10, 40, 35, 0)
    assert (deep["end zone"], deep["near goal"], deep["rushers"], deep["time>4"]) == (1, 0, 3, 2)
    assert (close["end zone"], close["near goal"], close["red zone"], close["past sticks"], close["late down"]) == (0, 2, 13, 1, 1)
    assert (close["middle"], close["pressure"], close["pressure ahead"], deep["pressure ahead"]) == (1, 1, 5, 0)


def test_the_fit_finds_the_weights_behind_made_up_throws():
    dice = np.random.default_rng(1)
    x = pd.DataFrame({"a": dice.normal(5, 3, 40_000), "b": dice.integers(0, 2, 40_000).astype(float), "none": np.zeros(40_000)})
    y = (dice.random(len(x)) < 1 / (1 + np.exp(-(0.5 - 0.3 * x.a + 1.2 * x.b)))).astype(float).to_numpy()
    weights = simulator.fit(x, y)
    assert np.allclose(weights, [0.5, -0.3, 1.2, 0], atol=0.06)
    # A model with a constant is right on average.
    assert abs(simulator.predict(weights, x).mean() - y.mean()) < 1e-6


def test_a_fit_that_does_not_settle_gives_no_weights(monkeypatch):
    monkeypatch.setattr(np.linalg, "solve", lambda _, target: np.ones(len(target)))
    with pytest.raises(RuntimeError):
        simulator.fit(pd.DataFrame({"a": [0.0, 1.0, 1.0]}), np.array([0.0, 1.0, 0.0]))


def test_the_chance_of_a_pick_is_a_share_of_the_throws_that_are_not_caught():
    dice = np.random.default_rng(4)
    x = pd.DataFrame({"deep": dice.integers(0, 2, 60_000).astype(float)})
    # Of short throws 80% are caught and 1% picked, of deep ones 40% and 6%.
    luck, caught, picked = dice.random(len(x)), np.where(x.deep == 1, 0.4, 0.8), np.where(x.deep == 1, 0.06, 0.01)
    table = pd.DataFrame({"complete_pass": (luck < caught).astype(float), "interception": (luck > 1 - picked).astype(float)})
    said = simulator.chances(simulator.fit_both(table, x), x)
    assert np.allclose(said.caught, caught, atol=0.01)
    assert np.allclose(said.picked, picked, atol=0.004)
    assert (said.sum(axis=1) < 1).all()


def test_a_season_is_judged_by_a_model_that_did_not_see_it():
    dice = np.random.default_rng(2)
    x = pd.DataFrame({"a": dice.integers(0, 2, 3000).astype(float)})
    season = np.repeat(simulator.SEASONS, 1000)
    last = season == simulator.SEASONS[-1]
    # In the last season everything is the other way round, which a model that had seen it would know.
    caught = np.where(last, 1 - x.a, x.a)
    table = pd.DataFrame({"season": season, "complete_pass": caught, "interception": (caught == 0) & (dice.random(3000) < 0.2), "cp": 0.5}).astype(float)
    said, plain = simulator.held_out(table, x)
    assert ((said.caught[last] > 0.5) != (caught[last] > 0.5)).all()
    assert np.allclose(plain.caught[last], caught[~last].mean())
    assert np.allclose(plain.picked[last], table.interception[~last].mean())
    result = simulator.accuracy(table, said, plain)
    assert result["seasons"][-1]["ranked"] == 0
    assert len(result["tenths"]) == 10
    # Picks only come with throws that aren't caught, so what the other two seasons teach is wrong about the last one here too.
    picks = result["picked"]["seasons"]
    assert [one["season"] for one in picks] == simulator.SEASONS and picks[-1]["logLoss"] > picks[-1]["plain"]


def test_says_how_far_off_the_chances_were():
    # Twenty throws in ten pairs: each is given 10% more than the pair before, and that is right but for the last pair, which is never picked.
    said = np.repeat(np.arange(10) / 10, 2)
    was = np.array([0, 0] * 5 + [0, 1] * 4 + [0, 0])
    tenths = simulator.in_tenths(was, said)
    assert tenths[0] == (0, 0) and tenths[5] == (50, 50) and tenths[9] == (90, 0)
    assert simulator.widest(tenths) == 90
    # The same whatever order they come in.
    assert simulator.in_tenths(was[::-1], said[::-1]) == tenths


def test_a_passer_is_shown_what_he_did_at_each_depth_in_the_regular_season():
    miss, touchdown, pick = {"complete_pass": 0.0}, {"pass_touchdown": 1.0}, {"complete_pass": 0.0, "interception": 1.0}
    other = {"passer_player_id": "someone else", "air_yards": 12.0}
    plays = throws(
        {"air_yards": -3.0}, {"air_yards": 9.0, **miss}, {"air_yards": 10.0, **touchdown}, {"air_yards": 19.0, **pick}, {"air_yards": 20.0, **pick}, {"air_yards": 45.0, **touchdown},
        # What the model has no use for counts too: thrown away, with a coverage that nobody knows, and the last one, which isn't charted.
        {"air_yards": 2.0, "receiver_player_id": None, **miss}, {"air_yards": 3.0, "defense_coverage_type": None},
        # These don't: the playoffs, a two-point try, a sack, a spike and a run.
        {"week": 19}, {"two_point_attempt": 1.0}, {"sack": 1.0, "air_yards": np.nan}, {"qb_spike": 1.0, "qb_dropback": 0.0, "air_yards": np.nan},
        {"pass_attempt": 0.0, "air_yards": np.nan}, other)
    part = plays[["game_id", "play_id", "defense_coverage_type"]].rename(columns={"game_id": "nflverse_game_id"})
    passes = simulator.regular_season(plays.drop(columns="defense_coverage_type"), part[:-1])
    assert simulator.records(passes) == {
        (2025, "offense3"): [[4, 2, 0, 0], [2, 1, 1, 1], [2, 1, 1, 1]],
        (2025, "someone else"): [[0, 0, 0, 0], [1, 1, 0, 0], [0, 0, 0, 0]]}


def test_a_defense_is_compared_with_the_league_by_how_often_it_plays_each_coverage():
    coverages = ["COVER_3"] * 3 + ["2_MAN"] + ["BLOWN", None]
    passes = throws(*({"defense_coverage_type": name} for name in coverages), *({"defteam": "CCC", "defense_coverage_type": "COVER_0"} for _ in range(4)),
                    {"season": 2024, "defteam": "CCC", "defense_coverage_type": "COVER_9"})
    habits = simulator.habits(passes)
    # In the order of COVERAGES, and only among those that count.
    assert habits["2025"] == {"NFL": [50, 0, 0, 12, 38, 0, 0, 0], "BBB": [0, 0, 0, 25, 75, 0, 0, 0], "CCC": [100, 0, 0, 0, 0, 0, 0, 0]}
    assert habits["2024"]["CCC"] == [0, 0, 0, 0, 0, 0, 0, 100]


def test_looks_up_real_throws_by_depth_side_coverage_and_pressure():
    real = simulator.real_throws(throws(
        {"air_yards": -1.0, "yards_gained": -2.0}, {"air_yards": 0.0, "yards_gained": 4.0}, {"air_yards": 3.0, "yards_gained": 7.0},
        {"air_yards": 4.0, "complete_pass": 0.0, "yards_gained": 0.0}, {"air_yards": 30.0, "pass_location": "right", "man": 1.0, "pressure": 1.0, "yards_gained": 41.0},
        # Into the end zone, from near and from far.
        {"air_yards": 4.0, "yardline_100": 4.0, "yards_gained": 4.0}, {"air_yards": 25.0, "yardline_100": 25.0, "complete_pass": 0.0}))
    counts = real["throws"]
    assert counts[0][0][0][0] == [1, 1, -2.0]
    assert counts[1][0][0][0] == [3, 2, 5.5]
    assert counts[6][2][1][1] == [1, 1, 41.0]
    assert counts[7][0][0][0] == [1, 1, 4.0]
    assert counts[9][0][0][0] == [1, 0, 0.0]
    assert len(counts) == len(real["bands"]) + 1 + len(real["endZoneBands"]) + 1
    assert np.array(counts)[..., 0].sum() == 7


def test_separation_comes_from_how_a_receiver_differs_from_himself():
    dice = np.random.default_rng(3)
    rows, weeks = [], []
    for season in simulator.SEASONS:
        for man in range(12):
            for week in range(1, 13):
                yards, cover = dice.uniform(-5, 30, 6).round(), dice.integers(0, 2, 6)
                who = {"season": season, "week": week}
                rows += [{**who, "receiver_player_id": f"r{man}", "air_yards": y, "man": float(c)} for y, c in zip(yards, cover)]
                curve = -0.3 * yards.clip(max=0) - 0.15 * yards.clip(0, 10) - 0.02 * (yards - 10).clip(min=0) - 0.9 * cover
                # Some are always more open than others, whatever they run.
                weeks.append({**who, "player_gsis_id": f"r{man}", "avg_separation": 4 + man / 6 + curve.mean(), "avg_intended_air_yards": yards.mean(), "targets": 6})
    table, weekly = pd.DataFrame(rows), pd.DataFrame(weeks)
    averaged = {"avg_separation": "mean", "avg_intended_air_yards": "mean", "targets": "sum"}
    whole = weekly.groupby(["season", "player_gsis_id"], as_index=False).agg(averaged).assign(week=0)
    ngs = pd.concat([weekly, whole])
    receivers = simulator.averages(table, ngs)
    space = simulator.fit_separation(table, ngs, receivers)
    assert np.allclose([space["behind"], space["short"], space["deep"], space["man"]], [-0.3, -0.15, -0.02, -0.9])
    assert space["test"]["explained"] > 99
    assert len(receivers) == 36 and receivers.manShare.between(0.3, 0.7).all()


def test_knows_a_man_by_his_last_name():
    assert simulator.same_man("Amon-Ra St. Brown", "A.St. Brown")
    assert simulator.same_man("Brian Thomas Jr.", "B.Thomas")
    assert simulator.same_man("Audric Estimé", "A.Estime")
    assert simulator.same_man("Bam Knight", "Z.Knight")
    assert not simulator.same_man("Jahmyr Gibbs", "D.Montgomery")
    assert not simulator.same_man("Jahmyr Gibbs", "")


def seen(ngs=None, left=0.0, **more):
    """What is known about where a man lined up that day."""
    return simulator.Known(**{"ngs": ngs, "left": left, "charted": {}, "inside": 0.0, "weight": 250.0, **more})


ATTACK = ["C", "G", "G", "QB", "RB", "T", "T", "TE", "WR", "WR", "WR"]


def attack(changes=None, backfield=1, positions=ATTACK, target=8):
    usual = [seen("C"), seen("G", -1), seen("G", 1), seen("QB"), seen("RB"), seen("T", -1), seen("T", 1), seen("TE"), seen("WR"), seen("SLOT_WR"), seen("WR")]
    return simulator.offense_roles(positions, [(changes or {}).get(i, one) for i, one in enumerate(usual)], 3, target, backfield)


def test_linemen_stand_where_they_played_that_day():
    assert attack() == ["C", "RG", "LG", "QB", "RB", "RT", "LT", "TE", "WR", "SL", "WR"]
    # What they did that day counts more than the roster: here a guard filled in at left tackle, and a tackle at left guard.
    assert attack({2: seen("T", 0.5), 6: seen("G", 1)})[:7] == ["C", "RG", "LT", "QB", "RB", "RT", "LG"]
    # With three guards and no center, the one whom the depth chart has as the second center is it.
    guards = {0: seen("G", 1, charted={"G": 1.0}), 1: seen("G", -1, charted={"G": 1.0, "C": 0.5}), 2: seen("G", charted={"G": 1.0})}
    assert attack(guards, positions=["G", *ATTACK[1:]])[:3] == ["LG", "C", "RG"]
    # Somebody whom Next Gen Stats didn't see plays what the roster says.
    assert attack({i: seen() for i in (0, 1, 2, 5, 6, 7, 8)}) == ["C", "LG", "RG", "QB", "RB", "LT", "RT", "TE", "WR", "SL", "WR"]


def test_a_sixth_lineman_stands_next_to_them():
    positions = ["C", "G", "G", "QB", "RB", "T", "T", "T", "WR", "WR", "WR"]
    assert attack({7: seen("TE")}, positions=positions)[5:8] == ["RT", "LT", "TE"]
    assert attack(positions=["C", "G", "TE", "QB", "RB", "T", "T", "TE", "WR", "WR", "WR"]) is None


def test_as_many_stand_in_the_backfield_as_were_counted():
    assert attack(backfield=0)[4] == "SL"
    # The tight end is the likeliest to join the back.
    assert attack(backfield=2)[7:] == ["RB", "WR", "SL", "WR"]
    assert attack(backfield=2, target=7)[7:] == ["TE", "WR", "RB", "WR"]
    # Where nobody counted, or not well, the backs are the ones.
    assert attack(backfield=None) == attack(backfield=5) == attack()
    two = ["C", "G", "G", "QB", "FB", "T", "T", "RB", "WR", "WR", "WR"]
    assert attack({4: seen("FB"), 7: seen("RB")}, positions=two)[4:8] == ["SL", "RT", "LT", "RB"]
    # One of two backs who was thrown to is the one who had left the backfield.
    assert attack({7: seen("RB")}, positions=[*ATTACK[:7], "RB", "WR", "WR", "WR"], target=4)[4] == "SL"


def defend(*men):
    return simulator.defense_roles([pos for pos, _ in men], [known for _, known in men])


def test_edge_rushers_are_the_ends_of_the_line_on_the_side_the_chart_has_them():
    line = [("DE", seen("EDGE", -1)), ("DT", seen("INTERIOR_LINE", 1)), ("NT", seen("INTERIOR_LINE")), ("OLB", seen("EDGE", 0.2))]
    assert defend(*line) == ["RDE", "LDT", "RDT", "LDE"]
    # Who usually plays inside is the one of three who does, and otherwise the heaviest.
    assert defend(("DE", seen("EDGE", 1, weight=280)), ("DE", seen("EDGE", inside=0.2)), ("OLB", seen("EDGE", -1, weight=280)), ("DT", seen("INTERIOR_LINE", 1))) == ["LDE", "RDT", "RDE", "LDT"]
    assert defend(("DE", seen("EDGE", 1, weight=280)), ("DE", seen("EDGE", 2)), ("OLB", seen("EDGE", -1))) == ["NT", "LDE", "RDE"]
    # With only one of them, the lightest of the others is the second end. The heaviest of three inside is in the middle.
    five = [("DT", seen("INTERIOR_LINE", 1, weight=330)), ("OLB", seen("EDGE", -1)), ("DE", seen("INTERIOR_LINE", 1, weight=275)), ("DT", seen("INTERIOR_LINE", weight=300)), ("DT", seen("INTERIOR_LINE", 1, weight=310))]
    assert defend(*five) == ["NT", "RDE", "LDE", "RDT", "LDT"]


def test_nobody_but_linemen_and_edge_rushers_is_on_the_line():
    # A safety who lined up next to the line for a few plays, and a linebacker who did inside.
    assert defend(("SS", seen("EDGE", weight=205)), ("ILB", seen("INTERIOR_LINE", weight=230)), ("ILB", seen("MLB")), ("FS", seen("SAFETY"))) == ["LB", "LB", "LB", "S"]
    # If Next Gen Stats has nothing, the position on the roster decides.
    assert defend(("NT", seen()), ("DE", seen(None, 1)), ("OLB", seen()), ("MLB", seen()), ("CB", seen()), ("CB", seen(None, 1)), ("SS", seen())) == ["NT", "LDE", "RDE", "LB", "RCB", "LCB", "S"]


def test_two_corners_stand_outside_and_the_others_in_the_slot():
    corner, slot = seen("CB", -1), seen("SLOT_CB")
    assert defend(("CB", corner), ("CB", slot), ("CB", seen("CB", 1)), ("SS", slot)) == ["RCB", "NB", "LCB", "NB"]
    # Of three who played outside that day, the one who does it least.
    assert defend(("CB", corner), ("CB", seen("CB", inside=0.4)), ("CB", seen("CB", 1))) == ["RCB", "NB", "LCB"]
    assert defend(("CB", corner), ("CB", seen("CB", 1)), ("CB", seen("CB", charted={"NB": 1.0}))) == ["RCB", "LCB", "NB"]
    assert defend(("CB", seen("CB", -1, weight=200)), ("CB", seen("CB", weight=180)), ("CB", seen("CB", 1, weight=200))) == ["RCB", "NB", "LCB"]
    # One who came up to the line for some plays was in the slot.
    assert defend(("CB", corner), ("CB", seen("OLB")), ("CB", seen("CB", 1)), ("CB", seen("EDGE"))) == ["RCB", "NB", "LCB", "NB"]
    # Without another corner, the slot corner moves outside, but no safety.
    assert defend(("CB", corner), ("CB", slot), ("FS", seen("SAFETY")), ("SS", slot)) == ["RCB", "LCB", "S", "NB"]
    assert defend(("CB", corner), ("FS", seen("SAFETY")), ("SS", slot)) == ["RCB", "S", "NB"]


def test_the_chart_of_the_week_says_who_is_on_the_left_before_the_rest_of_the_season_does():
    men = {"season": 2024, "ngs_position": "T", "weight": 310.0}
    rosters = pd.DataFrame([{**men, "week": week, "gsis_id": who} for week in (1, 2, 3) for who in ("a", "b", "c")] + [
        {**men, "week": 1, "gsis_id": "d", "ngs_position": "EDGE"}, {**men, "week": 2, "gsis_id": "d", "ngs_position": "INTERIOR_LINE"}, {**men, "week": 3, "gsis_id": "d", "ngs_position": None}])
    charts = pd.DataFrame([
        (2024, 1, "a", "LT", 1), (2024, 2, "a", "LT", 1), (2024, 3, "a", "RT", 1), (2024, 3, "a", "LG", 2),
        (2024, 1, "b", "RT", 2), (2024, 1, "b", "LT", 3), (2023, 9, "c", "LOT", 1), (2024, 2, "c", "KR", 1)], columns=["season", "week", "gsis_id", "spot", "place"])
    known = simulator.what_is_known(rosters, charts)
    assert known[2024, 1, "a"].left > 0 > known[2024, 3, "a"].left
    # Not on the chart of the second week, but on the right in the first. And only ever listed the year before.
    assert known[2024, 2, "b"].left < 0 < known[2024, 1, "c"].left < known[2024, 1, "a"].left
    assert known[2024, 3, "a"].charted == {"T": 1.0, "G": 0.5}
    assert known[2024, 2, "c"].charted == {}
    assert (known[2024, 1, "d"].ngs, known[2024, 3, "d"].ngs, known[2024, 3, "d"].inside, known[2024, 1, "d"].weight) == ("EDGE", None, 0.5, 310)


def test_a_daily_chart_counts_from_the_game_after_it():
    daily = pd.DataFrame([("2025-09-01T07:00:00Z", "AAA", "a", "LT", 1), ("2025-09-07T07:00:00Z", "AAA", "a", "RT", 2), ("2025-09-08T07:00:00Z", "AAA", "a", "LG", 1), ("2025-09-09T07:00:00Z", "BBB", "b", "RCB", 1)],
                         columns=["dt", "team", "gsis_id", "pos_abb", "pos_rank"])
    games = pd.DataFrame([(2025, 1, "2025-09-07", "AAA", "BBB"), (2025, 2, "2025-09-14", "CCC", "AAA")], columns=["season", "week", "game_date", "home_team", "away_team"])
    charts = simulator.by_week(daily, games)
    assert charts.to_dict("records") == [
        {"season": 2025, "week": 1, "gsis_id": "a", "spot": "RT", "place": 2}, {"season": 2025, "week": 2, "gsis_id": "a", "spot": "LG", "place": 1}]


def one(**more):
    return next(throws(more).itertuples())


def test_a_play_says_who_threw_to_whom_and_how_it_ended():
    receivers = pd.DataFrame({"separation": [2.849], "airYards": [11.24], "manShare": [0.314]}, index=pd.MultiIndex.from_tuples([(2025, "offense8")]))
    season = [[300, 210, 9, 2], [90, 50, 6, 3], [40, 15, 4, 1]]
    known = {(2025, 1, "offense9"): seen("SLOT_WR"), (2025, 1, "offense6"): seen("T", 1), (2025, 2, "offense5"): seen("T", 2), (2025, 1, "defense3"): seen("CB", 1)}
    play = simulator.as_play(one(), receivers, {(2025, "offense3"): season, (2024, "offense3"): None}, known)
    assert play["id"] == "2025_01_AAA_BBB-1" and play["score"] == [7, 3] and play["clock"] == "05:56"
    assert play["attackers"][play["passer"]] == {"name": "Offense Mand", "pos": "QB", "number": 13, "role": "QB"}
    assert [man["role"] for man in play["attackers"]] == ["C", "LG", "RG", "QB", "RB", "RT", "LT", "TE", "WR", "SL", "WR"]
    assert [man["role"] for man in play["defenders"]] == ["RCB", "NB", "NB", "LCB", "LDT", "RDT", "LDE", "RDE", "LB", "LB", "S"]
    assert play["box"] == 6
    assert play["attackers"][play["target"]]["name"] == "Offense Mani"
    assert play["setup"] == {"route": "HITCH/CURL", "airYards": 6, "side": "left", "coverage": "COVER_3", "rushers": 4, "pressure": False, "timeToThrow": 2.5}
    assert play["result"] == {"complete": True, "yards": 9, "touchdown": False, "intercepted": False, "interceptor": None, "returned": False, "before": 62.5, "swing": 5.0}
    assert play["passing"] == season
    assert play["receiver"] == {"separation": 2.8, "airYards": 11.2, "manShare": 0.31}


def test_a_passer_without_a_regular_season_has_an_empty_one():
    assert simulator.as_play(one(), NOBODY, {}, {})["passing"] == [[0, 0, 0, 0]] * 3


def test_nobody_counted_is_not_the_same_as_none():
    play = simulator.as_play(one(n_offense_backfield=np.nan, defenders_in_box=np.nan), NOBODY, {}, {})
    assert play["attackers"][4]["role"] == "RB" and play["box"] is None
    assert simulator.as_play(one(n_offense_backfield=0.0), NOBODY, {}, {})["attackers"][4]["role"] == "SL"


STOLEN = {"complete_pass": 0.0, "interception": 1.0, "interception_player_id": "defense10", "interception_player_name": "D.Mank", "yards_gained": 0.0, "wpa": -0.2}


def test_an_interception_names_the_man_who_made_it():
    play = simulator.as_play(one(**STOLEN), NOBODY, {}, {})
    assert play["result"] == {"complete": False, "yards": 0, "touchdown": False, "intercepted": True, "interceptor": 10, "returned": False, "before": 62.5, "swing": -20.0}
    assert play["defenders"][10] == {"name": "Defense Mank", "pos": "FS", "number": 20, "role": "S"}
    assert play["receiver"] is None

    # A touchdown by the defense isn't one for the offense. After an interception the offense can score too, by taking the ball back.
    returned = simulator.as_play(one(**STOLEN, return_touchdown=1.0, td_team="BBB"), NOBODY, {}, {})["result"]
    assert (returned["returned"], returned["touchdown"]) == (True, False)
    assert not simulator.as_play(one(**STOLEN, return_touchdown=1.0, td_team="AAA"), NOBODY, {}, {})["result"]["returned"]

    for change in ({"interception_player_id": "someone else"}, {"interception_player_id": None}, {"interception_player_name": "D.Other"}):
        assert simulator.as_play(one(**{**STOLEN, **change}), NOBODY, {}, {}) is None


def test_a_play_whose_lists_do_not_fit_is_left_out():
    assert simulator.as_play(one(receiver_player_id="someone else"), NOBODY, {}, {}) is None
    assert simulator.as_play(one(receiver_player_name="O.Other"), NOBODY, {}, {}) is None
    assert simulator.as_play(one(passer_player_id="offense4", passer_player_name="O.Mane"), NOBODY, {}, {}) is None
    assert simulator.as_play(one(offense_names="Only;Three;Men"), NOBODY, {}, {}) is None
    assert simulator.as_play(one(offense_positions=";".join(["C", "G", "TE", *ATTACK[3:]])), NOBODY, {}, {}) is None


def test_picks_the_biggest_swings_with_some_that_went_wrong_and_nobody_too_often():
    routes = simulator.ROUTES
    season = throws(*[{
        "game_id": f"2025_{i:02d}_AAA_BBB", "receiver_player_id": f"offense{7 + i % 4}", "receiver_player_name": f"O.Man{'hijk'[i % 4]}", "route": routes[i % 13],
        "wpa": 0.3 - i / 200, "complete_pass": float(i < 30), "yards_gained": 9.0 if i < 30 else 0.0,
    } for i in range(40)])
    picked = simulator.pick_plays(season, DEPTHS, NOBODY, {}, {})
    swings = [play["result"]["swing"] for play in picked]
    assert len(picked) == simulator.PLAYS and swings == sorted(swings, reverse=True)
    assert swings[0] == 30.0
    assert sum(not play["result"]["complete"] for play in picked) == simulator.MISSES
    assert max(pd.Series([play["target"] for play in picked]).value_counts()) <= 3

    odd = [{"penalty": 1.0}, {"fumble": 1.0}, {"lateral_reception": 1.0}, {"is_trick_play": True}, {"air_yards": 45.0}, {"time_to_throw": 12.0},
           {"number_of_pass_rushers": 8.0},
           {"offense_formation": None}, {"wp": np.nan}, {"wpa": np.nan}, {"yards_gained": 30.0, "wpa": -0.2}]
    assert simulator.pick_plays(throws(*odd), DEPTHS, NOBODY, {}, {}) == []


def test_files_are_small_but_have_a_line_for_each_entry(tmp_path):
    content = {"plain": [1, 2], "deep": {"a": {"b": [1]}, "c": {"é": 2.5}}}
    simulator.write(tmp_path / "x.json", content, deep=2)
    text = (tmp_path / "x.json").read_text(encoding="utf-8")
    assert json.loads(text) == content
    assert text == '{\n"plain":[1,2],\n"deep":{\n"a":{"b":[1]},\n"c":{"é":2.5}\n}\n}\n'
