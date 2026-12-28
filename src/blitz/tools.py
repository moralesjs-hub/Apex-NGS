"""What Blitz can look up: live sports at ESPN, and this site's own figures, scouting reports and fantasy projections.

The model chooses the tools and their arguments, which are checked against the declarations before they are used.
"""
import json
import logging
import statistics
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from sqlalchemy import func

from src.agents.scouting_writer import ScoutingAgent
from src.analytics.metrics import (
    LAST_REGULAR_WEEK,
    add_positions,
    available_seasons,
    calculate_qb_pressure_profile,
    calculate_receiver_efficiency,
    find_position_stats,
)
from src.analytics.reports import find_reports, report_to_show
from src.blitz import espn
from src.db.models import NGSRecipientMetric
from src.db.session import SessionLocal
from src.fantasy import lookups, picks
from src.fantasy.chat import _for_model
from src.fantasy.lookups import LookupFailed, _check, _declare
from src.fantasy.sources import plain_name

logger = logging.getLogger(__name__)

BROKEN = "This lookup isn't working right now."
MOST_LISTED = 10
REPORTS_SHOWN = 3
REPORT_LENGTH = 1500  # characters of each

_LEAGUE = {"type": "string", "enum": list(espn.LEAGUES), "description": "The league. soccer is the English Premier League."}
_TEAM = {"type": "string", "description": "Team name, nickname or abbreviation, such as Chiefs, Lakers or KC."}
_SEASON = {"type": "integer", "description": "Season, such as 2025. Leave out for the latest one."}

ESPN = {
    "get_live_scores": "Live scores, today's games, or the games of a date, with status, TV and gameId.",
    "get_game_summary": "One game in detail: score, records, venue and the leading players. Needs a gameId from "
                        "get_live_scores or get_team_schedule.",
    "get_sports_news": "The latest headlines, trades and breaking news of a league.",
    "get_standings": "Current standings, records and streaks of a league. For division leaders and the playoff picture.",
    "get_team_info": "One team's record, place in the standings, next game and news.",
    "compare_teams": "Two teams of the same league side by side: records, standings, next games and news. Use it alone, "
                     "without get_team_info for the same teams.",
    "get_team_schedule": "A team's latest results and next games.",
    "get_team_roster": "A team's players with position and jersey number.",
    "get_injuries": "The current injury report of a league. Give a team when the question is about one.",
    "search_players": "Find an athlete in any sport by name: his or her league and team.",
    "get_rankings": "The current Top 25 of college football (ncaaf) or men's college basketball (ncaab).",
}
_ONE_TEAM = ({"league": _LEAGUE, "team": _TEAM}, ["league", "team"])
_ONE_LEAGUE = ({"league": _LEAGUE}, ["league"])
_ESPN_TAKES = {
    "get_live_scores": ({"league": _LEAGUE, "date": {
        "type": "string", "description": "YYYYMMDD, such as 20261227. Leave out for the current games."}}, ["league"]),
    "get_game_summary": ({"league": _LEAGUE, "gameId": {"type": "string", "description": "Digits."}}, ["league", "gameId"]),
    "get_sports_news": _ONE_LEAGUE,
    "get_standings": _ONE_LEAGUE,
    "get_team_info": _ONE_TEAM,
    "compare_teams": ({"league": _LEAGUE, "teamA": _TEAM, "teamB": _TEAM}, ["league", "teamA", "teamB"]),
    "get_team_schedule": _ONE_TEAM,
    "get_team_roster": _ONE_TEAM,
    "get_injuries": ({"league": _LEAGUE, "team": _TEAM}, ["league"]),
    "search_players": ({"query": {"type": "string", "description": "The player's name."}}, ["query"]),
    "get_rankings": ({"league": {"type": "string", "enum": ["ncaaf", "ncaab"]}}, ["league"]),
}

# What the figures are called here, for the model to explain. The first of each group is what its leaders are listed by.
RECEIVING = {
    "separation": "yards between him and the nearest defender when the ball arrives (Next Gen Stats)",
    "cushion": "yards the nearest defender gives him at the snap (Next Gen Stats)",
    "air_yards": "how far downfield his targets are on average, in yards (Next Gen Stats)",
    "catch_pct": "share of targets caught, in percent",
    "targets": "passes thrown his way",
    "receptions": "catches",
}
PASSING = {
    "cpoe": "completion rate above or below what his throws should have earned, in percentage points (Next Gen Stats)",
    "time_to_throw": "seconds from the snap to the throw (Next Gen Stats)",
    "aggressiveness": "share of throws into tight coverage, a defender within a yard, in percent (Next Gen Stats)",
    "passer_rating": "the usual passer rating, at most 158.3",
    "attempts": "passes thrown",
}
RUSHING = {
    "yards_over_expected": "rushing yards beyond what an average runner would gain on the same runs (Next Gen Stats)",
    "over_expected_per_carry": "the same for each carry (Next Gen Stats)",
    "stacked_box_pct": "share of runs against eight or more defenders near the line, in percent (Next Gen Stats)",
    "time_to_line": "seconds until he reaches the line of scrimmage (Next Gen Stats)",
    "rush_efficiency": "yards run in any direction for each yard gained, so lower is straighter (Next Gen Stats)",
}
RUSHERS = {"pressures": "times he hurried, hit or sacked the passer", "missed_tackle_pct": "share of tackles missed, in percent, lower is better"}
COVERS = {
    "rating_allowed": "passer rating of the throws at him, lower is better",
    "yards_per_target_allowed": "yards given up for each throw at him, lower is better",
    "completion_allowed_pct": "share of throws at him that were caught, in percent, lower is better",
}
MEANINGS = {
    "WR": RECEIVING, "TE": RECEIVING, "QB": PASSING, "RB": RUSHING, "EDGE": RUSHERS, "DT": RUSHERS,
    "LB": {"tackles": "tackles", **RUSHERS}, "CB": COVERS, "S": COVERS,
    "K": {"fg_pct": "share of field goals made, in percent"},
    "P": {"punt_net_average": "yards for each punt after the return"},
}
LOWER_IS_BETTER = ("rush_efficiency", "missed_tackle_pct", *COVERS, "yards_allowed_per_game", "touchback_pct")
# The site's own indexes, which mean nothing to a casual fan, and columns that aren't figures.
LEFT_OUT = {"player_id", "player_name", "team", "season", "week", "position", "now_team",
            "route_separation_index", "cushion_delta", "pressure_risk_index"}

DECLARATIONS: List[dict] = [
    *(_declare(name, text, *_ESPN_TAKES[name]) for name, text in ESPN.items()),
    _declare(
        "query_ngs_metrics",
        "This site's own NFL figures for one regular season, with Next Gen Stats tracking: separation, cushion, time to "
        "throw, completion rate over expected, rushing yards over expected, pressures, coverage and kicking. Give a "
        "player for his figures beside the average of his position, or a position for its top 10 in one metric.",
        {
            "player": {"type": "string", "description": "Full player name, such as Ja'Marr Chase."},
            "position": {"type": "string", "enum": list(MEANINGS)},
            "metric": {"type": "string", "description": "What to list the leaders by. Receivers: " + ", ".join(RECEIVING)
                       + ". QB: " + ", ".join(PASSING) + ". RB: carries, rush_yards, " + ", ".join(RUSHING)
                       + ". Defenders: tackles, sacks, pressures, " + ", ".join(COVERS)
                       + ". K: fg_pct, fg_made. P: punt_net_average."},
            "order": {"type": "string", "enum": ["highest", "lowest"], "description":
                      "Leave out to start with the best: the highest, or the lowest for " + ", ".join(LOWER_IS_BETTER) + "."},
            "season": _SEASON,
        },
    ),
    _declare(
        "search_scouting_reports",
        "Search this site's saved scouting reports on NFL receivers and quarterbacks by meaning, such as how a player "
        "wins or who plays in a certain style.",
        {"query": {"type": "string", "description": "What to look for, in a few words.", "maxLength": 200}, "season": _SEASON},
        ["query"],
    ),
    _declare(
        "get_fantasy_outlook",
        "This site's own fantasy football projections for 1 to 4 NFL quarterbacks, running backs, receivers or tight "
        "ends in one week. For 2 or more it also says who to start. Use it for every start, sit or projection question.",
        {
            "players": {"type": "array", "items": {"type": "string"}, "description": "1 to 4 full player names."},
            "week": {"type": "integer", "description": "Week 1 to 18. Leave out for the current week."},
        }, ["players"],
    ),
]
BY_NAME = {declaration["name"]: declaration for declaration in DECLARATIONS}


def _group(db, position: str, season: int) -> List[Dict[str, Any]]:
    """The season figures of everyone at a position, the way the site's pages have them."""
    if position in ("WR", "TE"):
        rows = calculate_receiver_efficiency(db, min_targets=5, season=season)
        add_positions(db, rows)
        # Without rosters loaded, nobody's position is known.
        return [{**row, "position": row["position"] or "WR"} for row in rows if (row["position"] or "WR") == position]
    rows = (calculate_qb_pressure_profile(db, min_attempts=5, season=season) if position == "QB"
            else find_position_stats(db, position.lower(), season))
    return [{**row, "position": position} for row in rows]


def _figures(row: Dict[str, Any]) -> Dict[str, Any]:
    return {name: round(value, 2) if isinstance(value, float) else value
            for name, value in row.items() if name not in LEFT_OUT and value is not None}


def _regulars(rows: List[Dict[str, Any]], weeks: int) -> List[Dict[str, Any]]:
    """Without receivers and passers who have hardly played. The other positions are stored that way."""
    least = {"targets": max(15, 3 * weeks), "attempts": max(20, 14 * weeks)}
    return [row for row in rows if all(row.get(volume, most) >= most for volume, most in least.items())]


def query_ngs_metrics(db, player: Optional[str] = None, position: Optional[str] = None, metric: Optional[str] = None,
                      order: Optional[str] = None, season: Optional[int] = None) -> dict:
    seasons = available_seasons(db)
    if not seasons:
        raise LookupFailed("No figures are loaded on this site yet.")
    season = seasons[0] if season is None else season
    if season not in seasons:
        raise LookupFailed(f"There are figures for {', '.join(map(str, seasons))} only.")
    weeks = db.query(func.max(NGSRecipientMetric.week)).filter(
        NGSRecipientMetric.season == season, NGSRecipientMetric.week <= LAST_REGULAR_WEEK).scalar() or 0
    about = {"source": "This site's figures, regular season only", "season": season}
    if weeks:
        about["through_week"] = weeks

    if player:
        groups = {name: _group(db, name, season) for name in ([position] if position else MEANINGS)}
        everyone = [SimpleNamespace(player_id=row["player_id"], player_name=row["player_name"], position=name, team=row["team"],
                                    search_name=plain_name(row["player_name"]), row=row)
                    for name, rows in groups.items() for row in rows]
        found, _ = lookups._matches(everyone, player)
        if len(found) > 1:
            raise LookupFailed(f"{player} could be: {', '.join(map(lookups._tag, found[:8]))}. Say which one.")
        if not found:
            raise LookupFailed(f"No player called {player} has enough plays in {season} to be in this site's figures.")
        who = found[0]
        figures = _figures(who.row)
        others = _regulars(groups[who.position], weeks)
        average = {name: round(statistics.mean(row[name] for row in others), 2) for name in figures
                   if others and all(isinstance(row.get(name), (int, float)) for row in others)}
        return {**about, "player": who.player_name, "team": who.team, "position": who.position, "figures": figures,
                "average_at_his_position": average, "meaning": MEANINGS[who.position]}

    if not position:
        raise LookupFailed("query_ngs_metrics needs a player or a position.")
    rows = _regulars(_group(db, position, season), weeks)
    if not rows:
        raise LookupFailed(f"No figures of {season} are loaded for {position}.")
    known = list(_figures(rows[0]))
    metric = metric or next(iter(MEANINGS[position]))
    if metric not in known:
        raise LookupFailed(f"metric must be one of: {', '.join(known)}.")
    order = order or ("lowest" if metric in LOWER_IS_BETTER else "highest")
    rows = [row for row in rows if row.get(metric) is not None]
    rows.sort(key=lambda row: (row[metric] if order == "lowest" else -row[metric], row["player_name"]))
    return {
        **about, "position": position, "metric": metric, "order": order, "players_compared": len(rows),
        "leaders": [{"place": place, "player": row["player_name"], "team": row["team"], **_figures(row)}
                    for place, row in enumerate(rows[:MOST_LISTED], 1)],
        "meaning": MEANINGS[position], "note": "Only players with enough plays are compared.",
    }


def search_scouting_reports(db, query: str, season: Optional[int] = None) -> dict:
    vector = ScoutingAgent().embed_text(query)
    if not vector:
        raise LookupFailed("The scouting reports can't be searched right now.")
    matches, total = find_reports(db, vector, REPORTS_SHOWN, season)
    if not total:
        raise LookupFailed("There are no scouting reports to search on this site yet.")
    return {
        "source": "Scouting reports saved on this site, written by its AI or its own rules, closest match first",
        "reports": [{"player": report.player_name, "season": report.season, "text": report_to_show(db, report)[:REPORT_LENGTH]}
                    for report, _ in matches],
    }


def get_fantasy_outlook(db, scoring: str, players: List[str], week: Optional[int] = None) -> dict:
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    try:
        season, current = picks.current_week(db, now)
    except picks.NotLoaded:
        raise LookupFailed("Fantasy data hasn't been loaded on this site yet.") from None
    ctx = lookups.Context(season=season, week=current, scoring=scoring, player_ids=(), now=now)
    args = {"players": players, **({"week": week} if week else {})}
    return {"source": "This site's own projections", **_for_model(lookups.run(db, "compare_players", args, ctx))}


def run(name: str, arguments: str, scoring: str) -> dict:
    """One lookup. Raises LookupFailed, whose text is safe for the model and says nothing about what broke."""
    if name not in BY_NAME:
        raise LookupFailed("There is no such lookup.")
    try:
        given = json.loads(arguments or "{}")
    except ValueError:
        raise LookupFailed("The arguments must be a JSON object.") from None
    args = _check(BY_NAME[name], given)
    try:
        if name in ESPN:
            return getattr(espn, name)(espn.download, **args)
        # A session of its own: the request's is closed before the answer is streamed.
        with SessionLocal() as db:
            if name == "get_fantasy_outlook":
                return get_fantasy_outlook(db, scoring, **args)
            return {"query_ngs_metrics": query_ngs_metrics, "search_scouting_reports": search_scouting_reports}[name](db, **args)
    except LookupFailed:
        raise
    except Exception:
        logger.exception("Lookup %s broke", name)
        raise LookupFailed(BROKEN) from None
