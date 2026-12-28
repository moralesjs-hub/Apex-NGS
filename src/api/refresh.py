"""The data refresh that the host's scheduler calls. On Vercel, vercel.json says when."""
import hmac
import logging
import os
from datetime import date
from typing import Callable, Dict

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from src.agents.scouting_writer import ScoutingAgent
from src.analytics.reports import renew_vectors
from src.db.session import SessionLocal
from src.fantasy import ingest
from src.ingestion import ngs_loader, player_stats, team_stats

logger = logging.getLogger(__name__)

router = APIRouter()


def scheduler_only(request: Request) -> None:
    """Lets in whoever sends CRON_SECRET, as Vercel's scheduler does. Without one set, nobody."""
    secret = os.getenv("CRON_SECRET", "").strip()
    sent = request.headers.get("authorization", "")
    if not secret or not hmac.compare_digest(sent.encode(), f"Bearer {secret}".encode()):
        raise HTTPException(status_code=401, detail="Only the site's scheduler can do this.")


def refresh_ngs() -> None:
    with SessionLocal() as db:
        seasons = ngs_loader.seasons_to_refresh(db, date.today())
    ngs_loader.ingest_seasons(seasons)


def refresh_vectors() -> None:
    """Search works without the reports this is for, so a failure doesn't fail the run. The next one tries again."""
    try:
        with SessionLocal() as db:
            renew_vectors(db, ScoutingAgent())
    except Exception as error:
        logger.warning("The search vectors weren't renewed (%s)", type(error).__name__)


def _outcome(name: str, load: Callable[[], None]) -> str:
    try:
        load()
    except ingest.AlreadyRunning:
        return "already running"  # the scheduler may send the same run twice
    except Exception:
        logger.exception("The %s refresh failed. The site keeps the data it had.", name)
        return "failed"
    return "loaded"


@router.get("/api/cron/refresh", include_in_schema=False, dependencies=[Depends(scheduler_only)])
def refresh_data():
    """Loads each set of data. If one fails, the others are still loaded, and the run counts as failed."""
    # Fantasy first: it creates the tables that a new database is missing.
    outcomes: Dict[str, str] = {
        "fantasy": _outcome("fantasy", ingest.refresh),
        "next_gen_stats": _outcome("Next Gen Stats", refresh_ngs),
        "positions": _outcome("player stats", player_stats.refresh),
        "teams": _outcome("team stats", team_stats.refresh),
    }
    refresh_vectors()
    return JSONResponse(outcomes, status_code=500 if "failed" in outcomes.values() else 200)
