"""Picks which fantasy player to start, says why, and keeps score of earlier picks.

Every sentence is built from stored games played before the picked week.
"""
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from sqlalchemy import and_, case, distinct, func, or_
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.orm import Session, aliased

from src.db.models import (
    FantasyFormula, FantasyGame, FantasyInjury, FantasyPick, FantasyPlayer, FantasyProjection, FantasyWeek,
)
from src.fantasy.formula import label_for
from src.fantasy.scoring import NAMES, PER_CATCH, expected_points, fantasy_points

ENOUGH_GAMES = 3  # fewer this season: no chance shown, and nothing stronger than a Lean
RECENT = 4
MAX_SENTENCES = 3
MATTERS = 0.3  # projected points a group must add before it is worth a sentence
SAME = 0.005  # fantasy points come in steps of 0.02, so anything closer is a rounding difference
SAVED_SHOWN = 20

CANNOT_PLAY = {
    "RES": "On the reserve list", "RSR": "On the reserve list", "RSN": "On the reserve list",
    "PUP": "On the physically unable to perform list", "SUS": "Suspended", "EXE": "On the exempt list",
    "NWT": "Not with the team", "CUT": "Not on a roster", "RET": "Retired",
}
POSITIONS = {"QB": "quarterbacks", "RB": "running backs", "WR": "wide receivers", "TE": "tight ends"}
NICKNAMES = {
    "ARI": "Cardinals", "ATL": "Falcons", "BAL": "Ravens", "BUF": "Bills", "CAR": "Panthers", "CHI": "Bears",
    "CIN": "Bengals", "CLE": "Browns", "DAL": "Cowboys", "DEN": "Broncos", "DET": "Lions", "GB": "Packers",
    "HOU": "Texans", "IND": "Colts", "JAX": "Jaguars", "KC": "Chiefs", "LA": "Rams", "LAC": "Chargers",
    "LV": "Raiders", "MIA": "Dolphins", "MIN": "Vikings", "NE": "Patriots", "NO": "Saints", "NYG": "Giants",
    "NYJ": "Jets", "PHI": "Eagles", "PIT": "Steelers", "SEA": "Seahawks", "SF": "49ers", "TB": "Buccaneers",
    "TEN": "Titans", "WAS": "Commanders",
}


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


def _finished_weeks(db: Session, season: int, week: Optional[int] = None) -> Set[int]:
    """Weeks in which every game has a score and statistics. Scores are published first, sometimes by a day."""
    games = db.query(FantasyGame.week, func.count(), func.count(FantasyGame.home_score)).filter_by(season=season)
    teams = db.query(FantasyWeek.week, func.count(distinct(FantasyWeek.team))).filter_by(season=season)
    if week is not None:
        games, teams = games.filter_by(week=week), teams.filter_by(week=week)
    with_statistics = dict(teams.group_by(FantasyWeek.week).all())
    return {
        number for number, count, scores in games.group_by(FantasyGame.week)
        if scores == count and with_statistics.get(number) == 2 * count
    }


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
        finished = _finished_weeks(db, season)
        last_kickoff = dict(
            db.query(FantasyGame.week, func.max(FantasyGame.kickoff)).filter_by(season=season).group_by(FantasyGame.week)
        )
        projected = db.query(FantasyProjection.week).filter_by(season=season).distinct()
        return [
            {"week": week, "upcoming": week not in finished or last_kickoff[week] > now}
            for week, in projected.order_by(FantasyProjection.week)
        ]


# Who can play

def _injury_name(injury: Optional[str]) -> Optional[str]:
    text = (injury or "").replace("Not injury related - ", "").replace("resting player", "rest").strip()
    if not text or text == "other":
        return None
    return text.lower().replace("achilles", "Achilles")


def _with_injury(text: str, report: FantasyInjury) -> str:
    injury = _injury_name(report.injury)
    return f"{text} ({injury})" if injury else text


def _set_status(entry: Candidate, now: datetime, replay: bool) -> None:
    game_status = entry.injury.game_status if entry.injury else None
    if entry.game is None:
        entry.status, entry.note = "bye", "On a bye"
    elif replay and entry.played is None:
        entry.status, entry.note = "no_data", "Did not play"
    elif game_status in ("Out", "Doubtful"):
        entry.status = "out"
        entry.note = _with_injury("Ruled out" if game_status == "Out" else "Doubtful", entry.injury)
    elif not replay and entry.played is not None:
        entry.status, entry.note = "started", "Already played"
    # The roster status is today's, so it says nothing about a week that is over.
    elif not replay and entry.player.roster_status in CANNOT_PLAY:
        entry.status, entry.note = "out", CANNOT_PLAY[entry.player.roster_status]
    elif not replay and entry.game.kickoff <= now:
        over = entry.game.home_score is not None
        entry.status, entry.note = "started", "Already played" if over else "Game has already started"
    elif entry.projection is None:
        entry.status, entry.note = "no_data", "Not enough games to project"
    elif game_status == "Questionable":
        entry.note = _with_injury("Questionable", entry.injury)
        entry.risk = ("is Questionable", "he is ruled out")
    elif not replay:
        _set_risk(entry)


def _set_risk(entry: Candidate) -> None:
    """Warnings for someone with no game status, which teams only announce shortly before the game."""
    report = entry.latest_report
    practice = (report.practice if report else None) or ""
    hurt = report is not None and "Not injury related" not in (report.injury or "")
    if hurt and practice.startswith("Did Not Participate") and not report.game_status:
        entry.note = _with_injury("Did not practice", report)
        entry.risk = (_with_injury("did not practice on the latest injury report", report), "he is ruled out")
    elif entry.missed is not None and not practice.startswith("Full"):
        entry.note = _with_injury(f"Missed week {entry.missed.week}", entry.missed)
        entry.risk = (_with_injury(f"missed week {entry.missed.week}", entry.missed), "he is ruled out again")
    elif entry.player.roster_status == "DEV":
        entry.note = "On the practice squad"
        entry.risk = ("is on the practice squad", "he is not called up")


def _load(db: Session, player_ids: Sequence[str], season: int, week: int, scoring: str,
          games: Sequence[FantasyGame], replay: bool) -> List[Candidate]:
    players = {p.player_id: p for p in db.query(FantasyPlayer).filter(FantasyPlayer.player_id.in_(player_ids))}
    unknown = [player_id for player_id in player_ids if player_id not in players]
    if unknown:
        raise UnknownPlayer(f"There is no player with the id {unknown[0]}.")
    projections = {
        p.player_id: p for p in db.query(FantasyProjection)
        .filter_by(season=season, week=week, scoring=scoring).filter(FantasyProjection.player_id.in_(player_ids))
    }
    rows: Dict[str, List[FantasyWeek]] = {player_id: [] for player_id in player_ids}
    reports: Dict[str, List[FantasyInjury]] = {player_id: [] for player_id in player_ids}
    until_now = or_(FantasyWeek.season == season - 1, and_(FantasyWeek.season == season, FantasyWeek.week <= week))
    for row in db.query(FantasyWeek).filter(FantasyWeek.player_id.in_(player_ids), until_now):
        rows[row.player_id].append(row)
    injuries = db.query(FantasyInjury).filter_by(season=season).filter(FantasyInjury.week <= week)
    for report in injuries.filter(FantasyInjury.player_id.in_(player_ids)):
        reports[report.player_id].append(report)

    by_team = {team: game for game in games for team in (game.home_team, game.away_team)}
    out = []
    for player_id in player_ids:
        past = sorted(rows[player_id], key=lambda row: (row.season, row.week))
        played = past.pop() if past and (past[-1].season, past[-1].week) == (season, week) else None
        last_played = past[-1].week if past and past[-1].season == season else 0
        since = [r for r in reports[player_id] if r.week > last_played and r.week >= week - RECENT]
        since.sort(key=lambda report: report.week)
        ruled_out = [r for r in since if r.week < week and r.game_status in ("Out", "Doubtful")]
        team = players[player_id].team
        if played:
            team = played.team
        elif replay and last_played:  # he may have changed teams since
            team = past[-1].team
        out.append(Candidate(
            player=players[player_id], team=team, game=by_team.get(team), projection=projections.get(player_id),
            injury=next((r for r in reports[player_id] if r.week == week), None),
            latest_report=since[-1] if since else None, missed=ruled_out[-1] if ruled_out else None,
            played=played, past=past,
        ))
    return out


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

    def __init__(self, db: Session, season: int, week: int, scoring: str, replay: bool, with_lines: bool,
                 entries: Sequence[Candidate]):
        self.db, self.season, self.week, self.scoring = db, season, week, scoring
        self.with_lines = with_lines
        self.format = NAMES[scoring]
        self.has = "" if replay else "has "
        self.have = "had " if replay else "have "
        self.this_season = f"before week {week}" if replay else "this season"
        self._named: Set[str] = set()
        self._last_names = [self._last_name(entry) for entry in entries]
        self._ranks: Optional[Dict[Tuple[str, str], Tuple[int, int]]] = None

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
        def missing(row):  # expected points come from a separate source and can arrive later
            chances = row.attempts + row.carries + row.targets
            return chances > 0 and row.expected_base_points == 0 and row.expected_receptions == 0

        if any(missing(row) for entry in (a, b) for row in entry.past[-RECENT:]):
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

    def _allowed_ranks(self, a: Candidate, b: Candidate) -> Dict[Tuple[str, str], Tuple[int, int]]:
        """(place, teams) per defense and position; first place has allowed the most points per game."""
        if self._ranks is None:
            points = func.sum(FantasyWeek.base_points + PER_CATCH[self.scoring] * FantasyWeek.receptions)
            games = func.count(distinct(FantasyWeek.week))
            rows = self.db.query(FantasyWeek.opponent, FantasyWeek.position, points / games, games).filter(
                FantasyWeek.season == self.season, FantasyWeek.week < self.week,
                FantasyWeek.position.in_({a.player.position, b.player.position}),
            ).group_by(FantasyWeek.opponent, FantasyWeek.position).all()
            self._ranks = {}
            for position in {row[1] for row in rows}:
                order = sorted((row for row in rows if row[1] == position), key=lambda row: -row[2])
                if min(row[3] for row in order) >= ENOUGH_GAMES:
                    self._ranks.update({(row[0], position): (n, len(order)) for n, row in enumerate(order, 1)})
        return self._ranks

    def opponent_reason(self, a: Candidate, b: Candidate) -> Optional[str]:
        ranks = self._allowed_ranks(a, b)
        ours = ranks.get((a.opponent, a.player.position))
        theirs = ranks.get((b.opponent, b.player.position))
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
        if self.with_lines and round(a.team_total) > round(b.team_total) and a.team_total - b.team_total >= 1:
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
        """Projected points by which `a` leads `b`, by group."""
        key = "lines" if self.with_lines else "no_lines"
        ours, theirs = a.projection.parts[key], b.projection.parts[key]
        leads = {group: ours[group] - theirs.get(group, 0.0) for group in ours}
        if a.player.position != b.player.position:
            # Parts count from the average player at a position. What separates those averages is scoring.
            leads["scoring"] = leads.get("scoring", 0.0) + (a.points - b.points) - sum(leads.values())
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
        reasons = write(leads, a, b) or {"projection": self.projection(a, b)}
        other = write({group: -lead for group, lead in leads.items()}, b, a)
        if "scoring" not in other and len(other) < MAX_SENTENCES:
            # Going against the season average is worth saying even when the formula has its reasons.
            better_average = self.season_average(b, a)
            if better_average:
                other["scoring"] = better_average
        return _tidy(reasons.values()), _tidy(other.values())

    def would_change(self, top: Candidate, runner_up: Optional[Candidate], entries: Sequence[Candidate]) -> List[str]:
        out = []
        instead = f"start {self.name(runner_up)}" if runner_up else "nobody else here can start"
        if top.risk:
            fact, event = top.risk
            out.append(f"{self.name(top)} {fact}. If {event}, {instead}.")
        for entry in entries:
            projected = _projected(entry, self.with_lines)
            if entry.note and entry.note.startswith("Doubtful") and projected and projected > top.points:
                out.append(f"{self.name(entry)} is Doubtful but projects to {projected:.1f} points, "
                           f"so check again if he is cleared to play.")
        if runner_up is None:
            return _tidy(out)
        for entry in (top, runner_up):
            if entry.projection.games < ENOUGH_GAMES:
                played = _games(entry.projection.games) if entry.projection.games else "no games"
                out.append(f"{self.name(entry)} has played {played} this season, "
                           f"too few to say how often a pick like this is right.")
        if not self.with_lines:
            without = sorted({NICKNAMES.get(e.team, e.team) for e in entries if e.status == "ok" and e.team_total is None})
            teams = " and ".join([", ".join(without[:-1]), without[-1]] if len(without) > 1 else without)
            out.append(f"There is no betting line yet for the {teams}. The projections leave lines out for now "
                       f"and can move once they are posted.")
        if label_for(top.points - runner_up.points) == "Toss-up":
            shown = round(top.points, 1) - round(runner_up.points, 1)  # what a reader gets from the two projections
            size = f"Only {shown:.1f} points separate" if shown >= 0.05 else "Less than 0.1 points separate"
            out.append(f"{size} {self.name(top)} and {self.name(runner_up)}, so small news can flip this pick.")
        return _tidy(out)


# The pick

def _projected(entry: Candidate, with_lines: bool) -> Optional[float]:
    if entry.projection is None:
        return None
    return entry.projection.points if with_lines else entry.projection.points_without_lines


def _average(entry: Candidate, season: int, scoring: str) -> Optional[float]:
    games = entry.season(season)
    return _mean(games, lambda row: fantasy_points(row, scoring)) if games else None


def _headline(able: Sequence[Candidate], entries: Sequence[Candidate], week: int, replay: bool) -> str:
    if not able:
        return f"None of these players {'played' if replay else 'can start'} in week {week}"
    name = able[0].player.player_name
    if len(able) > 1:
        return f"Start {name}"
    if replay:
        return f"{name} is the only one of these players who was available in week {week}"
    if any(entry.status == "no_data" for entry in entries):
        return f"Start {name}, the only one of these players with a projection for week {week}"
    return f"Start {name}, the only one of these players who can start in week {week}"


def _strength(db: Session, top: Candidate, runner_up: Candidate, scoring: str) -> Tuple[str, Optional[int]]:
    label = label_for(top.points - runner_up.points)
    if min(top.projection.games, runner_up.projection.games) < ENOUGH_GAMES:
        return ("Toss-up" if label == "Toss-up" else "Lean"), None
    accuracy = db.query(FantasyFormula.accuracy).filter_by(scoring=scoring).scalar()
    chance = accuracy["labels"].get(label) if accuracy else None
    return label, None if chance is None else round(chance)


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
        games = db.query(FantasyGame).filter_by(season=season, week=week).all()
        replay = bool(games) and all(g.kickoff <= now for g in games) and week in _finished_weeks(db, season, week)
        entries = _load(db, player_ids, season, week, scoring, games, replay)
        for entry in entries:
            _set_status(entry, now, replay)

        able = [entry for entry in entries if entry.status == "ok"]
        with_lines = all(entry.projection.points is not None for entry in able)
        for entry in entries:
            if entry.status in ("ok", "started"):
                entry.points = _projected(entry, with_lines)
        able.sort(key=lambda e: (-e.points, -(_average(e, season, scoring) or 0.0), e.player.player_id))
        entries = able + [entry for entry in entries if entry.status != "ok"]

        top, runner_up = (able + [None, None])[:2]
        writer = Writer(db, season, week, scoring, replay, with_lines, entries)
        label = chance = None
        reasons: List[str] = []
        other_side: List[str] = []
        if runner_up:
            label, chance = _strength(db, top, runner_up, scoring)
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
            "headline": _headline(able, entries, week, replay),
            "reasons": reasons,
            "other_side": other_side,
            "would_change": writer.would_change(top, runner_up, entries) if top and not replay else [],
            "players": [_describe(entry, season, scoring) for entry in entries],
        }


# Keeping score

def save_pick(db: Session, pick: dict, now: datetime) -> bool:
    """Saves the pick, or updates it, until the first of its players kicks off."""
    if not pick["upcoming"] or pick["runner_up"] is None:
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

        def points(row):
            return row.base_points + PER_CATCH[scoring] * row.receptions

        def with_games(query):
            for row, player_id in ((chosen, FantasyPick.pick), (other, FantasyPick.runner_up)):
                query = query.outerjoin(row, and_(
                    row.player_id == player_id, row.season == FantasyPick.season, row.week == FantasyPick.week))
            return query.filter(FantasyPick.scoring == scoring)

        def count(condition):
            return func.coalesce(func.sum(case((condition, 1), else_=0)), 0)

        lead = points(chosen) - points(other)
        right, wrong = lead > SAME, lead < -SAME
        average_right = or_(and_(right, FantasyPick.average_rule_pick == FantasyPick.pick),
                            and_(wrong, FantasyPick.average_rule_pick == FantasyPick.runner_up))
        both_played = and_(chosen.week.isnot(None), other.week.isnot(None))
        totals = with_games(db.query(
            FantasyPick.season, FantasyPick.week, count(right), count(wrong), count(average_right),
            count(or_(chosen.week.is_(None), other.week.is_(None))),
        ).select_from(FantasyPick)).group_by(FantasyPick.season, FantasyPick.week).all()

        finished = {season: _finished_weeks(db, season) for season in {row[0] for row in totals}}
        waiting = [row for row in totals if row[1] not in finished[row[0]]]
        shown = or_(both_played, *(
            and_(FantasyPick.season == row[0], FantasyPick.week == row[1]) for row in waiting
        ))
        latest = with_games(db.query(
            FantasyPick, chosen_player.player_name, other_player.player_name, points(chosen), points(other),
        ).select_from(FantasyPick)).join(
            chosen_player, chosen_player.player_id == FantasyPick.pick
        ).join(other_player, other_player.player_id == FantasyPick.runner_up).filter(shown).order_by(
            FantasyPick.season.desc(), FantasyPick.week.desc(), FantasyPick.updated_at.desc(), FantasyPick.players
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
                "season": saved.season, "week": saved.week, "pick": name, "over": over, "label": saved.label,
                "pick_points": None if ours is None else _round(ours, 2),
                "over_points": None if theirs is None else _round(theirs, 2),
                "right": outcome(ours, theirs),
            }
            for saved, name, over, ours, theirs in latest
        ],
    }
