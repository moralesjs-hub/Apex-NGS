"""Loads the figures of the positions that the receiving and passing tables don't cover: python -m src.ingestion.player_stats [seasons]

Sources, all from nflverse: box scores, Next Gen Stats rushing, snap counts, and Pro Football Reference's charting of
defenders, which counts pressures and what each one allows in coverage. Offensive linemen and long snappers are left out,
because nobody publishes figures about their play.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from enum import Enum
from typing import Any, Dict, List, Optional, Sequence

import httpx
import pandas as pd
from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from src.analytics.metrics import LAST_REGULAR_WEEK, main_team
from src.db.models import PlayerStat
from src.db.session import SessionLocal, init_db
from src.fantasy.sources import NFLVERSE, download

FIRST_SEASON = 2024
LOCK = 20260912  # any number no other program uses for an advisory lock on this database


class Position(str, Enum):
    RB = "rb"
    EDGE = "edge"
    DT = "dt"
    LB = "lb"
    CB = "cb"
    S = "s"
    K = "k"
    P = "p"


FRONT = (Position.EDGE, Position.DT, Position.LB)
# Next Gen Stats says where a player really lines up. Box scores list the same edge rushers as ends or as linebackers.
LINES_UP = {
    "EDGE": Position.EDGE, "INTERIOR_LINE": Position.DT, "MLB": Position.LB, "OLB": Position.LB,
    "CB": Position.CB, "SLOT_CB": Position.CB, "SAFETY": Position.S,
}
# For a player whom Next Gen Stats doesn't list, the position in the snap counts.
LISTED = {
    "DE": Position.EDGE, "DT": Position.DT, "NT": Position.DT, "DL": Position.DT, "LB": Position.LB,
    "CB": Position.CB, "DB": Position.CB, "S": Position.S,
}
# What a player needs for each week of the season so far, so that a few lucky plays don't top a list.
SNAPS_A_WEEK, TARGETS_A_WEEK, KICKS_A_WEEK, PUNTS_A_WEEK = 12, 1, 0.5, 1

FILES = {
    "stats": f"{NFLVERSE}/stats_player/stats_player_week_{{}}.parquet",
    "snaps": f"{NFLVERSE}/snap_counts/snap_counts_{{}}.parquet",
    "charting": f"{NFLVERSE}/pfr_advstats/advstats_week_def_{{}}.parquet",
    "rushing": f"{NFLVERSE}/nextgen_stats/ngs_rushing.parquet",
    "players": f"{NFLVERSE}/players/players.parquet",
}
GAME = ["player_id", "week"]
FAR = ["fg_made_50_59", "fg_made_60_"]
DISTANCES = ["fg_made_distance", "fg_missed_distance", "fg_blocked_distance"]


class NotPublished(Exception):
    pass


def _ratio(top: float, bottom: float, digits: int, times: float = 1) -> float:
    return round(float(top) / float(bottom) * times, digits) if bottom else 0.0


def rating_allowed(targets: float, completions: float, yards: float, touchdowns: float, interceptions: float) -> float:
    """The passer rating of the throws at a defender."""
    if not targets:
        return 0.0
    parts = (
        (completions / targets - 0.3) * 5, (yards / targets - 3) * 0.25,
        touchdowns / targets * 20, 2.375 - interceptions / targets * 25,
    )
    return round(float(sum(min(max(part, 0), 2.375) for part in parts)) / 6 * 100, 1)


def _count(value: Any) -> Any:
    """Whole numbers without a decimal point. Half sacks keep theirs."""
    return int(value) if float(value).is_integer() else float(value)


def _runner(games: pd.DataFrame, tracked: pd.Series) -> Dict[str, Any]:
    yards, carries, tracked_carries = games.rushing_yards.sum(), games.carries.sum(), tracked.rush_attempts
    return {
        "carries": _count(carries), "rush_yards": _count(yards), "rush_tds": _count(games.rushing_tds.sum()),
        "yards_per_carry": _ratio(yards, carries, 2), "rush_yards_per_game": _ratio(yards, len(games), 1),
        "yards_over_expected": round(float(tracked.rush_yards_over_expected), 1),
        "over_expected_per_carry": _ratio(tracked.rush_yards_over_expected, tracked_carries, 2),
        "stacked_box_pct": round(float(tracked.percent_attempts_gte_eight_defenders), 1),
        "time_to_line": round(float(tracked.avg_time_to_los), 2),
        "rush_efficiency": round(float(tracked.efficiency), 2),
        "catches": _count(games.receptions.sum()), "receiving_yards": _count(games.receiving_yards.sum()),
    }


def _defender(games: pd.DataFrame, position: Position) -> Dict[str, Any]:
    # The charting comes out later than the box scores, so its averages leave out games it doesn't have yet.
    # Tackles on kicks count in the totals, as in any box score, but such a game doesn't count as one on defense.
    played = games[games.defense_snaps > 0]
    charted = played[played.charted]
    made, missed = charted.def_tackles_combined.sum(), charted.def_missed_tackles.sum()
    stats = {
        "games": len(played), "snaps": _count(games.defense_snaps.sum()),
        "tackles": _count(games.tackles.sum()), "tackles_per_game": _ratio(played.tackles.sum(), len(played), 2),
        "tackles_for_loss": _count(games.def_tackles_for_loss.sum()),
        "missed_tackle_pct": _ratio(missed, made + missed, 1, 100),
        "sacks": _count(games.def_sacks.sum()),
        "passes_defended": _count(games.def_pass_defended.sum()), "def_interceptions": _count(games.def_interceptions.sum()),
        "forced_fumbles": _count(games.def_fumbles_forced.sum()),
    }
    if position in FRONT:
        pressures = charted.def_pressures.sum()
        return {
            **stats, "qb_hits": _count(games.def_qb_hits.sum()), "pressures": _count(pressures),
            "pressures_per_game": _ratio(pressures, len(charted), 2),
        }
    targets, completions, yards = (charted[c].sum() for c in ("def_targets", "def_completions_allowed", "def_yards_allowed"))
    return {
        **stats, "targets_allowed": _count(targets), "completion_allowed_pct": _ratio(completions, targets, 1, 100),
        "yards_allowed": _count(yards), "yards_allowed_per_game": _ratio(yards, len(charted), 1),
        "yards_per_target_allowed": _ratio(yards, targets, 1),
        "rating_allowed": rating_allowed(
            targets, completions, yards, charted.def_receiving_td_allowed.sum(), charted.def_ints.sum()
        ),
    }


def _kicker(games: pd.DataFrame) -> Dict[str, Any]:
    made, tried = games.fg_made.sum(), games.fg_att.sum()
    return {
        "fg_attempts": _count(tried), "fg_made": _count(made), "fg_pct": _ratio(made, tried, 1, 100),
        "fg_distance": _ratio(games[DISTANCES].sum().sum(), tried, 1), "fg_long": _count(games.fg_long.max()),
        "fg_made_50": _count(games[FAR].sum().sum()), "fg_made_per_game": _ratio(made, len(games), 1),
        "extra_point_pct": _ratio(games.pat_made.sum(), games.pat_att.sum(), 1, 100),
    }


def _punter(games: pd.DataFrame) -> Dict[str, Any]:
    punts = games.pt_att.sum()
    return {
        "punts": _count(punts), "punt_average": _ratio(games.pt_yards.sum(), punts, 1),
        "punt_net_average": _ratio(games.pt_net_yards.sum(), punts, 1), "punt_long": _count(games.pt_long.max()),
        "inside_20_pct": _ratio(games.pt_inside_20.sum(), punts, 1, 100),
        "touchback_pct": _ratio(games.pt_touchback.sum(), punts, 1, 100),
    }


def _runner_week(game: Any) -> Dict[str, Any]:
    return {"rush_yards": _count(game.rushing_yards), "carries": _count(game.carries)}


def _defender_week(game: Any) -> Optional[Dict[str, Any]]:
    """Figures are None where the charting isn't out yet."""
    if not game.defense_snaps:
        return None
    return {
        "snaps": _count(game.defense_snaps), "tackles": _count(game.tackles), "sacks": _count(game.def_sacks),
        "pressures": _count(game.def_pressures) if game.charted else None,
        "targets_allowed": _count(game.def_targets) if game.charted else None,
        "yards_allowed": _count(game.def_yards_allowed) if game.charted else None,
    }


def _kicker_week(game: Any) -> Dict[str, Any]:
    return {"fg_made": _count(game.fg_made), "fg_attempts": _count(game.fg_att)}


def _punter_week(game: Any) -> Dict[str, Any]:
    return {"punt_net_average": _ratio(game.pt_net_yards, game.pt_att, 1) if game.pt_att else None, "punts": _count(game.pt_att)}


def _defense(stats: pd.DataFrame, snaps: pd.DataFrame, charting: pd.DataFrame, players: pd.DataFrame) -> pd.DataFrame:
    """One row for each game of everyone who plays defense, with `lines_up` for his position. In some he only played on kicks."""
    ids = players[["pfr_id", "player_id", "ngs_position"]].dropna(subset=["pfr_id"]).drop_duplicates("pfr_id")
    snaps = snaps[snaps.defense_snaps > 0].merge(ids, left_on="pfr_player_id", right_on="pfr_id").drop_duplicates(GAME)
    usual = snaps.groupby("player_id").position.agg(lambda listed: listed.mode().iat[0])
    listed = snaps.player_id.map(usual).map(LISTED)
    lines_up = snaps.ngs_position.map(LINES_UP).fillna(listed)
    # A safety who plays near the line is still a safety.
    snaps["lines_up"] = lines_up.mask((lines_up == Position.LB) & listed.isin([Position.CB, Position.S]), listed)
    games = snaps[[*GAME, "team", "defense_snaps"]].merge(
        stats.drop(columns="position"), how="outer", on=GAME, suffixes=("", "_box")
    )
    games["team"] = games.team.fillna(games.team_box)
    games["lines_up"] = games.player_id.map(snaps.drop_duplicates("player_id").set_index("player_id").lines_up)
    games = games.dropna(subset=["lines_up"])
    done = set(zip(charting.team, charting.week))
    charting = charting.merge(ids, left_on="pfr_player_id", right_on="pfr_id").drop_duplicates(GAME)
    columns = ["def_pressures", "def_targets", "def_completions_allowed", "def_yards_allowed", "def_receiving_td_allowed",
               "def_ints", "def_tackles_combined", "def_missed_tackles"]
    games = games.merge(charting[GAME + columns], how="left", on=GAME)
    # A defender who did nothing worth a mention has no row, which is not the same as a game that isn't charted yet.
    charted = [game in done for game in zip(games.team, games.week)]
    numbers = games.select_dtypes("number").columns
    games[numbers] = games[numbers].fillna(0)
    tackles = games.def_tackles_solo + games.def_tackles_with_assist + games.def_tackle_assists
    return games.copy().assign(tackles=tackles, charted=charted)


def tidy(season: int, files: Dict[str, pd.DataFrame]) -> List[Dict[str, Any]]:
    """The rows of PlayerStat for a season."""
    stats = files["stats"].drop_duplicates(GAME)
    numbers = stats.select_dtypes("number").columns
    stats = stats.assign(**{column: stats[column].fillna(0) for column in numbers})
    weeks = int(stats.week[stats.week <= LAST_REGULAR_WEEK].max())
    players = files["players"].dropna(subset=["gsis_id"]).drop_duplicates("gsis_id").rename(columns={"gsis_id": "player_id"})
    known = players.set_index("player_id")
    rows: List[Dict[str, Any]] = []

    def add(position: Position, games: pd.DataFrame, volume: str, total, week, enough) -> None:
        for player_id, his in games.sort_values("week").groupby("player_id"):
            regular = his[his.week <= LAST_REGULAR_WEEK]
            if player_id not in known.index or regular.empty or not enough(player_id, regular):
                continue
            info = known.loc[player_id]
            gone = pd.isna(info.latest_team) or info.status in ("CUT", "RET")
            shared = {
                "position": position.value, "player_id": player_id, "season": season, "player_name": info.display_name,
                "latest_team": None if gone else info.latest_team,
            }
            team = main_team(zip(regular.week, regular.team, regular[volume]))
            rows.append({**shared, "week": 0, "team": team, "stats": total(player_id, regular)})
            rows.extend({**shared, "week": int(game.week), "team": game.team, "stats": figures}
                        for game in his.itertuples() if (figures := week(game)) is not None)

    rushing = files["rushing"]
    tracked = rushing[(rushing.season == season) & (rushing.week == 0)].drop_duplicates("player_gsis_id").set_index("player_gsis_id")
    add(Position.RB, stats[(stats.carries > 0) | (stats.targets > 0)], "carries", lambda i, g: _runner(g, tracked.loc[i]), _runner_week,
        lambda i, g: i in tracked.index)

    defense = _defense(stats, files["snaps"], files["charting"], players)
    for position in (*FRONT, Position.CB, Position.S):
        def enough(_, games, covers=position not in FRONT):
            covered = not covers or games.def_targets.sum() >= TARGETS_A_WEEK * weeks
            return covered and games.defense_snaps.sum() >= SNAPS_A_WEEK * weeks and games.charted.any()

        add(position, defense[defense.lines_up == position], "defense_snaps",
            lambda _, g, position=position: _defender(g, position), _defender_week, enough)

    add(Position.K, stats[(stats.fg_att > 0) | (stats.pat_att > 0)], "fg_att", lambda _, g: _kicker(g), _kicker_week,
        lambda _, g: g.fg_att.sum() >= KICKS_A_WEEK * weeks)
    add(Position.P, stats[stats.pt_att > 0], "pt_att", lambda _, g: _punter(g), _punter_week,
        lambda _, g: g.pt_att.sum() >= PUNTS_A_WEEK * weeks)
    return rows


def fetch(season: int, transport: Optional[httpx.BaseTransport] = None) -> Dict[str, pd.DataFrame]:
    """Raises NotPublished if one of the season's files doesn't exist, as before its first games."""
    with httpx.Client(follow_redirects=True, timeout=60, transport=transport) as client, ThreadPoolExecutor(len(FILES)) as pool:
        try:
            return dict(zip(FILES, pool.map(lambda url: download(client, url.format(season)), FILES.values())))
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 404:
                raise NotPublished(f"Not published: {error.request.url}") from error
            raise


def save(db: Session, season: int, rows: List[Dict[str, Any]]) -> None:
    """Replaces a season, unless the new rows leave out a position or a week that the stored ones have."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(LOCK)))
    stored = {tuple(row) for row in db.execute(select(PlayerStat.position, PlayerStat.week).where(PlayerStat.season == season).distinct())}
    lost = stored - {(row["position"], row["week"]) for row in rows}
    if lost or not rows:
        db.rollback()
        raise ValueError(f"The {season} download is missing figures, such as {min(lost, default='all')}. Nothing was changed.")
    db.execute(delete(PlayerStat).where(PlayerStat.season == season))
    db.execute(insert(PlayerStat), rows)
    db.commit()


def loaded_seasons(db: Session) -> List[int]:
    return list(db.scalars(select(PlayerStat.season).distinct()))


def refresh(seasons: Sequence[int] = ()) -> None:
    """Loads the given seasons, or the one being played or last played and any earlier one that is missing."""
    init_db()
    today = date.today()
    current = today.year if today.month >= 9 else today.year - 1
    with SessionLocal() as db:
        loaded = loaded_seasons(db)
    for season in seasons or [s for s in range(FIRST_SEASON, current + 1) if s == current or s not in loaded]:
        try:
            rows = tidy(season, fetch(season))
        except NotPublished as error:
            if season != current or season in loaded:
                raise
            print(f"--> Skipping {season}. {error}", flush=True)
            continue
        with SessionLocal() as db:
            save(db, season, rows)
        print(f"--> Saved {len(rows)} player stats rows for {season}.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Load player stats by position from nflverse.")
    parser.add_argument("seasons", nargs="*", type=int, help="seasons to load, e.g. 2026")
    refresh(parser.parse_args().seasons)
