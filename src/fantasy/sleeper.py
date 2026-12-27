"""Which of our players a Sleeper player id belongs to. The browser talks to Sleeper itself; this only translates.

Source: nflverse rosters (https://github.com/nflverse/nflverse-data), which list both ids.
"""
import csv
import threading
import time
from typing import Dict, Optional, Tuple

import httpx

from src.fantasy.sources import NFLVERSE

ROSTER = f"{NFLVERSE}/rosters/roster_{{}}.csv"
KEEP_SECONDS = 6 * 3600
RETRY_SECONDS = 5 * 60  # after a failure, so that visitors don't each wait for the next one

_lock = threading.Lock()
_kept: Dict[int, Tuple[float, Optional[Dict[str, dict]]]] = {}  # by season: good until, and what was found


class Unavailable(Exception):
    pass


def _download(season: int, transport: Optional[httpx.BaseTransport]) -> Dict[str, dict]:
    with httpx.Client(follow_redirects=True, timeout=8, transport=transport) as client:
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
    until, found = _kept.get(season, (0.0, None))
    # One visitor waits for a new list. The others get the last one, which is nearly the same.
    if time.monotonic() >= until and _lock.acquire(blocking=found is None):
        try:
            until, found = _kept.get(season, (0.0, None))
            if time.monotonic() >= until:
                try:
                    found, keep = _download(season, transport), KEEP_SECONDS
                except (httpx.HTTPError, ValueError):
                    keep = RETRY_SECONDS
                _kept[season] = (time.monotonic() + keep, found)
        finally:
            _lock.release()
    if found is None:
        raise Unavailable()
    return found
