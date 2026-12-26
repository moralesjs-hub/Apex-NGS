"""Projects fantasy points and measures how often the projections pick the right player.

One ridge regression per position and scoring format. A season is always predicted by a formula trained
on the seasons before it, and a week only from games in earlier weeks.
"""
from dataclasses import dataclass
from typing import Dict, List, Sequence

import numpy as np
import pandas as pd

from src.fantasy.scoring import expected_points, fantasy_points
from src.fantasy.sources import POSITIONS

HALF_LIFE = 4  # games until an old game counts half as much as the newest
RECENT = 2
OPPONENT_SHRINK = 4  # games of league-average defense mixed in, because a few games say little
PENALTY = 300.0  # chosen by predicting 2023 from 2022, where 1 to 3000 all land within about a point
MIN_GAMES = 3
LAST_TEST_WEEK = 17  # many teams rest starters in week 18
CLOSE = 3.0
LABELS = (("Toss-up", 1.0), ("Lean", 4.0), ("Good", 6.0), ("Strong", float("inf")))
RELEVANT = {"QB": 24, "RB": 40, "WR": 50, "TE": 20}  # roughly who gets started in a fantasy league

USAGE = ("targets", "carries", "target_share", "air_yards_share", "snap_pct", "attempts")
ROLE = [f"{span}_{column}" for column in ("expected", *USAGE) for span in ("decayed", "recent")]
GROUPS_WITHOUT_LINES = {
    "scoring": ["season_average", "decayed_points"],
    "role": ROLE,
    "opponent": ["opponent_allows"],
    "game": ["home"],
}
GROUPS = {**GROUPS_WITHOUT_LINES, "game": ["home", "team_total"]}


class NotEnoughData(Exception):
    pass


@dataclass
class Result:
    projections: pd.DataFrame
    accuracy: dict


@dataclass
class Ridge:
    center: np.ndarray
    scale: np.ndarray
    weights: np.ndarray
    mean: float

    def contributions(self, x: np.ndarray) -> np.ndarray:
        """Points each feature adds to or takes from the training mean."""
        return (x - self.center) / self.scale * self.weights


def fit_ridge(x: np.ndarray, y: np.ndarray, penalty: float = PENALTY) -> Ridge:
    center, scale = x.mean(axis=0), x.std(axis=0)
    scale[scale == 0] = 1.0
    z = (x - center) / scale
    weights = np.linalg.solve(z.T @ z + penalty * np.eye(z.shape[1]), z.T @ (y - y.mean()))
    return Ridge(center, scale, weights, float(y.mean()))


def label_for(gap: float) -> str:
    return next(label for label, limit in LABELS if abs(gap) < limit)


def published(weeks: pd.DataFrame) -> pd.DataFrame:
    """Drops games whose snap counts are out but whose statistics are not, which look like zeros for everyone."""
    plays = (weeks.attempts + weeks.carries).groupby([weeks.season, weeks.week, weeks.team]).transform("sum")
    return weeks[plays > 0].reset_index(drop=True)


def _time(frame: pd.DataFrame) -> pd.Series:
    return (frame.season * 100 + frame.week).astype("int64")


def _team_games(games: pd.DataFrame) -> pd.DataFrame:
    """Two rows per game, one from each team's side. `team_total` is the score the betting lines expect."""
    home = games.assign(team=games.home_team, opponent=games.away_team, home=1.0,
                        team_total=(games.total_line + games.spread_line) / 2)
    away = games.assign(team=games.away_team, opponent=games.home_team, home=0.0,
                        team_total=(games.total_line - games.spread_line) / 2)
    return pd.concat([home, away])[["season", "week", "team", "opponent", "home", "team_total"]]


def _scored(weeks: pd.DataFrame, scoring: str) -> pd.DataFrame:
    played = published(weeks).sort_values(["player_id", "season", "week"], ignore_index=True)
    played["points"] = fantasy_points(played, scoring).astype(float)
    played["expected"] = expected_points(played, scoring).astype(float)
    # Expected points come from another source and can arrive later than the statistics.
    chances = played.expected.abs().groupby([played.season, played.week, played.team]).transform("sum")
    played.loc[chances == 0, "expected"] = np.nan
    played["time"] = _time(played)
    return played


def _player_states(played: pd.DataFrame) -> pd.DataFrame:
    """What is known about each player after each of their games."""
    columns = ["points", "expected", *USAGE]
    values = played[columns].astype(float)
    by_player = values.groupby(played.player_id)
    decayed = by_player.ewm(halflife=HALF_LIFE, ignore_na=True).mean().droplevel(0).add_prefix("decayed_")
    recent = by_player.rolling(RECENT, min_periods=1).mean().droplevel(0).add_prefix("recent_")
    states = pd.concat([played[["player_id", "time"]], decayed, recent], axis=1)
    states["decayed_expected"] = states.decayed_expected.fillna(states.decayed_points)
    states["recent_expected"] = states.recent_expected.fillna(states.decayed_expected)
    return states


def _season_states(played: pd.DataFrame) -> pd.DataFrame:
    by_season = played.groupby(["player_id", "season"]).points
    games = by_season.cumcount() + 1
    return played[["player_id", "season", "time"]].assign(games=games, season_average=by_season.cumsum() / games)


def _opponent_states(played: pd.DataFrame) -> pd.DataFrame:
    """Points each defense has allowed to a position per game, above or below the league, after each game."""
    allowed = played.groupby(["season", "week", "position", "opponent"], as_index=False).points.sum()
    # The league average is the season so far, not the week, because a week can be partly played.
    league = allowed.groupby(["season", "position", "week"]).points.agg(["sum", "count"])
    league = league.groupby(["season", "position"]).cumsum()
    league = (league["sum"] / league["count"]).rename("league").reset_index()
    allowed = allowed.merge(league, on=["season", "position", "week"])
    by_defense = allowed.assign(extra=allowed.points - allowed.league).groupby(["season", "opponent", "position"]).extra
    allowed["opponent_allows"] = by_defense.cumsum() / (by_defense.cumcount() + 1 + OPPONENT_SHRINK)
    return allowed.assign(time=_time(allowed))[["season", "opponent", "position", "time", "opponent_allows"]]


def _latest_before(targets: pd.DataFrame, states: pd.DataFrame, by: List[str]) -> pd.DataFrame:
    """Joins the last state from a week strictly before the target week."""
    return pd.merge_asof(
        targets.sort_values("time", kind="stable"), states.sort_values("time", kind="stable"),
        on="time", by=by, allow_exact_matches=False,
    )


def build_features(weeks: pd.DataFrame, games: pd.DataFrame, targets: pd.DataFrame, scoring: str) -> pd.DataFrame:
    """Features for each target (player_id, season, week, position, team). Drops players with no earlier game
    and teams with no game that week."""
    played = _scored(weeks, scoring)
    keys = ["player_id", "season", "week", "position", "team"]
    rows = targets[keys].merge(_team_games(games), on=["season", "week", "team"])
    rows = rows.astype({"season": "int64", "week": "int64"})
    rows["time"] = _time(rows)
    played["season"] = played.season.astype("int64")

    rows = _latest_before(rows, _player_states(played), ["player_id"])
    rows = _latest_before(rows, _season_states(played), ["player_id", "season"])
    rows = _latest_before(rows, _opponent_states(played), ["season", "opponent", "position"])
    rows = rows[rows.decayed_points.notna()].copy()
    rows["games"] = rows.games.fillna(0).astype(int)
    rows["season_average"] = rows.season_average.fillna(rows.decayed_points)
    rows["opponent_allows"] = rows.opponent_allows.fillna(0.0)
    return rows.sort_values(["season", "week", "player_id"], ignore_index=True)


def _targets(weeks: pd.DataFrame, games: pd.DataFrame, players: pd.DataFrame) -> pd.DataFrame:
    """Everyone who played, plus everyone who might in the latest season's weeks that are not complete."""
    keys = ["player_id", "season", "week", "position", "team"]
    played = published(weeks)[keys]
    latest = int(games.season.max())
    slots = _team_games(games[games.season == latest])[["season", "week", "team"]]
    done = slots.merge(played[["season", "week", "team"]].drop_duplicates(), how="left", indicator=True)
    open_weeks = done.loc[done._merge == "left_only", "week"].unique()
    active = players.loc[players.last_season >= latest - 1, ["player_id", "position", "team"]]
    upcoming = active.merge(slots[slots.week.isin(open_weeks)], on="team")
    # A player's row from a game already played comes first: it has the team they played for.
    return pd.concat([played, upcoming[keys]]).drop_duplicates(["player_id", "season", "week"])


def _predict(rows: pd.DataFrame, season: int, groups: Dict[str, List[str]], penalty: float) -> pd.DataFrame:
    """Points and their split by group for one season, from formulas trained on the seasons before it."""
    features = [name for names in groups.values() for name in names]
    known = rows[features].notna().all(axis=1)
    train = rows[(rows.season < season) & known & rows.actual.notna() & (rows.games >= MIN_GAMES)
                 & (rows.week <= LAST_TEST_WEEK)]
    out = []
    for position in POSITIONS:
        past = train[train.position == position]
        now = rows[(rows.season == season) & (rows.position == position) & known]
        if past.empty or now.empty:
            continue
        model = fit_ridge(past[features].to_numpy(float), past.actual.to_numpy(float), penalty)
        split = pd.DataFrame(model.contributions(now[features].to_numpy(float)), index=now.index, columns=features)
        split = pd.DataFrame({group: split[names].sum(axis=1) for group, names in groups.items()})
        out.append(split.assign(points=model.mean + split.sum(axis=1)))
    return pd.concat(out) if out else pd.DataFrame(columns=[*groups, "points"], dtype=float)


def _pairs(rows: pd.DataFrame) -> pd.DataFrame:
    """Every two relevant players at one position in one week who did not score the same."""
    tested = rows[rows.actual.notna() & rows.points.notna() & (rows.games >= MIN_GAMES) & (rows.week <= LAST_TEST_WEEK)]
    rank = tested.groupby(["season", "week", "position"]).season_average.rank(ascending=False, method="first")
    tested = tested[rank <= tested.position.map(RELEVANT)]
    columns = ["season", "actual", "points", "points_without_lines", "season_average"]
    pieces = [pd.DataFrame(columns=columns, dtype=float)]
    for (season, _, _), week in tested.groupby(["season", "week", "position"]):
        first, second = np.triu_indices(len(week), 1)
        values = week[columns[1:]].to_numpy(float)
        piece = pd.DataFrame(values[first] - values[second], columns=columns[1:])
        pieces.append(piece.assign(season=season))
    pairs = pd.concat([piece for piece in pieces if len(piece)] or pieces, ignore_index=True)
    return pairs[pairs.actual != 0]


def _hits(pairs: pd.DataFrame, rule: str) -> pd.Series:
    """1 when the rule's choice scored more, 0 when less, and half when the rule cannot choose."""
    return (np.sign(pairs[rule]) * np.sign(pairs.actual) + 1) / 2


def _rate(hits: pd.Series):
    return round(float(hits.mean()) * 100, 1) if len(hits) else None


def _label_rates(pairs: pd.DataFrame, rule: str = "points") -> dict:
    labels, hits = pairs[rule].map(label_for), _hits(pairs, rule)
    return {label: _rate(hits[labels == label]) for label, _ in LABELS}


def _accuracy(pairs: pd.DataFrame) -> dict:
    close = pairs[pairs.season_average.abs() <= CLOSE]

    def close_rates(some: pd.DataFrame) -> dict:
        return {"formula_close": _rate(_hits(some, "points")), "average_close": _rate(_hits(some, "season_average"))}

    seasons = sorted(int(season) for season in pairs.season.unique())
    return {
        "seasons": seasons, "pairs": len(pairs), "close_pairs": len(close),
        "formula": _rate(_hits(pairs, "points")), "average": _rate(_hits(pairs, "season_average")),
        **close_rates(close),
        "labels": _label_rates(pairs),
        "by_season": {
            str(season): {**close_rates(close[close.season == season]), "labels": _label_rates(pairs[pairs.season == season])}
            for season in seasons
        },
    }


def _project(rows: pd.DataFrame, seasons: Sequence[int], penalty: float = PENALTY) -> pd.DataFrame:
    """Adds both projections and their splits (columns `lines_<group>` and `no_lines_<group>`)."""
    def every(groups, prefix, points):
        done = pd.concat([_predict(rows, season, groups, penalty) for season in seasons])
        return done.rename(columns={"points": points, **{group: f"{prefix}_{group}" for group in groups}})

    without = every(GROUPS_WITHOUT_LINES, "no_lines", "points_without_lines")
    # Without a line there is still a projection, so `without` decides who is in.
    return rows.join(without, how="inner").join(every(GROUPS, "lines", "points")).reset_index(drop=True)


def _parts(rows: pd.DataFrame) -> List[dict]:
    def split(prefix):
        return rows[[f"{prefix}_{group}" for group in GROUPS]].set_axis(list(GROUPS), axis=1).round(3).to_dict("records")

    has_line = rows.points.notna()
    return [{"lines": lines if known else None, "no_lines": no_lines}
            for lines, no_lines, known in zip(split("lines"), split("no_lines"), has_line)]


def rows_for(weeks: pd.DataFrame, games: pd.DataFrame, players: pd.DataFrame, scoring: str) -> pd.DataFrame:
    """Features for every player-week, with the points scored where the game was played."""
    rows = build_features(weeks, games, _targets(weeks, games, players), scoring)
    actual = _scored(weeks, scoring)[["player_id", "season", "week", "points"]].rename(columns={"points": "actual"})
    return rows.merge(actual, how="left", on=["player_id", "season", "week"])


def run(weeks: pd.DataFrame, games: pd.DataFrame, players: pd.DataFrame, scoring: str) -> Result:
    seasons = sorted(int(season) for season in games.season.unique())
    if len(seasons) < 3:
        raise NotEnoughData(f"The formula needs at least three seasons and only has {seasons}. Load earlier seasons too.")
    rows = _project(rows_for(weeks, games, players, scoring), seasons[2:])
    latest = rows[rows.season == seasons[-1]].reset_index(drop=True)
    if latest.empty:
        raise NotEnoughData(f"There is nobody to project for {seasons[-1]}. Load {seasons[-1] - 1} too.")
    projections = latest[["player_id", "season", "week", "games", "season_average", "points", "points_without_lines"]]
    projections = projections.assign(scoring=scoring, parts=_parts(latest))
    return Result(projections, _accuracy(_pairs(rows)))
