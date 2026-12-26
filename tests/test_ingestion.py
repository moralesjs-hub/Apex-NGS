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
