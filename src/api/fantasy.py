"""Routes for the start/sit page. Errors are always {"detail": "a sentence for the visitor"}."""
import logging
import re
from datetime import datetime, timezone
from typing import Annotated, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException as StarletteHTTPException

from src.api import limits
from src.db.models import FantasyFormula, FantasyPlayer
from src.db.session import get_db
from src.fantasy import chat, lineup, lookups, picks, sleeper, weather
from src.fantasy.scoring import Scoring

logger = logging.getLogger(__name__)

NOT_LOADED = "Start/sit data hasn't been loaded on this site yet."
UNKNOWN_PLAYER = "We don't have data for one of those players."
NO_KEY = "AI answers aren't set up on this site. Picks still work without them."

TOO_LARGE = "That request is too large. Send up to 25 players."
PLAYERS_BYTES = 10_000  # a full roster takes about 1,500
ASK_BYTES = 100_000  # the longest conversation, with every character escaped

WHAT_TO_FIX = {
    "week": "Choose a week from 1 to 18.",
    "scoring": "Choose PPR, half PPR or standard scoring.",
    "question": "Write a question of up to 300 characters.",
    "slots": "Choose up to 2 QB, 4 RB, 5 WR, 3 TE, 4 flex and 2 superflex slots, and at least one slot in all.",
    "started": "Only players on this roster can already be in the lineup.",
    "history": "This conversation is too long to continue. Start a new one.",
}


def _what_to_fix(error: RequestValidationError, path: str) -> str:
    fields = [part for problem in error.errors() for part in problem["loc"] if isinstance(part, str)]
    if "player_ids" in fields:
        if path.startswith(f"{router.prefix}/lineup"):
            return "Choose 1 to 25 different players."
        return "Choose up to 4 different players." if path.endswith("/ask") else "Choose 2 to 4 different players."
    # A bad history item also has a field called "question", so the outer field is checked first.
    field = next((name for name in ("history", *WHAT_TO_FIX) if name in fields), None)
    return WHAT_TO_FIX.get(field, "Something in that request wasn't filled in correctly.")


def _at_most(request: Request, limit: int, detail: str = TOO_LARGE) -> Request:
    """The same request, refused before it is read or parsed if its body is larger than the limit."""
    length = request.headers.get("content-length", "")
    if length.isdecimal() and int(length) > limit:
        raise HTTPException(status_code=413, detail=detail)
    left = limit

    async def receive():  # a body sent in chunks does not say how long it is
        nonlocal left
        message = await request.receive()
        left -= len(message.get("body", b""))
        if left < 0:
            raise HTTPException(status_code=413, detail=detail)
        return message

    return Request(request.scope, receive)


class PlainErrorRoute(APIRoute):
    """Turns errors into sentences here, so the other routes keep FastAPI's own format."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handler(request: Request):
            try:
                if self.path.endswith("/ask"):
                    request = _at_most(request, ASK_BYTES, "That question is too large to send.")
                else:
                    request = _at_most(request, PLAYERS_BYTES)
                return await handle(request)
            except RequestValidationError as error:
                status, detail = 422, _what_to_fix(error, self.path)
            except picks.NotLoaded:
                status, detail = 503, NOT_LOADED
            except picks.UnknownPlayer:
                status, detail = 404, UNKNOWN_PLAYER
            except StarletteHTTPException as error:
                if error.status_code != 400 or error.detail != "There was an error parsing the body":
                    raise
                status, detail = 400, "Something in that request wasn't filled in correctly."
            return JSONResponse(status_code=status, content={"detail": detail})

        return handler


router = APIRouter(prefix="/api/fantasy", tags=["fantasy"], route_class=PlainErrorRoute)


def get_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _one_line(text):
    return re.sub(r"[\s\x00-\x1f\x7f]+", " ", text).strip() if isinstance(text, str) else text


PlayerId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9-]{1,20}$")]
Question = Annotated[str, BeforeValidator(_one_line), StringConstraints(min_length=1, max_length=300)]


def _different(ids: List[str]) -> List[str]:
    if len(set(ids)) != len(ids):
        raise ValueError("the same player twice")
    return ids


class PickRequest(BaseModel):
    player_ids: List[PlayerId] = Field(min_length=2, max_length=4)
    week: Optional[int] = Field(default=None, ge=1, le=18)
    scoring: Scoring = "ppr"

    different = field_validator("player_ids")(_different)


class Exchange(BaseModel):
    question: Question
    answer: str = Field(max_length=1500)


class AskRequest(PickRequest):
    player_ids: List[PlayerId] = Field(default=[], max_length=4)
    question: Question
    history: List[Exchange] = Field(default=[], max_length=3)


class Slots(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a kicker slot must not be ignored silently

    QB: int = Field(default=1, ge=0, le=2)
    RB: int = Field(default=2, ge=0, le=4)
    WR: int = Field(default=2, ge=0, le=5)
    TE: int = Field(default=1, ge=0, le=3)
    FLEX: int = Field(default=1, ge=0, le=4)
    SUPERFLEX: int = Field(default=0, ge=0, le=2)

    @model_validator(mode="after")
    def at_least_one(self):
        if not any(self.model_dump().values()):
            raise ValueError("no slots")
        return self


class RosterRequest(BaseModel):
    player_ids: List[PlayerId] = Field(min_length=1, max_length=25)
    scoring: Scoring = "ppr"
    slots: Slots = Slots()

    different = field_validator("player_ids")(_different)


class LineupRequest(RosterRequest):
    week: Optional[int] = Field(default=None, ge=1, le=18)
    started: List[PlayerId] = Field(default=[], max_length=25)

    @field_validator("started")
    @classmethod
    def on_the_roster(cls, started, info):
        # A roster that is wrong itself is reported on its own.
        if not set(started) <= set(info.data.get("player_ids", started)):
            raise ValueError("not on the roster")
        return started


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
        ],
        "examples": picks.examples(db, now),
    }


@router.get("/lineup/example")
def get_example_lineup(db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    """A roster for someone who wants to see a lineup before adding his own players."""
    return picks.example_lineup(db, now) or {"week": None, "player_ids": []}


@router.get("/sleeper-ids")
def get_sleeper_ids(response: Response, db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    """For reading a team from Sleeper: our id for each player we cover, and the position of everyone else."""
    season, _ = picks.current_week(db, now)
    covered = set(db.scalars(select(FantasyPlayer.player_id).where(FantasyPlayer.last_season >= season - 1)))
    db.rollback()  # gives the connection back, because a download can take seconds
    try:
        people = sleeper.people(season)
    except sleeper.Unavailable as error:
        raise HTTPException(status_code=503, detail="Teams can't be read from Sleeper right now. Try again later.") from error
    response.headers["Cache-Control"] = "public, max-age=3600, s-maxage=3600"
    return {
        "season": season,
        "players": {number: who["player_id"] for number, who in people.items() if who["player_id"] in covered},
        "others": {number: who["position"] for number, who in people.items() if who["player_id"] not in covered},
    }


@router.get("/weather")
def get_weather(response: Response, week: Annotated[int, Query(ge=1, le=18)], db: Session = Depends(get_db),
                now: datetime = Depends(get_now)):
    """What to expect at each game still to come. Only an extra, so a failure is no error."""
    season, _ = picks.current_week(db, now)
    games = weather.upcoming(db, season, week, now)
    db.rollback()  # gives the connection back, because the forecast can take seconds
    found, complete = weather.describe_all(games, now)
    response.headers["Cache-Control"] = f"public, max-age=600, s-maxage={1800 if complete else 300}"
    return {"week": week, "games": found}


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


@router.post("/lineup", dependencies=[Depends(limits.own_pages_only)])
def post_lineup(body: LineupRequest, db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    try:
        return lineup.build(db, body.player_ids, body.week, body.scoring, body.slots.model_dump(), body.started, now)
    except lineup.UnknownWeek as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.post("/lineup/history", dependencies=[Depends(limits.own_pages_only)])
def post_lineup_history(body: RosterRequest, db: Session = Depends(get_db), now: datetime = Depends(get_now)):
    return lineup.report_card(db, body.player_ids, body.scoring, body.slots.model_dump(), now)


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
