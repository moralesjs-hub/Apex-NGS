"""The seasons after the finished ones in web/src/history/data, from the database. src/ingestion/history.py makes the tables of both."""
from typing import Any, Dict

import pandas as pd
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from src.db.models import (
    FantasyGame, FantasyPlayer, FantasyVenue, FantasyWeek, NGSPassingMetric, NGSRecipientMetric, PlayerStat, PlayoffGame, TeamGame,
)
from src.fantasy.sources import STATS
from src.ingestion import history

GAME = {name: name for name in ("game_id", "season", "week", "kickoff", "home_score", "away_score")} | {"home": "home_team", "away": "away_team"}
SEASON = {"player_id": "player_id", "season": "season"}


class Stored:
    """What the database has of the seasons after one, in the form that src/ingestion/history.py takes."""

    def __init__(self, db: Session, after: int):
        self.db, self.after = db, after
        self.tables = set(inspect(db.connection()).get_table_names())

    def read(self, model, *where, **columns: str) -> pd.DataFrame:
        """Columns under a name of their own. A table that isn't there, as before the first load that makes it, has no rows."""
        rows = []
        if model.__tablename__ in self.tables:
            query = select(*(getattr(model, name) for name in columns.values())).where(model.season > self.after, *where)
            rows = self.db.execute(query).all()
        return pd.DataFrame(rows, columns=list(columns)).astype({"season": int})

    def schedule(self) -> pd.DataFrame:
        venues = self.read(FantasyVenue, game_id="game_id", season="season")
        regular = self.read(FantasyGame, **GAME)
        # Every game has a venue, except for those that nobody hosts.
        regular = regular.assign(type="REG", neutral=regular.season.isin(venues.season) & ~regular.game_id.isin(venues.game_id))
        playoffs = self.read(PlayoffGame, **GAME, type="round", neutral="neutral")
        games = pd.concat([part for part in (regular, playoffs) if len(part)] or [regular], ignore_index=True)
        kickoff = pd.to_datetime(games.kickoff).dt.tz_localize("UTC").dt.tz_convert("America/New_York")
        return games.assign(date=kickoff.dt.strftime("%Y-%m-%d")).astype({"home_score": float, "away_score": float})

    def plays(self) -> pd.DataFrame:
        return self.read(TeamGame, **{column.name: column.name for column in TeamGame.__table__.columns})

    def weeks(self) -> pd.DataFrame:
        weeks = self.read(FantasyWeek, **SEASON, week="week", team="team", **{name: name for name in STATS.values()})
        query = select(FantasyPlayer.player_id, FantasyPlayer.player_name, FantasyPlayer.position)
        people = self.db.execute(query).all() if len(weeks) else []
        return weeks.merge(pd.DataFrame(people, columns=["player_id", "name", "position"]), on="player_id")

    def tracking(self, table: str) -> pd.DataFrame:
        if table == "qb":
            return self.read(NGSPassingMetric, NGSPassingMetric.week == 0, **SEASON, completions="completions",
                             time_to_throw="avg_time_to_throw", cpoe="completion_pct_over_expected")
        if table == "wr":
            return self.read(NGSRecipientMetric, NGSRecipientMetric.week == 0, **SEASON, separation="avg_separation", cushion="avg_cushion")
        runners = self.read(PlayerStat, PlayerStat.position == "rb", PlayerStat.week == 0, **SEASON, stats="stats")
        figures = pd.DataFrame(runners.stats.tolist()).reindex(columns=["over_expected_per_carry", "stacked_box_pct"])
        return runners[["player_id", "season"]].join(figures)


def find_history(db: Session, table: str, after: int) -> Dict[str, Any]:
    """One of the tables in history.COLUMNS, with the seasons after the given one. Coaches are None, because they aren't stored."""
    stored = Stored(db, after)
    if table == "games":
        found = history.finished(stored.schedule())
    elif table == "teams":
        found = history.teams(stored.schedule(), stored.weeks(), stored.plays())
    elif table == "players":
        weeks = stored.weeks()
        found = history.people([history.player_seasons(name, weeks) for name in history.KINDS])
    else:
        found = history.player_seasons(table, stored.weeks(), stored.tracking(table))
    return history.pack(table, found)
