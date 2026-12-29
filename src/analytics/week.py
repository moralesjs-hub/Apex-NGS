"""One week's games, the playoffs included: the score or the betting line, how the teams match up, who to watch or who did it, and who may not play."""
from collections import Counter, defaultdict
from datetime import datetime, time, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple, Union
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from src.analytics.teams import find_team_stats, season_rows
from src.db.models import (
    FantasyFormula, FantasyGame, FantasyInjury, FantasyPlayer, FantasyProjection, FantasyVenue, FantasyWeek,
    NGSPassingMetric, NGSRecipientMetric, PlayerStat, PlayoffGame,
)
from src.fantasy import picks

NEW_YORK = ZoneInfo("America/New_York")
DOUBT = ("Out", "Doubtful", "Questionable")  # the injury report's words, the surest to sit first
RULED_OUT = DOUBT[:2]
ENOUGH_GAMES = 3  # until every team has played this many, a rank or a record says little
GOOD = 0.6  # the share of its games that a team has won, for one worth a headline
NOBODY = {"QB": [], "RB": [], "WR": [], "TE": []}

Game = Union[FantasyGame, PlayoffGame]


def _is_final(game: Game) -> bool:
    return game.home_score is not None and game.away_score is not None


def _is_past(games: Iterable[Game], now: datetime) -> bool:
    """From noon in New York on the day after a week's last game, whose score only arrives that morning."""
    last = max(g.kickoff for g in games).replace(tzinfo=timezone.utc).astimezone(NEW_YORK)
    return now.replace(tzinfo=timezone.utc) >= datetime.combine(last.date() + timedelta(days=1), time(12), NEW_YORK)


def _ranks(teams: List[Dict[str, Any]], side: str) -> Dict[str, int]:
    """1 is the best at adding points (offense) or taking them away (defense). Empty early in a season."""
    if min((len(t["weeks"]) for t in teams), default=0) < ENOUGH_GAMES:
        return {}
    values = [t[side]["epa"] for t in teams]
    return {t["team"]: 1 + sum(other > t[side]["epa"] for other in values) for t in teams}


def _records(games: Iterable[Game]) -> Dict[str, Dict[str, int]]:
    records: Dict[str, Dict[str, int]] = defaultdict(lambda: {"wins": 0, "losses": 0, "ties": 0})
    for g in filter(_is_final, games):
        for team, ours, theirs in ((g.home_team, g.home_score, g.away_score), (g.away_team, g.away_score, g.home_score)):
            records[team]["wins" if ours > theirs else "losses" if ours < theirs else "ties"] += 1
    return records


def _headline(games: Sequence[Game], before: Iterable[Game]) -> Optional[str]:
    """The game whose weaker team has the best record of all, if both had won most of their games before this week."""
    records = _records(before)

    def won(team: str) -> float:
        played = sum(records[team].values())
        return (records[team]["wins"] + records[team]["ties"] / 2) / played if played >= ENOUGH_GAMES else 0

    worth = {g.game_id: sorted((won(g.home_team), won(g.away_team))) for g in games}
    best = max(worth, key=lambda game_id: worth[game_id], default=None)
    return best if best and worth[best][0] >= GOOD else None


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
            "player_id": player.player_id, "name": player.player_name, "position": player.position,
            "status": report.game_status, "injury": picks.injury_name(report.injury),
        })
    return teams


# Who to watch

def _passers(db: Session, season: int, last: int) -> Dict[str, Tuple[int, str]]:
    """The week of each team's last game, and who threw the most passes in its last games, as many as `last` says."""
    found = db.execute(
        select(FantasyWeek.team, FantasyWeek.week, FantasyWeek.player_id, FantasyWeek.attempts)
        .where(FantasyWeek.season == season, FantasyWeek.position == "QB", FantasyWeek.attempts > 0)
        .order_by(FantasyWeek.week.desc(), FantasyWeek.player_id)
    )
    weeks: Dict[str, Set[int]] = defaultdict(set)
    passes: Dict[str, Counter] = defaultdict(Counter)
    for team, played, player_id, attempts in found:
        weeks[team].add(played)
        if len(weeks[team]) <= last:
            passes[team][player_id] += attempts
    return {team: (max(weeks[team]), thrown.most_common(1)[0][0]) for team, thrown in passes.items()}


def _quarterback(able: Sequence[Any], last: Tuple[int, str], reports: Dict[str, FantasyInjury]) -> Any:
    """Whoever threw the most passes last time does so again 9 times in 10, unless the usual one has recovered since."""
    usual = max(able, key=lambda p: p.attempts, default=None)
    week, passer = last
    report = usual and reports.get(usual.player_id)
    if report and report.week > week and not report.game_status and (report.practice or "").startswith("Full"):
        return usual
    return next((p for p in able if p.player_id == passer), usual)


def _tracked(db: Session, season: int) -> Dict[str, Optional[float]]:
    """What Next Gen Stats adds about each player this season: completions over expected, yards over expected a carry, or separation."""
    try:
        runners = db.execute(select(PlayerStat.player_id, PlayerStat.stats).where(
            PlayerStat.position == "rb", PlayerStat.season == season, PlayerStat.week == 0)).all()
        found = {player_id: stats["over_expected_per_carry"] for player_id, stats in runners}
        for model, column in ((NGSPassingMetric, NGSPassingMetric.completion_pct_over_expected),
                              (NGSRecipientMetric, NGSRecipientMetric.avg_separation)):
            found.update(db.execute(select(model.player_id, column).where(model.season == season, model.week == 0)).tuples().all())
    except SQLAlchemyError:  # a table that the first load has yet to make
        db.rollback()
        return {}
    return {player_id: None if value is None else round(value, 3) for player_id, value in found.items()}


def _figures(player: Any, tracked: Optional[float]) -> Dict[str, Any]:
    """What web/src/perspective.ts takes for his position."""
    if player.position == "QB":
        return {"yards": player.pass_yards, "tds": player.pass_tds, "interceptions": player.interceptions, "cpoe": tracked}
    if player.position == "RB":
        return {"yards": player.rush_yards, "tds": player.rush_tds, "over_expected_per_carry": tracked}
    return {"yards": player.rec_yards, "tds": player.rec_tds, "separation": tracked}


def _to_watch(db: Session, season: int, week: int, playoffs: bool, teams: Set[str], ruled_out: Set[str]) -> Tuple[Dict[str, List[dict]], Dict[str, List[dict]]]:
    """Each team's quarterback, best receiver and best runner so far. Then everyone's figures by position, to compare those with."""
    names = ("attempts", "pass_yards", "pass_tds", "interceptions", "carries", "rush_yards", "rush_tds", "targets", "rec_yards", "rec_tds")
    players = db.execute(
        select(FantasyPlayer.player_id, FantasyPlayer.player_name, FantasyPlayer.position, FantasyPlayer.team,
               FantasyPlayer.roster_status, *(func.sum(getattr(FantasyWeek, name)).label(name) for name in names))
        .join(FantasyWeek, FantasyWeek.player_id == FantasyPlayer.player_id)
        .where(FantasyWeek.season == season).group_by(FantasyPlayer.player_id).order_by(FantasyPlayer.player_id)
    ).all()
    # Some starters rest in the last game before the playoffs, so there the last three say more.
    passers = _passers(db, season, 3 if playoffs else 1)
    reports = {report.player_id: report for report in db.scalars(
        select(FantasyInjury).join(FantasyPlayer, FantasyPlayer.player_id == FantasyInjury.player_id)
        .where(FantasyInjury.season == season, FantasyInjury.week <= week, FantasyPlayer.position == "QB").order_by(FantasyInjury.week))}
    tracked = _tracked(db, season)
    everyone: Dict[str, List[dict]] = {position: [] for position in NOBODY}
    able: Dict[str, List[Any]] = defaultdict(list)
    for player in players:
        if not {"QB": player.attempts, "RB": player.carries}.get(player.position, player.targets):
            continue
        everyone[player.position].append(_figures(player, tracked.get(player.player_id)))
        if player.player_id not in ruled_out and player.roster_status not in picks.CANNOT_PLAY:
            able[player.team].append(player)

    watch = {}
    for team in teams:
        chosen = (
            _quarterback([p for p in able[team] if p.position == "QB"], passers.get(team, (0, "")), reports),
            max((p for p in able[team] if p.position in ("WR", "TE")), key=lambda p: p.rec_yards, default=None),
            max((p for p in able[team] if p.position == "RB"), key=lambda p: p.rush_yards, default=None),
        )
        watch[team] = [{"player_id": p.player_id, "name": p.player_name, "position": p.position,
                        "figures": _figures(p, tracked.get(p.player_id))} for p in chosen if p]
    return watch, everyone


# Who did it

LEADERS = {
    "passing": ("pass_yards", "pass_tds", "interceptions"),
    "receiving": ("rec_yards", "rec_tds", "receptions"),
    "running": ("rush_yards", "rush_tds", "carries"),
}


def _leaders(db: Session, season: int, week: int, games: Iterable[Game]) -> Dict[str, Dict[str, Any]]:
    """Who had the most yards in each game. Without a game whose statistics are not in yet: they can come a day after the score."""
    found = db.execute(
        select(FantasyWeek, FantasyPlayer).join(FantasyPlayer, FantasyPlayer.player_id == FantasyWeek.player_id)
        .where(FantasyWeek.season == season, FantasyWeek.week == week).order_by(FantasyWeek.player_id)
    ).all()
    teams: Dict[str, List[Any]] = defaultdict(list)
    for played, player in found:
        teams[played.team].append((played, player))

    def most(rows: List[Any], yards: str, tds: str, other: str) -> Dict[str, Any]:
        played, player = max(rows, key=lambda row: (getattr(row[0], yards), getattr(row[0], tds)))
        return {"player_id": player.player_id, "name": player.player_name, "position": player.position, "team": played.team,
                "yards": getattr(played, yards), "tds": getattr(played, tds), other: getattr(played, other)}

    return {
        g.game_id: {kind: most(teams[g.home_team] + teams[g.away_team], *columns) for kind, columns in LEADERS.items()}
        for g in games if teams[g.home_team] and teams[g.away_team]
    }


def find_week(db: Session, week: Optional[int], now: datetime) -> Dict[str, Any]:
    """The given week of the season being played, or the one now on. Empty until the fantasy data is loaded."""
    try:
        season, _ = picks.current_week(db, now)
    except picks.NotLoaded:
        db.rollback()
        return {"season": None, "week": None, "current_week": None, "weeks": [], "updated_at": None, "headline": None,
                "games": [], "everyone": NOBODY}
    after = season_rows(db, PlayoffGame, season)  # first: without the table, rows that were read before would all be read again
    regular = season_rows(db, FantasyGame, season)
    weeks: Dict[int, List[Game]] = defaultdict(list)
    for g in sorted([*regular, *after], key=lambda g: (g.week, g.kickoff, g.game_id)):
        weeks[g.week].append(g)
    current = next((number for number, games in weeks.items() if not _is_past(games, now)), max(weeks))
    week = week if week in weeks else current
    games = weeks[week]
    playoffs = isinstance(games[0], PlayoffGame)
    ahead, final = [g for g in games if not _is_final(g)], [g for g in games if _is_final(g)]

    offense, defense, injured, watch, everyone = {}, {}, {}, {}, NOBODY
    if ahead:
        stats = find_team_stats(db, season, now)
        offense, defense = _ranks(stats, "offense"), _ranks(stats, "defense")
        injured = _injured(db, season, week)
        ruled_out = {p["player_id"] for team in injured.values() for p in team if p["status"] in RULED_OUT}
        watch, everyone = _to_watch(db, season, week, playoffs, {team for g in ahead for team in (g.home_team, g.away_team)}, ruled_out)
    leaders = _leaders(db, season, week, final) if final else {}
    # What a team had won when it went into a game, or after it if it is over. The playoffs don't count.
    records = _records(g for g in regular if g.week <= week)
    # Only the games at a team's own stadium have a venue.
    venues = {v.game_id for v in season_rows(db, FantasyVenue, season)}

    def side(team: str, is_final: bool) -> Dict[str, Any]:
        found = {"team": team, **records[team], "offense_rank": None, "defense_rank": None, "injured": [], "watch": []}
        if not is_final:
            found.update(offense_rank=offense.get(team), defense_rank=defense.get(team), injured=injured.get(team, []), watch=watch.get(team, []))
        return found

    updated_at = db.scalar(select(func.max(FantasyFormula.updated_at)))
    return {
        "season": season, "week": week, "current_week": current,
        "weeks": [{"week": number, "round": getattr(games[0], "round", None)} for number, games in weeks.items()],
        "updated_at": updated_at.isoformat(timespec="seconds") + "Z" if updated_at else None,
        "headline": None if playoffs else _headline(ahead or games, (g for g in regular if g.week < week)),
        "games": [{
            "game_id": g.game_id, "kickoff": g.kickoff.isoformat() + "Z",
            "neutral": g.neutral if playoffs else bool(venues) and g.game_id not in venues,
            "home": side(g.home_team, _is_final(g)), "away": side(g.away_team, _is_final(g)),
            "home_score": g.home_score, "away_score": g.away_score,
            "spread": g.spread_line, "total": g.total_line,  # spread: the points the home team is favored by
            "leaders": leaders.get(g.game_id),
        } for g in games],
        "everyone": everyone,
    }
