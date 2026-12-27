import io
from datetime import datetime

import httpx
import numpy as np
import pandas as pd
import pytest

from src.fantasy import sources

SEASONS = (2021, 2022, 2023, 2024, 2025, 2026, 2027)
PLAYERS = pd.DataFrame([
    {"gsis_id": "QB1", "pfr_id": "qb1", "display_name": "Quinn Back", "latest_team": "CIN", "status": "ACT"},
    {"gsis_id": "FB1", "pfr_id": "fb1", "display_name": "Full Back Jr.", "latest_team": "CIN", "status": "ACT"},
    {"gsis_id": "OLD", "pfr_id": "old", "display_name": "Old Receiver", "latest_team": "BAL", "status": "RET"},
])


def snap(pfr_id, position, season=2026, week=1, **overrides):
    return {"pfr_player_id": pfr_id, "season": season, "week": week, "game_type": "REG", "position": position,
            "team": "CIN", "opponent": "BAL", "offense_snaps": 40, "offense_pct": 0.5, **overrides}


def stat(player_id, season=2026, week=1, **values):
    blank = dict.fromkeys([*sources.STATS, *sources.OTHER_POINTS, *sources.SHARES], 0)
    return {"player_id": player_id, "season": season, "week": week, "season_type": "REG", **blank, **values}


def expect(player_id, points, catches, season=2026, week=1):
    # This source has the season as text and the week as a float.
    return {"player_id": player_id, "season": str(season), "week": float(week),
            "total_fantasy_points_exp": points, "receptions_exp": catches}


def test_every_scoring_term():
    weeks = sources.tidy_weeks(
        pd.DataFrame([snap("qb1", "QB")]),
        pd.DataFrame([stat(
            "QB1", attempts=30, passing_yards=250, passing_tds=2, passing_interceptions=1, carries=5, rushing_yards=40,
            rushing_tds=1, targets=4, receptions=3, receiving_yards=30, receiving_tds=1, passing_2pt_conversions=1,
            rushing_2pt_conversions=2, receiving_2pt_conversions=3, special_teams_tds=1, fumbles_lost_total=1,
            target_share=0.25, air_yards_share=0.4,
        )]),
        pd.DataFrame([expect("QB1", 20.5, 2.5)]), PLAYERS,
    )
    row = weeks.iloc[0]

    # 250 / 25 + 2 * 4 - 2 for the interception = 16; (40 + 30) / 10 + 2 * 6 = 19;
    # six conversions = 12; special teams touchdown = 6; lost fumble = -2. Catches are counted per format.
    assert row.base_points == pytest.approx(16 + 19 + 12 + 6 - 2)
    assert (row.interceptions, row.receptions, row.rec_yards) == (1, 3, 30)
    assert (row.target_share, row.air_yards_share, row.snap_pct) == (25, 40, 50)
    # The source counts a point per catch, which is taken out here.
    assert (row.expected_base_points, row.expected_receptions) == (18, 2.5)


def test_who_gets_a_row():
    weeks = sources.tidy_weeks(
        pd.DataFrame([
            snap("fb1", "FB"), snap("qb1", "QB", offense_snaps=0), snap("old", "T"), snap("unknown", "WR"),
            snap("fb1", "FB", week=20, game_type="WC"),
        ]),
        pd.DataFrame([stat("QB1", passing_yards=300)]), pd.DataFrame([expect("QB1", 9, 0)]), PLAYERS,
    )

    assert weeks[["player_id", "position", "week"]].values.tolist() == [["FB1", "RB", 1]]
    assert weeks.iloc[0][["base_points", "expected_base_points", "target_share", "carries"]].tolist() == [0, 0, 0, 0]


def test_kickoffs_are_in_utc():
    games = sources.tidy_games(schedule(), [2026])

    assert games.kickoff.tolist()[:2] == [datetime(2026, 9, 11, 0, 20), datetime(2026, 9, 13, 17)]


def test_home_games_get_a_venue_with_its_roof():
    games = pd.concat([schedule(seasons=(2026,))] * 3, ignore_index=True)
    games["game_id"] = list("abcdef")
    games["roof"] = ["outdoors", "open", "dome", "closed", None, "outdoors"]
    games.loc[5, "location"] = "Neutral"
    venues = sources.tidy_venues(games, [2026])
    assert venues.game_id.tolist() == list("abcde") and venues.roof.tolist()[:4] == ["outdoors", "open", "dome", "closed"]
    assert venues.roof.isna().tolist()[4]
    assert sources.tidy_venues(games, [2025]).empty


def schedule(finished=(), seasons=SEASONS):
    """Two games in week 1 of each season. `finished` are the ids of games in 2027 with a score."""
    rows = []
    for season in seasons:
        for number, (day, hour) in enumerate((("10", "20:20"), ("13", "13:00")), 1):
            game_id = f"{season}_{number}"
            rows.append({
                "game_id": game_id, "season": season, "week": 1, "game_type": "REG", "gameday": f"{season}-09-{day}",
                "gametime": hour, "home_team": "CIN", "away_team": "BAL", "total_line": 45.0, "spread_line": 3.0,
                "roof": "outdoors", "location": "Home", "stadium_id": "CIN00",
                "home_score": 20.0 if season < 2027 or game_id in finished else np.nan, "away_score": np.nan,
            })
    return pd.DataFrame(rows)


@pytest.fixture
def load():
    """Runs sources.load against fake files. `missing` are parts of file names that return 404."""
    def run(seasons, now, missing=("2027",), games=None):
        files = {"games": schedule() if games is None else games, "players": PLAYERS}
        for season in SEASONS:
            files[f"snap_counts_{season}"] = pd.DataFrame([snap("qb1", "QB", season)])
            files[f"stats_player_week_{season}"] = pd.DataFrame([stat("QB1", season, attempts=9, passing_yards=100)])
            files[f"ep_weekly_{season}"] = pd.DataFrame([expect("QB1", 9.0, 0.0, season)])
            files[f"injuries_{season}"] = pd.DataFrame([{
                "gsis_id": "QB1", "season": season, "week": 1, "game_type": "REG", "report_primary_injury": "Ankle",
                "practice_primary_injury": None, "report_status": None, "practice_status": None,
            }])

        def respond(request):
            name = request.url.path.rsplit("/", 1)[1].removesuffix(".parquet")
            if any(part in name for part in missing):
                return httpx.Response(404)
            body = io.BytesIO()
            files[name].to_parquet(body)
            return httpx.Response(200, content=body.getvalue())

        return sources.load(seasons, now, transport=httpx.MockTransport(respond))

    return run


@pytest.mark.parametrize("now,newest", [
    (datetime(2027, 5, 20), 2026), (datetime(2027, 7, 15), 2026), (datetime(2027, 8, 27), 2026),
    (datetime(2027, 8, 28, 1), 2027), (datetime(2027, 9, 9), 2027), (datetime(2028, 2, 1), 2027),
])
def test_the_new_season_is_added_two_weeks_before_its_first_game(load, now, newest):
    data = load([], now, missing=())

    expected = set(range(2022, newest + 1))
    assert set(data.games.season) == set(data.weeks.season) == set(data.injuries.season) == expected


def test_a_season_without_files_is_empty_before_it_starts(load):
    data = load([], datetime(2027, 9, 1))
    assert set(data.games.season) == {2022, 2023, 2024, 2025, 2026, 2027}
    assert set(data.weeks.season) == set(data.injuries.season) == {2022, 2023, 2024, 2025, 2026}
    assert data.weeks.base_points.tolist() == [4.0] * 5

    alone = load([2027], datetime(2027, 6, 1))
    assert len(alone.games) == 2 and alone.weeks.empty and alone.injuries.empty
    assert list(alone.weeks.columns) == list(data.weeks.columns)
    # Everyone's current team is still there, for players stored by an earlier load.
    assert alone.players.set_index("player_id").team.to_dict() == {"QB1": "CIN", "FB1": "CIN", "OLD": "BAL"}


@pytest.mark.parametrize("kind", ["snap_counts", "stats_player_week", "ep_weekly", "injuries"])
def test_a_missing_file_is_an_error_once_it_should_be_there(load, kind):
    opener = schedule(finished=["2027_1"])  # kicked off on 11 September, 00:20 UTC
    load([], datetime(2027, 9, 15), missing=[f"{kind}_2027"], games=opener)
    with pytest.raises(httpx.HTTPStatusError, match=f"{kind}_2027"):
        load([], datetime(2027, 9, 17), missing=[f"{kind}_2027"], games=opener)
    # Before the new season has any files, the last one still has to have all of its own.
    with pytest.raises(httpx.HTTPStatusError, match=f"{kind}_2026"):
        load([], datetime(2027, 9, 1), missing=["2027", f"{kind}_2026"])


def test_only_the_newest_season_can_be_without_files(load):
    unscored = schedule().assign(home_score=np.nan)
    with pytest.raises(httpx.HTTPStatusError, match="2026"):
        load([], datetime(2027, 9, 1), missing=["2026", "2027"], games=unscored)


def test_other_download_errors_are_never_taken_for_an_unplayed_season():
    def respond(request):
        if "2027" in request.url.path:
            return httpx.Response(503)
        body = io.BytesIO()
        (PLAYERS if "players.parquet" in request.url.path else schedule(seasons=[2027])).to_parquet(body)
        return httpx.Response(200, content=body.getvalue())

    with pytest.raises(httpx.HTTPStatusError, match="503"):
        sources.load([2027], datetime(2027, 9, 1), transport=httpx.MockTransport(respond))


def test_a_season_that_is_not_scheduled_is_a_clear_error(load):
    with pytest.raises(sources.NotPublished, match="no games for 2030"):
        load([2026, 2030], datetime(2027, 6, 1))
