"""Daily limits on the features that cost money, counted in the database so every worker shares them.

Addresses are never stored or logged: a visitor is a salted hash that changes every day.
"""
import hashlib
import hmac
import ipaddress
import logging
import os
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import HTTPException, Request
from sqlalchemy import delete, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from src.db.models import AiUsage
from src.db.session import DATABASE_URL

logger = logging.getLogger(__name__)

Kind = Literal["question", "report"]
PER_VISITOR = {"question": ("AI_QUESTIONS_PER_VISITOR", 15), "report": ("AI_REPORTS_PER_VISITOR", 20)}
SITE_LIMIT = ("AI_REQUESTS_PER_DAY", 300)
SAVED_PICKS_PER_VISITOR = 200

# The row that counts the whole site. Real visitors are 64 hex characters, so they can't collide with it.
SITE = {"kind": "all", "visitor": "site"}

USAGE = AiUsage.__table__
INSERTS = {"postgresql": postgresql.insert, "sqlite": sqlite.insert}


def _setting(name: str, default: int) -> int:
    value = os.getenv(name, "").strip()
    if not value:
        return default
    try:
        return max(0, int(value))
    except ValueError:
        logger.warning("%s is not a whole number, using %s", name, default)
        return default


def limit(kind: Kind) -> int:
    return _setting(*PER_VISITOR[kind])


def _today() -> date:
    return datetime.now(timezone.utc).date()


def _parse_address(text: str):
    """An address as proxies write it, which may include a port. None if it isn't one."""
    text = text.strip().strip('"')
    if text.startswith("["):
        text = text[1:].split("]")[0]
    elif text.count(":") == 1:
        text = text.split(":")[0]
    try:
        return ipaddress.ip_address(text.split("%")[0])
    except ValueError:
        return None


def client_address(request: Request) -> str:
    """The visitor's address, with IPv6 cut to the /64 that one household or server gets."""
    host = request.client.host if request.client else ""
    proxies = _setting("TRUSTED_PROXIES", 0)
    if proxies:
        # Each proxy appends the address it saw. Anything further left was typed by the visitor.
        hops = ",".join(request.headers.getlist("x-forwarded-for")).split(",")
        if len(hops) >= proxies and _parse_address(hops[-proxies]):
            host = hops[-proxies]
    address = _parse_address(host)
    if address is None:
        return host
    if address.version == 6:
        if address.ipv4_mapped:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network((int(address), 64), strict=False))
    return str(address)


def _salt() -> str:
    # Every worker must use the same salt, and this repository is public, so there is no built-in value.
    return os.getenv("VISITOR_SALT", "").strip() or hmac.new(
        DATABASE_URL.encode(), b"apex-ngs visitor salt", hashlib.sha256
    ).hexdigest()


def _visitor(request: Request, day: date) -> str:
    return hashlib.sha256(f"{_salt()}|{day.isoformat()}|{client_address(request)}".encode()).hexdigest()


def _take(db: Session, day: date, kind: str, visitor: str, most: int) -> Optional[int]:
    """Adds one unless that would pass `most`. One statement, so requests at the same moment can't both slip in."""
    if most <= 0:
        return None
    insert = INSERTS[db.get_bind().dialect.name]
    statement = (
        insert(USAGE)
        .values(day=day, kind=kind, visitor=visitor, count=1)
        .on_conflict_do_update(
            index_elements=[USAGE.c.day, USAGE.c.kind, USAGE.c.visitor],
            set_={"count": USAGE.c.count + 1},
            where=USAGE.c.count < most,
        )
        .returning(USAGE.c.count)
    )
    return db.execute(statement).scalar()


def _with_table(db: Session, action):
    """Runs `action`, creating the table first if this database is older than the limits. Fails closed."""
    try:
        return action()
    except SQLAlchemyError:
        db.rollback()
    try:
        db.execute(CreateTable(USAGE, if_not_exists=True))
        db.commit()
    except SQLAlchemyError:
        db.rollback()  # another worker may have created it at the same moment
    try:
        return action()
    except SQLAlchemyError as error:
        db.rollback()
        logger.error("AI limits can't be counted (%s), so AI requests are refused", type(error).__name__)
        raise HTTPException(status_code=503, detail="AI features aren't set up on this site yet.") from error


def _forget_old_visitors(db: Session, day: date) -> None:
    db.execute(delete(USAGE).where(USAGE.c.day < day - timedelta(days=2), USAGE.c.visitor != SITE["visitor"]))


def spend(db: Session, request: Request, kind: Kind) -> int:
    """Counts one AI request and returns how many are left. Raises 429 without counting it when none are."""
    day = _today()
    visitor = _visitor(request, day)
    most, site_most = limit(kind), _setting(*SITE_LIMIT)

    def take():
        # Always the visitor before the site, so two requests can't wait on each other's rows.
        mine = _take(db, day, kind, visitor, most)
        everyone = None if mine is None else _take(db, day, **SITE, most=site_most)
        if everyone is None:
            db.rollback()  # gives back the visitor's own count when the site is full
            return mine, None
        if everyone == 1:
            _forget_old_visitors(db, day)
        db.commit()
        return mine, everyone

    mine, everyone = _with_table(db, take)
    if mine is None:
        what = "AI questions" if kind == "question" else "AI reports and searches"
        raise HTTPException(
            status_code=429,
            detail=f"You've reached today's limit for {what} ({most} per visitor). It resets at midnight UTC.",
        )
    if everyone is None:
        raise HTTPException(
            status_code=429,
            detail="This site has reached its AI limit for today. It resets at midnight UTC.",
        )
    request.state.ai_spent = (day, kind, visitor)
    return min(most - mine, site_most - everyone)


def refund(db: Session, request: Request) -> None:
    """Gives back what `spend` counted for this request."""
    spent = getattr(request.state, "ai_spent", None)
    if spent is None:
        return
    request.state.ai_spent = None
    day, kind, visitor = spent
    try:
        for row_kind, row_visitor in [(kind, visitor), (SITE["kind"], SITE["visitor"])]:
            db.execute(
                update(USAGE)
                .where(
                    USAGE.c.day == day,
                    USAGE.c.kind == row_kind,
                    USAGE.c.visitor == row_visitor,
                    USAGE.c.count > 0,
                )
                .values(count=USAGE.c.count - 1)
            )
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        logger.warning("Could not give back an AI request (%s)", type(error).__name__)


def left(db: Session, request: Request, kind: Kind) -> int:
    day = _today()

    def used(row_kind, visitor):
        query = select(USAGE.c.count).where(
            USAGE.c.day == day, USAGE.c.kind == row_kind, USAGE.c.visitor == visitor
        )
        return db.execute(query).scalar() or 0

    try:
        mine, everyone = used(kind, _visitor(request, day)), used(SITE["kind"], SITE["visitor"])
    except SQLAlchemyError:
        db.rollback()
        mine = everyone = 0  # no table yet, so nothing has been used
    return max(0, min(limit(kind) - mine, _setting(*SITE_LIMIT) - everyone))


def may_save_pick(db: Session, request: Request) -> bool:
    """Counts one saved pick, apart from the AI limits. Keeps one visitor from filling the table."""
    day = _today()

    def take():
        count = _take(db, day, "save", _visitor(request, day), SAVED_PICKS_PER_VISITOR)
        db.commit()
        return count

    return _with_table(db, take) is not None
