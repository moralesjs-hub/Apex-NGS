import numpy as np
import pandas as pd
import pytest
from pandas.testing import assert_frame_equal

from src.fantasy import formula
from src.fantasy.sources import Sources, plain_name

TEAMS = ("AAA", "BBB", "CCC", "DDD")
ROUNDS = ((0, 1, 2, 3), (0, 2, 1, 3), (0, 3, 1, 2))
WEEKS = 8


def league(seasons=(2022, 2023, 2024), played_through=6):
    """A four-team league with random but repeatable results. The last season is played through one week."""
    rng = np.random.default_rng(1)
    roster = [(f"{team}-{position}{n}", position, team) for team in TEAMS
              for position, n in (("QB", 1), ("RB", 1), ("RB", 2), ("WR", 1), ("WR", 2), ("TE", 1))]
    skill = {player: rng.uniform(2, 12) for player, _, _ in roster}
    games, weeks = [], []
    for season in seasons:
        for week in range(1, WEEKS + 1):
            a, b, c, d = (TEAMS[i] for i in ROUNDS[week % 3])
            done = season < seasons[-1] or week <= played_through
            for home, away in ((a, b), (c, d)):
                games.append({
                    "game_id": f"{season}_{week}_{away}_{home}", "season": season, "week": week,
                    "kickoff": pd.Timestamp(season, 9, 1, 17) + pd.Timedelta(weeks=week),
                    "home_team": home, "away_team": away,
                    "home_score": 20.0 if done else np.nan, "away_score": 17.0 if done else np.nan,
                    "total_line": 40.0 + week, "spread_line": 3.0,
                })
                if not done:
                    continue
                for player, position, team in roster:
                    if team in (home, away):
                        catches, points = int(rng.integers(0, 8)), rng.normal(skill[player], 3)
                        weeks.append({
                            "player_id": player, "season": season, "week": week, "position": position, "team": team,
                            "opponent": away if team == home else home, "snap_pct": 80.0,
                            "attempts": 30 if position == "QB" else 0, "pass_yards": 0, "pass_tds": 0,
                            "interceptions": 0, "carries": 10 if position == "RB" else 0, "rush_yards": 0,
                            "rush_tds": 0, "targets": catches + 1, "receptions": catches, "rec_yards": 0,
                            "rec_tds": 0, "target_share": 10.0, "air_yards_share": 10.0, "base_points": points,
                            "expected_base_points": points + 1, "expected_receptions": float(catches),
                        })
    players = pd.DataFrame(roster, columns=["player_id", "position", "team"])
    players = players.assign(player_name=players.player_id, search_name=players.player_id.map(plain_name),
                             roster_status="ACT", last_season=seasons[-1])
    injuries = pd.DataFrame([
        {"player_id": "AAA-RB1", "season": season, "week": 2, "injury": "Ankle", "game_status": None,
         "practice": "Limited Participation in Practice"} for season in seasons
    ])
    return Sources(pd.DataFrame(weeks), pd.DataFrame(games), players, injuries)


def project(data, scoring="ppr"):
    return formula.run(data.weeks, data.games, data.players, scoring).projections


def one(projections, player_id, week):
    return projections[(projections.player_id == player_id) & (projections.week == week)].iloc[0]


def test_ridge_matches_least_squares_with_penalty_rows():
    rng = np.random.default_rng(0)
    x, y = rng.normal(5, [1, 10, 0.1], (40, 3)), rng.normal(size=40)
    z = (x - x.mean(axis=0)) / x.std(axis=0)
    expected = np.linalg.lstsq(
        np.vstack([z, np.sqrt(7.0) * np.eye(3)]), np.concatenate([y - y.mean(), np.zeros(3)]), rcond=None
    )[0]

    model = formula.fit_ridge(x, y, penalty=7.0)

    np.testing.assert_allclose(model.weights, expected)
    np.testing.assert_allclose(model.mean + model.contributions(x).sum(axis=1), y.mean() + z @ expected)


def test_a_later_game_never_changes_an_earlier_projection():
    data = league()
    before = project(data)
    changed = data.weeks.copy()
    late = (changed.season == 2024) & (changed.week >= 4)
    for column in ("base_points", "expected_base_points", "targets", "carries", "snap_pct"):
        changed.loc[late, column] = changed.loc[late, column] * 3 + 1
    data.weeks = changed
    after = project(data)

    def through(projections, week):
        return projections[projections.week <= week].reset_index(drop=True)

    assert_frame_equal(through(before, 4), through(after, 4))
    assert (one(before, "AAA-WR1", 5).points != one(after, "AAA-WR1", 5).points)


def test_features_use_only_earlier_weeks():
    data = league()
    rows = formula.build_features(data.weeks, data.games, data.weeks, "half")
    points = data.weeks.base_points + 0.5 * data.weeks.receptions
    mine = (data.weeks.player_id == "BBB-RB2") & (data.weeks.season == 2024)

    fourth = rows[(rows.player_id == "BBB-RB2") & (rows.season == 2024) & (rows.week == 4)].iloc[0]

    assert fourth.games == 3
    assert fourth.season_average == pytest.approx(points[mine & (data.weeks.week < 4)].mean())
    assert fourth.recent_points == pytest.approx(points[mine & data.weeks.week.isin([2, 3])].mean())


def test_a_week_without_a_line_is_projected_without_lines_only():
    data = league()
    data.games.loc[(data.games.season == 2024) & (data.games.week == 8), ["total_line", "spread_line"]] = np.nan
    projections = project(data)
    lined, unlined = one(projections, "AAA-WR1", 7), one(projections, "AAA-WR1", 8)

    assert set(lined.parts["lines"]) == {"scoring", "role", "opponent", "game"}
    assert np.isnan(unlined.points) and unlined.parts["lines"] is None
    assert np.isfinite(unlined.points_without_lines) and unlined.parts["no_lines"]["scoring"] != 0


def test_a_partly_played_week_does_not_count_as_zeros():
    data = league()
    last = (data.weeks.season == 2024) & (data.weeks.week == 6)
    home, away = data.games[(data.games.season == 2024) & (data.games.week == 6)].iloc[0][["home_team", "away_team"]]
    waiting = ~data.weeks.team.isin([home, away])
    average = data.weeks[(data.weeks.season == 2024) & (data.weeks.week < 6)].assign(
        points=lambda w: w.base_points + w.receptions).groupby("player_id").points.mean()

    not_listed = Sources(data.weeks[~(last & waiting)], data.games, data.players, data.injuries)
    # Snap counts are published before the statistics, so these rows arrive as zeros.
    zeros = data.weeks.copy()
    numbers = [c for c in zeros.select_dtypes("number") if c not in ("season", "week", "snap_pct")]
    zeros.loc[last & waiting, numbers] = 0
    only_snaps = Sources(zeros, data.games, data.players, data.injuries)

    for case in (not_listed, only_snaps):
        projections = project(case)
        for player in data.weeks[last & waiting].player_id:
            assert one(projections, player, 7).games == 5
            assert one(projections, player, 7).season_average == pytest.approx(average[player])
            assert one(projections, player, 6).games == 5  # still to play, so still projected
        assert one(projections, f"{home}-QB1", 7).games == 6


def test_missing_expected_points_are_skipped_not_zero():
    data = league()
    late = (data.weeks.season == 2024) & (data.weeks.week == 6)
    data.weeks.loc[late, ["expected_base_points", "expected_receptions"]] = 0.0
    rows = formula.build_features(data.weeks, data.games, formula._targets(data.weeks, data.games, data.players), "ppr")
    rows = rows[(rows.player_id == "AAA-RB1") & (rows.season == 2024)].set_index("week")

    assert rows.decayed_expected[7] == pytest.approx(rows.decayed_expected[6])
    assert rows.games[7] == 6


def test_no_games_this_season_uses_earlier_games_and_no_games_at_all_is_not_projected():
    data = league()
    data.weeks = data.weeks[~((data.weeks.player_id == "AAA-TE1") & (data.weeks.season == 2024))]
    data.weeks = data.weeks[data.weeks.player_id != "BBB-TE1"]
    projections = project(data)

    returning = one(projections, "AAA-TE1", 7)
    assert returning.games == 0 and returning.season_average > 0
    assert "BBB-TE1" not in set(projections.player_id)


def test_who_is_projected():
    data = league()
    data.weeks = data.weeks[~((data.weeks.player_id == "AAA-TE1") & (data.weeks.season == 2024) & (data.weeks.week == 3))]
    data.players.loc[data.players.player_id == "BBB-TE1", "last_season"] = 2022
    data.players.loc[data.players.player_id == "CCC-TE1", "last_season"] = 2023
    projections = project(data)

    assert set(projections.season) == {2024}
    assert "AAA-TE1" not in set(projections[projections.week == 3].player_id)  # sat out a played week
    upcoming = set(projections[projections.week == 7].player_id)
    assert "AAA-TE1" in upcoming and "CCC-TE1" in upcoming and "BBB-TE1" not in upcoming
    assert not projections.duplicated(["player_id", "week"]).any()


def test_accuracy_counts_pairs_in_the_seasons_after_the_second():
    accuracy = formula.run(*_frames(league()), "ppr").accuracy

    assert accuracy["seasons"] == [2024] and list(accuracy["by_season"]) == ["2024"]
    # Weeks 4 to 6: 4 QB, 8 RB, 8 WR and 4 TE a week make 6 + 28 + 28 + 6 pairs.
    assert accuracy["pairs"] == 3 * 68
    assert 0 < accuracy["close_pairs"] < accuracy["pairs"]


def test_accuracy_rates():
    pairs = pd.DataFrame({
        "season": 2024,
        "actual": [5.0, -5.0, 5.0, 5.0],
        "points": [0.5, -0.5, -2.0, 7.0],
        "season_average": [1.0, 1.0, 0.0, 9.0],
    })
    accuracy = formula._accuracy(pairs)

    assert accuracy["formula"] == 75.0
    assert accuracy["close_pairs"] == 3
    assert accuracy["average_close"] == 50.0  # right, wrong, and one tie worth half
    assert accuracy["labels"] == {"Toss-up": 100.0, "Lean": 0.0, "Good": None, "Strong": 100.0}


def ranked_rows(position="QB", week=10, count=2):
    """Players whose season averages are 100, 99 and so on, all with a different result."""
    average = 100.0 - np.arange(count)
    return pd.DataFrame({"season": 2024, "week": week, "position": position, "games": 5, "season_average": average,
                         "actual": average * 2, "points": average, "points_without_lines": average})


@pytest.mark.parametrize("position,relevant", [("QB", 24), ("RB", 40), ("WR", 50), ("TE", 20)])
def test_only_players_who_get_started_are_tested(position, relevant):
    pairs = formula._pairs(ranked_rows(position, count=relevant + 5))

    assert len(pairs) == relevant * (relevant - 1) / 2
    assert pairs.season_average.abs().max() == relevant - 1  # the lowest averages are the ones left out


def test_week_18_is_not_tested():
    pairs = formula._pairs(pd.concat([ranked_rows(week=17), ranked_rows(week=18, count=3)], ignore_index=True))

    assert len(pairs) == 1


def test_week_18_is_not_trained_on():
    rng = np.random.default_rng(2)
    past = [ranked_rows(week=week, count=10) for week in (17, 18)]
    rows = pd.concat([*past, ranked_rows().assign(season=2025)], ignore_index=True)
    rows["home"] = rng.normal(size=len(rows))

    def predict(week=None):
        changed = rows.assign(actual=rows.actual.where(rows.week != week, rows.home * 50))
        return formula._predict(changed, 2025, {"game": ["home"]}, 1.0).points.tolist()

    assert predict(18) == predict()
    assert predict(17) != predict()


def test_before_the_first_game_everyone_with_an_earlier_game_is_projected():
    data = league(played_through=0)
    data.players = data.players.assign(last_season=2023)
    result = formula.run(*_frames(data), "ppr")
    first = result.projections[result.projections.week == 1]

    assert set(first.player_id) == set(data.players.player_id)
    assert (first.games == 0).all() and first.points.notna().all()
    assert result.accuracy["pairs"] == 0 and result.accuracy["by_season"] == {}


def test_a_season_nobody_has_an_earlier_game_for_is_a_clear_error():
    data = league(played_through=0)
    data.players = data.players.assign(last_season=2022)
    with pytest.raises(formula.NotEnoughData, match="Load 2023 too"):
        formula.run(*_frames(data), "ppr")


@pytest.mark.parametrize("gap,label", [
    (0, "Toss-up"), (0.99, "Toss-up"), (1, "Lean"), (-3.99, "Lean"), (4, "Good"), (6, "Strong"), (40, "Strong"),
])
def test_labels(gap, label):
    assert formula.label_for(gap) == label


def test_too_few_seasons_is_a_clear_error():
    with pytest.raises(formula.NotEnoughData, match="three seasons"):
        formula.run(*_frames(league(seasons=(2023, 2024))), "ppr")


def _frames(data):
    return data.weeks, data.games, data.players
