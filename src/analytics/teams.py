"""How good each team is, from the stored game figures and the schedule."""
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Sequence

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from src.db.models import FantasyGame, TeamGame

# A game still counts as the next one until it has surely ended.
LASTS = timedelta(hours=4)


def season_rows(db: Session, model, season: int) -> List[Any]:
    """Nothing if the table isn't there yet, as before the first load that makes it."""
    try:
        return list(db.scalars(select(model).where(model.season == season)))
    except SQLAlchemyError:
        db.rollback()
        return []


def _per(total: float, count: int, digits: int = 3) -> float:
    return round(total / count, digits) if count else 0.0


def side(games: Sequence[TeamGame], sign: int) -> Dict[str, float]:
    """A team's offense (`sign` 1), or the offenses it has faced turned round (-1), so that higher is better on both sides."""
    return {
        "epa": _per(sign * sum(g.epa for g in games), sum(g.plays for g in games)),
        "pass": _per(sign * sum(g.pass_epa for g in games), sum(g.pass_plays for g in games)),
        "rush": _per(sign * sum(g.rush_epa for g in games), sum(g.rush_plays for g in games)),
        "yards": _per(sum(g.yards for g in games), len(games), 1),
        "turnovers": sum(g.turnovers for g in games),
    }


def _record(team: str, games: Sequence[FantasyGame]) -> Dict[str, Any]:
    scores = [(g.home_score, g.away_score) if g.home_team == team else (g.away_score, g.home_score)
              for g in games if g.home_score is not None and g.away_score is not None]
    return {
        "wins": sum(ours > theirs for ours, theirs in scores),
        "losses": sum(ours < theirs for ours, theirs in scores),
        "ties": sum(ours == theirs for ours, theirs in scores),
        "points": _per(sum(ours for ours, _ in scores), len(scores), 1),
        "points_allowed": _per(sum(theirs for _, theirs in scores), len(scores), 1),
    }


def find_team_stats(db: Session, season: int, now: Optional[datetime] = None) -> List[Dict[str, Any]]:
    """Every team with a game in the season, best first by both sides together. Empty until the figures are loaded."""
    rows = season_rows(db, TeamGame, season)
    schedule = sorted(season_rows(db, FantasyGame, season), key=lambda g: (g.kickoff, g.game_id))
    now = now or datetime.utcnow()
    by_game = {(r.game_id, r.team): r for r in rows}
    games_of = {g.game_id: g for g in schedule}
    own: Dict[str, List[TeamGame]] = defaultdict(list)
    for row in sorted(rows, key=lambda r: r.week):
        own[row.team].append(row)

    teams = []
    for team, games in own.items():
        faced = [by_game[g.game_id, g.opponent] for g in games if (g.game_id, g.opponent) in by_game]
        theirs = [g for g in schedule if team in (g.home_team, g.away_team)]
        ahead = next((g for g in theirs if g.home_score is None and g.kickoff > now - LASTS), None)
        weeks = []
        for game in games:
            scheduled = games_of.get(game.game_id)
            home = scheduled is not None and scheduled.home_team == team
            against = by_game.get((game.game_id, game.opponent))
            weeks.append({
                "week": game.week, "opponent": game.opponent, "home": home,
                "points": scheduled and (scheduled.home_score if home else scheduled.away_score),
                "points_allowed": scheduled and (scheduled.away_score if home else scheduled.home_score),
                "offense": _per(game.epa, game.plays),
                "defense": against and _per(-against.epa, against.plays),
            })
        teams.append({
            "team": team,
            **_record(team, theirs),
            "offense": side(games, 1),
            "defense": side(faced, -1),
            "weeks": weeks,
            "next": ahead and {
                "week": ahead.week, "home": ahead.home_team == team,
                "opponent": ahead.away_team if ahead.home_team == team else ahead.home_team,
                "kickoff": ahead.kickoff.isoformat() + "Z",
            },
        })
    return sorted(teams, key=lambda t: (-(t["offense"]["epa"] + t["defense"]["epa"]), t["team"]))
