import json
from datetime import date, datetime, timedelta
from types import SimpleNamespace

import httpx
import pandas as pd
import pytest

from src.db.models import (
    AiUsage, FantasyFormula, FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyQuestion,
    FantasyVenue, FantasyWeek,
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


def test_venues_are_replaced_with_their_season(db):
    data = league()
    data.venues = pd.DataFrame([{"game_id": "g", "season": 2024, "stadium_id": "CIN00", "roof": None}])
    for _ in range(2):
        ingest.save(db, data)
        assert [(row.game_id, row.stadium_id, row.roof) for row in db.query(FantasyVenue)] == [("g", "CIN00", None)]
    data.venues = data.venues.iloc[:0]
    ingest.save(db, data)
    assert db.query(FantasyVenue).count() == 0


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
    broken.injuries = pd.concat([broken.injuries] * 2)  # duplicate keys, so it fails after the old rows are deleted
    with pytest.raises(Exception, match="fantasy_injuries.player_id"):
        ingest.save(db, broken)

    assert contents(db) == before


@pytest.mark.parametrize("part,what", [("weeks", "statistics"), ("injuries", "injury reports")])
@pytest.mark.parametrize("seasons,named", [((2024,), "2024"), ((2022, 2023, 2024), "2022, 2023, 2024")])
def test_stored_rows_are_never_replaced_by_an_empty_download(db, part, what, seasons, named):
    data = league()
    ingest.save(db, data)
    before = contents(db)
    frame = getattr(data, part)
    setattr(data, part, frame[~frame.season.isin(seasons)])
    with pytest.raises(formula.NotEnoughData, match=f"no {what} for {named}, "):
        ingest.save(db, data)

    assert contents(db) == before


def test_snaps_without_any_statistics_do_not_replace_stored_rows(db):
    data = league()
    ingest.save(db, data)
    before = contents(db)
    data.weeks.loc[data.weeks.season == 2024, ["attempts", "carries"]] = 0  # how a missing statistics file looks
    with pytest.raises(formula.NotEnoughData, match="no statistics for 2024"):
        ingest.save(db, data)

    assert contents(db) == before


def test_a_download_that_lost_a_stored_week_is_refused(db):
    data = league()
    ingest.save(db, data)
    before = contents(db)
    last = data.weeks[data.weeks.season == 2024].week.max()
    data.weeks = data.weeks[(data.weeks.season != 2024) | (data.weeks.week != last)]
    with pytest.raises(formula.NotEnoughData, match=f"week {last} of 2024"):
        ingest.save(db, data)

    assert contents(db) == before


def test_a_first_load_without_any_statistics_is_refused(db):
    data = league()
    with pytest.raises(formula.NotEnoughData):
        ingest.save(db, Sources(data.weeks.iloc[:0], data.games, data.players, data.injuries))

    assert db.query(FantasyGame).count() == 0


def next_season(played_through):
    """A download of 2024 alone, in which one player has moved to another team since 2023."""
    data = league(seasons=(2021, 2022, 2023, 2024), played_through=played_through)
    data.players = data.players.assign(position=None, last_season=None)
    data.players.loc[data.players.player_id == "AAA-WR1", "team"] = "BBB"
    data.players.loc[len(data.players)] = {"player_id": "NEW", "player_name": "New", "search_name": "new"}
    return Sources(data.weeks[data.weeks.season == 2024], data.games[data.games.season == 2024], data.players,
                   data.injuries[data.injuries.season == (2024 if played_through else 0)])


def test_a_season_can_be_added_before_its_first_game(db):
    ingest.save(db, league(seasons=(2021, 2022, 2023), played_through=8))
    ingest.save(db, next_season(played_through=0))

    first = db.query(FantasyProjection).filter_by(season=2024, week=1, scoring="ppr").all()
    assert {row.player_id for row in first} == {row.player_id for row in db.query(FantasyWeek)}
    assert {row.games for row in first} == {0}
    assert {row.season for row in db.query(FantasyProjection)} == {2024}
    moved = db.get(FantasyPlayer, "AAA-WR1")
    assert (moved.team, moved.position, moved.last_season) == ("BBB", "WR", 2023)
    assert db.get(FantasyPlayer, "NEW") is None  # nobody without a game is listed

    ingest.save(db, next_season(played_through=1))
    assert {row.games for row in db.query(FantasyProjection).filter_by(week=2)} == {1}


def test_old_usage_counts_are_deleted(db):
    today = date.today()
    for age in (0, 6, 9):
        db.add(AiUsage(day=today - timedelta(days=age), kind="question", visitor="v", count=1))
    db.commit()
    ingest.save(db, league())

    assert {(today - row.day).days for row in db.query(AiUsage)} == {0, 6}


def test_old_questions_are_deleted(db):
    for age in (0, 89, 91):
        db.add(FantasyQuestion(question=f"{age} days ago", created_at=datetime.utcnow() - timedelta(days=age)))
    db.commit()
    ingest.save(db, league())

    assert {row.question for row in db.query(FantasyQuestion)} == {"0 days ago", "89 days ago"}


def test_a_second_load_on_postgresql_is_turned_away():
    busy = SimpleNamespace(
        get_bind=lambda: SimpleNamespace(dialect=SimpleNamespace(name="postgresql")), scalar=lambda query: False,
        rollback=lambda: None,
    )
    with pytest.raises(ingest.AlreadyRunning, match="Another load is running"):
        ingest.save(busy, league())


@pytest.fixture
def command(monkeypatch, session_factory):
    monkeypatch.setattr(ingest, "init_db", lambda: None)
    monkeypatch.setattr(ingest, "SessionLocal", session_factory)

    def run(load, argv=()):
        monkeypatch.setattr(ingest.sources, "load", load)
        ingest.main(list(argv))

    return run


def test_a_failed_download_exits_with_a_message(command, db):
    def missing(seasons, now):
        request = httpx.Request("GET", "https://example.com/stats_2030.parquet")
        raise httpx.HTTPStatusError("404", request=request, response=httpx.Response(404, request=request))

    with pytest.raises(SystemExit, match="status 404.*stats_2030"):
        command(missing, ["2030"])


def test_one_season_on_an_empty_database_exits_with_a_message(command, db):
    with pytest.raises(SystemExit, match="Load earlier seasons"):
        command(lambda seasons, now: only(league(), seasons[0]), ["2024"])

    assert db.query(FantasyWeek).count() == 0


def test_the_command_passes_on_the_seasons_it_is_given(command, db):
    asked = []
    for argv in ([], ["2026", "2025", "2026"]):
        command(lambda seasons, now: asked.append(seasons) or league(), argv)

    assert asked == [[], [2025, 2026]]
    assert db.query(FantasyProjection).count() > 0
