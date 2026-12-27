import importlib.util
from pathlib import Path

import pandas as pd
import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_go_long.py"
spec = importlib.util.spec_from_file_location("build_go_long", SCRIPT)
go_long = importlib.util.module_from_spec(spec)
spec.loader.exec_module(go_long)

PLAYERS = [f"p{i:02d}" for i in range(20)]
NAMES = pd.Series({p: f"Player {p}" for p in PLAYERS})
# p00 is the best known.
KNOWN = pd.Series({p: 1000.0 - i for i, p in enumerate(PLAYERS)})


def question(values, bar=100, **more):
    rows = pd.DataFrame([(p, season, v) for p, season, v in values], columns=["player_id", "season", "v"])
    return go_long.Question("league", "yards", "A player who had 100 yards in a season", ["yard", "yards"], rows, bar, **more)


def everyone(value=100.0):
    return [(p, 2020, value) for p in PLAYERS]


def test_only_players_out_of_the_league_are_the_longest_throw():
    active = {"p19", "p17"}
    tiers = go_long.score(question(everyone()), KNOWN, NAMES, active)["tiers"]
    assert {p for p, tier in tiers.items() if tier == 4} == {"p16", "p18"}
    assert tiers["p19"] == tiers["p17"] == 3
    assert tiers["p00"] == 0


def test_a_question_without_a_longest_throw_is_dropped():
    assert go_long.score(question(everyone()), KNOWN, NAMES, set(PLAYERS)) is None


def test_players_who_died_young_are_right_but_never_held_up_as_forgotten():
    names = NAMES.copy()
    names["p19"] = "Demaryius Thomas"
    assert go_long.score(question(everyone()), KNOWN, names, set())["tiers"]["p19"] == 2


def test_keeps_the_best_season_and_near_misses_and_rounding_never_changes_the_answer():
    values = everyone()[:18] + [("p00", 2022, 140.0), ("p18", 2021, 99.96), ("p19", 2021, 10.0)]
    result = go_long.score(question(values, decimals=1), KNOWN, NAMES, set())
    assert result["values"]["p00"] == [140, 2022]
    assert result["values"]["p18"] == [99.9, 2021]
    assert "p18" not in result["tiers"]
    assert "p19" not in result["values"]


def test_lower_can_be_better():
    values = [(p, 2020, 2.4) for p in PLAYERS[:18]] + [("p00", 2021, 2.3), ("p18", 2020, 2.499), ("p19", 2020, 2.501)]
    result = go_long.score(question(values, bar=2.5, decimals=2, under=True), KNOWN, NAMES, set())
    assert result["values"]["p00"] == [2.3, 2021]
    assert result["values"]["p18"] == [2.49, 2020]
    assert result["values"]["p19"] == [2.5, 2020]
    assert "p18" in result["tiers"] and "p19" not in result["tiers"]


def test_a_day_never_asks_twice_about_the_same_thing():
    empty = pd.DataFrame(columns=["player_id", "season", "v"])
    questions = [go_long.Question(kind, f"{kind}{i // 2}", "", [], empty, 1) for kind in go_long.MIX for i in range(12)]
    days = go_long.make_days(questions, 30)
    for day in days:
        assert len({questions[i].stat for i in day}) == 10
    with pytest.raises(RuntimeError):
        go_long.make_days([q for q in questions if q.stat != "ngs0"][:20], 1)
