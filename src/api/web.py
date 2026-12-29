"""Serves the built web app (web/dist) from the API, so both share one port and origin."""
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from html import escape
from pathlib import Path
from typing import Dict, List, Mapping, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select

from src.fantasy.picks import TEAM_NAMES
from src.db.models import FantasyPlayer, PlayerStat
from src.db.session import SessionLocal

logger = logging.getLogger(__name__)

DEFAULT_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"

NAME = "Apex"
HOME = f"{NAME}: See what the box score misses"
ABOUT = "The NFL stat you know, beside what it leaves out. Players, teams, fantasy and a daily game, in plain words."
# What web/index.html has, and what the title and tags of each page take the place of.
PLAIN_TITLE = f"<title>{NAME}</title>"
IMAGE = "share.png"
IMAGE_SAYS = "Apex. See what the box score misses. Two dots on a line, apart: what everyone sees, and what it misses."

# Title and description of each page, by its address. The titles are also in web/src/App.tsx.
PAGES = {
    "/": (None, ABOUT),
    "/start-sit": ("Start/Sit", "Who to start in fantasy: what the points say, and the chances behind them."),
    "/lineup": ("Lineup", "Enter your fantasy roster once and get your best lineup every week."),
    "/teams": ("Teams", "The points every NFL team scores and allows, beside how good it is on every play."),
    "/this-week": ("This week", "Every NFL game this week, how the teams match up, who to watch, and what happened."),
    "/history": ("History", "Every NFL team and player since 1999: is this season good compared with the past?"),
    "/quarterbacks": ("Quarterbacks", "Every NFL quarterback's completion rate, beside how hard his throws were."),
    "/running-backs": ("Running backs", "Every NFL running back's yards, beside how many he gained on his own."),
    "/receivers": ("Wide receivers", "Every NFL wide receiver's yards, beside how open he gets."),
    "/tight-ends": ("Tight ends", "Every NFL tight end's yards, beside how open he gets."),
    "/edge-rushers": ("Edge rushers", "Every NFL edge rusher's sacks, beside how often he bothers the quarterback."),
    "/defensive-tackles": ("Defensive tackles", "Every NFL defensive tackle's sacks, beside how often he bothers the quarterback."),
    "/linebackers": ("Linebackers", "Every NFL linebacker's tackles, beside the ones he misses."),
    "/cornerbacks": ("Cornerbacks", "Every NFL cornerback's interceptions, beside the yards he allows."),
    "/safeties": ("Safeties", "Every NFL safety's interceptions, beside the yards he allows."),
    "/kickers": ("Kickers", "How often every NFL kicker makes it, beside how far he tries from."),
    "/punters": ("Punters", "How far every NFL punter kicks, beside how much of it counts."),
    "/compare": ("Compare", "Two NFL players side by side: what the box score says, and what it misses."),
    "/coverage": ("Coverage", "Which coverages suit an NFL receiver, and which slow him down."),
    "/simulator": ("Simulator", "Change a real NFL pass on a simulated 3D field and see the chance of a catch move. Or watch a pass stop at the throw and guess: caught or picked?"),
    "/go-long": ("Go Long", "Name NFL players. The less obvious your answer, the farther you throw."),
    "/blitz": ("Blitz", "Ask Blitz about scores, players, injuries, standings and fantasy football, and get an answer in plain words."),
    "/privacy": ("Privacy", "What this site keeps, what stays in your browser, and what happens to the messages you send to Blitz."),
    "/terms": ("Terms", "The rules for using this site and Blitz, and what the numbers can and can't promise."),
    "/status": ("Data status", "When the numbers on this site were last updated."),
}

# An address "/" with any of these is an older link to Receivers, as web/src/App.tsx has it too.
OLD_KEYS = ("season", "wr", "qb", "q", "team", "min", "sort", "dir")

# Pages about one position, and the key in their address that holds the player.
PLAYER_KEYS = {
    "/receivers": "wr", "/quarterbacks": "qb",
    **{path: "player" for path in (
        "/running-backs", "/tight-ends", "/edge-rushers", "/defensive-tackles", "/linebackers", "/cornerbacks", "/safeties",
        "/kickers", "/punters",
    )},
}

PLAYER_ID = re.compile(r"[0-9A-Za-z-]{1,20}")
HOST = re.compile(r"[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?")
NAMES_TIMEOUT = 1.0
MAX_QUERY = 500

# Names have a thread of their own, because the driver can wait minutes for a database that is down.
_lookups = ThreadPoolExecutor(max_workers=2, thread_name_prefix="names")


class Assets(StaticFiles):
    """File names change whenever their content does, so browsers and a CDN in front of the app may keep them."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "public, max-age=31536000, s-maxage=31536000, immutable"
        return response


def _read_names(ids: List[str]) -> Dict[str, str]:
    with SessionLocal() as db:
        rows = db.execute(select(FantasyPlayer.player_id, FantasyPlayer.player_name).where(FantasyPlayer.player_id.in_(ids)))
        names = {player_id: name for player_id, name in rows}
        others = [player_id for player_id in ids if player_id not in names]
        if others:  # defenders and kickers
            found = select(PlayerStat.player_id, PlayerStat.player_name).where(PlayerStat.player_id.in_(others), PlayerStat.week == 0)
            names.update({player_id: name for player_id, name in db.execute(found)})
        return names


def player_names(ids: List[str]) -> List[str]:
    """In the order asked, or nothing unless every player is known. Never raises, and never takes long."""
    if not ids or not all(PLAYER_ID.fullmatch(player_id) for player_id in ids):
        return []
    lookup = _lookups.submit(_read_names, ids)
    try:
        names = lookup.result(timeout=NAMES_TIMEOUT)
    except Exception as error:
        lookup.cancel()
        logger.warning("No player names for a page title: %s", type(error).__name__)
        return []
    return [names[player_id] for player_id in ids] if all(player_id in names for player_id in ids) else []


def _title(path: str, query: Mapping[str, str]) -> Optional[str]:
    """Names the players a link is about, or the round of the guessing game, as web/src/PageTitle.tsx does in the browser."""
    if path == "/start-sit":
        ids = list(dict.fromkeys(part.strip() for part in query.get("p", "").split(",", 4)[:4] if part.strip()))
        names = player_names(ids) if len(ids) > 1 else []
        if names:
            return f"{', '.join(names[:-1])} or {names[-1]}"
    elif path == "/compare":
        a, b = query.get("a", ""), query.get("b", "")
        names = player_names([a, b]) if a and b and a != b else []
        if names:
            return f"{names[0]} and {names[1]} compared"
    elif path == "/history" and "player" in query:
        names = player_names([query["player"]])
        if names:
            return f"{names[0]}, season by season"
    elif path == "/history" and query.get("team") in TEAM_NAMES:
        return f"{TEAM_NAMES[query['team']]} since {2002 if query['team'] == 'HOU' else 1999}"
    elif path == "/simulator" and "round" in query:
        return f"Caught or picked? Round {query['round']}" if re.fullmatch(r"[0-9]{1,2}", query["round"]) else "Caught or picked?"
    elif path in PLAYER_KEYS:
        names = player_names([query.get(PLAYER_KEYS[path], "")])
        if names:
            return names[0]
    return PAGES[path][0] if path in PAGES else "Not found"


def site_address(request: Request) -> Optional[str]:
    """Where this site is, for tags that need a whole address, or None if only the request says so.

    Anyone can send any Host. Vercel only passes on requests for addresses that belong to the project.
    """
    production = os.getenv("VERCEL_PROJECT_PRODUCTION_URL", "").strip().lower()
    if production and os.getenv("VERCEL_ENV") == "production" and HOST.fullmatch(production):
        return f"https://{production}"
    host = request.headers.get("host", "").strip().lower()
    if not HOST.fullmatch(host):
        host = ""
    if os.getenv("VERCEL") and host:
        return f"https://{host}"
    if re.sub(r":\d+$", "", host) in ("localhost", "127.0.0.1"):
        return f"http://{host}"
    allowed = [entry.strip().rstrip("/").lower() for entry in os.getenv("ALLOWED_ORIGINS", "").split(",")]
    sites = [entry for entry in allowed if HOST.fullmatch(re.sub(r"^https?://", "", entry)) and "://" in entry]
    return next((entry for entry in sites if entry.split("://")[1] == host), sites[0] if sites else None)


def page_tags(request: Request, path: str, has_image: bool) -> str:
    """The title, and what a chat app shows for a link. Everything from outside is escaped."""
    path = "/" + path.strip("/").lower()
    query = request.query_params
    if path == "/" and any(key in query for key in OLD_KEYS):
        path = "/receivers"
    title = _title(path, query)
    title = f"{title} | {NAME}" if title else HOME
    about = PAGES.get(path, PAGES["/"])[1]
    tags = {"og:site_name": NAME, "og:type": "website", "og:locale": "en_US", "og:title": title, "og:description": about}
    site = site_address(request)
    # A lineup's address holds someone's roster, which has no place in a preview.
    if site and path in PAGES and not (path == "/lineup" and query) and len(str(query)) <= MAX_QUERY:
        tags["og:url"] = f"{site}{path}{'?' if query else ''}{query}"
    if site and has_image:
        tags.update({
            "og:image": f"{site}/{IMAGE}", "og:image:type": "image/png", "og:image:width": "1200",
            "og:image:height": "630", "og:image:alt": IMAGE_SAYS,
        })
    lines = [f"<title>{escape(title)}</title>", f'<meta name="description" content="{escape(about)}" />']
    lines += [f'<meta property="{key}" content="{escape(value)}" />' for key, value in tags.items()]
    twitter = {"card": "summary_large_image" if "og:image" in tags else "summary"}
    twitter.update({name: tags[f"og:{name}"] for name in ("title", "description", "image", "image:alt") if f"og:{name}" in tags})
    lines += [f'<meta name="twitter:{key}" content="{escape(value)}" />' for key, value in twitter.items()]
    return "\n    ".join(lines)


def mount_web(app: FastAPI, dist: Path = DEFAULT_DIST) -> bool:
    """Call after every API route is registered: this adds a catch-all. Does nothing if the app isn't built."""
    index = dist / "index.html"
    if not index.is_file():
        return False

    app.mount("/assets", Assets(directory=dist / "assets"), name="web-assets")
    # From web/public. Only these names are served, so an address can't reach any other file.
    public = {file.name for file in dist.iterdir() if file.is_file() and file != index}

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str, request: Request):
        # Screens such as /compare are routed in the browser, so they all load index.html.
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        if path in public:
            # These keep their names when they change, so they are only kept for a day.
            return FileResponse(dist / path, headers={"Cache-Control": "public, max-age=86400, s-maxage=86400"})
        page = index.read_text(encoding="utf-8").replace(PLAIN_TITLE, page_tags(request, path, IMAGE in public), 1)
        # Asset names change on every build, so index.html must be revalidated.
        return HTMLResponse(page, headers={"Cache-Control": "no-cache"})

    return True
