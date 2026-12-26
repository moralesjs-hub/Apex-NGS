"""The ten lookups an AI model combines to answer fantasy questions.

Each returns one table. The model may only state numbers found in these tables, and visitors see
the tables too, so totals, averages and differences are worked out here. Arguments come from the
model: they are checked against DECLARATIONS, and names are matched in Python, so no text from
outside reaches a query.
"""
import difflib
import math
import re
import statistics
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import cached_property
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

import pandas as pd
from sqlalchemy import func, or_, select

from src.db.models import FantasyGame, FantasyInjury, FantasyPlayer, FantasyWeek
from src.fantasy import picks
from src.fantasy.scoring import NAMES, expected_points, fantasy_points
from src.fantasy.sources import POSITIONS, plain_name

MAX_ROWS = 20
RECENT = 4  # games that count as recent when looking for a changing role
SMALL_SAMPLE = 4
LAST_WEEK = 18
ROLE_CHANGE = 0.1  # a role is growing or shrinking when it changes by more than this part, and by a chance a game
EASTERN = ZoneInfo("America/New_York")

# Other ways to write a team, besides its abbreviation in the data and its full name.
ALSO_CALLED = {
    "ARI": "arz", "BAL": "blt", "CLE": "clv", "GB": "gnb", "HOU": "hst", "IND": "indy", "JAX": "jac jags", "KC": "kan",
    "LA": "lar la", "LAC": "la", "LV": "lvr oak vegas", "NE": "nwe pats", "NO": "nor", "NYG": "ny", "NYJ": "ny",
    "PHI": "philly", "SF": "sfo niners", "TB": "tam bucs", "WAS": "wsh",
}
TEAMS = picks.TEAM_NAMES
UNAVAILABLE = picks.CANNOT_PLAY - {"CUT", "RET"}

# Name for the model: column in fantasy_weeks (None if worked out from others), name for people.
STATS: Dict[str, Tuple[Optional[str], str]] = {
    "fantasy_points": (None, "Fantasy points"),
    "expected_points": (None, "Expected fantasy points"),
    "snap_share": ("snap_pct", "Snaps played (%)"),
    "pass_attempts": ("attempts", "Pass attempts"),
    "passing_yards": ("pass_yards", "Passing yards"),
    "passing_tds": ("pass_tds", "Passing TDs"),
    "interceptions": ("interceptions", "Interceptions"),
    "carries": ("carries", "Carries"),
    "rushing_yards": ("rush_yards", "Rushing yards"),
    "rushing_tds": ("rush_tds", "Rushing TDs"),
    "targets": ("targets", "Targets"),
    "target_share": ("target_share", "Team target share (%)"),
    "air_yards_share": ("air_yards_share", "Team air yards share (%)"),
    "receptions": ("receptions", "Catches"),
    "receiving_yards": ("rec_yards", "Receiving yards"),
    "receiving_tds": ("rec_tds", "Receiving TDs"),
    "touches": (None, "Carries plus catches"),
}
SHARES = ("snap_share", "target_share", "air_yards_share")
DECIMALS = SHARES + ("fantasy_points", "expected_points")

PASSING = ["pass_attempts", "passing_yards", "passing_tds", "interceptions"]
RUSHING = ["carries", "rushing_yards", "rushing_tds"]
RECEIVING = ["targets", "target_share", "receptions", "receiving_yards", "receiving_tds"]
FITTING = {
    "QB": PASSING + RUSHING, "RB": RUSHING + RECEIVING,
    "WR": RECEIVING + RUSHING, "TE": RECEIVING + RUSHING,
}

EXPECTED_NOTE = "Expected fantasy points are what an average player would score with the same chances."


@dataclass(frozen=True)
class Context:
    season: int
    week: int
    scoring: str
    player_ids: Tuple[str, ...]
    now: datetime


class LookupFailed(Exception):
    """The message is safe to show to the model and the visitor."""


# Arguments

_PLAYER = {
    "type": "string",
    "description": "Full player name, such as Ja'Marr Chase. If two players share it, add position and team: "
                   "Antonio Williams (WR, WAS).",
}
_TEAM = {"type": "string", "description": "Team name or abbreviation, such as Bengals or CIN."}
_SEASON = {"type": "integer", "description": "Season, such as 2025. Leave out for this season."}


def _declare(name: str, description: str, properties: dict, required: Sequence[str] = ()) -> dict:
    parameters = {"type": "object", "properties": properties, "required": list(required)}
    return {"name": name, "description": description, "parameters": parameters}


DECLARATIONS: List[dict] = [
    _declare(
        "find_player",
        "Find players by full or partial name. Gives position, team, roster status, and games and fantasy points "
        "this season. Use it when a name is unclear or another lookup did not recognize it.",
        {"name": {"type": "string", "description": "All or part of a player's name."}}, ["name"],
    ),
    _declare(
        "compare_players",
        "Projected points for 1 to 4 players in one week, with season average and availability. For 2 or more it also "
        "gives who to start and how often such picks are right. The only lookup with projections: use it first for any "
        "start, sit or projection question.",
        {
            "players": {"type": "array", "items": {"type": "string"}, "description": "1 to 4 full player names."},
            "week": {"type": "integer", "description": "Week 1 to 18. Leave out for the week being viewed."},
            "scoring": {"type": "string", "enum": list(NAMES),
                        "description": "Leave out for the visitor's own scoring format."},
        }, ["players"],
    ),
    _declare(
        "recent_games",
        "A player's game log, newest first: opponent, fantasy points and statistics for each game, with the average "
        "and total. For how he has done lately, or in a past season.",
        {
            "player": _PLAYER,
            "games": {"type": "integer", "description": "How many games, 1 to 17. Default 5."},
            "season": _SEASON,
        }, ["player"],
    ),
    _declare(
        "role_trend",
        "Whether a player's role is growing or shrinking: snaps, targets, target share, carries, pass attempts, "
        "expected and actual fantasy points per game in his last 4 games against earlier this season.",
        {"player": _PLAYER}, ["player"],
    ),
    _declare(
        "opponent_allowed",
        "How good a matchup a defense is: fantasy points it allows per game to one position in a season, league "
        "rank, league average and its last 5 games.",
        {"team": {**_TEAM, "description": "The defense: a team name or abbreviation, such as Bengals or CIN."},
         "position": {"type": "string", "enum": list(POSITIONS)}, "season": _SEASON},
        ["team", "position"],
    ),
    _declare(
        "injury_status",
        "Injury report for the week (injury, game status, practice) and roster status. Give a player, or a team for "
        "everyone hurt on it.",
        {"player": _PLAYER, "team": _TEAM},
    ),
    _declare(
        "schedule",
        "Upcoming games from the week being viewed: opponent, home or away, kickoff, expected score. With a player "
        "it also gives how each opponent ranks against his position. Give a player or a team.",
        {"player": _PLAYER, "team": _TEAM,
         "weeks": {"type": "integer", "description": "How many weeks, 1 to 18. Default 3."}},
    ),
    _declare(
        "with_without_teammate",
        "A player's averages in games a teammate played against games the teammate missed in one season.",
        {"player": _PLAYER,
         "teammate": {"type": "string", "description": "Full name of the teammate who played or missed games."},
         "season": _SEASON},
        ["player", "teammate"],
    ),
    _declare(
        "leaders",
        "Top 10 players of a season in one statistic, per game or in total, or the 10 whose average has risen most.",
        {
            "stat": {"type": "string", "enum": list(STATS)},
            "position": {"type": "string", "enum": [*POSITIONS, "FLEX"],
                         "description": "FLEX means RB, WR and TE. Leave out for all positions."},
            "window": {"type": "string", "enum": ["season", "last4"],
                       "description": "The whole season (default) or each player's last 4 games of it."},
            "sort": {"type": "string", "enum": ["average", "total", "rising"],
                     "description": "average (default) for the most per game. total for who led the league over a "
                                    "season. rising for the biggest gain in the last 4 games over earlier games."},
            "season": _SEASON,
        }, ["stat"],
    ),
    _declare(
        "track_record",
        "How often this tool's start/sit picks have been right, in tests on past seasons and on this site.", {},
    ),
]

SAME_AS = {
    "position": {
        "quarterback": "QB", "running back": "RB", "wide receiver": "WR", "receiver": "WR", "tight end": "TE",
    },
    "scoring": {"half ppr": "half", "full ppr": "ppr", "full": "ppr", "non ppr": "standard", "std": "standard"},
    "window": {"last 4": "last4", "last 4 games": "last4"},
}


def _text(value: Any, name: str) -> str:
    if not isinstance(value, str):
        raise LookupFailed(f"{name} must be text.")
    if len(value) > 60:
        raise LookupFailed(f"{name} is too long. Use one name.")
    return value.strip()


def _whole(value: Any, name: str) -> int:
    try:
        if isinstance(value, bool) or float(value) != int(float(value)):
            raise ValueError
        return int(float(value))
    except (TypeError, ValueError, OverflowError):
        raise LookupFailed(f"{name} must be a whole number.") from None


def _names(value: Any, name: str) -> List[str]:
    if isinstance(value, str):
        value = re.split(r",(?![^(]*\))|\s+(?:vs\.?|or|and)\s+", value[:300])
    if not isinstance(value, (list, tuple)):
        raise LookupFailed(f"{name} must be a list of player names.")
    return [text for text in (_text(item, name) for item in value) if text]


def _choice(value: Any, name: str, allowed: Sequence[str]) -> str:
    text = re.sub(r"[\s_-]+", " ", _text(value, name)).lower()
    same = SAME_AS.get(name, {})
    for form in (text, text.rstrip("s")):
        for option in allowed:
            if form == re.sub(r"_", " ", option).lower() or same.get(form) == option:
                return option
    raise LookupFailed(f"{name} must be one of: {', '.join(allowed)}.")


def _check(declaration: dict, args: Any) -> dict:
    """The arguments as the declared types. Empty ones count as left out."""
    lookup, parameters = declaration["name"], declaration["parameters"]
    known = parameters["properties"]
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise LookupFailed(f"The arguments of {lookup} must be named.")
    clean = {}
    for name, value in args.items():
        if name not in known:
            takes = f"It takes {', '.join(known)}." if known else "It takes no arguments."
            raise LookupFailed(f"{lookup} has no argument called {str(name)[:60]}. {takes}")
        if value is None or value == "" or value == []:
            continue
        if known[name]["type"] == "integer":
            clean[name] = _whole(value, name)
        elif known[name]["type"] == "array":
            clean[name] = _names(value, name)
        elif "enum" in known[name]:
            clean[name] = _choice(value, name, known[name]["enum"])
        else:
            clean[name] = _text(value, name)
    missing = [name for name in parameters["required"] if not clean.get(name)]
    if missing:
        raise LookupFailed(f"{lookup} needs {' and '.join(missing)}.")
    return clean


def _between(value: int, low: int, high: int, name: str) -> int:
    if not low <= value <= high:
        raise LookupFailed(f"{name} must be from {low} to {high}.")
    return value


# Names

def _team(text: str) -> str:
    """The abbreviation used in the data."""
    if text.upper() in TEAMS:
        return text.upper()
    words = set(plain_name(text).split()) - {"the", "defense", "dst"}
    fits = [
        team for team, name in TEAMS.items()
        if words and words <= {*plain_name(name).split(), *ALSO_CALLED.get(team, "").split(), team.lower()}
    ]
    if len(fits) == 1:
        return fits[0]
    if not fits:
        raise LookupFailed(f"No team is called {text}. Use a name such as Bengals or an abbreviation such as CIN.")
    raise LookupFailed(f"{text} could be: {', '.join(f'{TEAMS[team]} ({team})' for team in fits)}. Which one?")


def _tag(player) -> str:
    return f"{player.player_name} ({player.position}, {player.team or 'no team'})"


def _alike(first: str, second: str) -> float:
    return difflib.SequenceMatcher(None, first, second).ratio()


def _parts(query: str, name: str) -> List[str]:
    """The name, and each part of it with as many words as the query."""
    words, size = name.split(), len(query.split())
    return [name, *(" ".join(words[i:i + size]) for i in range(len(words) - size + 1))]


def _similarity(query: str, name: str) -> float:
    return max(_alike(query, part) for part in _parts(query, name))


def _typo(query: str, name: str) -> float:
    """How close the query is, or 0 when it looks like someone else's name.

    Every word has to be close and start with the same letter. Kickers and defenders are not in the data, and
    Devin White must not become Kevin White. A single word gives less to go on, so it has to be closer.
    """
    if query.replace(" ", "") == name.replace(" ", ""):
        return 1.0
    words, best = query.split(), 0.0
    for part in _parts(query, name):
        pairs = list(zip(words, part.split()))
        if len(words) == len(part.split()) and all(a[0] == b[0] and _alike(a, b) >= 0.75 for a, b in pairs):
            best = max(best, _alike(query, part))
    return best if best >= (0.82 if len(words) > 1 else 0.88) else 0.0


def _has_words(query: str, name: str) -> bool:
    return set(query.split()) <= set(name.split())


def _has_short_forms(query: str, name: str) -> bool:
    """'ken walker' fits 'kenneth walker'."""
    parts, words = query.split(), name.split()
    return len(parts) > 1 and len(parts) == len(words) and all(
        word.startswith(part) and (len(part) > 2 or part == word) for part, word in zip(parts, words)
    )


def _matches(players: Sequence, text: str) -> Tuple[list, bool]:
    """Everyone the text could mean, and whether that took allowing for a typo."""
    same_id = [player for player in players if player.player_id == text]
    if same_id:
        return same_id, False
    detail = re.fullmatch(r"(.*?)\s*\(([^()]*)\)", text)
    if detail:
        text = detail[1]
        for word in re.findall(r"[A-Za-z]+", detail[2].upper()):
            if word in POSITIONS:
                players = [player for player in players if player.position == word]
            elif word in TEAMS:
                players = [player for player in players if player.team == word]
    query = plain_name(text)
    if not query:
        return [], False
    for fits in (str.__eq__, _has_words, _has_short_forms):
        found = [player for player in players if fits(query, player.search_name)]
        if found:
            return found, False
    scored = [(_typo(query, player.search_name), player) for player in players]
    best = max((score for score, _ in scored), default=0.0)
    return [player for score, player in scored if score and score >= best - 0.1], True


# Data

class _Data:
    """What several lookups read, for one call."""

    def __init__(self, db, ctx: Context):
        self.db, self.ctx = db, ctx
        self.format = NAMES[ctx.scoring]

    @cached_property
    def players(self) -> list:
        columns = (
            FantasyPlayer.player_id, FantasyPlayer.player_name, FantasyPlayer.search_name,
            FantasyPlayer.position, FantasyPlayer.team, FantasyPlayer.roster_status, FantasyPlayer.last_season,
        )
        # The most recent first, so that lists of options start with the likely ones.
        return self.db.execute(
            select(*columns).order_by(FantasyPlayer.last_season.desc(), FantasyPlayer.player_name)
        ).all()

    @cached_property
    def replay(self) -> bool:
        """The week being viewed is over: look at it as if it were still to come."""
        return picks.is_replay(self.db, self.ctx.season, self.ctx.week, self.ctx.now)

    @property
    def last_week(self) -> int:
        """The last week whose games may be used."""
        return self.ctx.week - 1 if self.replay else self.ctx.week

    def no_games(self, season: int) -> str:
        return self.nothing_yet if season == self.ctx.season else f"No games of {season} are loaded."

    @property
    def nothing_yet(self) -> str:
        return f"No games of {self.ctx.season} are loaded before week {self.ctx.week}."

    def player(self, text: str):
        found, _ = _matches(self.players, text)
        if len(found) > 1:
            chosen = [player for player in found if player.player_id in self.ctx.player_ids]
            found = chosen if len(chosen) == 1 else found
        if len(found) == 1:
            return found[0]
        if found:
            options = ", ".join(_tag(player) for player in found[:8])
            more = f" and {len(found) - 8} more" if len(found) > 8 else ""
            raise LookupFailed(f"{text} could be: {options}{more}. Say which one, written as in this list.")
        query = plain_name(text)
        scored = [(_similarity(query, player.search_name), player) for player in self.players] if query else []
        close = sorted((pair for pair in scored if pair[0] >= 0.6), key=lambda pair: -pair[0])[:3]
        hint = f" Closest names: {', '.join(_tag(player) for _, player in close)}." if close else ""
        raise LookupFailed(
            f"No quarterback, running back, receiver or tight end called {text or 'that'} is in the data.{hint}"
        )

    def season(self, value: Optional[int]) -> int:
        if value is None:
            return self.ctx.season
        first = self.db.scalar(select(func.min(FantasyGame.season))) or self.ctx.season
        return _between(value, first, self.ctx.season, "season")

    def games(self, season: int, *where) -> pd.DataFrame:
        """Games played, by week, with the names in STATS."""
        columns = [column for column, _ in STATS.values() if column]
        columns += ["player_id", "position", "week", "team", "opponent",
                    "base_points", "expected_base_points", "expected_receptions"]
        query = select(*(getattr(FantasyWeek, column) for column in columns)).where(
            FantasyWeek.season == season, *where
        ).order_by(FantasyWeek.week)
        if season == self.ctx.season:
            query = query.where(FantasyWeek.week <= self.last_week)
        frame = pd.DataFrame(self.db.execute(query).all(), columns=columns)
        frame["fantasy_points"] = fantasy_points(frame, self.ctx.scoring)
        frame["expected_points"] = expected_points(frame, self.ctx.scoring)
        frame["touches"] = frame.carries + frame.receptions
        return frame.rename(columns={column: name for name, (column, _) in STATS.items() if column})

    def fixtures(self, season: int, *where) -> Dict[Tuple[int, str], Any]:
        """Each game twice: by week and home team, and by week and away team."""
        games = self.db.scalars(select(FantasyGame).where(FantasyGame.season == season, *where)).all()
        return {(game.week, team): game for game in games for team in (game.home_team, game.away_team)}

    def team_now(self, player) -> Optional[str]:
        """His team in the week being viewed, which in a replay can be an earlier one."""
        if not self.replay:
            return player.team
        rows = self.db.execute(select(FantasyWeek.week, FantasyWeek.team).where(
            FantasyWeek.player_id == player.player_id, FantasyWeek.season == self.ctx.season
        ).order_by(FantasyWeek.week)).all()
        until = [team for week, team in rows if week <= self.ctx.week]
        return until[-1] if until else rows[0].team if rows else player.team

    def allowed(self, position: str, season: int) -> list:
        """Points each defense allowed to a position, one row per game: all of a past season, or before the week viewed.

        Leaves out games already played in that week, so that ranks agree with the ones in a pick.
        """
        before = self.ctx.week if season == self.ctx.season else LAST_WEEK + 1
        return picks.defense_games(self.db, season, before, self.ctx.scoring, position)

    def games_missed(self, frame: pd.DataFrame) -> Optional[str]:
        """Says so when a player's last game is not his team's last one."""
        team, week = frame.team.iloc[-1], int(frame.week.max())
        missed = self.db.scalar(select(func.count(FantasyWeek.week.distinct())).where(
            FantasyWeek.season == self.ctx.season, FantasyWeek.team == team,
            FantasyWeek.week > week, FantasyWeek.week <= self.last_week,
        ))
        if not missed:
            return None
        return f"He has not played since week {week} and missed {_count(missed, 'game')} of {team} after it."

    def missing_stats(self, team: Optional[str]) -> Optional[str]:
        """Says so when the team's latest game has started but its statistics are not loaded."""
        if self.replay or not team:
            return None
        game = self.db.scalar(select(FantasyGame).where(
            FantasyGame.season == self.ctx.season, FantasyGame.week <= self.ctx.week,
            FantasyGame.kickoff <= self.ctx.now, or_(FantasyGame.home_team == team, FantasyGame.away_team == team),
        ).order_by(FantasyGame.week.desc()).limit(1))
        if game is None or self.db.scalar(select(FantasyWeek.week).where(
            FantasyWeek.season == game.season, FantasyWeek.week == game.week, FantasyWeek.team == team
        ).limit(1)):
            return None
        return f"Statistics for the week {game.week} game {_versus(game, team)} are not in yet."

    def unfinished(self, frame: pd.DataFrame) -> Optional[str]:
        """Says so when the last week in the frame still has games to come."""
        week = int(frame.week.max())
        if self.db.scalar(select(FantasyGame.game_id).where(
            FantasyGame.season == self.ctx.season, FantasyGame.week == week, FantasyGame.kickoff > self.ctx.now
        ).limit(1)):
            return f"Week {week} is still being played."
        return None


# Tables

def _plain(value: Any) -> Any:
    """A JSON value. Decimals are rounded to one place."""
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, float):
        return None if math.isnan(value) else round(value, 1) + 0.0  # no -0.0
    return value


def _minus(first: Any, second: Any) -> Optional[float]:
    """The difference between the numbers as shown, so that it adds up on the page."""
    first, second = _plain(first), _plain(second)
    return None if first is None or second is None else _plain(float(first - second))


def _table(title: str, columns: List[str], rows: Sequence[Sequence], *notes: Optional[str]) -> dict:
    rows = [[_plain(value) for value in row] for row in rows]
    if len(rows) > MAX_ROWS:
        notes = (f"Showing the first {MAX_ROWS} of {len(rows)}.", *notes)
    return {
        "title": title, "columns": columns, "rows": rows[:MAX_ROWS],
        "note": " ".join(note for note in notes if note) or None,
    }


def _span(weeks) -> str:
    first, last = int(min(weeks)), int(max(weeks))
    return f"week {first}" if first == last else f"weeks {first} to {last}"


def _count(number: int, word: str) -> str:
    return f"{number} {word}{'' if number == 1 else 's'}"


def _versus(game, team: str) -> str:
    return f"vs {game.away_team}" if game.home_team == team else f"at {game.home_team}"


def _eastern(kickoff: datetime) -> str:
    local = kickoff.replace(tzinfo=timezone.utc).astimezone(EASTERN)
    return f"{local:%a %b} {local.day}, {local:%I:%M %p}".replace(", 0", ", ")


def _split_rows(position: str, first: pd.DataFrame, second: pd.DataFrame) -> List[list]:
    """Averages per game in two sets of games, and the difference."""
    rows = [["Number of games", len(first), len(second), None]]
    for stat in ["fantasy_points", "expected_points", "snap_share", *FITTING[position]]:
        # A receiver who never runs needs no rushing rows.
        if stat in RUSHING + RECEIVING and not (first[stat].any() or second[stat].any()):
            continue
        rows.append([STATS[stat][1], first[stat].mean(), second[stat].mean(),
                     _minus(first[stat].mean(), second[stat].mean())])
    return rows


# Lookups

def find_player(data: _Data, name: str) -> dict:
    found, typo = _matches(data.players, name)
    if not found:
        data.player(name)  # raises, with the closest names
    season = data.ctx.season
    points = fantasy_points(FantasyWeek, data.ctx.scoring)
    totals = {row.player_id: row for row in data.db.execute(
        select(FantasyWeek.player_id, func.count().label("games"), func.sum(points).label("points"))
        .where(FantasyWeek.season == season, FantasyWeek.week <= data.last_week,
               FantasyWeek.player_id.in_([player.player_id for player in found]))
        .group_by(FantasyWeek.player_id)
    )}
    rows = []
    for player in sorted(found, key=lambda p: -(totals[p.player_id].points if p.player_id in totals else -99)):
        total = totals.get(player.player_id)
        rows.append([
            player.player_name, player.position, player.team, picks.ROSTER.get(player.roster_status, "Not active"),
            total.games if total else 0, total.points if total else None,
            total.points / total.games if total else None, player.last_season,
        ])
    return _table(
        f"Players matching {name}",
        ["Player", "Position", "Team", "Roster status now", f"Games in {season}",
         f"Fantasy points in {season} ({data.format})", "Fantasy points per game", "Last season played"],
        rows,
        "No exact match. These are the closest names." if typo else None,
        f"Points are from games before week {data.ctx.week}." if data.replay else None,
    )


STATUS = {
    "ok": "Available", "bye": "On a bye", "out": "Out", "started": "Game started or over",
    "no_data": "No projection",
}


def _projection(data: _Data, player_id: str, week: int, scoring: str) -> dict:
    """What make_pick returns, for a player with nobody to compare him with."""
    db, season, now = data.db, data.ctx.season, data.ctx.now
    with picks._loaded(db):
        calendar = picks.Calendar.load(db, season)
        replay = calendar.is_replay(week, now)
        [entry] = picks._load(db, [player_id], calendar, week, scoring, replay)
        picks._set_status(entry, now, calendar, replay)
        able = [entry] if entry.status == "ok" else []
        if able and not replay:
            teams = {entry.team, *(row.team for row in entry.season(season))} if entry.player.position == "QB" else set()
            picks._set_idle(entry, calendar, week, picks._passers(db, season, week, teams) if teams else {})
        if entry.status in ("ok", "started"):
            entry.points = picks._projected(entry, entry.projection is not None and entry.projection.points is not None)
    warning = None if replay else picks._data_warning(calendar, week, now, bool(able))
    return {"season": season, "week": week, "pick": None, "label": None, "headline": None,
            "notice": picks._notice(warning, able, None), "players": [picks._describe(entry, season, scoring)]}


def compare_players(data: _Data, players: List[str], week: Optional[int] = None,
                    scoring: Optional[str] = None) -> dict:
    ids = list(dict.fromkeys(data.player(name).player_id for name in players))
    if not 1 <= len(ids) <= 4:
        raise LookupFailed("compare_players needs 1 to 4 different players.")
    week = data.ctx.week if week is None else _between(week, 1, 18, "week")
    scoring = scoring or data.ctx.scoring
    try:
        pick = (picks.make_pick(data.db, ids, week, scoring, data.ctx.now) if len(ids) > 1
                else _projection(data, ids[0], week, scoring))
    except (picks.NotLoaded, picks.UnknownPlayer, ValueError) as error:
        raise LookupFailed(str(error) or f"There are no projections for week {week}.") from None

    by_id = {player["player_id"]: player for player in pick["players"]}
    best = by_id.get(pick["pick"])
    played = any(player["actual"] is not None for player in pick["players"])
    alone = len(ids) == 1
    columns = ["Player", "Position", "Team", "Opponent", "Projected points",
               "Above or below season average" if alone else "Behind the pick",
               "Season average", "Status", "Note"]
    rows = []
    for player in pick["players"]:
        opponent = player["opponent"]
        gap = _minus(best["points"], player["points"]) if pick["label"] and player["status"] == "ok" else None
        if alone:
            gap = _minus(player["points"], player["season_average"])
        rows.append([
            player["player_name"], player["position"], player["team"],
            opponent and f"{'vs' if player['home'] else 'at'} {opponent}",
            player["points"], gap, player["season_average"], STATUS[player["status"]], player["note"],
        ] + ([player["actual"]] if played else []))

    notes = [f"{pick['headline']}." if pick["headline"] else None]
    if pick["label"]:
        runner_up = by_id[pick["runner_up"]]
        gap = _minus(best["points"], runner_up["points"])
        notes.append(f"{pick['label']}: projected {gap} points ahead of {runner_up['player_name']}.")
        if pick["chance"] is not None:
            notes.append(f"Picks with this label have been right {_plain(pick['chance'])}% of the time.")
    if alone and pick["players"][0]["points"] is None:
        notes.append(f"{pick['players'][0]['player_name']} has no projection for week {week}.")
    notes.append(pick["notice"])
    notes += [f"{player['player_name']}: {player['note']}." for player in pick["players"] if player["note"]]
    what = f"Projection for {pick['players'][0]['player_name']}" if alone else "Start/sit comparison"
    return _table(
        f"{what}, {pick['season']} week {week} ({NAMES[scoring]})",
        columns + (["Points scored"] if played else []), rows, *notes,
    )


def recent_games(data: _Data, player: str, games: int = 5, season: Optional[int] = None) -> dict:
    _between(games, 1, 17, "games")
    season = data.season(season)
    who = data.player(player)
    frame = data.games(season, FantasyWeek.player_id == who.player_id)
    this_season = season == data.ctx.season
    pending = data.missing_stats(who.team) if this_season else None
    if frame.empty:
        before = f" before week {data.ctx.week}" if this_season else ""
        raise LookupFailed(f"{_tag(who)} has no games in {season}{before}. {pending or 'Try another season.'}")
    missed = data.games_missed(frame) if this_season else None
    frame = frame.tail(games)[::-1]
    stats = [stat for stat in FITTING[who.position]
             if stat in FITTING[who.position][:4] or frame[stat].any()]
    stats = ["fantasy_points", "snap_share", *stats]
    fixtures = data.fixtures(season, FantasyGame.week.in_([int(week) for week in frame.week]))

    rows = []
    for row in frame.itertuples():
        game = fixtures.get((row.week, row.team))
        opponent = _versus(game, row.team) if game else f"vs {row.opponent}"
        rows.append([row.week, opponent, *(getattr(row, stat) for stat in stats)])
    rows.append(["Average", None, *(frame[stat].mean() for stat in stats)])
    rows.append(["Total", None, *(None if stat in SHARES else frame[stat].sum() for stat in stats)])
    return _table(
        f"{_tag(who)}: last {_count(len(frame), 'game')} of {season}, {_span(frame.week)} ({data.format})",
        ["Week", "Opponent", *(STATS[stat][1] for stat in stats)], rows,
        f"These are all his games of {season}{' so far' if this_season else ''}." if len(frame) < games else None,
        "Byes and games he did not play in are left out.", missed, pending,
    )


def _verdict(position: str, recent: pd.DataFrame, earlier: pd.DataFrame) -> Optional[str]:
    """Whether his role is growing, so that the AI doesn't have to judge it from ten rows."""
    if earlier.empty:
        return None
    counted = ["pass_attempts"] if position == "QB" else ["carries", "targets"]
    now, before = (frame[counted].sum(axis=1).mean() for frame in (recent, earlier))
    if abs(now - before) < max(1.0, ROLE_CHANGE * before):
        role = "about the same as earlier in the season"
    else:
        role = "growing" if now > before else "shrinking"
    measure = "pass attempts" if position == "QB" else "carries plus targets"
    return f"His role is {role}, going by {measure} per game."


def role_trend(data: _Data, player: str) -> dict:
    who, season = data.player(player), data.ctx.season
    frame = data.games(season, FantasyWeek.player_id == who.player_id)
    pending = data.missing_stats(who.team)
    if frame.empty:
        raise LookupFailed(
            f"{_tag(who)} has no games in {season} before week {data.ctx.week}. {pending or ''}".strip()
        )
    recent, earlier = frame.tail(RECENT), frame.iloc[:-RECENT]
    small = None
    if earlier.empty:
        small = f"He has played only {_count(len(frame), 'game')} in {season}, so there is nothing earlier to compare."
    elif len(earlier) < SMALL_SAMPLE:
        small = f"Small sample: only {_count(len(earlier), 'earlier game')}."
    return _table(
        f"{_tag(who)}: last {_count(len(recent), 'game')} against earlier in {season} ({data.format})",
        ["Average per game", f"Last {_count(len(recent), 'game')} ({_span(recent.week)})",
         f"Earlier in {season}" + ("" if earlier.empty else f" ({_span(earlier.week)})"), "Change"],
        _split_rows(who.position, recent, earlier), _verdict(who.position, recent, earlier), small,
        data.games_missed(frame), pending, EXPECTED_NOTE,
    )


def opponent_allowed(data: _Data, team: str, position: str, season: Optional[int] = None) -> dict:
    team, season = _team(team), data.season(season)
    this_season = season == data.ctx.season
    games = data.allowed(position, season)
    frame = pd.DataFrame(games, columns=["defense", "week", "offense", "points"])
    own = frame[frame.defense == team]
    if own.empty:
        raise LookupFailed(data.no_games(season))
    ranks = picks.rank_defenses(games)
    league = statistics.mean(rank.average for rank in ranks.values())
    rank = ranks[team]
    period = "This season" if this_season else f"All of {season}"
    rows = [[f"{period} ({_span(own.week)})", rank.games, rank.average, league, _minus(rank.average, league),
             rank.place]]
    if len(own) > 5:
        ranks = picks.rank_defenses(games, last=5)
        average, rank = statistics.mean(rank.average for rank in ranks.values()), ranks[team]
        rows.append([f"Last 5 games ({_span(own.week.tail(5))})", rank.games, rank.average, average,
                     _minus(rank.average, average), rank.place])
    for game in own.tail(5)[::-1].itertuples():
        rows.append([f"Week {game.week} against {game.offense}", 1, game.points, league,
                     _minus(game.points, league), None])
    return _table(
        f"Fantasy points the {TEAMS[team]} allow to {position}s, {season} ({data.format})",
        ["Period", "Games", f"Points allowed per game to {position}s", "League average", "Above or below average",
         "Rank"],
        rows,
        f"Rank 1 allows the most points to {position}s, the best matchup for them. "
        f"Rank {frame.defense.nunique()} allows the fewest.",
        f"Points are for all {position}s on a team together.", data.unfinished(frame) if this_season
        else f"These are final numbers of the {season} season.",
    )


def _report_row(player, report) -> list:
    roster = picks.ROSTER.get(player.roster_status, "Not active")
    if report is None:
        return [player.player_name, player.position, None, None, None, None, roster]
    return [
        player.player_name, player.position, report.week, report.injury or None,
        report.game_status if report.game_status in ("Out", "Doubtful", "Questionable") else NO_DESIGNATION,
        # The source has a few blank or broken entries.
        report.practice if "Practice" in (report.practice or "") else None, roster,
    ]


REPORT_COLUMNS = ["Player", "Position", "Report week", "Injury", "Game status", "Practice", "Roster status now"]
NO_DESIGNATION = "No designation"
NO_STATUS = "No designation means he was not listed as questionable, doubtful or out when this was loaded."


def injury_status(data: _Data, player: Optional[str] = None, team: Optional[str] = None) -> dict:
    ctx = data.ctx
    if player:
        who = data.player(player)
        report = data.db.scalar(select(FantasyInjury).where(
            FantasyInjury.player_id == who.player_id, FantasyInjury.season == ctx.season,
            FantasyInjury.week <= ctx.week,
        ).order_by(FantasyInjury.week.desc()).limit(1))
        listed = report is not None and report.week == ctx.week
        week_loaded = listed or data.db.scalar(select(FantasyInjury.player_id).join(
            FantasyPlayer, FantasyPlayer.player_id == FantasyInjury.player_id
        ).where(
            FantasyInjury.season == ctx.season, FantasyInjury.week == ctx.week, FantasyPlayer.team == who.team
        ).limit(1))
        missing = None
        if not listed:
            missing = (
                f"He is not on the week {ctx.week} injury report." if week_loaded
                else f"No week {ctx.week} injury report for his team is loaded yet."
            )
            if report:
                # Only here, not in the row: an old injury in a table about this week reads like a new one.
                _, _, _, injury, status, practice, _ = _report_row(who, report)
                details = [injury, status if status != NO_DESIGNATION else None, practice and practice.lower()]
                details = ", ".join(detail for detail in details if detail)
                missing += f" His last one was in week {report.week}" + (f" ({details})." if details else ".")
            else:
                missing += f" He has not been on one in {ctx.season}."
        row = _report_row(who, report if listed else None)
        if not listed and week_loaded:
            row[REPORT_COLUMNS.index("Injury")] = "Not on the report"
        return _table(
            f"Injury status of {_tag(who)}, {ctx.season} week {ctx.week}", REPORT_COLUMNS,
            [row], missing, NO_STATUS if listed else None,
        )
    if not team:
        raise LookupFailed("injury_status needs a player or a team.")

    team = _team(team)
    found = data.db.scalars(select(FantasyInjury).join(
        FantasyPlayer, FantasyPlayer.player_id == FantasyInjury.player_id
    ).where(FantasyInjury.season == ctx.season, FantasyInjury.week <= ctx.week, FantasyPlayer.team == team)).all()
    # Early in the week there is no report yet, and the last one is the best there is.
    week = max((report.week for report in found), default=ctx.week)
    reports = {report.player_id: report for report in found if report.week == week}
    older = None
    if week != ctx.week or not reports:
        older = f"No week {ctx.week} report is loaded for this team."
        older += f" These are from week {week}." if reports else ""
    order = {"Out": 0, "Doubtful": 1, "Questionable": 3}
    rows = []
    for who in data.players:
        # Players on a reserve list are not on the weekly report. The list is of today, so not for a replay.
        reserve = not data.replay and who.roster_status in UNAVAILABLE and who.last_season >= ctx.season - 1
        if who.team == team and who.roster_status != "CUT" and (who.player_id in reports or reserve):
            row = _report_row(who, reports.get(who.player_id))
            rows.append((order.get(row[4], 2 if reserve else 4), row))
    title = f"{TEAMS[team]} injury report, {ctx.season} week {ctx.week}"
    if not rows:
        return _table(title, REPORT_COLUMNS, [], "No quarterback, running back, receiver or tight end is listed.",
                      older)
    return _table(
        title, REPORT_COLUMNS, [row for _, row in sorted(rows, key=lambda pair: pair[0])],
        "Quarterbacks, running backs, receivers and tight ends only.",
        older, NO_STATUS if reports else None,
        "Players are listed under the team they are with now." if data.replay else None,
    )


def schedule(data: _Data, player: Optional[str] = None, team: Optional[str] = None, weeks: int = 3) -> dict:
    ctx = data.ctx
    _between(weeks, 1, 18, "weeks")
    who = data.player(player) if player else None
    if not who and not team:
        raise LookupFailed("schedule needs a player or a team.")
    side = data.team_now(who) if who else _team(team)
    if side is None:
        raise LookupFailed(f"{_tag(who)} is not on a team.")
    season_end = data.db.scalar(select(func.max(FantasyGame.week)).where(FantasyGame.season == ctx.season))
    if season_end is None or ctx.week > season_end:
        raise LookupFailed(f"No games are scheduled in {ctx.season} from week {ctx.week}.")
    last = min(ctx.week + weeks - 1, season_end)
    fixtures = data.fixtures(
        ctx.season, FantasyGame.week.between(ctx.week, last),
        or_(FantasyGame.home_team == side, FantasyGame.away_team == side),
    )
    ranks = None
    if who:
        ranks = picks.defense_ranks(data.db, ctx.season, ctx.week, ctx.scoring, who.position) or None

    rows, no_line = [], False
    for week in range(ctx.week, last + 1):
        game = fixtures.get((week, side))
        if game is None:
            rows.append([week, "Bye"] + [None] * (6 if ranks is not None else 4))
            continue
        home = game.home_team == side
        opponent = game.away_team if home else game.home_team
        kickoff = _eastern(game.kickoff)
        if not data.replay and game.kickoff <= ctx.now:
            kickoff += " (over)" if game.kickoff + picks.GAME_LENGTH <= ctx.now else " (started)"
        scores = [None, None]
        if game.total_line is None or game.spread_line is None:
            no_line = True
        else:
            edge = game.spread_line if home else -game.spread_line
            scores = [(game.total_line + edge) / 2, (game.total_line - edge) / 2]
        row = [week, opponent, "Home" if home else "Away", kickoff, *scores]
        if ranks is not None:
            row += [ranks[opponent].place, ranks[opponent].average] if opponent in ranks else [None, None]
        rows.append(row)

    columns = ["Week", "Opponent", "Home or away", "Kickoff (US Eastern)", "Expected team score",
               "Expected opponent score"]
    notes = ["Expected scores come from betting lines."
             + (" Games without a line yet have none." if no_line else "")]
    if ranks is not None:
        columns += [f"Opponent rank against {who.position}s",
                    f"Points allowed per game to {who.position}s in {ctx.season}"]
        notes += [f"Rank 1 allows the most fantasy points to {who.position}s, the best matchup. "
                  f"Rank {len(ranks)} allows the fewest. Points are {data.format}."]
    elif who:
        notes.append(f"There are no ranks against {who.position}s: {data.nothing_yet}")
    if who and not data.replay and who.roster_status != "ACT":
        status = picks.ROSTER.get(who.roster_status, "Not active")
        notes.append(f"Roster status of {who.player_name}: {status.lower()}.")
    name = f"{_tag(who)}" if who else TEAMS[side]
    return _table(f"{name}: schedule, {ctx.season} {_span([ctx.week, last])}", columns, rows, *notes)


def with_without_teammate(data: _Data, player: str, teammate: str, season: Optional[int] = None) -> dict:
    season = data.season(season)
    who, other = data.player(player), data.player(teammate)
    if who.player_id == other.player_id:
        raise LookupFailed("player and teammate must be two different players.")
    frame = data.games(season, FantasyWeek.player_id.in_([who.player_id, other.player_id]))
    own = frame[frame.player_id == who.player_id]
    teams = dict(frame[frame.player_id == other.player_id][["week", "team"]].itertuples(index=False))
    if own.empty:
        raise LookupFailed(f"{_tag(who)} has no games in {season} that can be used.")

    def teammate_team(week: int) -> Optional[str]:
        """In a week he missed: the team he last played for, or else the one he played for next."""
        before = [w for w in teams if w <= week]
        if before:
            return teams[max(before)]
        if teams:
            return teams[min(teams)]
        return other.team if season == data.ctx.season else None

    together = own[[teammate_team(int(week)) == team for week, team in zip(own.week, own.team)]]
    if together.empty:
        raise LookupFailed(f"{_tag(who)} and {_tag(other)} were not on the same team in any game of {season}.")
    played = together.week.isin(list(teams))
    first, second = together[played], together[~played]
    notes = []
    if first.empty or second.empty:
        name, done = other.player_name, "missed all" if first.empty else "played in all"
        notes.append(f"{name} {done} {_count(len(together), 'game')}, so there is nothing to compare.")
    elif min(len(first), len(second)) < SMALL_SAMPLE:
        notes.append(f"Small sample: {_count(len(first), 'game')} with and {_count(len(second), 'game')} without. "
                     "Treat the difference with care.")
    if len(together) < len(own):
        notes.append(f"{_count(len(own) - len(together), 'game')} when they were on different teams "
                     f"{'is' if len(own) - len(together) == 1 else 'are'} left out.")
    if len(second):
        notes.append(f"Weeks without {other.player_name}: {', '.join(str(int(week)) for week in second.week)}.")
    return _table(
        f"{_tag(who)} with and without {other.player_name}, {season} {_span(together.week)} ({data.format})",
        ["Average per game", "Teammate played", "Teammate missed", "Difference"],
        _split_rows(who.position, first, second), *notes, EXPECTED_NOTE,
    )


def leaders(data: _Data, stat: str, position: Optional[str] = None, window: str = "season",
            sort: str = "average", season: Optional[int] = None) -> dict:
    season, label = data.season(season), STATS[stat][1]
    label = label[0].lower() + label[1:]
    if sort == "total" and stat in SHARES:
        raise LookupFailed(f"There is no total for {label}. Use sort average.")
    wanted = {None: POSITIONS, "FLEX": ("RB", "WR", "TE")}.get(position, (position,))
    frame = data.games(season)
    if frame.empty:
        raise LookupFailed(data.no_games(season))
    weeks = sorted(int(week) for week in frame.week.unique())
    status = (data.unfinished(frame) if season == data.ctx.season
              else f"These are final numbers of the {season} season.")
    frame = frame[frame.position.isin(wanted)]
    games = frame.groupby("player_id")
    left = games.cumcount(ascending=False)
    recent = frame[left < RECENT]
    current = recent.groupby("player_id").week.min()
    # Nobody whose last four games were long ago, before an injury.
    current = current[current >= weeks[-1] - 5]

    names = {player.player_id: player.player_name for player in data.players}
    info = games.agg(position=("position", "last"), team=("team", "last"), games=("week", "count"),
                     average=(stat, "mean"), total=(stat, "sum"))
    recent = recent.groupby("player_id")[stat].agg(recent="mean", recent_games="count", recent_total="sum")
    info = info.join(recent).join(frame[left >= RECENT].groupby("player_id")[stat].mean().rename("earlier"))
    info["name"] = info.index.map(lambda player_id: names.get(player_id, player_id))
    info.index.name = None
    group = "all positions" if position is None else "RB, WR and TE" if position == "FLEX" else f"{position}s"

    if sort == "rising":
        info = info[info.index.isin(current.index) & (info.games >= RECENT + 3)]
        info["change"] = [_minus(a, b) for a, b in zip(info.recent, info.earlier)]
        info = info[info.change > 0].sort_values(["change", "name"], ascending=[False, True]).head(10)
        title = f"Biggest rise in {label} per game, {group}, last 4 games against earlier in {season}"
        columns = ["Last 4 games", f"Earlier in {season}", "Change", f"Games in {season}"]
        values = ["recent", "earlier", "change", "games"]
        rule = f"Players with at least {RECENT + 3} games in {season}, the last 4 of them since week " \
               f"{max(weeks[-1] - 5, 1)}."
    elif window == "last4":
        need = min(RECENT, len(weeks))
        info = info[info.index.isin(current.index) & (info.recent_games >= need) & (info.recent > 0)]
        info = info.sort_values(["recent", "name"], ascending=[False, True]).head(10)
        title = f"Leaders in {label} per game, {group}, last {_count(need, 'game')} of {season}"
        columns, values = ["Average per game", "Total", "Games counted"], ["recent", "recent_total", "recent_games"]
        rule = f"Each player's last {_count(need, 'game')}, all since week {max(weeks[-1] - 5, 1)}."
    elif sort == "total":
        info = info[info.total > 0].sort_values(["total", "name"], ascending=[False, True]).head(10)
        title = f"Leaders in total {label}, {group}, {season} {_span(weeks)}"
        columns, values = ["Total", "Average per game", "Games"], ["total", "average", "games"]
        rule = "Ranked by total, not per game."
    else:
        need = math.ceil(len(weeks) / 2)
        info = info[(info.games >= need) & (info.average > 0)]
        info = info.sort_values(["average", "name"], ascending=[False, True]).head(10)
        title = f"Leaders in {label} per game, {group}, {season} {_span(weeks)}"
        columns, values = ["Average per game", "Total", "Games"], ["average", "total", "games"]
        rule = f"Ranked per game, not by total. Players with at least {_count(need, 'game')}."
    if info.empty:
        raise LookupFailed(f"Nobody qualifies for this list ({group}). {rule}")
    if stat in SHARES and "Total" in columns:
        columns.pop(1)
        values.pop(1)
    rows = [
        [place, row["name"], row.position, row.team, *(row[value] for value in values)]
        for place, (_, row) in enumerate(info.iterrows(), 1)
    ]
    return _table(
        title + (f" ({data.format})" if stat in ("fantasy_points", "expected_points") else ""),
        ["Place", "Player", "Position", "Team", *columns], rows, rule,
        EXPECTED_NOTE if stat == "expected_points" else None, status,
    )


def track_record(data: _Data) -> dict:
    try:
        record = picks.track_record(data.db, data.ctx.scoring)
    except picks.NotLoaded as error:
        raise LookupFailed(str(error) or "The track record is not loaded.") from None
    accuracy = record["accuracy"]

    def row(name, count, formula, average):
        # A rate is empty until there is a pair to measure, as early in a season.
        difference = None if formula is None or average is None else _minus(float(formula), float(average))
        return [name, count, None if formula is None else float(formula),
                None if average is None else float(average), difference]

    rows = [
        row("All pairs, past seasons", accuracy["pairs"], accuracy["formula"], accuracy["average"]),
        row("Close calls, past seasons", accuracy["close_pairs"], accuracy["formula_close"], accuracy["average_close"]),
    ]
    for season, result in sorted(accuracy["by_season"].items()):
        rows.append(row(f"Close calls in {season}", None, result["formula_close"], result["average_close"]))
    for label, share in accuracy["labels"].items():
        rows.append(row(f"Picks labeled {label}, past seasons", None, share, None))
    graded = record["graded"]
    if graded:
        rows.append(row("Picks given on this site", graded, 100 * record["formula_right"] / graded,
                        100 * record["average_right"] / graded))
    seasons = [int(season) for season in accuracy["seasons"]]
    return _table(
        f"How often start/sit picks were right, {min(seasons)} to {max(seasons)} ({data.format})",
        ["What was tested", "Pairs of players", "This tool right (%)", "Higher season average right (%)",
         "Difference (percentage points)"],
        rows,
        "Right means the chosen player outscored the other. Close calls are pairs whose season averages are "
        "within 3 points.",
        (f"On this site {record['formula_right']} of {graded} graded picks were right." if graded
         else "No picks given on this site have been graded yet."),
        f"{_count(record['waiting'], 'pick')} waiting for games to finish." if record["waiting"] else None,
    )


LOOKUPS: Dict[str, Callable[..., dict]] = {
    lookup.__name__: lookup for lookup in (
        find_player, compare_players, recent_games, role_trend, opponent_allowed, injury_status, schedule,
        with_without_teammate, leaders, track_record,
    )
}


def run(db, name: str, args: dict, ctx: Context) -> dict:
    """One lookup as {title, columns, rows, note}. Raises LookupFailed."""
    declaration = next((declared for declared in DECLARATIONS if declared["name"] == name), None)
    if declaration is None:
        raise LookupFailed(f"There is no lookup called {str(name)[:60]}. Use one of: {', '.join(LOOKUPS)}.")
    return LOOKUPS[name](_Data(db, ctx), **_check(declaration, args))
