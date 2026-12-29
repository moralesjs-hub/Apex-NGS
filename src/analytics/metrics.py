from collections import defaultdict
from types import SimpleNamespace
from typing import Any, Dict, Iterable, List, Optional, Tuple, Type, Union
from sqlalchemy import Float
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.orm import Session
from src.db.models import FantasyPlayer, NGSPassingMetric, NGSRecipientMetric, PlayerStat

LAST_REGULAR_WEEK = 18  # later weeks are the playoffs, which season totals leave out
SAME_TEAM = {"LAR": "LA", "WSH": "WAS", "JAC": "JAX"}  # codes that some sources use for the same team


def available_seasons(db: Session) -> List[int]:
    """Seasons with receiving or passing data loaded, newest first."""
    seasons = set()
    for model in (NGSRecipientMetric, NGSPassingMetric):
        seasons.update(season for (season,) in db.query(model.season).distinct() if season is not None)
    return sorted(seasons, reverse=True)


def latest_season(db: Session) -> Optional[int]:
    return next(iter(available_seasons(db)), None)


def teams_now(db: Session, rows: List[Dict[str, Any]], season: Optional[int]) -> None:
    """Adds `now_team` to each row: the player's team today if it isn't the one his figures belong to, or else None.

    None also for an earlier season, for a player without a team, and when no rosters are loaded.
    """
    teams = {}
    if rows and season == latest_season(db):
        try:
            players = (
                db.query(FantasyPlayer.player_id, FantasyPlayer.team, FantasyPlayer.roster_status)
                .filter(FantasyPlayer.player_id.in_([row["player_id"] for row in rows]), FantasyPlayer.last_season >= season)
                .all()
            )
            # A player who was let go still has his last team in the roster files.
            teams = {player_id: team for player_id, team, status in players if status not in ("CUT", "RET")}
        except (OperationalError, ProgrammingError):  # the table doesn't exist
            db.rollback()  # PostgreSQL refuses further queries until then
    for row in rows:
        now, then = teams.get(row["player_id"]), row["team"]
        row["now_team"] = now if now and then and SAME_TEAM.get(now, now) != SAME_TEAM.get(then, then) else None


def add_positions(db: Session, rows: List[Dict[str, Any]]) -> None:
    """Adds `position` to each row: WR, TE and so on, or None if it isn't known."""
    positions = {}
    if rows:
        try:
            positions = dict(
                db.query(FantasyPlayer.player_id, FantasyPlayer.position)
                .filter(FantasyPlayer.player_id.in_([row["player_id"] for row in rows]))
                .tuples()
            )
        except (OperationalError, ProgrammingError):  # the table doesn't exist
            db.rollback()
    for row in rows:
        row["position"] = positions.get(row["player_id"])


def find_position_stats(db: Session, position: str, season: Optional[int]) -> List[Dict[str, Any]]:
    """Season totals of everyone at a position that is kept in PlayerStat. Empty until the first load."""
    try:
        records = db.query(PlayerStat).filter_by(position=position, season=season, week=0).order_by(PlayerStat.player_id).all()
    except (OperationalError, ProgrammingError):
        db.rollback()
        return []
    current = season == latest_season(db)
    rows = []
    for m in records:
        now = m.latest_team if current else None
        moved = now and SAME_TEAM.get(now, now) != SAME_TEAM.get(m.team, m.team)
        rows.append({**_stat_row(m), "now_team": now if moved else None})
    return rows


def find_position_trend(db: Session, position: str, player_id: str, season: Optional[int]) -> Dict[str, List[Dict[str, Any]]]:
    """One player's games in a season, and his totals of every season, newest first."""
    try:
        records = db.query(PlayerStat).filter_by(position=position, player_id=player_id)
        weeks = records.filter(PlayerStat.season == season, PlayerStat.week > 0).order_by(PlayerStat.week).all()
        seasons = records.filter(PlayerStat.week == 0).order_by(PlayerStat.season.desc()).all()
    except (OperationalError, ProgrammingError):
        db.rollback()
        return {"weeks": [], "seasons": []}
    return {"weeks": [{"week": m.week, **m.stats} for m in weeks], "seasons": [_stat_row(m) for m in seasons]}


def _stat_row(m: PlayerStat) -> Dict[str, Any]:
    return {"player_id": m.player_id, "player_name": m.player_name, "team": m.team, "season": m.season, **m.stats}


def main_team(weeks: Iterable[Tuple[int, str, int]]) -> Optional[str]:
    """The team with the most volume in a player's (week, team, volume) rows. A tie goes to the latest team."""
    totals = defaultdict(lambda: (0, 0))
    for week, team, volume in weeks:
        if 1 <= week <= LAST_REGULAR_WEEK:
            total, latest = totals[team]
            totals[team] = (total + (volume or 0), max(latest, week))
    return max(totals, key=lambda team: (totals[team], team), default=None)


def find_player_record(
    db: Session,
    model: Type[Union[NGSRecipientMetric, NGSPassingMetric]],
    player_id: str,
    season: Optional[int] = None,
) -> Optional[Union[NGSRecipientMetric, NGSPassingMetric, SimpleNamespace]]:
    """A player's season total (week 0) for one season (latest loaded by default), or else the average of the weeks."""
    if season is None:
        season = latest_season(db)
    rows = (
        db.query(model)
        .filter(model.player_id == str(player_id), model.season == season, model.week <= LAST_REGULAR_WEEK)
        .order_by(model.week)
        .all()
    )
    if not rows or rows[0].week == 0:
        return next(iter(rows), None)
    return _average_of_weeks(model, rows)


def _average_of_weeks(model: Type[Union[NGSRecipientMetric, NGSPassingMetric]], rows: List[Any]) -> SimpleNamespace:
    """Weekly rows as one season: averages weighted by targets or attempts, and summed counts. Not a database row, so it can't be saved."""
    volume = "targets" if model is NGSRecipientMetric else "attempts"
    first = rows[0]
    season = SimpleNamespace(
        player_id=first.player_id, player_name=first.player_name, season=first.season, week=0,
        team=main_team((row.week, row.team, getattr(row, volume)) for row in rows),
    )
    counts = ("targets", "receptions", "yards", "tds", "attempts", "completions")
    for column in model.__table__.columns:
        name = column.name
        if name in counts:
            setattr(season, name, sum(getattr(row, name) or 0 for row in rows))
        elif isinstance(column.type, Float):
            weighted = [(getattr(row, name), getattr(row, volume) or 0) for row in rows if getattr(row, name) is not None]
            weight = sum(w for _, w in weighted)
            setattr(season, name, sum(value * w for value, w in weighted) / weight if weight else None)
    return season


def route_separation_index(separation: float, cushion: float, air_yards: float) -> float:
    return round(separation / (cushion + 0.1) * (1.0 + air_yards / 10.0), 3)


def find_weekly_trend(db: Session, player_id: str, season: Optional[int]) -> List[Dict[str, Any]]:
    """A player's weekly rows in week order, without the season total. Empty if the player has none."""
    fields = {
        NGSRecipientMetric: {
            "targets": "targets", "separation": "avg_separation", "cushion": "avg_cushion",
        },
        NGSPassingMetric: {
            "attempts": "attempts", "time_to_throw": "avg_time_to_throw", "passer_rating": "passer_rating",
        },
    }
    for model, columns in fields.items():
        rows = (
            db.query(model)
            .filter(model.player_id == player_id, model.season == season, model.week > 0)
            .order_by(model.week)
            .all()
        )
        if rows:
            return [
                {"week": row.week, **{name: getattr(row, column) for name, column in columns.items()}}
                for row in rows
            ]
    return []


def calculate_receiver_efficiency(
    db: Session, min_targets: int = 15, season: Optional[int] = None
) -> List[Dict[str, Any]]:
    """Computes Route Separation Index (RSI) and Cushion Leverage Delta. Uses one season (latest loaded by default) and its totals (week 0) if available."""
    if season is None:
        season = latest_season(db)

    query = db.query(NGSRecipientMetric).filter(NGSRecipientMetric.season == season)
    has_week_zero = query.filter(NGSRecipientMetric.week == 0).first() is not None
    if has_week_zero:
        query = query.filter(NGSRecipientMetric.week == 0)

    return receiver_rows(query.filter(NGSRecipientMetric.targets >= min_targets).all())


def receiver_rows(records: Iterable[NGSRecipientMetric]) -> List[Dict[str, Any]]:
    data = [
        {
            "player_id": m.player_id,
            "player_name": m.player_name,
            "team": m.team,
            "season": m.season,
            "week": m.week,
            "targets": m.targets,
            "receptions": m.receptions,
            "yards": m.yards or 0,
            "tds": m.tds or 0,
            "cushion": float(m.avg_cushion or 0.0),
            "separation": float(m.avg_separation or 0.0),
            "catch_pct": float(m.catch_percentage or 0.0),
            "air_yards": float(m.avg_intended_air_yards or 0.0),
        }
        for m in records
    ]

    for row in data:
        row["route_separation_index"] = route_separation_index(row["separation"], row["cushion"], row["air_yards"])
        row["cushion_delta"] = round(row["separation"] - row["cushion"], 3)
    return data


def calculate_qb_pressure_profile(
    db: Session, min_attempts: int = 15, season: Optional[int] = None
) -> List[Dict[str, Any]]:
    """Computes Pass Rush Risk Profile and Tight Window Aggressiveness. Uses one season (latest loaded by default) and its totals (week 0) if available."""
    if season is None:
        season = latest_season(db)

    query = db.query(NGSPassingMetric).filter(NGSPassingMetric.season == season)
    has_week_zero = query.filter(NGSPassingMetric.week == 0).first() is not None
    if has_week_zero:
        query = query.filter(NGSPassingMetric.week == 0)

    return passer_rows(query.filter(NGSPassingMetric.attempts >= min_attempts).all())


def passer_rows(records: Iterable[NGSPassingMetric]) -> List[Dict[str, Any]]:
    data = [
        {
            "player_id": m.player_id,
            "player_name": m.player_name,
            "team": m.team,
            "season": m.season,
            "week": m.week,
            "attempts": m.attempts,
            "completion_pct": round(100 * (m.completions or 0) / m.attempts, 1) if m.attempts else 0.0,
            "time_to_throw": float(m.avg_time_to_throw or 0.0),
            "aggressiveness": float(m.aggressiveness_pct or 0.0),
            "cpoe": float(m.completion_pct_over_expected or 0.0),
            "passer_rating": float(m.passer_rating or 0.0),
        }
        for m in records
    ]

    for row in data:
        row["pressure_risk_index"] = round(row["time_to_throw"] * (row["aggressiveness"] / 10.0), 3)
    return data


def find_season_history(db: Session, player_id: str) -> List[Dict[str, Any]]:
    """A player's season totals, newest first, as the receiver and quarterback lists have them."""
    for model, to_rows in ((NGSRecipientMetric, receiver_rows), (NGSPassingMetric, passer_rows)):
        totals = (
            db.query(model)
            .filter(model.player_id == player_id, model.week == 0)
            .order_by(model.season.desc())
            .all()
        )
        if totals:
            return to_rows(totals)
    return []


def find_players(db: Session, season: Optional[int]) -> List[Dict[str, Any]]:
    """Everyone with figures in a season: the position whose page has him, and his team today."""
    passers = calculate_qb_pressure_profile(db, min_attempts=0, season=season)
    receivers = calculate_receiver_efficiency(db, min_targets=0, season=season)
    add_positions(db, receivers)
    rows = [{**row, "position": "QB"} for row in passers]
    rows += [{**row, "position": "TE" if row["position"] == "TE" else "WR"} for row in receivers]
    teams_now(db, rows, season)
    players = [(row["player_id"], row["player_name"], row["position"], row["now_team"] or row["team"]) for row in rows]
    columns = (PlayerStat.player_id, PlayerStat.player_name, PlayerStat.position, PlayerStat.latest_team, PlayerStat.team)
    try:
        others = db.query(*columns).filter(PlayerStat.season == season, PlayerStat.week == 0).order_by(PlayerStat.player_id).all()
        players += [(player_id, name, position.upper(), now or team) for player_id, name, position, now, team in others]
    except (OperationalError, ProgrammingError):  # the table doesn't exist
        db.rollback()
    return [{"player_id": player_id, "player_name": name, "position": position, "team": team} for player_id, name, position, team in players]
