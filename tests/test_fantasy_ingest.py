import json
from datetime import date, timedelta

import httpx
import pytest

from src.db.models import (
    AiUsage, FantasyFormula, FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyWeek,
)
from src.fantasy import formula, ingest
from src.fantasy.sources import Sources
from tests.test_fantasy_formula import league

TABLES = (FantasyPlayer, FantasyWeek, FantasyGame, FantasyInjury, FantasyProjection, FantasyFormula)


def only(data, season):
    """What a download of one season returns: only the players who played in it."""
    weeks = data.weeks[data.weeks.season == season]
    return Sources(
        weeks, data.games[data.games.season == season],
        data.players[data.players.player_id.isin(weeks.player_id)].assign(last_season=season),
        data.injuries[data.injuries.season == season],
    )


def contents(db):
    db.expire_all()
    return {
        table.__tablename__: sorted(
            json.dumps({c.name: getattr(row, c.name) for c in table.__table__.columns if c.name != "updated_at"},
                       default=str, sort_keys=True)
            for row in db.query(table)
        )
        for table in TABLES
    }


def test_reloading_replaces_rows_instead_of_adding_them(db):
    data = league()
    ingest.save(db, data)
    first = contents(db)
    ingest.save(db, data)

    assert contents(db) == first
    assert len(first["fantasy_weeks"]) == len(data.weeks)
    assert {row.scoring for row in db.query(FantasyProjection)} == {"ppr", "half", "standard"}
    assert db.query(FantasyFormula).count() == 3


def test_missing_values_are_saved_as_null(db):
    data = league()
    data.games.loc[data.games.week == 8, ["total_line", "spread_line"]] = None
    ingest.save(db, data)

    game = db.query(FantasyGame).filter_by(season=2024, week=8).first()
    assert (game.home_score, game.total_line) == (None, None)
    assert db.query(FantasyGame).filter_by(season=2024, week=1).first().home_score == 20
    assert {row.points for row in db.query(FantasyProjection).filter_by(week=8)} == {None}
    assert db.query(FantasyInjury).first().game_status is None


def test_an_injury_longer_than_the_column_is_cut(db):
    data = league()
    data.injuries["injury"] = "x" * 154  # the longest in the real data; PostgreSQL refuses it
    ingest.save(db, data)

    assert len(db.query(FantasyInjury).first().injury) == 100


def test_refreshing_one_season_trains_on_the_stored_ones(db):
    data = league()
    ingest.save(db, league(played_through=5))
    stale = contents(db)["fantasy_projections"]
    ingest.save(db, only(data, 2024))
    refreshed = contents(db)

    assert refreshed["fantasy_projections"] != stale
    db.query(FantasyWeek).delete()
    ingest.save(db, data)
    assert contents(db) == refreshed


def test_refreshing_one_season_keeps_players_who_only_played_earlier(db):
    data = league()
    data.weeks = data.weeks[~((data.weeks.player_id == "AAA-TE1") & (data.weeks.season == 2024))]
    data.players.loc[data.players.player_id == "AAA-TE1", "last_season"] = 2023
    ingest.save(db, data)
    ingest.save(db, only(data, 2024))

    assert db.get(FantasyPlayer, "AAA-TE1").last_season == 2023
    assert db.get(FantasyPlayer, "AAA-RB1").last_season == 2024


def test_reloading_an_old_season_does_not_move_players_back(db):
    data = league()
    ingest.save(db, data)
    ingest.save(db, only(data, 2022))

    assert {player.last_season for player in db.query(FantasyPlayer)} == {2024}


def test_a_failing_save_leaves_the_old_rows(db):
    ingest.save(db, league(played_through=5))
    before = contents(db)
    broken = league()
    broken.injuries["season"] = 2024  # duplicate keys, so it fails after the old rows are deleted
    with pytest.raises(Exception, match="fantasy_injuries.player_id"):
        ingest.save(db, broken)

    assert contents(db) == before


def test_an_empty_download_changes_nothing(db):
    data = league()
    ingest.save(db, data)
    before = contents(db)
    with pytest.raises(formula.NotEnoughData):
        ingest.save(db, Sources(data.weeks.iloc[:0], data.games, data.players, data.injuries))

    assert contents(db) == before


def test_old_usage_counts_are_deleted(db):
    today = date.today()
    for age in (0, 6, 9):
        db.add(AiUsage(day=today - timedelta(days=age), kind="question", visitor="v", count=1))
    db.commit()
    ingest.save(db, league())

    assert {(today - row.day).days for row in db.query(AiUsage)} == {0, 6}


@pytest.fixture
def command(monkeypatch, session_factory):
    monkeypatch.setattr(ingest, "init_db", lambda: None)
    monkeypatch.setattr(ingest, "SessionLocal", session_factory)

    def run(load, argv=()):
        monkeypatch.setattr(ingest.sources, "load", load)
        ingest.main(list(argv))

    return run


def test_a_failed_download_exits_with_a_message(command, db):
    def missing(seasons):
        request = httpx.Request("GET", "https://example.com/stats_2030.parquet")
        raise httpx.HTTPStatusError("404", request=request, response=httpx.Response(404, request=request))

    with pytest.raises(SystemExit, match="status 404.*stats_2030"):
        command(missing, ["2030"])


def test_one_season_on_an_empty_database_exits_with_a_message(command, db):
    with pytest.raises(SystemExit, match="Load earlier seasons"):
        command(lambda seasons: only(league(), seasons[0]), ["2024"])

    assert db.query(FantasyWeek).count() == 0


def test_the_command_loads_the_default_seasons(command, db):
    asked = []
    command(lambda seasons: asked.extend(seasons) or league())

    assert asked == [2022, 2023, 2024, 2025, 2026]
    assert db.query(FantasyProjection).count() > 0
