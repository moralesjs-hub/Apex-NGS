"""One week's games: the score or the betting line, how good each side is, and who may not play."""
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from src.analytics.teams import find_team_stats
from src.db.models import FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection
from src.fantasy import picks

DOUBT = ("Out", "Doubtful", "Questionable")  # the injury report's words, the surest to sit first


def _ranks(teams: List[Dict[str, Any]], side: str) -> Dict[str, int]:
    """1 is the best at adding points (offense) or taking them away (defense)."""
    values = [t[side]["epa"] for t in teams]
    return {t["team"]: 1 + sum(other > t[side]["epa"] for other in values) for t in teams}


def _records(games: List[FantasyGame]) -> Dict[str, Dict[str, int]]:
    records: Dict[str, Dict[str, int]] = defaultdict(lambda: {"wins": 0, "losses": 0, "ties": 0})
    for g in games:
        if g.home_score is None or g.away_score is None:
            continue
        for team, ours, theirs in ((g.home_team, g.home_score, g.away_score), (g.away_team, g.away_score, g.home_score)):
            records[team]["wins" if ours > theirs else "losses" if ours < theirs else "ties"] += 1
    return records


def _injured(db: Session, season: int, week: int) -> Dict[str, List[Dict[str, Any]]]:
    """Quarterbacks, running backs, receivers and tight ends on the week's report, by team, those who score most first."""
    average = and_(FantasyProjection.player_id == FantasyPlayer.player_id, FantasyProjection.season == season,
                   FantasyProjection.week == week, FantasyProjection.scoring == "ppr")
    found = db.execute(
        select(FantasyPlayer, FantasyInjury, FantasyProjection.season_average)
        .join(FantasyInjury, FantasyInjury.player_id == FantasyPlayer.player_id)
        .outerjoin(FantasyProjection, average)
        .where(FantasyInjury.season == season, FantasyInjury.week == week, FantasyInjury.game_status.in_(DOUBT))
    ).all()
    teams: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for player, report, _ in sorted(found, key=lambda f: (-(f[2] or 0), DOUBT.index(f[1].game_status), f[0].player_name)):
        teams[player.team].append({
            "name": player.player_name, "position": player.position, "status": report.game_status,
            "injury": picks.injury_name(report.injury),
        })
    return teams


def find_week(db: Session, week: Optional[int], now: datetime) -> Dict[str, Any]:
    """The given week of the season being played, or the one now on. Empty until the fantasy data is loaded."""
    try:
        season, current = picks.current_week(db, now)
    except picks.NotLoaded:
        db.rollback()
        return {"season": None, "week": None, "current_week": None, "weeks": [], "games": []}
    schedule = list(db.scalars(
        select(FantasyGame).where(FantasyGame.season == season).order_by(FantasyGame.kickoff, FantasyGame.game_id)))
    weeks = sorted({g.week for g in schedule})
    week = week if week in weeks else current

    stats = find_team_stats(db, season, now)
    offense, defense = _ranks(stats, "offense"), _ranks(stats, "defense")
    records = _records(schedule)
    injured = _injured(db, season, week)

    def side(team: str) -> Dict[str, Any]:
        return {"team": team, **records[team], "offense_rank": offense.get(team), "defense_rank": defense.get(team),
                "injured": injured.get(team, [])}

    games = [{
        "game_id": g.game_id, "kickoff": g.kickoff.isoformat() + "Z", "home": side(g.home_team), "away": side(g.away_team),
        "home_score": g.home_score, "away_score": g.away_score,
        "spread": g.spread_line, "total": g.total_line,  # spread: the points the home team is favored by
    } for g in schedule if g.week == week]
    return {"season": season, "week": week, "current_week": current, "weeks": weeks, "games": games}
