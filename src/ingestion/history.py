"""Makes the tables of the History page: every team and game since 1999, and everyone who has thrown, run or caught.

The finished seasons come from nflverse's files (scripts/build_history.py) and the ones after them from the database
(src/analytics/history.py). Both use the functions here, so a season stays the same when it moves from one to the other.
web/src/history/types.ts says what each column means.

A season is in a player's table if he got to do what the table is about at least once: a quarterback threw a pass, a runner ran or
was thrown to, a receiver was thrown to. Some of those seasons are tiny, but no career has a hole. Who played enough to be compared
is for the page to say.
"""
from collections import Counter, defaultdict
from typing import Any, Dict, List, NamedTuple, Optional, Sequence, Tuple

import pandas as pd

from src.analytics.teams import side
from src.fantasy.sources import STATS

PLAYER = ["player_id", "season", "team", "games"]
COLUMNS = {
    "teams": ["season", "team", "wins", "losses", "ties", "points", "allowed", "offense", "defense", "coach", "qb", "finish"],
    "games": ["season", "week", "type", "date", "away", "away_score", "home", "home_score", "neutral"],
    "qb": [*PLAYER, "attempts", "completions", "yards", "tds", "interceptions", "rush_yards", "rush_tds", "time_to_throw", "cpoe"],
    "rb": [*PLAYER, "carries", "yards", "tds", "receptions", "rec_yards", "over_expected_per_carry", "stacked_box_pct"],
    "wr": [*PLAYER, "position", "receptions", "targets", "yards", "tds", "separation", "cushion"],
    "players": ["player_id", "name", "position", "first", "last", "team"],
}
# The decimals of what isn't a count.
DIGITS = {"offense": 3, "defense": 3, "time_to_throw": 2, "cpoe": 2, "over_expected_per_carry": 2, "stacked_box_pct": 1,
          "separation": 2, "cushion": 2}


class Kind(NamedTuple):
    positions: Tuple[str, ...]
    sums: Dict[str, str]  # what each column adds up
    once: List[str]  # one of these happened at least once


KINDS = {
    "qb": Kind(("QB",), {
        "attempts": "attempts", "completions": "completions", "yards": "pass_yards", "tds": "pass_tds", "interceptions": "interceptions",
        "rush_yards": "rush_yards", "rush_tds": "rush_tds",
    }, ["attempts"]),
    "rb": Kind(("RB",), {
        "carries": "carries", "yards": "rush_yards", "tds": "rush_tds", "receptions": "receptions", "rec_yards": "rec_yards",
    }, ["carries", "targets", "receptions"]),
    "wr": Kind(("WR", "TE"), {
        "receptions": "receptions", "targets": "targets", "yards": "rec_yards", "tds": "rec_tds",
    }, ["targets", "receptions"]),
}

MOVED = {"STL": "LA", "SD": "LAC", "OAK": "LV"}
# Listed at the other position that they play or ended up at: Travis Hunter, Dwayne Carswell and Jordan Thomas.
CATCHERS = {"00-0040718": "WR", "00-0002709": "TE", "00-0034420": "TE"}
NAMES = {"00-0020245": "Michael Vick"}  # Mike in the files
UNCOUNTED = range(2003, 2009)  # nobody counted targets, and the files say 0


def tidy_schedule(games: pd.DataFrame) -> pd.DataFrame:
    """nflverse's schedule, with today's team codes."""
    games = games.rename(columns={"game_type": "type", "gameday": "date"})
    return games.assign(home=games.home_team.replace(MOVED), away=games.away_team.replace(MOVED), neutral=games.location == "Neutral")


def tidy_weeks(stats: pd.DataFrame) -> pd.DataFrame:
    """nflverse's box scores of the regular season by player and week, with the names that FantasyWeek uses."""
    weeks = stats[(stats.season_type == "REG") & stats.team.notna()].rename(columns={**STATS, "player_display_name": "name"})
    return weeks.assign(
        name=weeks.player_id.map(NAMES).fillna(weeks.name),
        position=weeks.player_id.map(CATCHERS).fillna(weeks.position.replace("FB", "RB")),
        targets=weeks.targets.where(~weeks.season.isin(UNCOUNTED)),
    )


def tidy_tracking(passing: pd.DataFrame, rushing: pd.DataFrame, receiving: pd.DataFrame) -> Dict[str, pd.DataFrame]:
    """The season rows of Next Gen Stats for each player table."""
    def seasons(table: pd.DataFrame, **columns: pd.Series) -> pd.DataFrame:
        return table[["season"]].assign(player_id=table.player_gsis_id, **columns)[table.week == 0]

    return {
        "qb": seasons(passing, time_to_throw=passing.avg_time_to_throw, cpoe=passing.completion_percentage_above_expectation),
        # As src/ingestion/player_stats.py has it, so that it is the same as on his own page.
        "rb": seasons(rushing, over_expected_per_carry=rushing.rush_yards_over_expected / rushing.rush_attempts,
                      stacked_box_pct=rushing.percent_attempts_gte_eight_defenders),
        "wr": seasons(receiving, separation=receiving.avg_separation, cushion=receiving.avg_cushion),
    }


def finished(schedule: pd.DataFrame) -> pd.DataFrame:
    """The games that are over, oldest first."""
    return schedule.dropna(subset=["home_score", "away_score"]).sort_values(["date", "game_id"])


def strength(plays: pd.DataFrame) -> Dict[Tuple[int, str], Tuple[float, float]]:
    """Points added per play by each team's offense and taken away by its defense, as on the Teams page. `plays` has rows like TeamGame."""
    own, faced = defaultdict(list), defaultdict(list)
    for game in plays.sort_values("week").itertuples():
        own[game.season, game.team].append(game)
        faced[game.season, game.opponent].append(game)
    return {key: (side(games, 1)["epa"], side(faced[key], -1)["epa"]) for key, games in own.items()}


def finishes(schedule: pd.DataFrame) -> Dict[Tuple[int, str], Optional[str]]:
    """How the year of each team in the playoffs ended: the round it lost in, or "champion". None if it hasn't yet."""
    ends = {}
    for game in schedule[schedule.type != "REG"].sort_values("week").itertuples():
        for team, ours, theirs in ((game.home, game.home_score, game.away_score), (game.away, game.away_score, game.home_score)):
            ends[game.season, team] = game.type if ours < theirs else "champion" if ours > theirs and game.type == "SB" else None
    return ends


def main_passers(weeks: pd.DataFrame) -> Dict[Tuple[int, str], str]:
    """Who threw the most passes for each team in a season."""
    thrown = weeks[weeks.attempts > 0].groupby(["season", "team", "player_id", "name"], as_index=False).attempts.sum()
    most = thrown.sort_values(["attempts", "player_id"], ascending=[False, True]).drop_duplicates(["season", "team"])
    return dict(zip(zip(most.season, most.team), most.name))


def teams(schedule: pd.DataFrame, weeks: pd.DataFrame, plays: pd.DataFrame) -> pd.DataFrame:
    """Each team's regular seasons, from the first game that is over and has its plays rated."""
    ends, passers, rated = finishes(schedule), main_passers(weeks), strength(plays)
    # Two teams or more skip the first round, so only the second one shows who is in the playoffs and who isn't.
    second_round = Counter(schedule.season[schedule.type == "DIV"])
    games: Dict[Tuple[int, str], List[Tuple]] = defaultdict(list)
    for g in finished(schedule[schedule.type == "REG"]).itertuples():
        games[g.season, g.home].append((g.home_score, g.away_score, getattr(g, "home_coach", None)))
        games[g.season, g.away].append((g.away_score, g.home_score, getattr(g, "away_coach", None)))
    rows = []
    for season, team in sorted(games.keys() & rated.keys()):
        ours, theirs, coaches = zip(*games[season, team])
        margins = [a - b for a, b in zip(ours, theirs)]
        offense, defense = rated[season, team]
        rows.append({
            "season": season, "team": team, "wins": sum(m > 0 for m in margins), "losses": sum(m < 0 for m in margins),
            "ties": margins.count(0), "points": sum(ours), "allowed": sum(theirs), "offense": offense, "defense": defense,
            "coach": Counter(coaches).most_common(1)[0][0], "qb": passers.get((season, team)),
            "finish": ends.get((season, team), "" if second_round[season] == 4 else None),
        })
    return pd.DataFrame(rows, columns=COLUMNS["teams"])


def player_seasons(name: str, weeks: pd.DataFrame, tracked: Optional[pd.DataFrame] = None) -> pd.DataFrame:
    """The table `name` of players. `games` are those in which he threw, ran or was thrown to, and `team` is that of the last one."""
    kind = KINDS[name]
    # The database has no completions among its box scores. There they come with the tracking.
    figures = [figure for figure in (*STATS.values(), "completions") if figure in weeks]
    played = weeks[weeks.position.isin(kind.positions) & weeks[figures].fillna(0).ne(0).any(axis=1)]
    seasons = played.sort_values(["season", "week"]).groupby(["season", "player_id"])
    totals = seasons[figures].sum(min_count=1)
    table = pd.DataFrame({column: totals[figure] for column, figure in kind.sums.items() if figure in totals})
    table = table.join(seasons[["name", "position", "team"]].last()).assign(games=seasons.size())
    table = table[(totals[kind.once] > 0).any(axis=1)].reset_index()
    return table if tracked is None else table.merge(tracked, how="left", on=["player_id", "season"])


def people(tables: Sequence[pd.DataFrame]) -> pd.DataFrame:
    """Everyone in the player tables, with his first and last season."""
    seasons = pd.concat([table[["player_id", "season", "name", "position", "team"]] for table in tables]).sort_values("season", kind="stable")
    everyone = seasons.groupby("player_id", as_index=False).agg(
        name=("name", "last"), position=("position", "last"), first=("season", "min"), last=("season", "max"), team=("team", "last"))
    return everyone.sort_values(["name", "player_id"])


def _plain(value: Any, digits: Optional[int]) -> Any:
    if pd.isna(value):
        return None
    if digits is not None:
        return round(float(value), digits)
    return value if isinstance(value, (str, bool)) else int(value)


def pack(name: str, table: pd.DataFrame) -> Dict[str, Any]:
    """A table as it travels: each column named once, and None for what nobody knows."""
    columns = [[_plain(value, DIGITS.get(column)) for value in table[column].tolist()] for column in COLUMNS[name]]
    through = table["last" if name == "players" else "season"].max()
    return {"through": _plain(through, None), "columns": COLUMNS[name], "rows": [list(row) for row in zip(*columns)]}
