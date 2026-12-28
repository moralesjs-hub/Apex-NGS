"""What Blitz can look up here: this site's own figures, scouting reports and fantasy projections.

Blitz is a site of its own, where a model chooses the lookups and their arguments. They are checked against the declarations
before they are used. src/lib/apex.ts in the Blitz repository describes them to the model, so a change here may need one there.
"""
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
from src.analytics.teams import find_team_stats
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

_SEASON = {"type": "integer", "description": "Season, such as 2025. Leave out for the latest one."}

# What the figures are called here, for the model to explain. The first of each group is what its leaders are listed by.
RECEIVING = {
    "separation": "yards between him and the nearest defender when the ball arrives (Next Gen Stats)",
    "cushion": "yards the nearest defender gives him at the snap (Next Gen Stats)",
    "air_yards": "how far downfield his targets are on average, in yards (Next Gen Stats)",
    "catch_pct": "share of targets caught, in percent",
    "targets": "passes thrown his way",
    "receptions": "catches",
    "yards": "receiving yards",
    "tds": "touchdown catches",
}
PASSING = {
    "cpoe": "completion rate above or below what his throws should have earned, in percentage points (Next Gen Stats)",
    "time_to_throw": "seconds from the snap to the throw (Next Gen Stats)",
    "aggressiveness": "share of throws into tight coverage, a defender within a yard, in percent (Next Gen Stats)",
    "passer_rating": "the usual passer rating, at most 158.3",
    "completion_pct": "share of passes completed, in percent",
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

# The box score's stat, and what it misses, as web/src/perspective.ts has them. The last ones say if less is better, and what makes a regular.
TWO_DOTS = {
    "QB": ("completion_pct", "cpoe", False), "RB": ("rush_yards", "over_expected_per_carry", False),
    "WR": ("yards", "room_for_the_depth", False), "TE": ("yards", "room_for_the_depth", False),
    "EDGE": ("sacks", "pressures", False), "DT": ("sacks", "pressures", False), "LB": ("tackles", "missed_tackle_pct", True),
    "CB": ("def_interceptions", "yards_per_target_allowed", True), "S": ("def_interceptions", "yards_per_target_allowed", True),
    "K": ("fg_pct", "fg_distance", False), "P": ("punt_average", "punt_net_average", False),
}
# Only players with this share of the most plays are ranked, as on the pages.
ENOUGH = {"QB": ("attempts", 0.35), "WR": ("targets", 0.25), "TE": ("targets", 0.25), "CB": ("targets_allowed", 0.25),
          "S": ("targets_allowed", 0.25), "K": ("fg_attempts", 0.4)}
# Questions about one player or defense that the fantasy lookups already answer.
FANTASY_DETAILS = ("recent_games", "role_trend", "opponent_allowed", "with_without_teammate")

DECLARATIONS: List[dict] = [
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
    _declare(
        "get_team_figures",
        "How good an NFL team's offense and defense are on every play this season, beside the points it scores and gives up.",
        {"team": {"type": "string", "description": "Team name or code, such as Bears or CHI."}, "season": _SEASON},
        ["team"],
    ),
    *(declared for declared in lookups.DECLARATIONS if declared["name"] in FANTASY_DETAILS),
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


def _add_room(rows: List[Dict[str, Any]]) -> None:
    """Adds the room each receiver gets above or below what others get on throws of the same depth."""
    depth, room = (statistics.mean(row[name] for row in rows) for name in ("air_yards", "separation"))
    spread = sum((row["air_yards"] - depth) ** 2 for row in rows)
    slope = sum((row["air_yards"] - depth) * (row["separation"] - room) for row in rows) / spread if spread else 0
    for row in rows:
        row["room_for_the_depth"] = round(row["separation"] - room - slope * (row["air_yards"] - depth), 2)


def _two_dots(position: str, player_id: str, rows: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Where he ranks on the stat everyone knows, and on what that stat misses. None with too few plays to judge."""
    known, missed, less = TWO_DOTS[position]
    if position in ("WR", "TE") and rows:
        _add_room(rows)
    if position in ENOUGH:
        volume, share = ENOUGH[position]
        most = max((row.get(volume) or 0 for row in rows), default=0)
        rows = [row for row in rows if (row.get(volume) or 0) >= share * most]
    rows = [row for row in rows if isinstance(row.get(known), (int, float)) and isinstance(row.get(missed), (int, float))]
    mine = next((row for row in rows if row["player_id"] == player_id), None)
    if mine is None or len(rows) < 3:
        return None
    better = sum(row[missed] < mine[missed] if less else row[missed] > mine[missed] for row in rows)
    return {
        "box_score": {"stat": known, "value": mine[known], "rank": 1 + sum(row[known] > mine[known] for row in rows)},
        "what_it_misses": {"stat": missed, "value": mine[missed], "rank": 1 + better},
        "players_ranked": len(rows), "rank_1_is": "the best on both",
    }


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
        dots = _two_dots(who.position, who.player_id, groups[who.position])
        return {**about, "player": who.player_name, "team": who.team, "position": who.position,
                **({"box_score_and_what_it_misses": dots} if dots else {}), "figures": figures,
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


def get_fantasy_detail(db, name: str, scoring: str, arguments: dict) -> dict:
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    try:
        season, week = picks.current_week(db, now)
    except picks.NotLoaded:
        raise LookupFailed("Fantasy data hasn't been loaded on this site yet.") from None
    ctx = lookups.Context(season=season, week=week, scoring=scoring, player_ids=(), now=now)
    return {"source": "This site's fantasy figures", **_for_model(lookups.run(db, name, arguments, ctx))}


def get_team_figures(db, team: str, season: Optional[int] = None) -> dict:
    code = lookups._team(team)
    season = season or next(iter(available_seasons(db)), None)
    everyone = find_team_stats(db, season) if season else []
    found = next((row for row in everyone if row["team"] == code), None)
    if found is None:
        raise LookupFailed(f"There are no team figures for {lookups.TEAMS[code]} in {season}.")

    def side(name: str, points: str, less: bool) -> dict:
        mine, others = found[name]["epa"], [row[name]["epa"] for row in everyone]
        return {
            "box_score": {"points_a_game": found[points],
                          "rank": 1 + sum(row[points] < found[points] if less else row[points] > found[points] for row in everyone)},
            "what_it_misses": {"points_per_60_plays_against_expected": round(60 * mine, 1), "rank": 1 + sum(other > mine for other in others)},
        }

    return {
        "source": "This site's figures, regular season only", "season": season, "team": lookups.TEAMS[code],
        "record": f"{found['wins']}-{found['losses']}" + (f"-{found['ties']}" if found["ties"] else ""),
        "offense": side("offense", "points", False), "defense": side("defense", "points_allowed", True),
        "teams_ranked": len(everyone),
        "meaning": "Higher against expected is better on both sides: points added for the offense, points taken away for the defense. Rank 1 is the best.",
    }


def check(name: str, arguments: dict) -> dict:
    """The arguments as declared. Raises LookupFailed, whose text is safe for the model."""
    if name not in BY_NAME:
        raise LookupFailed("There is no such lookup.")
    return _check(BY_NAME[name], arguments)


def run(name: str, arguments: dict, scoring: str) -> dict:
    """One lookup with checked arguments. Raises LookupFailed, which says nothing about what broke."""
    try:
        with SessionLocal() as db:
            if name == "get_fantasy_outlook":
                return get_fantasy_outlook(db, scoring, **arguments)
            if name in FANTASY_DETAILS:
                return get_fantasy_detail(db, name, scoring, arguments)
            return {"get_team_figures": get_team_figures, "query_ngs_metrics": query_ngs_metrics, "search_scouting_reports": search_scouting_reports}[name](db, **arguments)
    except LookupFailed:
        raise
    except Exception:
        logger.exception("Lookup %s broke", name)
        raise LookupFailed(BROKEN) from None
