"""Picks which fantasy player to start, says why, and keeps score of earlier picks.

Every sentence is built from stored games played before the picked week.
"""
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from sqlalchemy import and_, case, distinct, func, or_, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.orm import Session, aliased

from src.db.models import (
    FantasyFormula, FantasyGame, FantasyInjury, FantasyPick, FantasyPlayer, FantasyProjection, FantasyWeek,
)
from src.fantasy.formula import LAST_TEST_WEEK, label_for
from src.fantasy.scoring import NAMES, PER_CATCH, expected_points, fantasy_points

ENOUGH_GAMES = 3  # fewer this season: no chance shown, and nothing stronger than a Lean
RECENT = 4
MAX_SENTENCES = 3
MATTERS = 0.3  # projected points a group must add before it is worth a sentence
SAME = 0.005  # fantasy points come in steps of 0.02, so anything closer is a rounding difference
SAVED_SHOWN = 20

GAME_LENGTH = timedelta(hours=5)
RESULTS_WITHIN = timedelta(hours=36)  # statistics are published the morning after a game and loaded daily
MISSED_GAMES = 2  # in a row, and a player can no longer be counted on to play

ROSTER = {
    "ACT": "Active", "INA": "Inactive", "DEV": "On the practice squad",
    "RES": "On the reserve list", "RSR": "On the reserve list", "RSN": "On the reserve list",
    "PUP": "On the physically unable to perform list", "SUS": "Suspended", "EXE": "On the exempt list",
    "NWT": "Not with the team", "CUT": "Not on a roster", "RET": "Retired",
}
CANNOT_PLAY = set(ROSTER) - {"ACT", "INA", "DEV"}
POSITIONS = {"QB": "quarterbacks", "RB": "running backs", "WR": "wide receivers", "TE": "tight ends"}
TEAM_NAMES = {
    "ARI": "Arizona Cardinals", "ATL": "Atlanta Falcons", "BAL": "Baltimore Ravens", "BUF": "Buffalo Bills",
    "CAR": "Carolina Panthers", "CHI": "Chicago Bears", "CIN": "Cincinnati Bengals", "CLE": "Cleveland Browns",
    "DAL": "Dallas Cowboys", "DEN": "Denver Broncos", "DET": "Detroit Lions", "GB": "Green Bay Packers",
    "HOU": "Houston Texans", "IND": "Indianapolis Colts", "JAX": "Jacksonville Jaguars", "KC": "Kansas City Chiefs",
    "LA": "Los Angeles Rams", "LAC": "Los Angeles Chargers", "LV": "Las Vegas Raiders", "MIA": "Miami Dolphins",
    "MIN": "Minnesota Vikings", "NE": "New England Patriots", "NO": "New Orleans Saints", "NYG": "New York Giants",
    "NYJ": "New York Jets", "PHI": "Philadelphia Eagles", "PIT": "Pittsburgh Steelers", "SEA": "Seattle Seahawks",
    "SF": "San Francisco 49ers", "TB": "Tampa Bay Buccaneers", "TEN": "Tennessee Titans",
    "WAS": "Washington Commanders",
}
NICKNAMES = {team: name.split(" ")[-1] for team, name in TEAM_NAMES.items()}


class NotLoaded(Exception):
    """No projections have been loaded, or the tables do not exist yet."""


class UnknownPlayer(Exception):
    pass


@dataclass
class Candidate:
    player: FantasyPlayer
    team: Optional[str]
    game: Optional[FantasyGame]
    projection: Optional[FantasyProjection]
    injury: Optional[FantasyInjury]  # the report for the picked week
    latest_report: Optional[FantasyInjury]  # that one, or an earlier one if he has not played since
    missed: Optional[FantasyInjury]  # the last earlier report that ruled him out, if he has not played since
    played: Optional[FantasyWeek]  # the picked week itself, once there are statistics
    past: List[FantasyWeek] = field(default_factory=list)  # this season and last, oldest first
    status: str = "ok"
    note: Optional[str] = None
    risk: Optional[Tuple[str, str]] = None  # why he might not play after all, and what would settle it
    idle: Optional[str] = None  # why he cannot be counted on to play, such as "has not played since week 8"
    lost_job: bool = False  # he did play last time, but behind another quarterback
    instead: Optional[str] = None  # who has been playing in his place, for a quarterback
    points: Optional[float] = None

    @property
    def home(self) -> bool:
        return self.game.home_team == self.team

    @property
    def opponent(self) -> str:
        return self.game.away_team if self.home else self.game.home_team

    @property
    def team_total(self) -> Optional[float]:
        """Points the betting line expects the team to score."""
        if self.game.total_line is None or self.game.spread_line is None:
            return None
        return (self.game.total_line + self.game.spread_line * (1 if self.home else -1)) / 2

    def season(self, season: int) -> List[FantasyWeek]:
        return [game for game in self.past if game.season == season]


@contextmanager
def _loaded(db: Session):
    """Turns missing tables into NotLoaded. PostgreSQL refuses further queries until the failed one is rolled back."""
    try:
        yield
    except (OperationalError, ProgrammingError) as error:
        db.rollback()
        if isinstance(error, ProgrammingError) or "no such table" in str(error):
            raise NotLoaded("The fantasy tables have not been created.") from error
        raise


def _latest_season(db: Session) -> int:
    season = db.query(func.max(FantasyProjection.season)).scalar()
    if season is None:
        raise NotLoaded("There are no projections.")
    return season


@dataclass
class Calendar:
    """The schedule of a season, and which teams have statistics for each week."""

    season: int
    games: Dict[int, List[FantasyGame]]
    statistics: Dict[int, Set[str]]

    @classmethod
    def load(cls, db: Session, season: int) -> "Calendar":
        games: Dict[int, List[FantasyGame]] = {}
        for game in db.query(FantasyGame).filter_by(season=season):
            games.setdefault(game.week, []).append(game)
        statistics: Dict[int, Set[str]] = {}
        for week, team in db.query(FantasyWeek.week, FantasyWeek.team).filter_by(season=season).distinct():
            statistics.setdefault(week, set()).add(team)
        return cls(season, games, statistics)

    def _complete(self, game: FantasyGame) -> bool:
        """Scores are published first, sometimes a day before the statistics."""
        return game.home_score is not None and {game.home_team, game.away_team} <= self.statistics.get(game.week, set())

    @property
    def finished(self) -> Set[int]:
        return {week for week, games in self.games.items() if all(map(self._complete, games))}

    def kicked_off(self, week: int, now: datetime) -> bool:
        return week in self.games and all(game.kickoff <= now for game in self.games[week])

    def is_replay(self, week: int, now: datetime) -> bool:
        return self.kicked_off(week, now) and all(map(self._complete, self.games[week]))

    def unfinished_before(self, week: int) -> List[int]:
        return sorted(earlier for earlier in set(self.games) - self.finished if earlier < week)

    def overdue_before(self, week: int, now: datetime) -> List[int]:
        """Earlier weeks with a game whose results should have been loaded by now."""
        return [earlier for earlier in self.unfinished_before(week) if any(
            game.kickoff + RESULTS_WITHIN <= now and not self._complete(game) for game in self.games[earlier]
        )]

    def played_by(self, team: str, before: int) -> Set[int]:
        """Weeks in which the team played and its statistics are loaded."""
        return {week for week, teams in self.statistics.items() if team in teams and week < before}


def is_replay(db: Session, season: int, week: int, now: datetime) -> bool:
    """Every game of the week is over and loaded, so the week is looked at as if it were still to come."""
    return Calendar.load(db, season).is_replay(week, now)


def _current_week(db: Session, season: int, now: datetime) -> int:
    weeks = db.query(FantasyGame.week).filter_by(season=season)
    week = weeks.filter(FantasyGame.kickoff > now).order_by(FantasyGame.week).limit(1).scalar()
    if week is None:
        week = weeks.order_by(FantasyGame.week.desc()).limit(1).scalar()
    if week is None:
        raise NotLoaded("There is no schedule.")
    return week


def current_week(db: Session, now: datetime) -> Tuple[int, int]:
    with _loaded(db):
        season = _latest_season(db)
        return season, _current_week(db, season, now)


def weeks(db: Session, now: datetime) -> List[dict]:
    with _loaded(db):
        season = _latest_season(db)
        calendar = Calendar.load(db, season)
        projected = db.query(FantasyProjection.week).filter_by(season=season).distinct()
        return [
            {"week": week, "upcoming": not calendar.is_replay(week, now)}
            for week, in projected.order_by(FantasyProjection.week)
        ]


# Defenses

@dataclass(frozen=True)
class DefenseRank:
    place: int  # 1 has allowed the most points per game. Equal averages share a place.
    average: float
    games: int


def defense_games(db: Session, season: int, week: int, scoring: str, position: str) -> list:
    """(defense, week, offense, points) for every game before `week`: points the defense allowed to a position."""
    points = case((FantasyWeek.position == position, fantasy_points(FantasyWeek, scoring)), else_=0.0)
    return db.query(
        FantasyWeek.opponent.label("defense"), FantasyWeek.week, FantasyWeek.team.label("offense"),
        func.sum(points).label("points"),
    ).filter(FantasyWeek.season == season, FantasyWeek.week < week).group_by(
        FantasyWeek.opponent, FantasyWeek.week, FantasyWeek.team
    ).order_by(FantasyWeek.week, FantasyWeek.opponent).all()


def rank_defenses(games: Sequence, last: Optional[int] = None) -> Dict[str, DefenseRank]:
    """Ranks the rows of `defense_games`, or only the last few games of each defense."""
    allowed: Dict[str, List[float]] = {}
    for game in games:
        allowed.setdefault(game.defense, []).append(game.points)
    if last:
        allowed = {defense: points[-last:] for defense, points in allowed.items()}
    # Rounded, because sums that are equal on paper can differ in the last digit.
    averages = {defense: round(sum(points) / len(points), 6) for defense, points in allowed.items()}
    return {
        defense: DefenseRank(1 + sum(other > average for other in averages.values()), average, len(allowed[defense]))
        for defense, average in averages.items()
    }


def defense_ranks(db: Session, season: int, week: int, scoring: str, position: str) -> Dict[str, DefenseRank]:
    return rank_defenses(defense_games(db, season, week, scoring, position))


# Who can play

def _injury_name(injury: Optional[str]) -> Optional[str]:
    text = (injury or "").replace("Not injury related - ", "").replace("resting player", "rest").strip()
    if not text or text == "other":
        return None
    return text.lower().replace("achilles", "Achilles")


def _with_injury(text: str, report: FantasyInjury) -> str:
    injury = _injury_name(report.injury)
    return f"{text} ({injury})" if injury else text


def _set_status(entry: Candidate, now: datetime, calendar: Calendar, replay: bool, blind: bool = False) -> None:
    """`blind` leaves out that a player sat out a past week, which nobody knew before it."""
    game_status = entry.injury.game_status if entry.injury else None
    if entry.game is None:
        entry.status, entry.note = "bye", "On a bye"
    elif replay and not blind and entry.played is None:
        entry.status, entry.note = "no_data", "Did not play"
    elif game_status in ("Out", "Doubtful"):
        entry.status = "out"
        entry.note = _with_injury("Ruled out" if game_status == "Out" else "Doubtful", entry.injury)
    elif not replay and entry.played is not None:
        entry.status, entry.note = "started", "Already played"
    # The roster status is today's, so it says nothing about a week that is over.
    elif not replay and entry.player.roster_status in CANNOT_PLAY:
        entry.status, entry.note = "out", ROSTER[entry.player.roster_status]
    elif not replay and entry.game.kickoff <= now:
        over = entry.game.home_score is not None or entry.game.kickoff + GAME_LENGTH <= now
        entry.status, entry.note = "started", "Already played" if over else "Game has already started"
    elif entry.projection is None:
        entry.status, entry.note = "no_data", "Not enough games to project"
    elif game_status == "Questionable":
        entry.note = _with_injury("Questionable", entry.injury)
        entry.risk = ("is Questionable", "he is ruled out")
    elif not replay:
        _set_risk(entry, calendar)


def _set_risk(entry: Candidate, calendar: Calendar) -> None:
    """Warnings for someone with no game status, which teams only announce shortly before the game."""
    report = entry.latest_report
    practice = (report.practice if report else None) or ""
    hurt = report is not None and "Not injury related" not in (report.injury or "")
    if hurt and practice.startswith("Did Not Participate") and not report.game_status:
        entry.note = _with_injury("Did not practice", report)
        entry.risk = (_with_injury("did not practice on the latest injury report", report), "he is ruled out")
    elif entry.missed is not None and not practice.startswith("Full"):
        week = entry.missed.week
        # Looking ahead, the game he was ruled out of can still be to come.
        over = entry.team in calendar.statistics.get(week, set())
        what = _with_injury(f"missed week {week}" if over else f"was ruled out of week {week}", entry.missed)
        entry.note = what[0].upper() + what[1:]
        entry.risk = (what, "he is ruled out again")
    elif entry.player.roster_status == "DEV":
        entry.note = ROSTER["DEV"]
        entry.risk = ("is on the practice squad", "he is not called up")


Passers = Dict[Tuple[str, int], Tuple[str, str]]  # team and week: id and name of who threw the most passes


def _passers(db: Session, season: int, week: int, teams: Set[str]) -> Passers:
    """The quarterback with the most pass attempts in each earlier game of these teams."""
    rows = db.query(
        FantasyWeek.team, FantasyWeek.week, FantasyPlayer.player_id, FantasyPlayer.player_name
    ).join(FantasyPlayer, FantasyPlayer.player_id == FantasyWeek.player_id).filter(
        FantasyWeek.season == season, FantasyWeek.week < week, FantasyWeek.team.in_(teams),
        FantasyWeek.position == "QB", FantasyWeek.attempts > 0,
    ).order_by(FantasyWeek.attempts, FantasyWeek.player_id)
    return {(team, played): (player_id, name) for team, played, player_id, name in rows}


def _set_idle(entry: Candidate, calendar: Calendar, week: int, passers: Passers) -> None:
    """Finds players who have not been playing: teams do not announce who has lost his job."""
    this_season = entry.season(calendar.season)
    last = this_season[-1] if this_season else None
    weeks = calendar.played_by(entry.team, week)
    if last:
        # The day he changed teams is unknown, so only weeks in which both teams played count against him.
        weeks &= calendar.played_by(last.team, week)
    missed = sorted(played for played in weeks if last is None or played > last.week)
    quarterback = entry.player.position == "QB"
    if len(missed) >= MISSED_GAMES:
        entry.idle = f"has not played since week {last.week}" if last else "has not played this season"
    elif quarterback and (missed or last):
        # One game is enough to see that someone else has the job.
        latest, team = (missed[-1], entry.team) if missed else (last.week, last.team)
        passer = passers.get((team, latest))
        if passer and passer[0] != entry.player.player_id and not _is_back(entry, last, latest, passers):
            entry.idle = f"{'did not play' if missed else 'was not the main quarterback'} in week {latest}"
            entry.lost_job = not missed
    if entry.idle is None:
        return
    if quarterback:
        latest = max(calendar.played_by(entry.team, week), default=0)
        passer = passers.get((entry.team, latest))
        if passer and passer[0] != entry.player.player_id:
            team = NICKNAMES.get(entry.team, entry.team)
            entry.instead = f"{passer[1]} threw the most passes for the {team} in week {latest}"
    kept = entry.note if entry.risk and entry.note and not entry.note.startswith(("Missed", "Was ruled out")) else None
    entry.note = f"{kept}, {entry.idle}" if kept else entry.idle[0].upper() + entry.idle[1:]


def _is_back(entry: Candidate, last: Optional[FantasyWeek], missed: int, passers: Passers) -> bool:
    """The usual starter who missed or left one game hurt and has practiced in full since."""
    report = entry.latest_report
    if last is None or report is None or report.week <= missed or report.game_status:
        return False
    before = [passer for (team, week), (passer, _) in passers.items() if team == last.team and week < missed]
    usual = before.count(entry.player.player_id) * 2 > len(before)
    return usual and (report.practice or "").startswith("Full")


@dataclass
class Stored:
    """Everything read about some players, up to and including one week."""

    players: Dict[str, FantasyPlayer]  # in the order asked for
    projections: Dict[Tuple[str, int], FantasyProjection]  # by player and week
    rows: Dict[str, List[FantasyWeek]]
    reports: Dict[str, List[FantasyInjury]]
    older: Dict[str, List[FantasyWeek]] = field(default_factory=dict)  # from before last season


def _fetch(db: Session, player_ids: Sequence[str], season: int, week: int, scoring: str,
           every_week: bool = False, skip_unknown: bool = False) -> Stored:
    """`every_week` adds the projections of the weeks before, and all older games. `skip_unknown` only fails when nobody is known."""
    players = {p.player_id: p for p in db.query(FantasyPlayer).filter(FantasyPlayer.player_id.in_(player_ids))}
    unknown = [player_id for player_id in player_ids if player_id not in players]
    if skip_unknown and players:
        player_ids = [player_id for player_id in player_ids if player_id in players]
    elif unknown:
        raise UnknownPlayer(f"There is no player with the id {unknown[0]}.")
    projected = db.query(FantasyProjection).filter_by(season=season, scoring=scoring).filter(
        FantasyProjection.player_id.in_(player_ids),
        FantasyProjection.week <= week if every_week else FantasyProjection.week == week,
    )
    projections = {(p.player_id, p.week): p for p in projected}
    rows: Dict[str, List[FantasyWeek]] = {player_id: [] for player_id in player_ids}
    reports: Dict[str, List[FantasyInjury]] = {player_id: [] for player_id in player_ids}
    older: Dict[str, List[FantasyWeek]] = {player_id: [] for player_id in player_ids}
    before = FantasyWeek.season < season if every_week else FantasyWeek.season == season - 1
    until_now = or_(before, and_(FantasyWeek.season == season, FantasyWeek.week <= week))
    games = db.query(FantasyWeek).filter(FantasyWeek.player_id.in_(player_ids), until_now)
    for row in games.order_by(FantasyWeek.season, FantasyWeek.week):
        (older if row.season < season - 1 else rows)[row.player_id].append(row)
    injuries = db.query(FantasyInjury).filter_by(season=season).filter(FantasyInjury.week <= week)
    for report in injuries.filter(FantasyInjury.player_id.in_(player_ids)):
        reports[report.player_id].append(report)
    return Stored({player_id: players[player_id] for player_id in player_ids}, projections, rows, reports, older)


def _candidates(stored: Stored, calendar: Calendar, week: int, replay: bool) -> List[Candidate]:
    """The players as they stood in `week`. Anything stored about later weeks is left out."""
    season = calendar.season
    by_team = {team: game for game in calendar.games.get(week, []) for team in (game.home_team, game.away_team)}
    out = []
    for player_id, player in stored.players.items():
        rows = [row for row in stored.rows[player_id] if (row.season, row.week) <= (season, week)]
        reports = [report for report in stored.reports[player_id] if report.week <= week]
        past = sorted(rows, key=lambda row: (row.season, row.week))
        played = past.pop() if past and (past[-1].season, past[-1].week) == (season, week) else None
        last_played = past[-1].week if past and past[-1].season == season else 0
        since = [r for r in reports if r.week > last_played and r.week >= week - RECENT]
        since.sort(key=lambda report: report.week)
        ruled_out = [r for r in since if r.week < week and r.game_status in ("Out", "Doubtful")]
        team = player.team
        if played:
            team = played.team
        elif replay and last_played:  # he may have changed teams since
            team = past[-1].team
        out.append(Candidate(
            player=player, team=team, game=by_team.get(team), projection=stored.projections.get((player_id, week)),
            injury=next((r for r in reports if r.week == week), None),
            latest_report=since[-1] if since else None, missed=ruled_out[-1] if ruled_out else None,
            played=played, past=past,
        ))
    return out


def _load(db: Session, player_ids: Sequence[str], calendar: Calendar, week: int, scoring: str,
          replay: bool) -> List[Candidate]:
    return _candidates(_fetch(db, player_ids, calendar.season, week, scoring), calendar, week, replay)


# Sentences

def _nth(rank: int) -> str:
    if rank == 1:
        return "the"
    ending = "th" if 10 <= rank % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(rank % 10, "th")
    return f"the {rank}{ending}"


def _belonging_to(name: str) -> str:
    return f"{name}'" if name.endswith("s") else f"{name}'s"


def _games(count: int) -> str:
    return "1 game" if count == 1 else f"{count} games"


def _mean(rows: Sequence[FantasyWeek], value: Callable[[FantasyWeek], float]) -> float:
    return sum(value(row) for row in rows) / len(rows)


def _round(value: float, digits: int = 1) -> float:
    """Rounds without ever giving -0.0."""
    return round(value, digits) + 0.0


def _tidy(sentences: Iterable[str]) -> List[str]:
    """At most three, without the double period after a name like "Deebo Samuel Sr."."""
    return [sentence.replace("..", ".") for sentence in sentences][:MAX_SENTENCES]


class Writer:
    """Builds the sentences for one pick. Uses a player's full name once, then the last name."""

    def __init__(self, db: Session, season: int, week: int, scoring: str, replay: bool,
                 entries: Sequence[Candidate], ranks: Optional[Dict[str, Dict[str, DefenseRank]]] = None):
        self.db, self.season, self.week, self.scoring = db, season, week, scoring
        self.format = NAMES[scoring]
        self.has = "" if replay else "has "
        self.have = "had " if replay else "have "
        self.this_season = f"before week {week}" if replay else "this season"
        self._named: Set[str] = set()
        self._last_names = [self._last_name(entry) for entry in entries]
        self._ranks = {} if ranks is None else ranks  # by position, filled when needed; several writers can share it

    @staticmethod
    def _last_name(entry: Candidate) -> str:
        words = entry.player.player_name.split(" ")
        if len(words) > 2 and words[-1] in ("Jr.", "Sr.", "II", "III", "IV", "V"):
            words.pop()
        return " ".join(words[1:]) or words[0]

    def name(self, entry: Candidate) -> str:
        last = self._last_name(entry)
        if entry.player.player_id in self._named and self._last_names.count(last) == 1:
            return last
        self._named.add(entry.player.player_id)
        return entry.player.player_name

    # Each of these returns a sentence that credits `a` over `b`, or None when the figures do not.

    def season_average(self, a: Candidate, b: Candidate) -> Optional[str]:
        for season, when in ((self.season, self.this_season), (self.season - 1, "last season")):
            ours, theirs = a.season(season), b.season(season)
            if min(len(ours), len(theirs)) >= ENOUGH_GAMES:
                break
        else:
            return None
        value, other = (_mean(rows, lambda row: fantasy_points(row, self.scoring)) for rows in (ours, theirs))
        if value - other < 0.5:
            return None
        theirs_over = "" if len(ours) == len(theirs) else f" over {len(theirs)}"
        return (f"{self.name(a)} {self.has}averaged {_round(value):.1f} {self.format} points over {_games(len(ours))} {when}, "
                f"against {_round(other):.1f}{theirs_over} for {self.name(b)}.")

    def _recent(self, a: Candidate, b: Candidate, value: Callable, at_least: float, digits: int = 1):
        """Both averages over the last games as text, and what those games are, if `a` leads by enough."""
        ours, theirs = a.past[-RECENT:], b.past[-RECENT:]
        if not ours or not theirs:
            return None
        mine, other = _mean(ours, value), _mean(theirs, value)
        if mine - other < at_least:
            return None
        span = f"his last {_games(len(ours))}" if len(ours) > 1 else "his last game"
        if self.this_season != "this season":
            span += f" {self.this_season}"
        theirs_over = "" if len(ours) == len(theirs) else f" over {_games(len(theirs))}"
        earlier = " (counting last season)" if min(ours[0].season, theirs[0].season) < self.season else ""
        return f"{_round(mine, digits):.{digits}f}", f"{_round(other, digits):.{digits}f}", span, theirs_over, earlier

    def recent_points(self, a: Candidate, b: Candidate) -> Optional[str]:
        figures = self._recent(a, b, lambda row: fantasy_points(row, self.scoring), 0.5)
        if figures is None:
            return None
        mine, other, span, theirs_over, earlier = figures
        return (f"{self.name(a)} {self.has}averaged {mine} {self.format} points over {span}, "
                f"against {other}{theirs_over} for {self.name(b)}{earlier}.")

    def scoring_reason(self, a: Candidate, b: Candidate) -> Optional[str]:
        return self.season_average(a, b) or self.recent_points(a, b)

    def _usage(self, unit: str, value: Callable, at_least: float):
        def sentence(a: Candidate, b: Candidate) -> Optional[str]:
            figures = self._recent(a, b, value, at_least)
            if figures is None:
                return None
            mine, other, span, theirs_over, earlier = figures
            return (f"{self.name(a)} {self.has}averaged {mine} {unit} over {span}, "
                    f"against {other}{theirs_over} for {self.name(b)}{earlier}.")
        return sentence

    def _snaps(self, a: Candidate, b: Candidate) -> Optional[str]:
        figures = self._recent(a, b, lambda row: row.snap_pct, 5, digits=0)
        if figures is None:
            return None
        mine, other, span, theirs_over, earlier = figures
        return (f"{self.name(a)} {self.has}played {mine}% of his team's snaps over {span}, "
                f"against {other}%{theirs_over} for {self.name(b)}{earlier}.")

    def _chances(self, a: Candidate, b: Candidate) -> Optional[str]:
        if any(_no_expected_points(row) for entry in (a, b) for row in entry.past[-RECENT:]):
            return None
        figures = self._recent(a, b, lambda row: expected_points(row, self.scoring), 0.5)
        if figures is None:
            return None
        mine, other, span, theirs_over, earlier = figures
        return (f"An average player given {_belonging_to(self.name(a))} chances over {span} would have scored "
                f"{mine} {self.format} points a game, against {other}{theirs_over} "
                f"for {_belonging_to(self.name(b))}{earlier}.")

    def role_reason(self, a: Candidate, b: Candidate) -> Optional[str]:
        positions = {a.player.position, b.player.position}
        if positions == {"QB"}:
            figures = [self._usage("pass attempts", lambda row: row.attempts, 2),
                       self._usage("rushing attempts", lambda row: row.carries, 1), self._chances]
        elif positions == {"RB"}:
            figures = [self._usage("carries and targets", lambda row: row.carries + row.targets, 1),
                       self._chances, self._snaps]
        elif positions <= {"WR", "TE"}:
            figures = [self._usage("targets", lambda row: row.targets, 0.5), self._chances, self._snaps]
        elif "QB" in positions:
            figures = [self._chances]
        else:
            figures = [self._chances, self._snaps]
        return next(filter(None, (figure(a, b) for figure in figures)), None)

    def _defense(self, entry: Candidate) -> Optional[Tuple[int, int]]:
        """(place, teams) of his opponent against his position; first place has allowed the most points per game."""
        position = entry.player.position
        if position not in self._ranks:
            self._ranks[position] = defense_ranks(self.db, self.season, self.week, self.scoring, position)
        ranks = self._ranks[position]
        if entry.opponent not in ranks or min(rank.games for rank in ranks.values()) < ENOUGH_GAMES:
            return None
        return ranks[entry.opponent].place, len(ranks)

    def opponent_reason(self, a: Candidate, b: Candidate) -> Optional[str]:
        ours, theirs = self._defense(a), self._defense(b)
        if ours is None or theirs is None or theirs[0] - ours[0] < 5:
            return None

        def place(rank, teams):
            from_bottom = teams - rank + 1
            return f"{_nth(from_bottom)} fewest" if from_bottom <= min(10, rank) else f"{_nth(rank)} most"

        def group(entry):
            return POSITIONS[entry.player.position]

        same = a.player.position == b.player.position
        faces = "faced" if self.has == "" else "faces"
        first = (f"{self.name(a)} {faces} the {NICKNAMES.get(a.opponent, a.opponent)}, who {self.have}allowed "
                 f"{place(*ours)} {self.format} points per game to {group(a)} {self.this_season}.")
        return (f"{first} {self.name(b)} {faces} the {NICKNAMES.get(b.opponent, b.opponent)}, who {self.have}allowed "
                f"{place(*theirs)}{'' if same else f' to {group(b)}'}.")

    def game_reason(self, a: Candidate, b: Candidate) -> Optional[str]:
        if _has_line(a) and _has_line(b) and round(a.team_total) > round(b.team_total) and a.team_total - b.team_total >= 1:
            verb = "had" if self.has == "" else "has"
            return (f"The betting line {verb} {_belonging_to(self.name(a))} {NICKNAMES.get(a.team, a.team)} scoring "
                    f"about {round(a.team_total)} points, against about {round(b.team_total)} "
                    f"for {_belonging_to(self.name(b))} {NICKNAMES.get(b.team, b.team)}.")
        if a.home and not b.home:
            verb = "played" if self.has == "" else "plays"
            return f"{self.name(a)} {verb} at home, {self.name(b)} on the road."
        return None

    def projection(self, a: Candidate, b: Candidate) -> str:
        if f"{a.points:.1f}" == f"{b.points:.1f}":
            return (f"{self.name(a)} and {self.name(b)} both project to {a.points:.1f} {self.format} points, "
                    f"so this is close to a coin flip.")
        return (f"{self.name(a)} projects to {a.points:.1f} {self.format} points, "
                f"against {b.points:.1f} for {self.name(b)}.")

    def _leads(self, a: Candidate, b: Candidate) -> Dict[str, float]:
        """Projected points by which `a` leads `b`, by group. Without lines if one has none, so that groups compare."""
        both = _has_line(a) and _has_line(b)
        key = "lines" if both else "no_lines"
        ours, theirs = a.projection.parts[key], b.projection.parts[key]
        leads = {group: ours[group] - theirs.get(group, 0.0) for group in ours}
        if a.player.position != b.player.position:
            # Parts count from the average player at a position. What separates those averages is scoring.
            gap = a.points - b.points if both else a.projection.points_without_lines - b.projection.points_without_lines
            leads["scoring"] = leads.get("scoring", 0.0) + gap - sum(leads.values())
        return leads

    def compare(self, a: Candidate, b: Candidate) -> Tuple[List[str], List[str]]:
        sentences = {"scoring": self.scoring_reason, "role": self.role_reason,
                     "opponent": self.opponent_reason, "game": self.game_reason}

        def write(leads: Dict[str, float], ours: Candidate, theirs: Candidate) -> Dict[str, str]:
            found: Dict[str, str] = {}
            for group in sorted(leads, key=leads.get, reverse=True):
                if leads[group] < MATTERS or len(found) == MAX_SENTENCES:
                    break
                sentence = sentences[group](ours, theirs)
                if sentence:
                    found[group] = sentence
            return found

        leads = self._leads(a, b)
        reasons: Dict[str, str] = {}
        if b.idle and not a.idle:
            reasons["idle"] = f"{self.name(b)} {b.idle}"
            games = a.season(self.season)
            if games and b.idle.startswith("has not played"):
                reasons["idle"] += f", while {self.name(a)} last played in week {games[-1].week}"
            reasons["idle"] += "."
        reasons.update(write(leads, a, b))
        reasons = reasons or {"projection": self.projection(a, b)}
        other = write({group: -lead for group, lead in leads.items()}, b, a)
        if "scoring" not in other and len(other) < MAX_SENTENCES:
            # Going against the season average is worth saying even when the formula has its reasons.
            better_average = self.season_average(b, a)
            if better_average:
                other["scoring"] = better_average
        return _tidy(reasons.values()), _tidy(other.values())

    def would_change(self, top: Candidate, runner_up: Optional[Candidate], entries: Sequence[Candidate]) -> List[str]:
        out = []
        if runner_up is None:
            instead = "nobody else here can start"
        elif runner_up.idle:
            instead = "nobody else here has been playing"
        else:
            instead = f"start {self.name(runner_up)}"
        if top.idle:
            out.append(f"If {self.name(top)} is not {_confirmed(top)}, {instead}.")
        elif top.risk:
            fact, event = top.risk
            out.append(f"{self.name(top)} {fact}. If {event}, {instead}.")
        for entry in entries:
            if entry.idle and not top.idle and entry.points > top.points:
                out.append(f"If {self.name(entry)} is {_confirmed(entry)}, compare them again: he projects to "
                           f"{entry.points:.1f} points, against {top.points:.1f} for {self.name(top)}.")
            projected = _projected(entry)
            if entry.note and entry.note.startswith("Doubtful") and projected and projected > top.points:
                out.append(f"{self.name(entry)} is Doubtful but projects to {projected:.1f} points, "
                           f"so check again if he is cleared to play.")
        if runner_up is None:
            return _tidy(out)
        unlined = [entry for entry in entries if entry.status == "ok" and not _has_line(entry)]
        if unlined:
            without = sorted({NICKNAMES.get(entry.team, entry.team) for entry in unlined})
            teams = " and ".join([", ".join(without[:-1]), without[-1]] if len(without) > 1 else without)
            those = "that projection" if len(unlined) == 1 else "those projections"
            out.append(f"There is no betting line yet for the {teams}, so {those} can still move.")
        if not runner_up.idle and label_for(top.points - runner_up.points) == "Toss-up":
            shown = round(top.points, 1) - round(runner_up.points, 1)  # what a reader gets from the two projections
            size = f"Only {shown:.1f} points separate" if shown >= 0.05 else "Less than 0.1 points separate"
            out.append(f"{size} {self.name(top)} and {self.name(runner_up)}, so small news can flip this pick.")
        return _tidy(out)


# The pick

def _has_line(entry: Candidate) -> bool:
    return entry.projection is not None and entry.projection.points is not None


def _projected(entry: Candidate) -> Optional[float]:
    """Uses the betting line once there is one, whoever he is compared with, so every page shows the same number.
    In 2026 this was right slightly more often than leaving lines out for both when one of two players had none."""
    if entry.projection is None:
        return None
    return entry.projection.points if _has_line(entry) else entry.projection.points_without_lines


def _average(entry: Candidate, season: int, scoring: str) -> Optional[float]:
    games = entry.season(season)
    return _mean(games, lambda row: fantasy_points(row, scoring)) if games else None


def _headline(able: Sequence[Candidate], entries: Sequence[Candidate], week: int, replay: bool, over: bool) -> str:
    if not able:
        if over and any(entry.status == "started" for entry in entries):
            return f"Week {week} is over, but its results are not loaded yet"
        return f"None of these players {'played' if replay else 'can start'} in week {week}"
    name = able[0].player.player_name
    if able[0].idle:
        return f"Start {name} only if he is {_confirmed(able[0])}"
    if len(able) > 1:
        return f"Start {name}"
    if replay:
        return f"{name} is the only one of these players who was available in week {week}"
    if any(entry.status == "no_data" for entry in entries):
        return f"Start {name}, the only one of these players with a projection for week {week}"
    return f"Start {name}, the only one of these players who can start in week {week}"


def _confirmed(entry: Candidate) -> str:
    return "confirmed as the starter" if entry.player.position == "QB" else "confirmed to play"


def _list(words: Sequence[str]) -> str:
    return " and ".join([", ".join(words[:-1]), words[-1]] if len(words) > 1 else words)


def _weeks(weeks: Sequence[int]) -> str:
    if len(weeks) == 1:
        return f"week {weeks[0]}"
    return f"weeks {weeks[0]} {'and' if len(weeks) == 2 else 'to'} {weeks[-1]}"


def _data_warning(calendar: Calendar, week: int, now: datetime, able: bool) -> Optional[str]:
    """Says so when results from earlier weeks are missing, because they are late or still to be played."""
    late = calendar.overdue_before(week, now)
    if late:
        so = ", so these projections are out of date and may miss recent injuries" if able else ""
        return f"Results of {_weeks(late)} are missing{so}."
    missing = calendar.unfinished_before(week)
    if not missing or not able:
        return None
    if all(calendar.kicked_off(earlier, now) for earlier in missing):
        return f"Some results of {_weeks(missing)} are not loaded yet, so these numbers will still change."
    weeks, are = _weeks(missing), "is" if len(missing) == 1 else "are"
    return f"{weeks[0].upper()}{weeks[1:]} {are} not over yet, so these numbers will change before week {week}."


def _idle_warning(able: Sequence[Candidate]) -> Optional[str]:
    """Without the period, so that more can follow."""
    idle = [entry for entry in able if entry.idle]
    if not idle:
        return None
    if len(idle) == 1:
        text = f"{idle[0].player.player_name} {idle[0].idle}"
        text += f" ({idle[0].instead})" if idle[0].instead else ""
    else:
        text = _list([f"{entry.player.player_name} {entry.idle}" for entry in idle])
    if len(idle) < len(able):
        steady = "with a steadier job" if any(entry.lost_job for entry in idle) else "who have been playing"
        return f"{text}, so {'he ranks' if len(idle) == 1 else 'they rank'} below players {steady}"
    return f"{text}, so check that {'he' if len(idle) == 1 else 'the one you start'} is playing"


def _untested(able: Sequence[Candidate], week: int, replay: bool, up_to_date: bool) -> Optional[str]:
    """Why no measured percentage fits this pick, or None when one does."""
    few = [entry for entry in able[:2] if entry.projection.games < ENOUGH_GAMES and not entry.idle]
    because = []
    if few:
        span = f"before week {week}" if replay else "this season"
        have = "had" if replay else "have" if len(few) == 2 else "has"
        names = " and ".join(entry.player.player_name for entry in few)
        games = few[0].projection.games
        if len(few) == 2:
            because.append(f"{names} {have} each played fewer than {ENOUGH_GAMES} games {span}")
        else:
            because.append(f"{names} {have} {f'played only {_games(games)}' if games else 'not played'} {span}")
    tests = []
    if not up_to_date:
        tests.append("always had the results of every earlier week")
    if any(entry.idle for entry in able):
        tests.append("can't tell who will start" if any(entry.lost_job for entry in able)
                     else "only cover players who took the field")
    if len(able) > 2:
        tests.append("compare two players at a time")
    if week > LAST_TEST_WEEK:
        tests.append(f"leave out week {week}, when teams often rest starters")
    if tests:
        because.append(f"our tests {_list(tests)}")
    return f"There is no percentage because {', and '.join(because)}." if because else None


def _notice(warning: Optional[str], able: Sequence[Candidate], untested: Optional[str]) -> Optional[str]:
    """At most two sentences: why to be careful, and why there is no percentage."""
    idle = _idle_warning(able)
    if warning and idle:
        sentences = [warning, f"{idle}{', and there is no percentage' if len(able) > 1 else ''}."]
    else:
        sentences = [warning or (idle and f"{idle}."), untested if len(able) > 1 else None]
    return " ".join(_tidy(sentence for sentence in sentences if sentence)) or None


def _label(able: Sequence[Candidate]) -> Optional[str]:
    top, runner_up = able[:2]
    if top.idle or runner_up.idle or any(entry.points > top.points for entry in able if entry.idle):
        return None  # who has been playing decided this, not the gap between the projections
    label = label_for(top.points - runner_up.points)
    if min(top.projection.games, runner_up.projection.games) < ENOUGH_GAMES:
        label = "Toss-up" if label == "Toss-up" else "Lean"
    return label


def _label_rates(db: Session, scoring: str) -> Dict[str, Optional[float]]:
    """How often picks with each label were right in our tests."""
    accuracy = db.query(FantasyFormula.accuracy).filter_by(scoring=scoring).scalar()
    return accuracy["labels"] if accuracy else {}


def _strength(db: Session, able: Sequence[Candidate], scoring: str,
              tested: bool) -> Tuple[Optional[str], Optional[int]]:
    label = _label(able)
    chance = _label_rates(db, scoring).get(label) if label and tested else None
    return label, None if chance is None else round(chance)


def _no_expected_points(row: FantasyWeek) -> bool:
    """They come from a separate source and can arrive later."""
    chances = row.attempts + row.carries + row.targets
    return chances > 0 and row.expected_base_points == 0 and row.expected_receptions == 0


def _recent_form(entry: Candidate, season: int, scoring: str) -> Optional[dict]:
    """Points a game lately, beside what an average player would have scored with the same chances."""
    games = entry.season(season)[-RECENT:]
    if len(games) < ENOUGH_GAMES or any(map(_no_expected_points, games)):
        return None
    return {
        "games": len(games),
        "points": _round(_mean(games, lambda row: fantasy_points(row, scoring))),
        "expected": _round(_mean(games, lambda row: expected_points(row, scoring))),
    }


def _describe(entry: Candidate, season: int, scoring: str) -> dict:
    game, average = entry.game, _average(entry, season, scoring)
    return {
        "player_id": entry.player.player_id,
        "player_name": entry.player.player_name,
        "position": entry.player.position,
        "team": entry.team,
        "opponent": entry.opponent if game else None,
        "home": entry.home if game else None,
        "kickoff": f"{game.kickoff.isoformat()}Z" if game else None,
        "points": None if entry.points is None else _round(entry.points),
        "season_average": None if average is None else _round(average),
        "recent": _recent_form(entry, season, scoring),
        "status": entry.status,
        "note": entry.note,
        "actual": _round(fantasy_points(entry.played, scoring), 2) if entry.played else None,
    }


def make_pick(db: Session, player_ids: Sequence[str], week: Optional[int], scoring: str, now: datetime) -> dict:
    player_ids = list(dict.fromkeys(player_ids))
    if not 2 <= len(player_ids) <= 4:
        raise ValueError("Choose two to four different players.")
    with _loaded(db):
        season = _latest_season(db)
        if week is None:
            week = _current_week(db, season, now)
        calendar = Calendar.load(db, season)
        replay = calendar.is_replay(week, now)
        entries = _load(db, player_ids, calendar, week, scoring, replay)
        for entry in entries:
            _set_status(entry, now, calendar, replay)

        able = [entry for entry in entries if entry.status == "ok"]
        if not replay:
            teams = {team for entry in able if entry.player.position == "QB"
                     for team in (entry.team, *(row.team for row in entry.season(season)))}
            passers = _passers(db, season, week, teams) if teams else {}
            for entry in able:
                _set_idle(entry, calendar, week, passers)
        for entry in entries:
            if entry.status in ("ok", "started"):
                entry.points = _projected(entry)
        able.sort(key=lambda e: (
            e.idle is not None, -e.points, -(_average(e, season, scoring) or 0.0), e.player.player_id,
        ))
        entries = able + [entry for entry in entries if entry.status != "ok"]

        top, runner_up = (able + [None, None])[:2]
        writer = Writer(db, season, week, scoring, replay, entries)
        label = chance = None
        reasons: List[str] = []
        other_side: List[str] = []
        warning = None if replay else _data_warning(calendar, week, now, bool(able))
        untested = _untested(able, week, replay, warning is None)
        if runner_up:
            label, chance = _strength(db, able, scoring, tested=untested is None)
            if chance is None and untested is None:
                untested = "There is no percentage because our tests had no picks like this one."
            reasons, other_side = writer.compare(top, runner_up)
        return {
            "season": season,
            "week": week,
            "scoring": scoring,
            "upcoming": not replay,
            "pick": top.player.player_id if top else None,
            "runner_up": runner_up.player.player_id if runner_up else None,
            "label": label,
            "chance": chance,
            "headline": _headline(able, entries, week, replay, calendar.kicked_off(week, now - GAME_LENGTH)),
            "notice": _notice(warning, able, untested),
            "reasons": reasons,
            "other_side": other_side,
            "would_change": writer.would_change(top, runner_up, entries) if top and not replay else [],
            "players": [_describe(entry, season, scoring) for entry in entries],
        }


EXAMPLE_POSITIONS = ("WR", "RB", "TE")
EXAMPLES = 2
EXAMPLE_ROSTER = {"QB": 2, "RB": 4, "WR": 4, "TE": 2}
EXAMPLE_STEP = 5  # the example roster has about every fifth player, because nobody has only the best ones


def _healthy(db: Session, calendar: Calendar, week: int, now: datetime, limits: Dict[str, int]) -> Dict[str, List[Candidate]]:
    """The best healthy players of a week who can still play, or who did if the week is over. Best first, by position."""
    replay = calendar.is_replay(week, now)
    teams = {team for game in calendar.games.get(week, ()) if replay or game.kickoff > now
             for team in (game.home_team, game.away_team)}
    best = func.coalesce(FantasyProjection.points, FantasyProjection.points_without_lines).desc()
    ids = [
        player_id for position, limit in limits.items() for player_id, in
        db.query(FantasyProjection.player_id)
        .join(FantasyPlayer, FantasyPlayer.player_id == FantasyProjection.player_id)
        .filter(FantasyProjection.season == calendar.season, FantasyProjection.week == week, FantasyProjection.scoring == "ppr",
                FantasyPlayer.position == position, FantasyPlayer.team.in_(teams))
        .order_by(best, FantasyProjection.player_id).limit(limit)
    ] if teams else []
    entries = _load(db, ids, calendar, week, "ppr", replay) if ids else []
    passers = _passers(db, calendar.season, week, teams) if "QB" in limits and entries else {}
    for entry in entries:
        _set_status(entry, now, calendar, replay)
        if entry.status == "ok":
            _set_idle(entry, calendar, week, passers)
    ready = sorted((entry for entry in entries if entry.status == "ok" and not entry.note and not entry.idle),
                   key=lambda entry: -_projected(entry))
    return {position: [entry for entry in ready if entry.player.position == position] for position in limits}


def examples(db: Session, now: datetime) -> List[List[str]]:
    """Questions to try: the best two healthy players at a position, from different teams, who can both still play."""
    with _loaded(db):
        season = _latest_season(db)
        week = _current_week(db, season, now)
        calendar = Calendar.load(db, season)
        if calendar.kicked_off(week, now):
            return []
        healthy = _healthy(db, calendar, week, now, dict.fromkeys(EXAMPLE_POSITIONS, 12))
    found = []
    for ready in healthy.values():
        other = next((entry for entry in ready[1:] if entry.team != ready[0].team), None)
        if other:
            found.append([ready[0].player.player_id, other.player.player_id])
    return found[:EXAMPLES]


def example_lineup(db: Session, now: datetime) -> Optional[dict]:
    """A roster to try, and the week to show it in: the first one in which nobody has played yet.

    Once the last week of the season has begun there is no such week. Then it takes those who can still play, and
    in the end the latest week that is over.
    """
    with _loaded(db):
        season = _latest_season(db)
        current = _current_week(db, season, now)
        calendar = Calendar.load(db, season)
        projected = {week for week, in db.query(FantasyProjection.week).filter_by(season=season).distinct()}
        begun = any(game.kickoff <= now for game in calendar.games[current])
        for week in (current + 1, *range(current, 0, -1)) if begun else (current,):
            if week not in projected:
                continue
            limits = {position: count * EXAMPLE_STEP * 2 for position, count in EXAMPLE_ROSTER.items()}
            healthy = _healthy(db, calendar, week, now, limits)
            if all(len(healthy[position]) >= count for position, count in EXAMPLE_ROSTER.items()):
                return {"week": week, "player_ids": [
                    entry.player.player_id for position, count in EXAMPLE_ROSTER.items()
                    for entry in healthy[position][::min(EXAMPLE_STEP, len(healthy[position]) // count)][:count]
                ]}
    return None


# Keeping score

def save_pick(db: Session, pick: dict, now: datetime) -> bool:
    """Saves the pick, or updates it, until the first of its players kicks off."""
    if not pick["upcoming"] or pick["runner_up"] is None or pick["label"] is None:
        return False
    players = {player["player_id"]: player for player in pick["players"]}
    kickoffs = [
        datetime.fromisoformat(player["kickoff"].rstrip("Z")) for player in players.values() if player["status"] == "ok"
    ]
    # Once one of the players has started, the question is no longer the one that was saved.
    if any(player["status"] == "started" for player in players.values()) or min(kickoffs) <= now:
        return False

    pair = (pick["pick"], pick["runner_up"])
    with _loaded(db):
        # The averages in `pick` are rounded, which could hide who is ahead.
        averages = dict(db.query(FantasyProjection.player_id, FantasyProjection.season_average).filter_by(
            season=pick["season"], week=pick["week"], scoring=pick["scoring"],
        ).filter(FantasyProjection.player_id.in_(pair)).all())
    key = {"season": pick["season"], "week": pick["week"], "scoring": pick["scoring"],
           "players": ",".join(sorted(players))}
    values = {"pick": pair[0], "runner_up": pair[1], "label": pick["label"], "updated_at": now,
              "average_rule_pick": max(pair, key=lambda player_id: averages.get(player_id, 0.0))}
    # One statement, so two visitors asking for the same players at once cannot collide.
    insert = (postgresql if db.get_bind().dialect.name == "postgresql" else sqlite).insert
    with _loaded(db):
        db.execute(insert(FantasyPick).values(**key, **values).on_conflict_do_update(index_elements=list(key), set_=values))
        db.commit()
    return True


def track_record(db: Session, scoring: str) -> dict:
    with _loaded(db):
        accuracy = db.query(FantasyFormula.accuracy).filter_by(scoring=scoring).scalar()
        if accuracy is None:
            raise NotLoaded("There is no formula.")
        chosen, other = aliased(FantasyWeek), aliased(FantasyWeek)
        chosen_player, other_player = aliased(FantasyPlayer), aliased(FantasyPlayer)

        # A pair is saved again with every other player it is compared with, but it is one prediction. Only the latest
        # counts, or a visitor could repeat a pair until it decides the record.
        ordered = FantasyPick.pick < FantasyPick.runner_up
        place = func.row_number().over(
            partition_by=(
                FantasyPick.season, FantasyPick.week, FantasyPick.scoring,
                case((ordered, FantasyPick.pick), else_=FantasyPick.runner_up),
                case((ordered, FantasyPick.runner_up), else_=FantasyPick.pick),
            ),
            order_by=(FantasyPick.updated_at.desc(), FantasyPick.players),
        )
        ranked = select(FantasyPick, place.label("place")).where(FantasyPick.scoring == scoring).subquery()
        saved = aliased(FantasyPick, ranked)

        def points(row):
            return row.base_points + PER_CATCH[scoring] * row.receptions

        def with_games(query):
            for row, player_id in ((chosen, saved.pick), (other, saved.runner_up)):
                query = query.outerjoin(row, and_(
                    row.player_id == player_id, row.season == saved.season, row.week == saved.week))
            return query.filter(ranked.c.place == 1)

        def count(condition):
            return func.coalesce(func.sum(case((condition, 1), else_=0)), 0)

        lead = points(chosen) - points(other)
        right, wrong = lead > SAME, lead < -SAME
        average_right = or_(and_(right, saved.average_rule_pick == saved.pick),
                            and_(wrong, saved.average_rule_pick == saved.runner_up))
        both_played = and_(chosen.week.isnot(None), other.week.isnot(None))
        totals = with_games(db.query(
            saved.season, saved.week, count(right), count(wrong), count(average_right),
            count(or_(chosen.week.is_(None), other.week.is_(None))),
        ).select_from(saved)).group_by(saved.season, saved.week).all()

        finished = {season: Calendar.load(db, season).finished for season in {row[0] for row in totals}}
        waiting = [row for row in totals if row[1] not in finished[row[0]]]
        shown = or_(both_played, *(
            and_(saved.season == row[0], saved.week == row[1]) for row in waiting
        ))
        latest = with_games(db.query(
            saved, chosen_player.player_name, other_player.player_name, points(chosen), points(other),
        ).select_from(saved)).join(
            chosen_player, chosen_player.player_id == saved.pick
        ).join(other_player, other_player.player_id == saved.runner_up).filter(shown).order_by(
            saved.season.desc(), saved.week.desc(), saved.updated_at.desc(), saved.players
        ).limit(SAVED_SHOWN).all()

    def outcome(ours: Optional[float], theirs: Optional[float]) -> Optional[bool]:
        if ours is None or theirs is None or abs(ours - theirs) <= SAME:
            return None
        return ours > theirs

    return {
        "scoring": scoring,
        "accuracy": accuracy,
        "graded": sum(row[2] + row[3] for row in totals),
        "formula_right": sum(row[2] for row in totals),
        "average_right": sum(row[4] for row in totals),
        "waiting": sum(row[5] for row in waiting),
        "picks": [
            {
                "season": pick.season, "week": pick.week, "pick": name, "over": over, "label": pick.label,
                "pick_points": None if ours is None else _round(ours, 2),
                "over_points": None if theirs is None else _round(theirs, 2),
                "right": outcome(ours, theirs),
            }
            for pick, name, over, ours, theirs in latest
        ],
    }
