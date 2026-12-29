import logging
import os
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Callable, Dict, Optional, Tuple
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel
from sqlalchemy import case, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from src.agents import gateway
from src.agents.scouting_writer import ScoutingAgent, is_built_in
from src.analytics.matchups import simulate_coverage_matchups
from src.analytics.metrics import (
    LAST_REGULAR_WEEK,
    add_positions,
    available_seasons,
    calculate_qb_pressure_profile,
    calculate_receiver_efficiency,
    find_players,
    find_position_stats,
    find_position_trend,
    find_season_history,
    find_weekly_trend,
    latest_season,
    teams_now,
)
from src.analytics.reports import qb_numbers, receiver_numbers, report_to_show
from src.analytics.teams import find_team_stats
from src.analytics.week import find_week
from src.api import blitz, fantasy, history, limits, refresh
from src.api.headers import SecurityHeaders, headers_for
from src.api.web import mount_web
from src.db.models import FantasyGame, NGSPassingMetric, NGSRecipientMetric, ScoutingDossier
from src.db.session import get_db
from src.ingestion.player_stats import Position
from src.services.pdf_report import generate_scouting_pdf

logging.basicConfig()  # without this, only warnings are shown, and without their source
logging.getLogger("src").setLevel(logging.INFO)

app = FastAPI(
    title="Apex-NGS Analytics Core",
    description="NFL Next Gen Stats Spatial Tracking & AI Scouting Intelligence Gateway",
    version="1.3.0",
    # The docs load a script from another site, so they are for local use. Without the schema there are none.
    openapi_url=None if os.getenv("VERCEL") else "/openapi.json",
)
app.add_middleware(SecurityHeaders)


@app.exception_handler(Exception)
def broke(request: Request, error: Exception):
    """Starlette logs the error and sends this from outside SecurityHeaders, so the headers are added here."""
    return JSONResponse({"detail": "Something went wrong on our side. Try again in a moment."}, 500, headers_for(request.url.path))


class SmallBodies(APIRoute):
    """Refuses a large body before it is parsed. What these routes take is far smaller."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handler(request: Request):
            return await handle(fantasy._at_most(request, 10_000, "That request is too large."))

        return handler


app.router.route_class = SmallBodies

OWN_PAGES_ONLY = [Depends(limits.own_pages_only)]


def get_agent() -> ScoutingAgent:
    return ScoutingAgent()


def has_key(agent: ScoutingAgent) -> bool:
    return bool(agent.api_key)


@contextmanager
def paid(agent: ScoutingAgent, db: Session, request: Request):
    """Put anything the AI charges for inside. Raises 503 when too many are running and 429 at the daily limit.

    The visitor and the site both get it back if the AI can't have charged for anything. A failure it may have charged
    for counts for both. Otherwise one visitor could repeat such failures until the site's limit is used up.
    """
    if not has_key(agent):
        yield
        return
    with limits.slot("report"):
        limits.spend(db, request, "report")
        agent.sent = False
        try:
            yield
        finally:
            if not agent.sent:
                limits.refund(db, request)


class DossierResponse(BaseModel):
    player_id: str
    player_name: str
    position_type: str
    dossier: str
    can_rewrite: bool


def saved_report(db: Session, player_id: str, season: Optional[int]) -> Optional[ScoutingDossier]:
    return (
        db.query(ScoutingDossier)
        .filter(ScoutingDossier.player_id == str(player_id), ScoutingDossier.season == season)
        .first()
    )


def can_rewrite(saved: Optional[ScoutingDossier], agent: ScoutingAgent, request: Request) -> bool:
    """Only the owner may replace a report. Visitors may have a text that no AI wrote replaced by an AI report."""
    return saved is None or limits.is_owner(request) or (has_key(agent) and is_built_in(saved.dossier_text))


def write_report(
    db: Session, request: Request, matched: Dict[str, Any], position_type: str, generate: Callable[[ScoutingAgent], str]
) -> DossierResponse:
    """Writes and saves a report, or returns the saved one, free of charge, if this visitor may not replace it."""
    player_id, season = matched["player_id"], matched["season"]
    agent = get_agent()
    saved = saved_report(db, player_id, season)

    if can_rewrite(saved, agent, request):
        replacing = saved is not None
        with paid(agent, db, request):
            text = generate(agent)

        # Writing can take a minute, so someone else may have saved a report since.
        saved = saved_report(db, player_id, season)
        keep = saved and is_built_in(text) and (has_key(agent) or not is_built_in(saved.dossier_text))
        # Whoever asked for a first report gets the one that was saved meanwhile. Only a failed replacement is an error.
        if can_rewrite(saved, agent, request) and not (keep and not replacing):
            if keep:
                raise HTTPException(
                    status_code=503, detail="The AI couldn't write a new report right now, so the saved report was kept."
                )
            db.query(ScoutingDossier).filter(
                ScoutingDossier.player_id == player_id, ScoutingDossier.season == season
            ).delete()
            saved = ScoutingDossier(
                player_id=player_id,
                player_name=matched["player_name"],
                season=season,
                dossier_text=text,
            )
            db.add(saved)
            db.commit()

    return DossierResponse(
        player_id=player_id,
        player_name=matched["player_name"],
        position_type=position_type,
        dossier=report_to_show(db, saved),
        can_rewrite=can_rewrite(saved, agent, request),
    )


def receiver_report(matched: Dict[str, Any]) -> Callable[[ScoutingAgent], str]:
    return lambda agent: agent.generate_receiver_dossier(player_name=matched["player_name"], metrics=matched)


@app.get("/health")
def health_check():
    return {"status": "online", "system": "Apex-NGS Core"}


@app.get("/api/system/status")
def system_status(db: Session = Depends(get_db)):
    """What is loaded and configured, so the web app can explain a missing feature."""
    return {
        "seasons": available_seasons(db),
        "ai_configured": has_key(get_agent()),
        "ai_model": gateway.model(),
    }


@app.get("/api/analytics/seasons")
def get_seasons(db: Session = Depends(get_db)):
    """Lists loaded seasons, newest first, and how current they are. Other endpoints use the default when no season is given.

    `in_progress` is about the default season's last week.
    """
    loaded = loaded_seasons(db)
    seasons = sorted(loaded, reverse=True)
    updates = [updated for _, updated in loaded.values() if updated]
    last_week = {str(season): week for season, (week, _) in loaded.items() if week}
    newest = seasons[0] if seasons else None
    return {
        "seasons": seasons,
        "default": newest,
        "last_week": last_week,
        "in_progress": still_being_played(db, newest, last_week.get(str(newest))),
        "updated_at": max(updates).isoformat(timespec="seconds") + "Z" if updates else None,
    }


def loaded_seasons(db: Session) -> Dict[int, Tuple[int, Optional[datetime]]]:
    """For each season, the latest week of the regular season with figures (0 if none) and when it was loaded, in UTC."""
    loaded: Dict[int, Tuple[int, Optional[datetime]]] = {}
    for model in (NGSRecipientMetric, NGSPassingMetric):
        week = func.max(case((model.week <= LAST_REGULAR_WEEK, model.week), else_=0))
        rows = db.query(model.season, week, func.max(model.created_at)).filter(model.season.is_not(None)).group_by(model.season)
        for season, last, updated in rows:
            before, earlier = loaded.get(season, (0, None))
            loaded[season] = (max(before, last or 0), max(filter(None, (earlier, updated)), default=None))
    return loaded


def still_being_played(db: Session, season: Optional[int], week: Optional[int]) -> bool:
    """Whether that week has games without a result. The games come with the fantasy data, which may not be loaded."""
    if not week:
        return False
    waiting = select(FantasyGame.game_id).where(
        FantasyGame.season == season, FantasyGame.week == week, FantasyGame.home_score.is_(None)
    )
    try:
        return db.scalar(waiting.limit(1)) is not None
    except SQLAlchemyError:
        db.rollback()
        return False


@app.get("/api/analytics/receivers")
def get_receivers(min_targets: int = 15, season: Optional[int] = None, db: Session = Depends(get_db)):
    season = season if season is not None else latest_season(db)
    results = calculate_receiver_efficiency(db=db, min_targets=min_targets, season=season)
    teams_now(db, results, season)
    add_positions(db, results)
    return {"season": season, "count": len(results), "data": results}


@app.get("/api/analytics/qbs")
def get_qbs(min_attempts: int = 20, season: Optional[int] = None, db: Session = Depends(get_db)):
    season = season if season is not None else latest_season(db)
    results = calculate_qb_pressure_profile(db=db, min_attempts=min_attempts, season=season)
    teams_now(db, results, season)
    return {"season": season, "count": len(results), "data": results}


@app.get("/api/analytics/teams")
def get_teams(response: Response, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Every team's record, how many points its offense adds and its defense takes away on each play, and its next game."""
    season = season if season is not None else latest_season(db)
    results = find_team_stats(db, season) if season is not None else []
    if results:  # they change three times a day, so a CDN may keep them for a while
        response.headers["Cache-Control"] = "public, max-age=600, s-maxage=1800"
    through = max((game["week"] for team in results for game in team["weeks"]), default=None)
    return {"season": season, "through_week": through, "count": len(results), "data": results}


@app.get("/api/analytics/positions/{position}")
def get_position(position: Position, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Season figures of everyone with enough plays at a position other than quarterback, receiver and tight end."""
    season = season if season is not None else latest_season(db)
    results = find_position_stats(db, position.value, season)
    return {"season": season, "count": len(results), "data": results}


@app.get("/api/analytics/positions/{position}/{player_id}")
def get_position_trend(position: Position, player_id: str, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Game-by-game figures of one season, and the totals of every season he has, newest first."""
    season = season if season is not None else latest_season(db)
    return {"player_id": player_id, "season": season, **find_position_trend(db, position.value, player_id, season)}


@app.get("/api/analytics/player-percentiles/{player_id}")
def get_player_percentiles(player_id: str, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Computes percentile rankings across position cohort (WR or QB)."""
    receivers = calculate_receiver_efficiency(db=db, min_targets=15, season=season)
    matched_rec = next((r for r in receivers if str(r["player_id"]) == str(player_id)), None)

    if matched_rec:
        keys = ["separation", "cushion", "route_separation_index", "catch_pct", "air_yards"]
        categories = ["Separation", "Pre-Snap Cushion", "Route Sep Index", "Catch %", "Air Yards"]
        percentiles = {}
        for k in keys:
            values = sorted([float(r[k]) for r in receivers])
            val = float(matched_rec[k])
            rank = sum(1 for v in values if v <= val)
            percentiles[k] = round((rank / len(values)) * 100, 1)

        return {
            "player_id": matched_rec["player_id"],
            "player_name": matched_rec["player_name"],
            "team": matched_rec["team"],
            "position": "WR/TE",
            "categories": categories,
            "keys": keys,
            "percentiles": percentiles,
            "raw": matched_rec,
        }

    qbs = calculate_qb_pressure_profile(db=db, min_attempts=20, season=season)
    matched_qb = next((q for q in qbs if str(q["player_id"]) == str(player_id)), None)

    if matched_qb:
        keys = ["time_to_throw", "aggressiveness", "cpoe", "passer_rating", "pressure_risk_index"]
        categories = ["Time to Throw", "Aggressiveness %", "CPOE", "Passer Rating", "Pressure Risk"]
        percentiles = {}
        for k in keys:
            values = sorted([float(q[k]) for q in qbs])
            val = float(matched_qb[k])
            rank = sum(1 for v in values if v <= val)
            percentiles[k] = round((rank / len(values)) * 100, 1)

        return {
            "player_id": matched_qb["player_id"],
            "player_name": matched_qb["player_name"],
            "team": matched_qb["team"],
            "position": "QB",
            "categories": categories,
            "keys": keys,
            "percentiles": percentiles,
            "raw": matched_qb,
        }

    raise HTTPException(status_code=404, detail="Player not found in active cohort.")


@app.get("/api/analytics/player-trend/{player_id}")
def get_player_trend(player_id: str, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Week-by-week metrics of one season, and the totals of every season he has, newest first.
    Weeks below the Next Gen Stats volume cutoff are absent, not zero."""
    season = season if season is not None else latest_season(db)
    return {
        "player_id": player_id,
        "season": season,
        "weeks": find_weekly_trend(db, player_id, season),
        "seasons": find_season_history(db, player_id),
    }


@app.get("/api/analytics/matchup-simulation/{player_id}")
def get_matchup_simulation(player_id: str, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Rule-based estimates for a receiver against each coverage, not measured results."""
    simulation = simulate_coverage_matchups(player_id=player_id, db=db, season=season)
    if "error" in simulation:
        raise HTTPException(status_code=404, detail=simulation["error"])
    return simulation


@app.get("/api/scout/export-pdf/{player_id}", dependencies=OWN_PAGES_ONLY)
def export_scouting_packet_pdf(player_id: str, request: Request, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Generates and returns an executive 2-page PDF scouting report."""
    matched = receiver_numbers(db, player_id, season)
    if not matched:
        raise HTTPException(status_code=404, detail="Player metrics not found.")

    sim_res = simulate_coverage_matchups(player_id=player_id, db=db, season=season)
    saved = saved_report(db, player_id, matched["season"])
    dossier_text = report_to_show(db, saved) if saved else None

    # A text that no AI wrote is only a stand-in, so each download tries again. An AI report is saved, and then free.
    if not dossier_text or (is_built_in(dossier_text) and has_key(get_agent())):
        try:
            dossier_text = write_report(db, request, matched, "WR/TE", receiver_report(matched)).dossier
        except HTTPException as error:
            if not dossier_text or error.status_code not in (429, 503):
                raise

    teams_now(db, [matched], matched["season"])
    pdf_buffer = generate_scouting_pdf(
        player_data=matched,
        schemes_data=sim_res.get("schemes", []),
        dossier_text=dossier_text,
    )

    clean_name = matched["player_name"].replace(" ", "_")
    filename = f"Scouting_Dossier_{clean_name}_{matched['season']}.pdf"

    return Response(
        content=pdf_buffer.getvalue(),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@app.get("/api/scout/dossier/{player_id}")
def get_saved_dossier(player_id: str, request: Request, season: Optional[int] = None, db: Session = Depends(get_db)):
    """The dossier already saved for a player, without generating one. `dossier` is null if there is none."""
    season = season if season is not None else latest_season(db)
    saved = saved_report(db, player_id, season)
    return {
        "player_id": player_id,
        "season": season,
        "dossier": report_to_show(db, saved) if saved else None,
        "can_rewrite": can_rewrite(saved, get_agent(), request),
    }


@app.post("/api/scout/receiver/{player_id}", response_model=DossierResponse, dependencies=OWN_PAGES_ONLY)
def scout_receiver(player_id: str, request: Request, season: Optional[int] = None, db: Session = Depends(get_db)):
    matched = receiver_numbers(db, player_id, season)
    if not matched:
        raise HTTPException(status_code=404, detail="Receiver not found.")

    return write_report(db, request, matched, "WR/TE", receiver_report(matched))


@app.post("/api/scout/qb/{player_id}", response_model=DossierResponse, dependencies=OWN_PAGES_ONLY)
def scout_qb(player_id: str, request: Request, season: Optional[int] = None, db: Session = Depends(get_db)):
    matched = qb_numbers(db, player_id, season)
    if not matched:
        raise HTTPException(status_code=404, detail="QB not found.")

    return write_report(
        db, request, matched, "QB",
        lambda agent: agent.generate_qb_pressure_dossier(player_name=matched["player_name"], metrics=matched),
    )


@app.get("/api/analytics/players")
def get_players(response: Response, db: Session = Depends(get_db)):
    """The names of everyone with figures in the latest season, for the box that finds a player from any page."""
    season = latest_season(db)
    results = find_players(db, season) if season is not None else []
    if results:
        response.headers["Cache-Control"] = "public, max-age=600, s-maxage=1800"
    return {"season": season, "count": len(results), "data": results}


@app.get("/api/analytics/week")
def get_week(response: Response, week: Optional[int] = None, db: Session = Depends(get_db),
             now: datetime = Depends(fantasy.get_now)):
    """A week's games, or a playoff round's: scores, betting lines, how the teams match up, who to watch and who may not play.
    The week now on, unless asked."""
    found = find_week(db, week, now)
    if found["games"]:
        response.headers["Cache-Control"] = "public, max-age=600, s-maxage=1800"
    return found


app.include_router(fantasy.router)
app.include_router(history.router)
app.include_router(refresh.router)
app.include_router(blitz.router)

# Last, because it adds a catch-all route.
mount_web(app)
