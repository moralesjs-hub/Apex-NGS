from datetime import datetime
from sqlalchemy import JSON, Boolean, Column, Date, DateTime, Float, Integer, String, Text
from src.db.session import Base


class NGSRecipientMetric(Base):
    __tablename__ = "ngs_receiving_metrics"

    id = Column(Integer, primary_key=True, index=True)
    player_id = Column(String(50), index=True)
    player_name = Column(String(100), index=True)
    team = Column(String(10), index=True)
    season = Column(Integer, index=True)
    week = Column(Integer, index=True)
    avg_cushion = Column(Float, nullable=True)
    avg_separation = Column(Float, nullable=True)
    avg_intended_air_yards = Column(Float, nullable=True)
    catch_percentage = Column(Float, nullable=True)
    share_of_intended_air_yards = Column(Float, nullable=True)
    targets = Column(Integer, default=0)
    receptions = Column(Integer, default=0)
    yards = Column(Integer, default=0)
    tds = Column(Integer, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)


class NGSPassingMetric(Base):
    __tablename__ = "ngs_passing_metrics"

    id = Column(Integer, primary_key=True, index=True)
    player_id = Column(String(50), index=True)
    player_name = Column(String(100), index=True)
    team = Column(String(10), index=True)
    season = Column(Integer, index=True)
    week = Column(Integer, index=True)
    avg_time_to_throw = Column(Float, nullable=True)
    avg_completed_air_yards = Column(Float, nullable=True)
    avg_intended_air_yards = Column(Float, nullable=True)
    aggressiveness_pct = Column(Float, nullable=True)
    expected_completion_pct = Column(Float, nullable=True)
    completion_pct_over_expected = Column(Float, nullable=True)
    passer_rating = Column(Float, nullable=True)
    attempts = Column(Integer, default=0)
    completions = Column(Integer, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)


class PlayerStat(Base):
    """The figures of the positions without a table of their own, for one game or, as week 0, a regular season.

    Only players with enough plays in a season are kept. `stats` has what src/ingestion/player_stats.py makes for the position.
    """

    __tablename__ = "player_stats"

    position = Column(String(5), primary_key=True)
    player_id = Column(String(20), primary_key=True)
    season = Column(Integer, primary_key=True)
    week = Column(Integer, primary_key=True)
    player_name = Column(String(100), nullable=False)
    team = Column(String(5), nullable=False)
    latest_team = Column(String(5), nullable=True)  # when the season was loaded; empty for a player without a team
    stats = Column(JSON, nullable=False)


class TeamGame(Base):
    """One team's offense in one regular season game. Its defense is the other team's row of the same game.

    Made by src/ingestion/team_stats.py. The plays are the passes and runs that nflverse rates, with sacks, scrambles and penalties.
    """

    __tablename__ = "team_games"

    season = Column(Integer, primary_key=True)
    game_id = Column(String(20), primary_key=True)
    team = Column(String(5), primary_key=True)
    week = Column(Integer, nullable=False)
    opponent = Column(String(5), nullable=False)
    plays = Column(Integer, nullable=False)
    epa = Column(Float, nullable=False)  # points added, the sum over the plays
    pass_plays = Column(Integer, nullable=False)
    pass_epa = Column(Float, nullable=False)
    rush_plays = Column(Integer, nullable=False)
    rush_epa = Column(Float, nullable=False)
    yards = Column(Integer, nullable=False)  # passing less sacks, and rushing
    turnovers = Column(Integer, nullable=False)  # lost by the offense


class ScoutingDossier(Base):
    __tablename__ = "scouting_dossiers"

    id = Column(Integer, primary_key=True, index=True)
    player_id = Column(String(50), index=True)
    player_name = Column(String(100))
    season = Column(Integer)
    dossier_text = Column(Text, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class FantasyPlayer(Base):
    """Quarterbacks, running backs, receivers and tight ends who have played an offensive snap in a loaded season."""

    __tablename__ = "fantasy_players"

    player_id = Column(String(20), primary_key=True)
    player_name = Column(String(100), nullable=False)
    search_name = Column(String(100), index=True, nullable=False)
    position = Column(String(5), nullable=False)
    team = Column(String(5), nullable=True)
    roster_status = Column(String(5), nullable=True)
    last_season = Column(Integer, nullable=False)


class FantasyWeek(Base):
    """One player's game. Players with snaps but no statistics have zeros; players who sat out have no row."""

    __tablename__ = "fantasy_weeks"

    player_id = Column(String(20), primary_key=True)
    season = Column(Integer, primary_key=True)
    week = Column(Integer, primary_key=True)
    position = Column(String(5), nullable=False)
    team = Column(String(5), nullable=False)
    opponent = Column(String(5), nullable=False)
    snap_pct = Column(Float, nullable=False)
    attempts = Column(Integer, nullable=False)
    pass_yards = Column(Integer, nullable=False)
    pass_tds = Column(Integer, nullable=False)
    interceptions = Column(Integer, nullable=False)
    carries = Column(Integer, nullable=False)
    rush_yards = Column(Integer, nullable=False)
    rush_tds = Column(Integer, nullable=False)
    targets = Column(Integer, nullable=False)
    receptions = Column(Integer, nullable=False)
    rec_yards = Column(Integer, nullable=False)
    rec_tds = Column(Integer, nullable=False)
    target_share = Column(Float, nullable=False)
    air_yards_share = Column(Float, nullable=False)
    # Fantasy points before any points for catches, and the same for an average player given the same chances.
    base_points = Column(Float, nullable=False)
    expected_base_points = Column(Float, nullable=False)
    expected_receptions = Column(Float, nullable=False)


class FantasyGame(Base):
    __tablename__ = "fantasy_games"

    game_id = Column(String(20), primary_key=True)
    season = Column(Integer, index=True, nullable=False)
    week = Column(Integer, nullable=False)
    kickoff = Column(DateTime, nullable=False)  # UTC
    home_team = Column(String(5), nullable=False)
    away_team = Column(String(5), nullable=False)
    home_score = Column(Integer, nullable=True)
    away_score = Column(Integer, nullable=True)
    total_line = Column(Float, nullable=True)
    spread_line = Column(Float, nullable=True)  # points the home team is favored by


class PlayoffGame(Base):
    """The games after the regular season. A table of its own, so that nothing about fantasy counts them."""

    __tablename__ = "playoff_games"

    game_id = Column(String(20), primary_key=True)
    season = Column(Integer, index=True, nullable=False)
    week = Column(Integer, nullable=False)  # goes on from the regular season: the wild card round is 19 since 2021
    round = Column(String(3), nullable=False)  # WC, DIV, CON or SB
    kickoff = Column(DateTime, nullable=False)  # UTC
    home_team = Column(String(5), nullable=False)
    away_team = Column(String(5), nullable=False)
    home_score = Column(Integer, nullable=True)
    away_score = Column(Integer, nullable=True)
    total_line = Column(Float, nullable=True)
    spread_line = Column(Float, nullable=True)  # points the home team is favored by
    neutral = Column(Boolean, nullable=False)  # nobody is at home, as in the Super Bowl


class FantasyVenue(Base):
    """Where the games are played, for the weather. A table of its own, because FantasyGame exists already."""
    __tablename__ = "fantasy_venues"

    game_id = Column(String(20), primary_key=True)
    season = Column(Integer, index=True, nullable=False)
    stadium_id = Column(String(10), nullable=False)
    roof = Column(String(10), nullable=True)  # outdoors, dome, open or closed; empty until a roof that can open is set


class FantasyInjury(Base):
    __tablename__ = "fantasy_injuries"

    player_id = Column(String(20), primary_key=True)
    season = Column(Integer, primary_key=True)
    week = Column(Integer, primary_key=True)
    injury = Column(String(100), nullable=True)
    game_status = Column(String(20), nullable=True)
    practice = Column(String(60), nullable=True)


class FantasyProjection(Base):
    __tablename__ = "fantasy_projections"

    player_id = Column(String(20), primary_key=True)
    season = Column(Integer, primary_key=True)
    week = Column(Integer, primary_key=True)
    scoring = Column(String(10), primary_key=True)
    games = Column(Integer, nullable=False)  # played this season before this week
    season_average = Column(Float, nullable=False)
    points = Column(Float, nullable=True)  # empty until the game has a betting line
    points_without_lines = Column(Float, nullable=False)
    # Points above or below the average player, split by group: scoring, role, opponent, game.
    parts = Column(JSON, nullable=False)


class FantasyFormula(Base):
    """How the formula did on past seasons, per scoring format."""

    __tablename__ = "fantasy_formulas"

    scoring = Column(String(10), primary_key=True)
    accuracy = Column(JSON, nullable=False)
    updated_at = Column(DateTime, nullable=False)


class FantasyPick(Base):
    """The latest pick given before kickoff for a set of players."""

    __tablename__ = "fantasy_picks"

    season = Column(Integer, primary_key=True)
    week = Column(Integer, primary_key=True)
    scoring = Column(String(10), primary_key=True)
    players = Column(String(100), primary_key=True)  # sorted ids, comma separated
    pick = Column(String(20), nullable=False)
    runner_up = Column(String(20), nullable=False)
    average_rule_pick = Column(String(20), nullable=False)
    label = Column(String(10), nullable=False)
    updated_at = Column(DateTime, nullable=False)


class FantasyQuestion(Base):
    """Questions no lookup could answer. Nothing about who asked is kept."""

    __tablename__ = "fantasy_questions"

    id = Column(Integer, primary_key=True)
    question = Column(String(300), nullable=False)
    created_at = Column(DateTime, nullable=False)


class AiUsage(Base):
    """Daily counts behind the AI limits. `visitor` is a salted hash that changes every day."""

    __tablename__ = "ai_usage"

    day = Column(Date, primary_key=True)
    kind = Column(String(10), primary_key=True)
    visitor = Column(String(64), primary_key=True)
    count = Column(Integer, nullable=False)
