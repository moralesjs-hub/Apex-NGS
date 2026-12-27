import logging
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Tuple
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy import case, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from src.agents.gemini import FALLBACK_MODEL, PRIMARY_MODEL
from src.agents.scouting_writer import ScoutingAgent, is_built_in, is_qb_template, is_receiver_template, without_archetype
from src.analytics.leaders import select_index_leaders
from src.analytics.matchups import simulate_coverage_matchups
from src.analytics.metrics import (
    LAST_REGULAR_WEEK,
    add_positions,
    available_seasons,
    calculate_qb_pressure_profile,
    calculate_receiver_efficiency,
    find_player_record,
    find_position_stats,
    find_position_trend,
    find_season_history,
    find_weekly_trend,
    latest_season,
    route_separation_index,
    teams_now,
)
from src.analytics.teams import find_team_stats
from src.analytics.week import find_week
from src.api import fantasy, limits, refresh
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
)

OWN_PAGES_ONLY = [Depends(limits.own_pages_only)]
MAX_QUERY = 300
MAX_RESULTS = 20
INDEX_COST = 10  # one embedding for each player


def get_agent() -> ScoutingAgent:
    return ScoutingAgent()


def has_key(agent: ScoutingAgent) -> bool:
    # .env.example ships a placeholder, which is not a key.
    return agent.api_key not in (None, "", "your_gemini_api_key_here")


@contextmanager
def paid(agent: ScoutingAgent, db: Session, request: Request, amount: int = 1):
    """Put anything Gemini charges for inside. Raises 503 when too many are running and 429 at the daily limit.

    The visitor and the site both get it back if Gemini can't have charged for anything. A failure it may have charged
    for counts for both. Otherwise one visitor could repeat such failures until the site's limit is used up.
    """
    if not has_key(agent):
        yield
        return
    with limits.slot("report"):
        limits.spend(db, request, "report", amount)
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
    indexed: bool
    can_rewrite: bool


class SearchQuery(BaseModel):
    query: str
    limit: int = 5
    season: Optional[int] = None


def saved_report(db: Session, player_id: str, season: Optional[int]) -> Optional[ScoutingDossier]:
    return (
        db.query(ScoutingDossier)
        .filter(ScoutingDossier.player_id == str(player_id), ScoutingDossier.season == season)
        .first()
    )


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
    return without_archetype(saved.dossier_text)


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
            # A failed report shouldn't cost anything, so nothing is paid to make its template searchable.
            vector = [] if has_key(agent) and is_built_in(text) else agent.embed_text(text)

        # Writing can take a minute, so someone else may have saved a report since.
        saved = saved_report(db, player_id, season)
        keep = saved and is_built_in(text) and (has_key(agent) or not is_built_in(saved.dossier_text))
        # Whoever asked for a first report gets the one that was saved meanwhile. Only a failed replacement is an error.
        if can_rewrite(saved, agent, request) and not (keep and not replacing):
            if keep:
                raise HTTPException(
                    status_code=503, detail="The AI couldn't write a new report right now, so the saved report was kept."
                )
            if not vector and saved:
                vector = saved.embedding  # made from an older text on the same player, which beats not being found
            db.query(ScoutingDossier).filter(
                ScoutingDossier.player_id == player_id, ScoutingDossier.season == season
            ).delete()
            saved = ScoutingDossier(
                player_id=player_id,
                player_name=matched["player_name"],
                season=season,
                dossier_text=text,
                embedding=vector if vector is not None and len(vector) else None,
            )
            db.add(saved)
            db.commit()

    return DossierResponse(
        player_id=player_id,
        player_name=matched["player_name"],
        position_type=position_type,
        dossier=report_to_show(db, saved),
        indexed=saved.embedding is not None,
        can_rewrite=can_rewrite(saved, agent, request),
    )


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


def receiver_report(matched: Dict[str, Any]) -> Callable[[ScoutingAgent], str]:
    return lambda agent: agent.generate_receiver_dossier(player_name=matched["player_name"], metrics=matched)


@app.get("/health")
def health_check():
    return {"status": "online", "system": "Apex-NGS Core"}


@app.get("/api/system/status")
def system_status(request: Request, db: Session = Depends(get_db)):
    """What is loaded and configured, so the web app can explain a missing feature."""
    indexed = (
        db.query(ScoutingDossier.season, func.count(ScoutingDossier.id))
        .filter(ScoutingDossier.embedding.is_not(None))
        .group_by(ScoutingDossier.season)
        .all()
    )
    configured = has_key(get_agent())
    return {
        "seasons": available_seasons(db),
        "indexed_dossiers": {str(season): count for season, count in indexed},
        "gemini_configured": configured,
        "can_index": configured and limits.is_owner(request),  # the web app hides the index button from others
        "primary_model": PRIMARY_MODEL,
        "fallback_model": FALLBACK_MODEL,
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


@app.get("/api/analytics/week")
def get_week(response: Response, week: Optional[int] = None, db: Session = Depends(get_db),
             now: datetime = Depends(fantasy.get_now)):
    """A week's games with scores, betting lines, each side's strength and the injury report. The week now on, unless asked."""
    found = find_week(db, week, now)
    if found["games"]:
        response.headers["Cache-Control"] = "public, max-age=600, s-maxage=1800"
    return found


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
        "indexed": saved is not None and saved.embedding is not None,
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


@app.post("/api/scout/batch-index", dependencies=OWN_PAGES_ONLY)
def batch_index_leaders(request: Request, season: Optional[int] = None, db: Session = Depends(get_db)):
    """Indexes one season's 6 most-targeted receivers and 4 highest-rated QBs with immediate commit per player."""
    agent = get_agent()
    if has_key(agent):  # without a key nothing is written
        limits.owner_only(request)
    receivers, qbs = select_index_leaders(db, season=season)
    if not receivers and not qbs:
        return {"status": "complete", "indexed_count": 0}
    with paid(agent, db, request, INDEX_COST):
        indexed_count = index_players(agent, db, receivers, qbs)
    return {"status": "complete", "indexed_count": indexed_count}


def index_players(agent: ScoutingAgent, db: Session, receivers: List[Dict[str, Any]], qbs: List[Dict[str, Any]]) -> int:
    indexed_count = 0

    for r in receivers:
        profile_text = (
            f"Tactical Scouting Profile: {r['player_name']} ({r['team']}). Position: Wide Receiver. "
            f"Tracking Metrics: Separation {r['separation']:.2f} yds, Cushion {r['cushion']:.2f} yds, "
            f"Route Separation Index {r['route_separation_index']:.2f}, Intended Air Yards {r['air_yards']:.1f} yds, "
            f"Catch Rate {r['catch_pct']:.1f}%, Targets {r['targets']}. "
            f"Archetype: {'Speedy downfield vertical burner with elite acceleration and deep burst' if r['air_yards'] > 11.0 else 'High-volume separation technician winning with sharp route cuts against press coverage'}."
        )
        vec = agent.embed_text(profile_text)
        if vec:
            db.query(ScoutingDossier).filter(
                ScoutingDossier.player_id == r["player_id"], ScoutingDossier.season == r["season"]
            ).delete()
            db.add(
                ScoutingDossier(
                    player_id=r["player_id"],
                    player_name=r["player_name"],
                    season=r["season"],
                    dossier_text=profile_text,
                    embedding=vec,
                )
            )
            db.commit()
            indexed_count += 1

    for q in qbs:
        profile_text = (
            f"Tactical Scouting Profile: {q['player_name']} ({q['team']}). Position: Quarterback. "
            f"Tracking Metrics: Time to Throw {q['time_to_throw']:.2f}s, Tight Window Aggressiveness {q['aggressiveness']:.1f}%, "
            f"Passer Rating {q['passer_rating']:.1f}, CPOE {q['cpoe']:.1f}%, Pressure Risk Index {q['pressure_risk_index']:.2f}. "
            f"Archetype: {'Deliberate pocket passer who holds football and attacks intermediate windows' if q['time_to_throw'] > 2.7 else 'Rapid rhythm distributor getting ball out under 2.5 seconds'}."
        )
        vec = agent.embed_text(profile_text)
        if vec:
            db.query(ScoutingDossier).filter(
                ScoutingDossier.player_id == q["player_id"], ScoutingDossier.season == q["season"]
            ).delete()
            db.add(
                ScoutingDossier(
                    player_id=q["player_id"],
                    player_name=q["player_name"],
                    season=q["season"],
                    dossier_text=profile_text,
                    embedding=vec,
                )
            )
            db.commit()
            indexed_count += 1

    return indexed_count


@app.post("/api/analytics/semantic-search", dependencies=OWN_PAGES_ONLY)
def semantic_search(payload: SearchQuery, request: Request, db: Session = Depends(get_db)):
    """Executes pgvector cosine distance search natively using SQLAlchemy pgvector operator."""
    if len(payload.query) > MAX_QUERY:
        raise HTTPException(status_code=422, detail=f"Keep the search to {MAX_QUERY} characters or fewer.")
    if not 1 <= payload.limit <= MAX_RESULTS:
        raise HTTPException(status_code=422, detail=f"Ask for 1 to {MAX_RESULTS} results.")
    agent = get_agent()
    query_vector = []
    if payload.query.strip():  # a blank query never reaches Gemini
        with paid(agent, db, request):
            query_vector = agent.embed_text(payload.query)

    if not query_vector:
        raise HTTPException(status_code=400, detail="Failed to compute embedding for query.")

    filters = [ScoutingDossier.embedding.is_not(None)]
    if payload.season is not None:
        filters.append(ScoutingDossier.season == payload.season)

    total_indexed = db.query(ScoutingDossier).filter(*filters).count()
    if total_indexed == 0:
        return {"results": [], "total_indexed": 0}

    dist_expr = ScoutingDossier.embedding.cosine_distance(query_vector)

    matches = (
        db.query(ScoutingDossier, dist_expr.label("distance"))
        .filter(*filters)
        .order_by(dist_expr.asc())
        .limit(payload.limit)
        .all()
    )

    results = []
    for dossier, distance in matches:
        dist_val = float(distance) if distance is not None else 1.0
        similarity = max(0.0, 1.0 - dist_val)
        results.append({
            "player_id": dossier.player_id,
            "player_name": dossier.player_name,
            "season": dossier.season,
            "dossier": report_to_show(db, dossier),
            "similarity_score": round(similarity, 3),
        })

    return {"results": results, "total_indexed": total_indexed}


app.include_router(fantasy.router)
app.include_router(refresh.router)

# Last, because it adds a catch-all route.
mount_web(app)
