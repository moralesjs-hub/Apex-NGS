import pandas as pd
import pytest

from src.db.models import NGSPassingMetric, NGSRecipientMetric
from src.ingestion import ngs_loader


@pytest.fixture
def source(monkeypatch):
    """Stands in for the nflverse download: serves 2024 to 2026 only."""

    def fake_import(stat_type, years):
        rows = [
            {"player_gsis_id": "p1", "player_display_name": "Player One", "team_abbr": "CIN",
             "season": season, "week": 0, "targets": 50, "attempts": 50}
            for season in years if season in (2024, 2025, 2026)
        ]
        return pd.DataFrame(rows)

    monkeypatch.setattr(ngs_loader.nfl, "import_ngs_data", fake_import)


def loaded_seasons(db, model):
    return sorted(season for (season,) in db.query(model.season))


def test_ingest_seasons_loads_each_requested_season(db, source):
    ngs_loader.ingest_seasons([2024, 2025], db=db)

    assert loaded_seasons(db, NGSRecipientMetric) == [2024, 2025]
    assert loaded_seasons(db, NGSPassingMetric) == [2024, 2025]


def test_reingesting_a_season_replaces_only_that_season(db, source):
    ngs_loader.ingest_seasons([2024, 2025], db=db)
    ngs_loader.ingest_seasons([2025], db=db)

    assert loaded_seasons(db, NGSRecipientMetric) == [2024, 2025]


def test_season_without_source_data_does_not_stop_the_others(db, source):
    ngs_loader.ingest_seasons([2030, 2026], db=db)

    assert loaded_seasons(db, NGSRecipientMetric) == [2026]


def test_command_line_defaults_to_2024_through_2026():
    assert ngs_loader.parse_seasons([]) == [2024, 2025, 2026]


def test_command_line_accepts_specific_seasons():
    assert ngs_loader.parse_seasons(["2026"]) == [2026]


def serve(monkeypatch, *rows):
    """Serves these (player, season, week, team, volume) rows as both the receiving and the passing data."""
    columns = ["player_gsis_id", "season", "week", "team_abbr", "targets", "attempts"]
    data = pd.DataFrame([(*row, row[-1]) for row in rows], columns=columns)
    monkeypatch.setattr(ngs_loader.nfl, "import_ngs_data", lambda stat_type, years: data[data["season"].isin(years)])


def teams(db, model, week=0):
    return dict(db.query(model.player_id, model.team).filter(model.week == week).all())


@pytest.mark.parametrize("model", [NGSRecipientMetric, NGSPassingMetric])
def test_a_season_total_gets_the_team_with_the_most_volume(db, monkeypatch, model):
    serve(
        monkeypatch,
        ("traded", 2024, 0, "MIN", 60), ("traded", 2024, 1, "NYG", 20), ("traded", 2024, 2, "NYG", 15),
        ("traded", 2024, 3, "MIN", 25),
        ("tied", 2024, 0, "NO", 40), ("tied", 2024, 1, "NO", 20), ("tied", 2024, 9, "SEA", 20),
        ("playoffs", 2024, 0, "BUF", 50), ("playoffs", 2024, 18, "CLE", 10), ("playoffs", 2024, 19, "BUF", 40),
        ("no weeks", 2024, 0, "DAL", 5),
    )
    ngs_loader.ingest_seasons([2024], db=db)

    assert teams(db, model) == {"traded": "NYG", "tied": "SEA", "playoffs": "CLE", "no weeks": "DAL"}
    assert teams(db, model, week=3) == {"traded": "MIN"}  # weeks keep their own team


@pytest.mark.parametrize("model", [NGSRecipientMetric, NGSPassingMetric])
def test_the_rams_have_one_code_in_every_season(db, monkeypatch, model):
    serve(monkeypatch, ("a", 2024, 0, "LAR", 20), ("a", 2024, 1, "LAR", 20), ("b", 2024, 0, "LAR", 5))
    ngs_loader.ingest_seasons([2024], db=db)

    assert {team for (team,) in db.query(model.team)} == {"LA"}
