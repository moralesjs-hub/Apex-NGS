"""Routes for the start/sit page. Errors are always {"detail": "a sentence for the visitor"}."""
import logging
import re
from datetime import datetime, timezone
from typing import Annotated, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, BeforeValidator, Field, StringConstraints, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from src.api import limits
from src.db.models import FantasyFormula, FantasyPlayer
from src.db.session import get_db
from src.fantasy import chat, lookups, picks
from src.fantasy.scoring import Scoring

logger = logging.getLogger(__name__)

NOT_LOADED = "Start/sit data hasn't been loaded on this site yet."
UNKNOWN_PLAYER = "We don't have data for one of those players."
NO_KEY = "AI answers aren't set up on this site. Picks still work without them."

WHAT_TO_FIX = {
    "week": "Choose a week from 1 to 18.",
    "scoring": "Choose PPR, half PPR or standard scoring.",
    "question": "Write a question of up to 300 characters.",
    "history": "This conversation is too long to continue. Start a new one.",
}


def _what_to_fix(error: RequestValidationError, path: str) -> str:
    fields = [part for problem in error.errors() for part in problem["loc"] if isinstance(part, str)]
    if "player_ids" in fields:
        return "Choose up to 4 different players." if path.endswith("/ask") else "Choose 2 to 4 different players."
    # A bad history item also has a field called "question", so the outer field is checked first.
    field = next((name for name in ("history", *WHAT_TO_FIX) if name in fields), None)
    return WHAT_TO_FIX.get(field, "Something in that request wasn't filled in correctly.")


class PlainErrorRoute(APIRoute):
    """Turns errors into sentences here, so the other routes keep FastAPI's own format."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handler(request: Request):
            try:
                return await handle(request)
            except RequestValidationError as error:
                status, detail = 422, _what_to_fix(error, self.path)
            except picks.NotLoaded:
                status, detail = 503, NOT_LOADED
            except picks.UnknownPlayer:
                status, detail = 404, UNKNOWN_PLAYER
            return JSONResponse(status_code=status, content={"detail": detail})

        return handler


router = APIRouter(prefix="/api/fantasy", tags=["fantasy"], route_class=PlainErrorRoute)


def get_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _one_line(text):
    return re.sub(r"[\s\x00-\x1f\x7f]+", " ", text).strip() if isinstance(text, str) else text


PlayerId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9-]{1,20}$")]
Question = Annotated[str, BeforeValidator(_one_line), StringConstraints(min_length=1, max_length=300)]


class PickRequest(BaseModel):
    player_ids: List[PlayerId] = Field(min_length=2, max_length=4)
    week: Optional[int] = Field(default=None, ge=1, le=18)
    scoring: Scoring = "ppr"

    @field_validator("player_ids")
    @classmethod
    def different(cls, ids):
        if len(set(ids)) != len(ids):
            raise ValueError("the same player twice")
        return ids


class Exchange(BaseModel):
    question: Question
    answer: str = Field(max_length=1500)


class AskRequest(PickRequest):
    player_ids: List[PlayerId] = Field(default=[], max_length=4)
    question: Question
    history: List[Exchange] = Field(default=[], max_length=3)


def _choose_week(db: Session, week: Optional[int], now: datetime) -> int:
    loaded = {row["week"] for row in picks.weeks(db, now)}
    if not loaded:
        raise picks.NotLoaded()
    if week is None:
        week = picks.current_week(db, now)[1]
    if week not in loaded:
        raise HTTPException(status_code=404, detail=f"There are no projections for week {week}.")
    return week


@router.get("/status")
def get_status(request: Request, db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    season = week = updated_at = None
    weeks = []
    try:
        season, week = picks.current_week(db, now)
        weeks = picks.weeks(db, now)
        updated_at = db.scalar(select(func.max(FantasyFormula.updated_at)))
    except picks.NotLoaded:
        db.rollback()
    return {
        "loaded": bool(weeks),
        "season": season,
        "week": week,
        "weeks": weeks,
        "updated_at": updated_at.isoformat(timespec="seconds") + "Z" if updated_at else None,
        "questions": {
            "enabled": chat.configured(),
            "left": limits.left(db, request, "question"),
            "limit": limits.limit("question"),
        },
    }


@router.get("/players")
def get_players(db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    """Everyone who played this season or last, by name."""
    season, _ = picks.current_week(db, now)
    players = db.scalars(
        select(FantasyPlayer)
        .where(FantasyPlayer.last_season >= season - 1)
        .order_by(FantasyPlayer.player_name, FantasyPlayer.player_id)
    )
    return {
        "players": [
            {
                "player_id": player.player_id,
                "player_name": player.player_name,
                "position": player.position,
                "team": player.team or "FA",
            }
            for player in players
        ]
    }


@router.post("/pick", dependencies=[Depends(limits.own_pages_only)])
def post_pick(body: PickRequest, request: Request, db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    week = _choose_week(db, body.week, now)
    pick = picks.make_pick(db, body.player_ids, week, body.scoring, now)
    if pick["upcoming"] and pick["runner_up"]:
        try:
            if limits.may_save_pick(db, request):
                picks.save_pick(db, pick, now)
        except Exception as error:
            # The visitor still gets the pick. It only goes missing from the track record.
            db.rollback()
            logger.warning("Could not save a pick (%s)", type(error).__name__)
    return pick


@router.post("/ask", dependencies=[Depends(limits.own_pages_only)])
def post_ask(body: AskRequest, request: Request, db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    week = _choose_week(db, body.week, now)
    season, _ = picks.current_week(db, now)
    if body.player_ids:
        known = db.scalar(select(func.count()).where(FantasyPlayer.player_id.in_(body.player_ids)))
        if known != len(body.player_ids):
            raise picks.UnknownPlayer()
    if not chat.configured():
        raise HTTPException(status_code=503, detail=NO_KEY)

    context = lookups.Context(
        season=season, week=week, scoring=body.scoring, player_ids=tuple(body.player_ids), now=now
    )
    with limits.slot("question"):
        questions_left = limits.spend(db, request, "question")
        try:
            answer = chat.answer(db, body.question, context, [item.model_dump() for item in body.history])
        except chat.ChatUnavailable as error:
            if not error.billable:
                limits.refund(db, request, site=not error.sent)
            raise HTTPException(status_code=503, detail=str(error)) from error
    return {**answer, "questions_left": questions_left}


@router.get("/track-record")
def get_track_record(scoring: Scoring = "ppr", db: Session = Depends(get_db)):
    return picks.track_record(db, scoring)
