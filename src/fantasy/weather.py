"""The weather at the games still to come.

Forecasts: Open-Meteo (https://open-meteo.com), free for non-commercial use under CC BY 4.0. Projections leave weather
out. What wind has done to scoring is on the page, measured on the games since 2012.
"""
import threading
import time
from datetime import datetime, timedelta
from typing import Dict, List, NamedTuple, Optional, Sequence, Tuple

import httpx
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.orm import Session

from src.db.models import FantasyGame, FantasyVenue

FORECAST = "https://api.open-meteo.com/v1/forecast"
AHEAD = timedelta(days=7)  # further ahead, wind can't be forecast well enough to act on
GAME = 4  # hours, counted from the one with the kickoff
KEEP_SECONDS = 30 * 60
RETRY_SECONDS = 5 * 60

WINDY = 15  # mph; from here on passing games have scored clearly less
COLD = 20  # degrees Fahrenheit
WET = 0.1  # inches over the game
SNOWY = 0.5
LIKELY = 50  # percent

# Latitude and longitude. A stadium that isn't here gets no forecast.
STADIUMS = {
    "ATL97": (33.755, -84.401), "BAL00": (39.278, -76.623), "BOS00": (42.091, -71.264), "BUF00": (42.774, -78.792),
    "CAR00": (35.226, -80.853), "CHI98": (41.862, -87.617), "CIN00": (39.095, -84.516), "CLE00": (41.506, -81.700),
    "DAL00": (32.748, -97.093), "DEN00": (39.744, -105.020), "GNB00": (44.501, -88.062), "HOU00": (29.685, -95.411),
    "IND00": (39.760, -86.164), "JAX00": (30.324, -81.637), "KAN00": (39.049, -94.484), "MIA00": (25.958, -80.239),
    "NAS00": (36.166, -86.771), "NYC01": (40.813, -74.074), "PHI00": (39.901, -75.168), "PHO00": (33.528, -112.263),
    "PIT00": (40.447, -80.016), "SEA00": (47.595, -122.332), "SFO01": (37.403, -121.970), "TAM00": (27.976, -82.503),
    "WAS00": (38.908, -76.864),
}
HOURLY = ("temperature_2m", "precipitation", "precipitation_probability", "snowfall", "wind_speed_10m")


class Game(NamedTuple):
    game_id: str
    teams: Tuple[str, str]
    kickoff: datetime  # UTC
    stadium: str
    roof: Optional[str]


_lock = threading.Lock()
_kept: Dict[Tuple[Game, ...], Tuple[float, Optional[List[dict]]]] = {}  # good until, and what to say of each game


def upcoming(db: Session, season: int, week: int, now: datetime) -> Tuple[Game, ...]:
    found = db.query(FantasyGame, FantasyVenue).join(FantasyVenue, FantasyVenue.game_id == FantasyGame.game_id).filter(
        FantasyGame.season == season, FantasyGame.week == week, FantasyGame.kickoff > now,
    ).order_by(FantasyGame.kickoff, FantasyGame.game_id)
    try:
        return tuple(Game(game.game_id, (game.home_team, game.away_team), game.kickoff, venue.stadium_id, venue.roof)
                     for game, venue in found)
    except (OperationalError, ProgrammingError):  # the table is made by the first load after an update
        db.rollback()
        return ()


def _say(game: Game, kind: str, text: str) -> dict:
    return {"teams": list(game.teams), "kind": kind, "text": text}


def describe_all(games: Sequence[Game], now: datetime,
                 transport: Optional[httpx.BaseTransport] = None) -> Tuple[List[dict], bool]:
    """What to say of each game, and whether every forecast that should be there is."""
    out, outside = [], []
    for game in games:
        if game.roof in ("dome", "closed"):
            out.append(_say(game, "indoors", "Indoors"))
        elif game.roof is None:
            out.append(_say(game, "roof", "The roof can open. The forecast shows here if it does"))
        elif game.kickoff > now + AHEAD:
            out.append(_say(game, "later", "The forecast shows here 7 days before the game"))
        elif game.stadium in STADIUMS:
            outside.append(game)
    forecasts = _forecasts(tuple(outside), transport)
    return out + (forecasts or []), forecasts is not None


def _download(games: Sequence[Game], transport: Optional[httpx.BaseTransport]) -> List[dict]:
    places = sorted({game.stadium for game in games})
    hour = "%Y-%m-%dT%H:00"
    with httpx.Client(timeout=8, transport=transport) as client:
        response = client.get(FORECAST, params={
            "latitude": ",".join(str(STADIUMS[place][0]) for place in places),
            "longitude": ",".join(str(STADIUMS[place][1]) for place in places),
            "hourly": ",".join(HOURLY), "timezone": "GMT",
            "temperature_unit": "fahrenheit", "wind_speed_unit": "mph", "precipitation_unit": "inch",
            "start_hour": min(game.kickoff for game in games).strftime(hour),
            "end_hour": (max(game.kickoff for game in games) + timedelta(hours=GAME - 1)).strftime(hour),
        })
        response.raise_for_status()
    answer = response.json()
    # One place is answered on its own, several as a list.
    forecasts = dict(zip(places, answer if isinstance(answer, list) else [answer], strict=True))
    out = []
    for game in games:
        hourly = forecasts[game.stadium]["hourly"]
        start = hourly["time"].index(game.kickoff.strftime(hour))
        out.append(_say(game, *describe({name: hourly[name][start:start + GAME] for name in HOURLY})))
    return out


def describe(hours: Dict[str, List[float]]) -> Tuple[str, str]:
    """The kind of weather that matters most in these hours, and all of it in words."""
    wind = round(sum(hours["wind_speed_10m"]) / len(hours["wind_speed_10m"]))
    likely = max(hours["precipitation_probability"]) >= LIKELY
    snow = likely and sum(hours["snowfall"]) >= SNOWY
    rain = likely and not snow and sum(hours["precipitation"]) >= WET
    temperature = round(hours["temperature_2m"][0])
    kind = ("wind" if wind >= WINDY else "snow" if snow else "rain" if rain
            else "cold" if temperature <= COLD else "fair")
    text = f"{str(temperature).replace('-', '−')}°F, wind {wind} mph"
    return kind, f"{text}, {'snow' if snow else 'rain'} likely" if snow or rain else text


def _forecasts(games: Tuple[Game, ...], transport: Optional[httpx.BaseTransport]) -> Optional[List[dict]]:
    """None when there is no answer. Kept for half an hour."""
    if not games:
        return []
    until, found = _kept.get(games, (0.0, None))
    if time.monotonic() < until:
        return found
    with _lock:  # visitors who come at the same time share one download
        until, found = _kept.get(games, (0.0, None))
        if time.monotonic() < until:
            return found
        try:
            found, keep = _download(games, transport), KEEP_SECONDS
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, ZeroDivisionError):
            # An older forecast is no use close to a game, so there is none until the next try.
            found, keep = None, RETRY_SECONDS
        now = time.monotonic()
        for key in [key for key, (end, _) in _kept.items() if end <= now]:
            del _kept[key]
        _kept[games] = (now + keep, found)
        return found
