"""The route behind Blitz. docs/specs/blitz-integration.md has the contract.

Errors before the answer starts are {"detail": "a sentence for the visitor", "code": "..."}.
"""
import base64
import binascii
import json
import re
from typing import AsyncIterator, List, Literal, Optional
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from src.agents import gateway
from src.api import limits
from src.api.fantasy import _at_most
from src.api.web import PAGES
from src.blitz.chat import Reply
from src.blitz.teams import RENAMED, TEAMS
from src.db.session import SessionLocal

BODY_BYTES = 4 * 1024 * 1024
MAX_MESSAGES = 40
MAX_CHARACTERS = 2000
MAX_ANSWER = 40_000  # Blitz's own earlier answers come back with every message
MAX_IMAGES = 2  # in a message
MAX_IMAGES_IN_ALL = 4
MAX_COMMAS = 30_000  # several times what the longest chat has. Pictures have none
GAMES = ("/go-long", "/simulator")  # the screens that App.tsx marks with `game`
SCORING = {"ppr": "ppr", "half_ppr": "half", "standard": "standard", "none": None}

NOT_CONFIGURED = "Blitz isn't set up on this site yet."
OFF = "Blitz is off while you play."
TOO_LARGE = "That's too large to send. Use smaller pictures or start a new chat."
INVALID = "Blitz couldn't read that message. Start a new chat and try again."

router = APIRouter()


class Refused(Exception):
    def __init__(self, status: int, code: str, detail: str, headers: Optional[dict] = None):
        super().__init__(code)
        self.response = JSONResponse({"detail": detail, "code": code}, status, headers)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


def _is_picture(kind: str, start: bytes) -> bool:
    if kind == "image/webp":
        return start[:4] == b"RIFF" and start[8:12] == b"WEBP"
    return start.startswith(b"\x89PNG\r\n\x1a\n" if kind == "image/png" else b"\xff\xd8\xff")


class Image(Strict):
    name: str = Field(max_length=300)
    type: Literal["image/png", "image/jpeg", "image/webp"]
    url: str = Field(max_length=BODY_BYTES)

    @model_validator(mode="after")
    def really_a_picture(self):
        """Only the picture itself. An address would make the AI provider fetch whatever a stranger names."""
        start = f"data:{self.type};base64,"
        if not self.url.startswith(start):
            raise ValueError("Use a PNG, JPEG or WebP picture.")
        try:
            content = base64.b64decode(self.url[len(start):], validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("That picture couldn't be read.") from None
        if not _is_picture(self.type, content[:12]):
            raise ValueError("Use a PNG, JPEG or WebP picture.")
        return self


class ChatMessage(Strict):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=MAX_ANSWER)
    images: List[Image] = Field(default=[], max_length=MAX_IMAGES, fail_fast=True)

    @model_validator(mode="after")
    def within_limits(self):
        if self.role == "assistant" and self.images:
            raise ValueError("Only your own messages can have pictures.")
        if self.role == "user" and len(self.content) > MAX_CHARACTERS:
            raise ValueError(f"Keep a message to {MAX_CHARACTERS:,} characters or fewer.")
        return self

    def for_model(self) -> dict:
        if not self.images:
            return {"role": self.role, "content": self.content}
        text = [{"type": "text", "text": self.content}] if self.content.strip() else []
        return {"role": self.role, "content": text + [{"type": "image_url", "image_url": {"url": i.url}} for i in self.images]}


class Preferences(Strict):
    favorite_teams: List[str] = Field(default=[], max_length=len(TEAMS), fail_fast=True)
    fantasy_format: Literal["none", "ppr", "half_ppr", "standard"] = "none"

    @field_validator("favorite_teams")
    @classmethod
    def known(cls, teams):
        teams = [RENAMED.get(team, team) for team in teams]
        if not TEAMS.issuperset(teams):
            raise ValueError("One of your favorite teams isn't on the list.")
        return list(dict.fromkeys(teams))


class ChatRequest(Strict):
    messages: List[ChatMessage] = Field(min_length=1, max_length=MAX_MESSAGES, fail_fast=True)
    preferences: Preferences = Preferences()
    page: str = Field(default="/blitz", max_length=200)

    @model_validator(mode="after")
    def a_question(self):
        if sum(len(message.images) for message in self.messages) > MAX_IMAGES_IN_ALL:
            raise ValueError(f"A chat can have up to {MAX_IMAGES_IN_ALL} pictures. Start a new one to send more.")
        last = self.messages[-1]
        if last.role != "user" or not (last.content.strip() or last.images):
            raise ValueError("Write a message first.")
        return self


TOO_MANY = {
    "messages": "This chat is too long to continue. Start a new one.",
    "images": f"Send up to {MAX_IMAGES} pictures with a message.",
}


def _what_to_fix(error: ValidationError) -> str:
    """The sentence of the first check above that failed. Pydantic's own say nothing to a visitor."""
    for problem in error.errors(include_input=False, include_url=False):
        if problem["type"] == "value_error":
            return str(problem["ctx"]["error"])
        if problem["type"] == "too_long" and problem["loc"][-1] in TOO_MANY:
            return TOO_MANY[problem["loc"][-1]]
    return INVALID


def _page(address: str) -> str:
    """The page of an address: "/simulator" for "/%73imulator/x?m=1"."""
    return "/" + re.split("[/?#]", unquote(address).strip("/ ").lower())[0]


async def _read(request: Request) -> ChatRequest:
    try:
        body = await _at_most(request, BODY_BYTES).body()
    except HTTPException:
        raise Refused(413, "too_large", TOO_LARGE) from None
    # Every item of a list or an object after the first takes a comma, and reading millions of them blocks everyone.
    if body.count(b",") > MAX_COMMAS:
        raise Refused(400, "invalid", INVALID)
    try:
        return ChatRequest.model_validate_json(body)
    except ValidationError as error:
        raise Refused(400, "invalid", _what_to_fix(error)) from None


def _with_db(action, *args, **options):
    with SessionLocal() as db:
        return action(db, *args, **options)


def _refused(error: HTTPException) -> Refused:
    """The refusal of one of the limits as an answer of this route."""
    if error.status_code == 429:
        return Refused(429, "rate_limited", error.detail, error.headers or {"Retry-After": str(limits.until_midnight())})
    return Refused(503, "busy", error.detail)


async def _count(limit, request: Request, *args) -> None:
    """Runs one of the limits in a thread. Its refusals become answers of this route."""
    try:
        await run_in_threadpool(_with_db, limit, request, *args)
    except HTTPException as error:
        raise _refused(error) from None


class Answer(StreamingResponse):
    """Frees the visitor's place however the stream ends, also when it never starts."""

    def __init__(self, content, place):
        headers = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
        super().__init__(content, media_type="application/x-ndjson", headers=headers)
        self.place = place

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.place.__exit__(None, None, None)


async def _lines(reply: Reply, request: Request) -> AsyncIterator[str]:
    async for event in reply.events():
        if event["type"] == "error" and not reply.answered:
            # The visitor doesn't pay for an answer that never began. The site does if the model may have charged for it.
            await run_in_threadpool(_with_db, limits.refund, request, site=not reply.sent)
        yield json.dumps(event, ensure_ascii=False) + "\n"


@router.post("/api/blitz/chat")
async def chat(request: Request):
    try:
        try:
            limits.own_pages_only(request)
        except HTTPException as error:
            raise Refused(403, "forbidden", error.detail) from None
        if not gateway.api_key():
            raise Refused(503, "not_configured", NOT_CONFIGURED)
        await _count(limits.not_too_fast, request)
        body = await _read(request)
        page = _page(body.page)
        if page in GAMES:
            raise Refused(403, "blitz_off", OFF)

        place = limits.chat_slot(request)
        try:
            place.__enter__()
        except HTTPException as error:
            raise _refused(error) from None
        try:
            await _count(limits.spend, request, "chat")
            title = PAGES[page][0] if page in PAGES else None
            reply = Reply([message.for_model() for message in body.messages if message.content.strip() or message.images],
                          body.preferences.favorite_teams, SCORING[body.preferences.fantasy_format], title)
            return Answer(_lines(reply, request), place)
        except BaseException:
            place.__exit__(None, None, None)
            raise
    except Refused as refused:
        return refused.response
