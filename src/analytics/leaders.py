from typing import Any, Dict, List, Optional, Tuple
from sqlalchemy.orm import Session
from src.analytics.metrics import (
    calculate_qb_pressure_profile,
    calculate_receiver_efficiency,
)


def _top_players(rows: List[Dict[str, Any]], metric: str, limit: int) -> List[Dict[str, Any]]:
    """Highest `metric` first, one row per player, ties broken by player_id."""
    best: Dict[str, Dict[str, Any]] = {}
    for row in sorted(rows, key=lambda r: (-r[metric], r["player_id"])):
        best.setdefault(row["player_id"], row)
    return list(best.values())[:limit]


def select_index_leaders(
    db: Session, receiver_limit: int = 6, qb_limit: int = 4, season: Optional[int] = None
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Players to embed for semantic search: receivers by targets, QBs by passer rating.

    Receivers use volume because Route Separation Index favors low-target deep threats.
    """
    receivers = calculate_receiver_efficiency(db=db, min_targets=15, season=season)
    qbs = calculate_qb_pressure_profile(db=db, min_attempts=20, season=season)
    return (
        _top_players(receivers, "targets", receiver_limit),
        _top_players(qbs, "passer_rating", qb_limit),
    )
