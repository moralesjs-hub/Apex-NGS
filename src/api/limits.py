"""Who may use the features that cost money, and how often.

Daily limits are counted in the database, so every worker shares them. There a visitor is a salted hash that changes
every day, and nothing in this app stores or logs the address itself. Uvicorn's own access log does print addresses,
so the Dockerfile turns it off. A proxy in front of the app may keep a log of its own.
"""
import hashlib
import hmac
import ipaddress
import logging
import os
import threading
import time
from collections import Counter
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Request
from sqlalchemy import delete, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateTable

from src.db.models import AiUsage
from src.db.session import DATABASE_URL

logger = logging.getLogger(__name__)

Kind = Literal["question", "report", "chat"]
PER_VISITOR = {
    "question": ("AI_QUESTIONS_PER_VISITOR", 15), "report": ("AI_REPORTS_PER_VISITOR", 20), "chat": ("AI_CHATS_PER_VISITOR", 40),
}
SITE_LIMIT = ("AI_REQUESTS_PER_DAY", 300)
SAVED_PICKS_PER_VISITOR = 200

# How many requests may wait for the AI at the same time in one process. A question or a report holds a worker thread, and
# the site has 40 for everything. A chat with Blitz holds none.
AT_ONCE = {
    "question": threading.BoundedSemaphore(8), "report": threading.BoundedSemaphore(4), "chat": threading.BoundedSemaphore(20),
}
# How many of those chats one visitor may have at the same time, and who has them now.
CHATS_AT_ONCE = 3
_chatting: Counter = Counter()
_chatting_lock = threading.Lock()
# How many messages to Blitz one visitor may send in a minute.
BURST, WINDOW = 15, 60
BUSY = "The AI is busy with other visitors right now. This wasn't counted, so try again in a minute."

LOCAL_NETWORKS = [ipaddress.ip_network(network) for network in (
    "127.0.0.0/8", "0.0.0.0/32", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "::1/128", "fc00::/7", "fe80::/10",
)]

# The row that counts the whole site. Real visitors are 64 hex characters, so they can't collide with it. The site's
# count of one kind sits beside it, under that kind.
SITE = {"kind": "all", "visitor": "site"}
WHAT = {"question": "AI questions", "report": "AI reports and searches", "chat": "messages to Blitz"}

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


def _proxies() -> int:
    """How many proxies to trust. Vercel is always one: it replaces whatever X-Forwarded-For the visitor sent."""
    return _setting("TRUSTED_PROXIES", 1 if os.getenv("VERCEL") else 0)


def limit(kind: Kind) -> int:
    return _setting(*PER_VISITOR[kind])


def _share(site_most: int) -> int:
    """How much of the site's limit one kind may use, so that no kind can use up everything.

    Rounded up, because a limit of 1 still has to let one request through.
    """
    return -(-2 * site_most // 3)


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


def _hops(request: Request) -> list:
    """What the proxies in front of the app say they saw, the nearest proxy last."""
    values = request.headers.getlist("x-forwarded-for")
    return ",".join(values).split(",") if values else []


def client_address(request: Request) -> str:
    """The visitor's address, with IPv6 cut to the /64 that one household or server gets."""
    host = request.client.host if request.client else ""
    proxies = _proxies()
    if proxies:
        # Each proxy appends the address it saw. Anything further left was typed by the visitor.
        hops = _hops(request)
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


def _is_local(address) -> bool:
    if address is None:
        return False
    address = getattr(address, "ipv4_mapped", None) or address
    return any(address in network for network in LOCAL_NETWORKS)


def _host(text: str) -> str:
    """The host name in a Host header or an origin, without the port."""
    try:
        return (urlsplit(text if "//" in text else f"//{text}").hostname or "").rstrip(".")
    except ValueError:
        return ""


def from_this_network(request: Request) -> bool:
    """True if the request comes from this computer or its private network, Docker's included.

    Behind a proxy everyone arrives from a private address. So every address the proxies report has to be private too,
    and the site must have been opened by a local name. That is not proof: a caller can invent the Host header, and some
    proxies replace it. A public site has to set ADMIN_TOKEN.
    """
    hops = _hops(request)
    if len(hops) < _proxies() or {"forwarded", "x-real-ip"} & set(request.headers):
        return False
    peer = request.client.host if request.client else ""
    if not all(_is_local(_parse_address(address)) for address in [peer, *hops]):
        return False
    host = _host(request.headers.get("host", ""))
    # A name without a dot can only be a local one, such as localhost or a Docker service.
    return bool(host) and (_is_local(_parse_address(host)) or "." not in host or host.endswith(".local"))


def own_pages_only(request: Request) -> None:
    """Refuses requests that a browser sends for another website, which would spend this site's AI allowance.

    Browsers name the page's site in Origin. Programs send no Origin, and are held back by the daily limits.
    """
    origin = request.headers.get("origin")
    allowed = {entry.strip().rstrip("/").lower() for entry in os.getenv("ALLOWED_ORIGINS", "").split(",")} - {""}
    if origin is None:
        # A link loaded as an image or a frame sends no Origin, but browsers still say that it is for another site.
        foreign = (request.headers.get("sec-fetch-site") == "cross-site"
                   and request.headers.get("sec-fetch-dest") != "document")
    elif origin.lower() in allowed:
        foreign = False
    else:
        # A proxy may replace Host and pass on the original. A browser can't be made to send that for another site.
        forwarded = ",".join(request.headers.getlist("x-forwarded-host")).split(",")
        hosts = {_host(host.strip()) for host in [request.headers.get("host", ""), *forwarded]} - {""}
        page = _host(origin)
        # In development the page is on localhost:5173 and Vite passes requests on to 127.0.0.1:8000.
        this_computer = {"localhost", "127.0.0.1", "::1"}
        foreign = page not in hosts and not (page in this_computer and hosts & this_computer)
    if foreign:
        raise HTTPException(
            status_code=403,
            detail="This request came from another website. If this is your site, add its address to ALLOWED_ORIGINS.",
        )


def is_owner(request: Request) -> bool:
    """True for whoever sends ADMIN_TOKEN. Without one set, for this computer and its private network."""
    token = os.getenv("ADMIN_TOKEN", "").strip()
    if token:
        return hmac.compare_digest(request.headers.get("x-admin-token", "").encode(), token.encode())
    return from_this_network(request)


def owner_only(request: Request) -> None:
    if is_owner(request):
        return
    if os.getenv("ADMIN_TOKEN", "").strip():
        detail = "Only the site's owner can do this. Send the ADMIN_TOKEN setting in an X-Admin-Token header."
    else:
        detail = (
            "This only works from the computer or private network the site runs on. To allow it from elsewhere, set "
            "ADMIN_TOKEN in .env, restart the API and send it in an X-Admin-Token header."
        )
    raise HTTPException(status_code=403, detail=detail)


@contextmanager
def slot(kind: Kind):
    """Holds one of the places for requests waiting on the AI. Raises 503 at once when all are taken."""
    if not AT_ONCE[kind].acquire(blocking=False):
        raise HTTPException(status_code=503, detail=BUSY)
    try:
        yield
    finally:
        AT_ONCE[kind].release()


@contextmanager
def chat_slot(request: Request):
    """A place for a chat with Blitz. Raises 429 when this visitor already has CHATS_AT_ONCE of them."""
    visitor = client_address(request)
    with _chatting_lock:
        if _chatting[visitor] >= CHATS_AT_ONCE:
            raise HTTPException(
                status_code=429, detail="Blitz is still answering your other messages. Wait until one is finished.",
                headers={"Retry-After": "10"},
            )
        _chatting[visitor] += 1
    try:
        with slot("chat"):
            yield
    finally:
        with _chatting_lock:
            _chatting[visitor] -= 1
            if not _chatting[visitor]:
                del _chatting[visitor]  # nobody's address stays


def _salt() -> str:
    # Every worker must use the same salt, and this repository is public, so there is no built-in value.
    return os.getenv("VISITOR_SALT", "").strip() or hmac.new(
        DATABASE_URL.encode(), b"apex-ngs visitor salt", hashlib.sha256
    ).hexdigest()


def _visitor(request: Request, day: date) -> str:
    return hashlib.sha256(f"{_salt()}|{day.isoformat()}|{client_address(request)}".encode()).hexdigest()


def _take(db: Session, day: date, kind: str, visitor: str, most: int, amount: int = 1) -> Optional[int]:
    """Adds `amount` unless that would pass `most`. One statement, so requests at the same moment can't both slip in."""
    if most < amount:
        return None
    insert = INSERTS[db.get_bind().dialect.name]
    statement = (
        insert(USAGE)
        .values(day=day, kind=kind, visitor=visitor, count=amount)
        .on_conflict_do_update(
            index_elements=[USAGE.c.day, USAGE.c.kind, USAGE.c.visitor],
            set_={"count": USAGE.c.count + amount},
            where=USAGE.c.count <= most - amount,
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


def spend(db: Session, request: Request, kind: Kind, amount: int = 1) -> int:
    """Counts `amount` AI requests and returns how many are left. Raises 429 without counting when too few are."""
    day = _today()
    visitor = _visitor(request, day)
    most, site_most = limit(kind), _setting(*SITE_LIMIT)
    # With a small limit, one index build can be more than the share. It may still be the first of the day.
    share = max(_share(site_most), amount)

    def take():
        # Always in this order, so two requests can't wait on each other's rows.
        mine = _take(db, day, kind, visitor, most, amount)
        same_kind = None if mine is None else _take(db, day, kind, SITE["visitor"], share, amount)
        everyone = None if same_kind is None else _take(db, day, **SITE, most=site_most, amount=amount)
        if everyone is None:
            db.rollback()  # gives back what was counted before the row that is full
            return mine, same_kind, None
        if everyone == amount:  # the first of the day
            _forget_old_visitors(db, day)
        db.commit()
        return mine, same_kind, everyone

    mine, same_kind, everyone = _with_table(db, take)
    if amount > min(most, site_most):
        raise HTTPException(
            status_code=429,
            detail=f"This counts as {amount} AI requests, more than this site allows in a day. "
                   "The site's owner can raise the limits.",
        )
    if amount > 1 and everyone is None:
        raise HTTPException(
            status_code=429,
            detail=f"This counts as {amount} AI requests, and fewer than that are left for today. "
                   "The count starts again at midnight UTC.",
        )
    if mine is None:
        raise HTTPException(
            status_code=429,
            detail=f"You've reached today's limit for {WHAT[kind]} ({most} per visitor). It resets at midnight UTC.",
        )
    if same_kind is None:
        raise HTTPException(
            status_code=429,
            detail=f"This site has reached today's limit for {WHAT[kind]}. It resets at midnight UTC.",
        )
    if everyone is None:
        raise HTTPException(
            status_code=429,
            detail="This site has reached its AI limit for today. It resets at midnight UTC.",
        )
    request.state.ai_spent = (day, kind, visitor, amount)
    return min(most - mine, max(0, share - same_kind), site_most - everyone)


def _count_at_upstash(visitor: str, window: int) -> Optional[int]:
    """How many this makes in the window, or None if Upstash isn't set up or doesn't answer."""
    url, token = (os.getenv(f"UPSTASH_REDIS_REST_{name}", "").strip() for name in ("URL", "TOKEN"))
    if not url or not token:
        return None
    key = f"blitz:burst:{visitor}:{window}"
    try:
        response = httpx.post(
            f"{url.rstrip('/')}/pipeline", headers={"Authorization": f"Bearer {token}"}, timeout=1.5,
            json=[["INCR", key], ["EXPIRE", key, WINDOW]],
        )
        response.raise_for_status()
        return int(response.json()[0]["result"])
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, KeyError, IndexError, TypeError) as error:
        logger.warning("Upstash failed (%s), so the database counts", type(error).__name__)
        return None


def not_too_fast(db: Session, request: Request) -> None:
    """Counts one message to Blitz. Raises 429 when this visitor sent too many within the minute."""
    now, day = int(time.time()), _today()
    window, visitor = now // WINDOW, _visitor(request, day)
    count = _count_at_upstash(visitor, window)

    def take():
        # The minute is part of the kind, so each one starts from zero. Old ones go with the day's other rows.
        taken = _take(db, day, f"burst{window % 1440}", visitor, BURST)
        db.commit()
        return taken

    if (_with_table(db, take) is None) if count is None else (count > BURST):
        raise HTTPException(
            status_code=429, detail="That's a lot of messages at once. Wait a moment and try again.",
            headers={"Retry-After": str(WINDOW - now % WINDOW)},
        )


def until_midnight() -> int:
    """Seconds until the daily limits start again."""
    now = datetime.now(timezone.utc)
    return 86_400 - (now.hour * 3600 + now.minute * 60 + now.second)


def refund(db: Session, request: Request, site: bool = True) -> None:
    """Gives back what `spend` counted for this request. Without `site`, only the visitor's own count.

    The site's counts are what caps the bill, so they have to stay for anything the AI may have charged for.
    """
    spent = getattr(request.state, "ai_spent", None)
    if spent is None:
        return
    request.state.ai_spent = None
    day, kind, visitor, amount = spent
    try:
        rows = [(kind, visitor)] + ([(kind, SITE["visitor"]), (SITE["kind"], SITE["visitor"])] if site else [])
        for row_kind, row_visitor in rows:
            db.execute(
                update(USAGE)
                .where(
                    USAGE.c.day == day,
                    USAGE.c.kind == row_kind,
                    USAGE.c.visitor == row_visitor,
                    USAGE.c.count >= amount,
                )
                .values(count=USAGE.c.count - amount)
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
        mine, same_kind, everyone = (
            used(kind, _visitor(request, day)), used(kind, SITE["visitor"]), used(SITE["kind"], SITE["visitor"])
        )
    except SQLAlchemyError:
        db.rollback()
        mine = same_kind = everyone = 0  # no table yet, so nothing has been used
    site_most = _setting(*SITE_LIMIT)
    return max(0, min(limit(kind) - mine, _share(site_most) - same_kind, site_most - everyone))


def may_save_pick(db: Session, request: Request) -> bool:
    """Counts one saved pick, apart from the AI limits. Keeps one visitor from filling the table."""
    day = _today()

    def take():
        count = _take(db, day, "save", _visitor(request, day), SAVED_PICKS_PER_VISITOR)
        db.commit()
        return count

    return _with_table(db, take) is not None
