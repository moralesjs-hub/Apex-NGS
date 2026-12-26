"""Scoring formats. They only differ in the points for a catch."""
from typing import Literal

Scoring = Literal["ppr", "half", "standard"]

PER_CATCH = {"ppr": 1.0, "half": 0.5, "standard": 0.0}
NAMES = {"ppr": "PPR", "half": "half PPR", "standard": "standard"}


def fantasy_points(row, scoring: str):
    """Works on a FantasyWeek and on a data frame."""
    return row.base_points + PER_CATCH[scoring] * row.receptions


def expected_points(row, scoring: str):
    return row.expected_base_points + PER_CATCH[scoring] * row.expected_receptions
