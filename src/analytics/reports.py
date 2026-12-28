"""The figures behind scouting reports, and the search through the saved ones."""
import logging
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import func, update
from sqlalchemy.orm import Session

from src.agents import gateway
from src.agents.scouting_writer import ScoutingAgent, is_qb_template, is_receiver_template, without_archetype
from src.analytics.metrics import (
    calculate_qb_pressure_profile,
    calculate_receiver_efficiency,
    find_player_record,
    route_separation_index,
)
from src.db.models import NGSPassingMetric, NGSRecipientMetric, ScoutingDossier

logger = logging.getLogger(__name__)

RENEWED_AT_ONCE = 200


def is_searchable():
    """Vectors from the model used before are shorter than 1 and can't be compared with today's, which are 1 long."""
    return func.vector_norm(ScoutingDossier.embedding).between(0.99, 1.01)


def find_reports(
    db: Session, vector: List[float], limit: int, season: Optional[int] = None
) -> Tuple[List[Tuple[ScoutingDossier, float]], int]:
    """The saved reports closest to a vector with their distance, and how many there are to search."""
    filters = [is_searchable()]
    if season is not None:
        filters.append(ScoutingDossier.season == season)
    total = db.query(ScoutingDossier).filter(*filters).count()
    if total == 0:
        return [], 0
    distance = ScoutingDossier.embedding.cosine_distance(vector)
    matches = db.query(ScoutingDossier, distance).filter(*filters).order_by(distance.asc()).limit(limit).all()
    return [tuple(match) for match in matches], total


def renew_vectors(db: Session, agent: ScoutingAgent) -> int:
    """Makes new vectors, in one request, for reports that search has to leave out. Their text stays as it is."""
    if not agent.api_key:
        return 0
    old = db.query(ScoutingDossier.id, ScoutingDossier.dossier_text).filter(
        ScoutingDossier.embedding.is_not(None), ~is_searchable()
    ).order_by(ScoutingDossier.id).limit(RENEWED_AT_ONCE).all()
    db.rollback()  # gives the connection back, because the request can take seconds
    vectors = agent.embed_texts([text for _, text in old]) if old else []
    for (report_id, text), vector in zip(old, vectors):
        # Not if someone replaced the report meanwhile.
        db.execute(update(ScoutingDossier).where(
            ScoutingDossier.id == report_id, ScoutingDossier.dossier_text == text
        ).values(embedding=vector))
    db.commit()
    if old:
        logger.info("Made new search vectors for %s of %s reports", len(vectors), len(old))
    return len(vectors)


def report_to_show(db: Session, saved: ScoutingDossier) -> str:
    """The saved text, except that a built-in report is made again from today's numbers and rules.

    Older ones could contradict the coverage table or claim what nobody measured. What is saved stays as it is.
    """
    if is_receiver_template(saved.dossier_text):
        matched = receiver_numbers(db, saved.player_id, saved.season)
        if matched:
            return ScoutingAgent()._synthesize_analytical_receiver_dossier(matched["player_name"], matched)
    if is_qb_template(saved.dossier_text):
        matched = qb_numbers(db, saved.player_id, saved.season)
        if matched:
            return ScoutingAgent()._synthesize_analytical_qb_dossier(matched["player_name"], matched)
    return gateway.clean(without_archetype(saved.dossier_text))  # some were saved before new ones were cleaned


def receiver_numbers(db: Session, player_id: str, season: Optional[int]) -> Optional[Dict[str, Any]]:
    """What a receiver's report and PDF are made from, also for a player with too few targets for the leaderboard."""
    receivers = calculate_receiver_efficiency(db=db, min_targets=5, season=season)
    matched = next((r for r in receivers if str(r["player_id"]) == str(player_id)), None)
    if matched:
        return matched
    record = find_player_record(db, NGSRecipientMetric, player_id, season)
    if not record:
        return None
    cushion, separation = float(record.avg_cushion or 0.0), float(record.avg_separation or 0.0)
    air_yards = float(record.avg_intended_air_yards or 0.0)
    return {
        "player_id": record.player_id,
        "season": record.season,
        "player_name": record.player_name,
        "team": record.team,
        "cushion": cushion,
        "separation": separation,
        "route_separation_index": route_separation_index(separation, cushion, air_yards),
        "cushion_delta": round(separation - cushion, 2),
        "catch_pct": float(record.catch_percentage or 0.0),
        "air_yards": air_yards,
        "targets": int(record.targets or 0),
    }


def qb_numbers(db: Session, player_id: str, season: Optional[int]) -> Optional[Dict[str, Any]]:
    """What a quarterback's report is made from, also for a player with too few attempts for the leaderboard."""
    quarterbacks = calculate_qb_pressure_profile(db=db, min_attempts=5, season=season)
    matched = next((q for q in quarterbacks if str(q["player_id"]) == str(player_id)), None)
    if matched:
        return matched
    record = find_player_record(db, NGSPassingMetric, player_id, season)
    if not record:
        return None
    time_to_throw, aggressiveness = float(record.avg_time_to_throw or 0.0), float(record.aggressiveness_pct or 0.0)
    return {
        "player_id": record.player_id,
        "season": record.season,
        "player_name": record.player_name,
        "time_to_throw": time_to_throw,
        "aggressiveness": aggressiveness,
        "cpoe": float(record.completion_pct_over_expected or 0.0),
        "passer_rating": float(record.passer_rating or 0.0),
        "pressure_risk_index": round(time_to_throw * (aggressiveness / 10.0), 2),
    }
