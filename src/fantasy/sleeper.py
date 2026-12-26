"""Which of our players a Sleeper player id belongs to. The browser talks to Sleeper itself; this only translates.

Source: nflverse rosters (https://github.com/nflverse/nflverse-data), which list both ids.
"""
import csv
import threading
import time
from typing import Dict, Optional

import httpx

from src.fantasy.sources import NFLVERSE

ROSTER = f"{NFLVERSE}/rosters/roster_{{}}.csv"
KEEP_SECONDS = 6 * 3600

_lock = threading.Lock()
_kept: Dict[int, tuple] = {}


class Unavailable(Exception):
    pass


def _download(season: int, transport: Optional[httpx.BaseTransport]) -> Dict[str, dict]:
    with httpx.Client(follow_redirects=True, timeout=15, transport=transport) as client:
        response = client.get(ROSTER.format(season))
        response.raise_for_status()
    people = {}
    for row in csv.DictReader(response.text.splitlines()):
        number = (row.get("sleeper_id") or "").partition(".")[0]  # some exports write 4881.0
        if number.isdecimal() and row.get("gsis_id"):
            people[number] = {"player_id": row["gsis_id"], "position": row.get("position") or ""}
    if not people:
        raise ValueError("no Sleeper ids in the roster file")
    return people


def people(season: int, transport: Optional[httpx.BaseTransport] = None) -> Dict[str, dict]:
    """Sleeper id to {player_id, position} for everyone on a roster this season, kept for a few hours."""
    with _lock:
        kept = _kept.get(season)
        if kept and time.monotonic() - kept[0] < KEEP_SECONDS:
            return kept[1]
        try:
            found = _download(season, transport)
        except (httpx.HTTPError, ValueError) as error:
            if kept:  # yesterday's list is nearly the same
                return kept[1]
            raise Unavailable() from error
        _kept[season] = (time.monotonic(), found)
        return found
