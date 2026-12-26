from src.analytics.matchups import simulate_coverage_matchups
from src.analytics.metrics import (
    available_seasons,
    calculate_qb_pressure_profile,
    calculate_receiver_efficiency,
    find_player_record,
)
from src.db.models import NGSPassingMetric, NGSRecipientMetric
from tests.conftest import passer, receiver


def test_receivers_come_only_from_the_selected_season(two_seasons):
    rows = calculate_receiver_efficiency(db=two_seasons, season=2024)

    assert {(r["player_id"], r["season"], r["separation"]) for r in rows} == {
        ("wr1", 2024, 2.0), ("wr2", 2024, 3.0),
    }
    assert len(rows) == 2


def test_qbs_come_only_from_the_selected_season(two_seasons):
    rows = calculate_qb_pressure_profile(db=two_seasons, season=2024)

    assert [(r["player_id"], r["season"], r["passer_rating"]) for r in rows] == [("qb1", 2024, 80.0)]


def test_season_defaults_to_the_latest_loaded(two_seasons):
    assert [r["season"] for r in calculate_receiver_efficiency(db=two_seasons)] == [2025]
    assert [r["season"] for r in calculate_qb_pressure_profile(db=two_seasons)] == [2025]


def test_season_with_only_weekly_rows_is_not_hidden_by_another_seasons_totals(db):
    db.add_all([
        receiver("wr1", 2024), receiver("wr1", 2025, week=1),
        passer("qb1", 2024), passer("qb1", 2025, week=1),
    ])
    db.commit()

    assert [r["week"] for r in calculate_receiver_efficiency(db=db, season=2025)] == [1]
    assert [r["week"] for r in calculate_qb_pressure_profile(db=db, season=2025)] == [1]


def test_available_seasons_are_newest_first(two_seasons):
    assert available_seasons(two_seasons) == [2025, 2024]


def test_empty_database_has_no_seasons_or_players(db):
    assert available_seasons(db) == []
    assert calculate_receiver_efficiency(db=db) == []
    assert calculate_qb_pressure_profile(db=db) == []


def test_matchup_simulation_uses_the_selected_season(two_seasons):
    assert simulate_coverage_matchups("wr1", two_seasons, season=2024)["baseline_separation"] == 2.0
    assert simulate_coverage_matchups("wr1", two_seasons, season=2025)["baseline_separation"] == 4.0
    assert "error" in simulate_coverage_matchups("wr2", two_seasons, season=2025)


def test_low_volume_receiver_falls_back_to_the_selected_seasons_total(db):
    db.add_all([
        receiver("wr3", 2024, avg_separation=1.0, targets=2),
        receiver("wr3", 2025, week=4, avg_separation=9.0, targets=2),
        receiver("wr3", 2025, avg_separation=2.5, targets=2),
    ])
    db.commit()

    assert simulate_coverage_matchups("wr3", db, season=2025)["baseline_separation"] == 2.5


def test_a_player_without_a_season_total_gets_the_average_of_the_weeks(db):
    db.add_all([
        receiver("wr3", 2025, week=1, team="CIN", avg_separation=6.0, avg_cushion=None, targets=1, receptions=1, yards=10, tds=0),
        receiver("wr3", 2025, week=4, team="CLE", avg_separation=2.0, avg_cushion=5.0, targets=3, receptions=2, yards=30, tds=1),
        receiver("wr3", 2025, week=19, team="BUF", avg_separation=9.0, targets=50),  # playoffs
        receiver("wr3", 2024, week=1, avg_separation=9.0, targets=50),
        passer("qb2", 2025, week=2, passer_rating=60.0, attempts=10, completions=5),
        passer("qb2", 2025, week=3, passer_rating=90.0, attempts=20, completions=15),
    ])
    db.commit()
    record = find_player_record(db, NGSRecipientMetric, "wr3")
    qb = find_player_record(db, NGSPassingMetric, "qb2", 2025)

    assert (record.player_id, record.player_name, record.team, record.season, record.week) == ("wr3", "WR wr3", "CLE", 2025, 0)
    assert (record.avg_separation, record.avg_cushion) == (3.0, 5.0)  # (6 * 1 + 2 * 3) / 4; a missing value isn't a zero
    assert (record.targets, record.receptions, record.yards, record.tds) == (4, 3, 40, 1)
    assert (qb.passer_rating, qb.attempts, qb.completions) == (80.0, 30, 20)
    db.commit()
    assert db.query(NGSRecipientMetric).count() == 4  # the average is not saved


def test_the_playoffs_alone_are_not_a_season(db):
    db.add(receiver("wr3", 2025, week=19))
    db.commit()

    assert find_player_record(db, NGSRecipientMetric, "wr3", 2025) is None
