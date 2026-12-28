"""Live sports data from ESPN's public pages, shortened to what an answer needs.

The addresses are fixed. Only a league from LEAGUES, digits and a player's name ever go into them.
"""
import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx

from src.fantasy.lookups import LookupFailed, _eastern

logger = logging.getLogger(__name__)

KNOWN = ("QB", "WR", "RB", "TE")  # the NFL positions that fans ask about first
LEAGUES = {
    "nfl": "football/nfl", "nba": "basketball/nba", "mlb": "baseball/mlb", "nhl": "hockey/nhl", "wnba": "basketball/wnba",
    "ncaaf": "football/college-football", "ncaab": "basketball/mens-college-basketball", "soccer": "soccer/eng.1",
}
SITE = "https://site.api.espn.com/apis/site/v2/sports"
STANDINGS = "https://site.api.espn.com/apis/v2/sports"
SEARCH = "https://site.web.api.espn.com/apis/common/v3/search"

TIMEOUT = 8.0  # for one whole download
MOST_BYTES = 25_000_000  # the NFL's injuries are about 12 million, everything else is far less
MOST_KEPT = 300
DOWN = "ESPN isn't answering right now."

# Short names in lower case. ESPN writes LAR where others write LA for the Rams.
SHORT_CITIES = {"la": "los angeles", "ny": "new york"}
NICKNAMES = {"nfl": {"la": "lar", "niners": "49ers"}}

Get = Callable[[str, Dict[str, str]], dict]

_kept: Dict[tuple, Tuple[float, Any]] = {}  # until when, and what
_lock = threading.Lock()
# Questions about the same thing wait for one download. A few locks shared by all keys do.
_loading = [threading.Lock() for _ in range(32)]


def download(url: str, params: Dict[str, str], transport: Optional[httpx.BaseTransport] = None) -> dict:
    deadline, content = time.monotonic() + TIMEOUT, bytearray()
    try:
        with httpx.Client(transport=transport, timeout=TIMEOUT) as client, client.stream("GET", url, params=params) as response:
            if response.status_code != 200:
                raise ValueError(f"HTTP {response.status_code}")
            for part in response.iter_bytes():
                content += part
                if len(content) > MOST_BYTES or time.monotonic() > deadline:
                    raise ValueError("too large or too slow")
        data = json.loads(content)
        if not isinstance(data, dict):
            raise ValueError("not an object")
        return data
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("ESPN failed: %s", type(error).__name__ if isinstance(error, httpx.HTTPError) else str(error)[:60])
        raise LookupFailed(DOWN) from None


def _keep(key: tuple, seconds: float, load: Callable[[], Any]) -> Any:
    """What `load` gives, or what it gave less than `seconds` ago. Failures aren't kept."""
    with _loading[hash(key) % len(_loading)]:
        with _lock:
            until, value = _kept.get(key, (0.0, None))
        if until > time.monotonic():
            return value
        value = load()
        now = time.monotonic()
        with _lock:
            for old in [k for k, (end, _) in _kept.items() if end <= now]:
                del _kept[old]
            while len(_kept) >= MOST_KEPT:
                del _kept[next(iter(_kept))]
            _kept[key] = (now + seconds, value)
        return value


# ESPN leaves things out depending on the league and on whether a game has begun, so nothing is taken for granted.

def _dict(value: Any) -> dict:
    return value if isinstance(value, dict) else {}


def _items(value: Any) -> List[dict]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _first(value: Any) -> dict:
    return next(iter(_items(value)), {})


def _text(value: Any, most: int = 300) -> Optional[str]:
    return (str(value).strip()[:most] or None) if isinstance(value, (str, int, float)) else None


def _tidy(**values: Any) -> dict:
    """Without what is missing, so the model doesn't take an empty value for a fact."""
    return {name: value for name, value in values.items() if value not in (None, "", [], {})}


def _cut(most: int, total: int, what: str) -> Optional[str]:
    return f"Only the first {most} of {total} {what}." if total > most else None


def _when(value: Any) -> Optional[str]:
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return f"{_eastern(moment.astimezone(timezone.utc).replace(tzinfo=None))} ET, {moment.year}"


def _status(holder: Any) -> Tuple[Optional[str], Optional[str]]:
    kind = _dict(_dict(holder).get("type"))
    return _text(kind.get("state")), _text(kind.get("shortDetail")) or _text(kind.get("description"))


def _score(side: dict) -> Optional[str]:
    score = side.get("score")
    return _text(score.get("displayValue") if isinstance(score, dict) else score, 20)


def _sides(game: dict) -> Tuple[dict, dict]:
    """The away side and the home side."""
    sides = _items(game.get("competitors"))
    return (next((side for side in sides if side.get("homeAway") == "away"), sides[1] if len(sides) > 1 else {}),
            next((side for side in sides if side.get("homeAway") == "home"), sides[0] if sides else {}))


def _game(event: dict) -> dict:
    game = _first(event.get("competitions"))
    away, home = _sides(game)
    names = [_text(_dict(side.get("team")).get("shortDisplayName")) or _text(_dict(side.get("team")).get("displayName"))
             or "To be decided" for side in (away, home)]
    state, status = _status(event.get("status") or game.get("status"))
    scores = [_score(away), _score(home)]
    names_of_channels = _first(game.get("broadcasts")).get("names")
    return _tidy(
        gameId=_text(event.get("id")), matchup=f"{names[0]} @ {names[1]}",
        score=f"{scores[0]}\u2013{scores[1]}" if state != "pre" and all(scores) else None,
        status=status or "Scheduled", start=_when(event.get("date")),
        tv=", ".join(filter(None, map(_text, names_of_channels))) if isinstance(names_of_channels, list) else None,
    )


def _headlines(data: dict, most: int, details: bool) -> List[str]:
    found = []
    for article in _items(data.get("articles"))[:most]:
        parts = [_text(article.get("headline")), _text(article.get("description")) if details else None]
        found.append(": ".join(filter(None, parts)))
    return [text for text in found if text]


def get_live_scores(get: Get, league: str, date: Optional[str] = None) -> dict:
    if date and not re.fullmatch(r"20\d{6}", date):
        raise LookupFailed("date must be eight digits, YYYYMMDD.")

    def load():
        data = get(f"{SITE}/{LEAGUES[league]}/scoreboard", {"dates": date} if date else {})
        events = _items(data.get("events"))
        return _tidy(games=[_game(event) for event in events[:18]], note=_cut(18, len(events), "games"))

    return {"league": league, "date": date or "current", "games": "No games are listed.", **_keep(("scores", league, date), 30, load)}


def get_game_summary(get: Get, league: str, gameId: str) -> dict:
    if not re.fullmatch(r"[0-9]{1,20}", gameId):
        raise LookupFailed("gameId must be the digits that get_live_scores or get_team_schedule gave.")

    def load():
        data = get(f"{SITE}/{LEAGUES[league]}/summary", {"event": gameId})
        game = _first(_dict(data.get("header")).get("competitions"))
        state, status = _status(game.get("status"))
        teams = [_tidy(
            team=_text(_dict(side.get("team")).get("displayName")), side=_text(side.get("homeAway")),
            score=_score(side) if state != "pre" else None, record=_text(_first(side.get("record")).get("displayValue")),
        ) for side in _items(game.get("competitors"))]
        leaders = []
        for team in _items(data.get("leaders"))[:2]:
            for category in _items(team.get("leaders"))[:3]:
                top = _first(category.get("leaders"))
                leaders.append(_tidy(
                    team=_text(_dict(team.get("team")).get("displayName")),
                    category=_text(category.get("displayName")) or _text(category.get("name")),
                    player=_text(_dict(top.get("athlete")).get("displayName")), value=_text(top.get("displayValue")),
                ))
        return _tidy(gameId=gameId, status=status, start=_when(game.get("date")), teams=teams, leaders=leaders,
                     venue=_text(_dict(_dict(data.get("gameInfo")).get("venue")).get("fullName")))

    return _keep(("summary", league, gameId), 30, load)


def get_sports_news(get: Get, league: str) -> dict:
    return _keep(("news", league), 120, lambda: {
        "league": league, "headlines": _headlines(get(f"{SITE}/{LEAGUES[league]}/news", {}), 8, details=True),
    })


def get_standings(get: Get, league: str) -> dict:
    def load():
        rows = []
        for group in _items(get(f"{STANDINGS}/{LEAGUES[league]}/standings", {}).get("children")):
            table = []
            for entry in _items(_dict(group.get("standings")).get("entries")):
                # College teams also have each figure for home and away games, after the one for all games.
                stats = {stat.get("name"): _text(stat.get("displayValue")) for stat in reversed(_items(entry.get("stats")))}
                record = (stats.get("overall") or "").split(",")[0]
                if league == "soccer":
                    record = ", ".join(f"{stats.get(name) or 0} {word}" for name, word in (("wins", "won"), ("ties", "drawn"), ("losses", "lost")))
                elif not record and stats.get("wins") and stats.get("losses"):
                    ties = stats.get("ties")
                    record = "-".join([stats["wins"], stats["losses"], *([ties] if ties and ties != "0" else [])])
                place = stats.get("rank") or stats.get("playoffSeed") or ""
                table.append(_tidy(
                    group=_text(group.get("name")) or _text(group.get("abbreviation")), place=int(place) if place.isdecimal() else None,
                    team=_text(_dict(entry.get("team")).get("displayName")), record=record or None,
                    winPct=stats.get("winPercent"), streak=stats.get("streak"),
                    # Elsewhere this figure is about games behind.
                    points=stats.get("points") if league in ("nhl", "soccer") else None,
                ))
            # ESPN doesn't always send them in order.
            rows += sorted(table, key=lambda row: row.get("place", len(table) + 1))
        return _tidy(league=league, standings=rows[:32], note=_cut(32, len(rows), "teams"))

    return _keep(("standings", league), 300, load)


def _full(name: str) -> str:
    """In lower case, with LA and NY written out, so that both ways of writing a city match."""
    return " ".join(SHORT_CITIES.get(word, word) for word in name.lower().split())


def _team(get: Get, league: str, query: str) -> Tuple[str, str]:
    """The id and the name of the team that is meant."""
    def load():
        data = get(f"{SITE}/{LEAGUES[league]}/teams", {"limit": "1000"})
        teams = [_dict(item.get("team")) for item in _items(_first(_first(data.get("sports")).get("leagues")).get("teams"))]
        return [
            (team["id"], _text(team.get("displayName")) or "Unknown",
             [_full(str(team.get(key) or "")) for key in ("abbreviation", "displayName", "name", "nickname", "location")])
            for team in teams if re.fullmatch(r"[0-9]{1,10}", str(team.get("id")))
        ]

    wanted = query.strip().lower()
    wanted = _full(NICKNAMES.get(league, {}).get(wanted, wanted))
    teams = _keep(("teams", league), 3600, load)
    # Whole names go first, then the start of any word in one.
    for pattern in (rf"^{re.escape(wanted)}$", rf"(?<!\w){re.escape(wanted)}"):
        found = [(str(team_id), name) for team_id, name, names in teams if wanted and any(re.search(pattern, known) for known in names)]
        if len(found) == 1:
            return found[0]
        if found:
            raise LookupFailed(f"{query} could be: {', '.join(name for _, name in found[:8])}. Say which one.")
    raise LookupFailed(f"No {league.upper()} team is called {query}.")


def get_team_info(get: Get, league: str, team: str) -> dict:
    team_id, name = _team(get, league, team)

    def load():
        data = _dict(get(f"{SITE}/{LEAGUES[league]}/teams/{team_id}", {}).get("team"))
        following = _first(data.get("nextEvent"))
        state = _status(following.get("status") or _first(following.get("competitions")).get("status"))[0]
        try:
            news = _headlines(get(f"{SITE}/{LEAGUES[league]}/news", {"team": team_id}), 5, details=False)
        except LookupFailed:
            news = []  # the rest still helps
        return _tidy(
            team=name, record=_text(_first(_dict(data.get("record")).get("items")).get("summary")),
            standing=_text(data.get("standingSummary")), news=news,
            # After a game, ESPN's next event is still that game for a while.
            **{{"post": "lastGame", "in": "gameNow"}.get(state, "nextGame"): _game(following) if following else None},
        )

    return _keep(("team", league, team_id), 120, load)


def compare_teams(get: Get, league: str, teamA: str, teamB: str) -> dict:
    return {"league": league, "teamA": get_team_info(get, league, teamA), "teamB": get_team_info(get, league, teamB)}


def get_team_schedule(get: Get, league: str, team: str) -> dict:
    team_id, name = _team(get, league, team)

    def load():
        events = _items(get(f"{SITE}/{LEAGUES[league]}/teams/{team_id}/schedule", {}).get("events"))
        states = [_status(_first(event.get("competitions")).get("status"))[0] for event in events]
        ahead = next((place for place, state in enumerate(states) if state != "post"), len(events))
        start = max(0, min(ahead - 5, len(events) - 12))  # the last results and what comes next
        return {"team": name, "games": [_game(event) for event in events[start:start + 12]]}

    return _keep(("schedule", league, team_id), 300, load)


def get_team_roster(get: Get, league: str, team: str) -> dict:
    team_id, name = _team(get, league, team)

    def load():
        players = []
        for group in _items(get(f"{SITE}/{LEAGUES[league]}/teams/{team_id}/roster", {}).get("athletes")):
            for player in _items(group.get("items")) if "items" in group else [group]:
                position = _dict(player.get("position"))
                players.append(_tidy(
                    name=_text(player.get("fullName")) or _text(player.get("displayName")),
                    position=_text(position.get("abbreviation")) or _text(position.get("name")),
                    jersey=_text(player.get("jersey")), status=_text(_dict(player.get("status")).get("name")),
                ))
        return _tidy(team=name, players=players[:60],
                     note=_cut(60, len(players), "players"))

    return _keep(("roster", league, team_id), 3600, load)


def get_injuries(get: Get, league: str, team: Optional[str] = None) -> dict:
    def load():
        reports = []
        for group in _items(get(f"{SITE}/{LEAGUES[league]}/injuries", {}).get("injuries")):
            # Active players are in it for their news only.
            listed = [injury for injury in _items(group.get("injuries")) if injury.get("status") != "Active"]
            reports.append(_tidy(
                team=_text(group.get("displayName")), listed=len(listed),
                injuries=[_tidy(
                    player=_text(_dict(injury.get("athlete")).get("displayName")),
                    position=_text(_dict(_dict(injury.get("athlete")).get("position") or injury.get("position")).get("abbreviation")),
                    status=_text(injury.get("status")), comment=_text(injury.get("shortComment"), 200),
                ) for injury in listed[:15]],
            ))
        return reports

    reports = _keep(("injuries", league), 300, load)
    if not team:
        # The whole league would be a wall of text. The best known player of each team is enough for a short look and a question back.
        def known(injury):
            return KNOWN.index(injury["position"]) if injury.get("position") in KNOWN else len(KNOWN)

        some = [{**report, "injuries": sorted(report["injuries"], key=known)[:1]} for report in reports if report.get("injuries")]
        return {"league": league, "reports": some,
                "note": "Only one player a team. Don't list these: name at most 3 well-known players and ask which team they mean."}
    name = _team(get, league, team)[1]
    return {"league": league, "reports": [report for report in reports if report.get("team") == name]
            or f"No injuries are listed for {name}."}


def search_players(get: Get, query: str) -> dict:
    def load():
        found = _items(get(SEARCH, {"query": query, "limit": "8", "type": "player"}).get("items"))
        return {"query": query, "players": [_tidy(
            name=_text(item.get("displayName")) or _text(item.get("name")), sport=_text(item.get("sport")),
            league=_text(item.get("league")), team=_text(item.get("team")), description=_text(item.get("description")),
        ) for item in found[:8]]}

    return _keep(("players", query.lower()), 300, load)


def get_rankings(get: Get, league: str) -> dict:
    def load():
        poll = _first(get(f"{SITE}/{LEAGUES[league]}/rankings", {}).get("rankings"))
        teams = []
        for row in _items(poll.get("ranks"))[:25]:
            team = _dict(row.get("team"))
            name = " ".join(filter(None, [_text(team.get("location")), _text(team.get("name"))]))
            teams.append(_tidy(rank=row.get("current"), team=name, record=_text(row.get("recordSummary"))))
        return _tidy(poll=_text(poll.get("name")) or "Top 25", teams=teams or "No rankings are listed.")

    return _keep(("rankings", league), 1800, load)
