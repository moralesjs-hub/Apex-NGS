"""The figures behind scouting reports, and how the saved ones are shown."""
from typing import Any, Dict, Optional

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
