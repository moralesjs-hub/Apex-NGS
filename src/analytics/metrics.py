from typing import Any, Dict, List, Optional, Type, Union
import polars as pl
from sqlalchemy.orm import Session
from src.db.models import NGSPassingMetric, NGSRecipientMetric


def available_seasons(db: Session) -> List[int]:
    """Seasons with receiving or passing data loaded, newest first."""
    seasons = set()
    for model in (NGSRecipientMetric, NGSPassingMetric):
        seasons.update(season for (season,) in db.query(model.season).distinct() if season is not None)
    return sorted(seasons, reverse=True)


def latest_season(db: Session) -> Optional[int]:
    return next(iter(available_seasons(db)), None)


def find_player_record(
    db: Session,
    model: Type[Union[NGSRecipientMetric, NGSPassingMetric]],
    player_id: str,
    season: Optional[int] = None,
) -> Optional[Union[NGSRecipientMetric, NGSPassingMetric]]:
    """Returns a player's row for one season (latest loaded by default), preferring the season total (week 0)."""
    if season is None:
        season = latest_season(db)
    return (
        db.query(model)
        .filter(model.player_id == str(player_id), model.season == season)
        .order_by(model.week)
        .first()
    )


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

    records = query.filter(NGSRecipientMetric.targets >= min_targets).all()

    if not records:
        return []

    data = [
        {
            "player_id": m.player_id,
            "player_name": m.player_name,
            "team": m.team,
            "season": m.season,
            "week": m.week,
            "targets": m.targets,
            "receptions": m.receptions,
            "cushion": float(m.avg_cushion or 0.0),
            "separation": float(m.avg_separation or 0.0),
            "catch_pct": float(m.catch_percentage or 0.0),
            "air_yards": float(m.avg_intended_air_yards or 0.0),
        }
        for m in records
    ]

    df = pl.DataFrame(data)

    df_calc = df.with_columns(
        (
            (pl.col("separation") / (pl.col("cushion") + 0.1))
            * (1.0 + (pl.col("air_yards") / 10.0))
        ).round(3).alias("route_separation_index"),
        (
            pl.col("separation") - pl.col("cushion")
        ).round(3).alias("cushion_delta"),
    )

    return df_calc.to_dicts()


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

    records = query.filter(NGSPassingMetric.attempts >= min_attempts).all()

    if not records:
        return []

    data = [
        {
            "player_id": m.player_id,
            "player_name": m.player_name,
            "team": m.team,
            "season": m.season,
            "week": m.week,
            "attempts": m.attempts,
            "time_to_throw": float(m.avg_time_to_throw or 0.0),
            "aggressiveness": float(m.aggressiveness_pct or 0.0),
            "cpoe": float(m.completion_pct_over_expected or 0.0),
            "passer_rating": float(m.passer_rating or 0.0),
        }
        for m in records
    ]

    df = pl.DataFrame(data)

    df_calc = df.with_columns(
        (
            (pl.col("time_to_throw") * (pl.col("aggressiveness") / 10.0))
        ).round(3).alias("pressure_risk_index")
    )

    return df_calc.to_dicts()