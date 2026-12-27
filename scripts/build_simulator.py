"""Makes the data of the play simulator: python scripts/build_simulator.py [--cache FOLDER]

It downloads play-by-play, participation, FTN charting, Next Gen Stats, rosters and depth charts from nflverse, fits the chances of a
catch and of a pick, tests them on seasons they haven't seen, and writes web/src/simulator/data. The same downloads always give the same files.
The rounds of the guessing game are dealt from the plays afterwards, by `npm run deal` in web/.
"""
import argparse
import json
import re
import unicodedata
from itertools import combinations
from pathlib import Path
from typing import Dict, Iterable, List, NamedTuple, Optional, Tuple

import httpx
import numpy as np
import pandas as pd

SOURCE = "https://github.com/nflverse/nflverse-data/releases/download"
OUT = Path(__file__).resolve().parents[1] / "web" / "src" / "simulator" / "data"
# FTN charts routes, coverages, pressure and time to throw since 2023. Before that they were charted differently.
SEASONS = [2023, 2024, 2025]

# As in web/src/simulator/types.ts.
ROUTES = ["SCREEN", "SWING", "QUICK OUT", "TEXAS/ANGLE", "SHALLOW CROSS/DRAG", "SLANT", "HITCH/CURL", "IN/DIG", "DEEP OUT", "WHEEL", "CORNER", "POST", "GO"]
# Left out: BLOWN, which is only called that because of how the play went, and COMBO, of which there are too few.
COVERAGES = ["COVER_0", "COVER_1", "COVER_2", "2_MAN", "COVER_3", "COVER_4", "COVER_6", "COVER_9"]
MAN = ["COVER_0", "COVER_1", "2_MAN"]
SIDES = ["left", "middle", "right"]
FORMATIONS = ["SHOTGUN", "UNDER CENTER", "PISTOL"]
# These are never meant for behind the line. A throw that ended there was knocked down or charted wrong, so its depth says nothing.
DOWNFIELD = ["SLANT", "IN/DIG", "DEEP OUT", "CORNER", "POST", "GO"]

# Where the curve of the depth may bend.
KNOTS = [0, 5, 10, 20, 30, 40]
GROUPS = ["depth", "side", "route", "coverage", "rush", "time", "situation"]
RIDGE = 3.0
# How the depth works for one route rather than for all. Held back more, so that what all routes share ends up in the shared curve.
ROUTE_RIDGE = 1000.0
# Picks are rare, so luck has a bigger say in their weights, and these are held back more.
PICK_RIDGE = 300.0
PICK_ROUTE_RIDGE = 3000.0

# Where the next depth begins that no longer counts as alike when real throws are looked up. Throws into the end zone are apart, and fewer.
BANDS = [0, 5, 10, 15, 20, 30]
END_ZONE_BANDS = [10, 20]
# A passer's season has too few throws for that many. As in passerRecord in web/src/simulator/model.ts.
PASSER_BANDS = [10, 20]

PLAYS = 12
MISSES = 3

# Where Next Gen Stats had a man for most of a game, by the names used here. SL is a receiver in the slot, NB a corner there, and I and E are inside and at the edge of the defensive line.
NGS_UNITS = {"T": "T", "G": "G", "C": "C", "TE": "TE", "WR": "WR", "SLOT_WR": "SL", "RB": "RB", "FB": "RB",
         "INTERIOR_LINE": "I", "EDGE": "E", "MLB": "LB", "OLB": "LB", "CB": "CB", "SLOT_CB": "NB", "SAFETY": "S", "HIGH_SAFETY": "S"}
# The same for the positions of a roster, which only count where there is nothing better.
ROSTER_UNITS = {"T": "T", "G": "G", "C": "C", "OL": "G", "LS": "C", "TE": "TE", "WR": "WR", "RB": "RB", "HB": "RB", "FB": "RB",
             "DT": "I", "NT": "I", "DL": "I", "DE": "E", "OLB": "E", "ILB": "LB", "MLB": "LB", "LB": "LB", "CB": "CB", "FS": "S", "SS": "S", "S": "S", "DB": "S"}
# What the names on depth charts stand for: the unit, and 1 for its left side as the team itself sees it, or -1 for the right.
# In 2025 the charts are ESPN's, which name a line of three's outside linebackers after the weak and the strong side, and have the weak one on the left.
CHART_UNITS = {"LT": ("T", 1), "LOT": ("T", 1), "LG": ("G", 1), "C": ("C", 0), "RG": ("G", -1), "RT": ("T", -1), "ROT": ("T", -1),
          "LDE": ("E", 1), "LE": ("E", 1), "LOLB": ("E", 1), "WLB": ("E", 1), "RDE": ("E", -1), "RE": ("E", -1), "ROLB": ("E", -1), "SLB": ("E", -1),
          "LDT": ("I", 1), "NT": ("I", 0), "RDT": ("I", -1), "LCB": ("CB", 1), "RCB": ("CB", -1), "NB": ("NB", 0), "NCB": ("NB", 0), "NKL": ("NB", 0), "N": ("NB", 0)}


class Known(NamedTuple):
    """What the sources say about where a man lined up in a game."""
    # Where Next Gen Stats had him for most of it, by its own names.
    ngs: Optional[str] = None
    # Above 0 if the depth charts have him on the left, as his own team sees it, and below 0 if on the right.
    left: float = 0.0
    # The units they had him in that week: 1 for a starter, 1/2 for the second man, and so on.
    charted: Dict[str, float] = {}
    # In which share of all his games he played on the inside of a defensive line or in the slot.
    inside: float = 0.0
    weight: float = 0.0


Line = Dict[Tuple[int, int, str], Known]


def read(cache: Path, release: str, name: str) -> Path:
    path = cache / name
    if not path.is_file():
        part = path.with_suffix(".part")
        with httpx.stream("GET", f"{SOURCE}/{release}/{name}", follow_redirects=True, timeout=120) as response:
            response.raise_for_status()
            with part.open("wb") as file:
                for chunk in response.iter_bytes():
                    file.write(chunk)
        part.rename(path)
    return path


def load(cache: Path) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, Line]:
    """The throws for the model, all passes of the regular season, the Next Gen Stats averages, and where everyone lined up in each game."""
    played = [
        "game_id", "play_id", "season", "week", "home_team", "posteam", "defteam", "qtr", "time", "posteam_score", "defteam_score", "down", "ydstogo",
        "yardline_100", "play_type", "qb_dropback", "pass_attempt", "sack", "qb_spike", "two_point_attempt", "air_yards", "pass_location", "complete_pass",
        "interception", "pass_touchdown", "return_touchdown", "td_team", "yards_gained", "wp", "wpa", "cp", "penalty", "fumble", "lateral_reception",
        "receiver_player_id", "receiver_player_name", "passer_player_id", "passer_player_name", "interception_player_id", "interception_player_name"]
    men = [f"{side}_{what}" for side in ("offense", "defense") for what in ("players", "names", "positions", "numbers")]
    seen = ["nflverse_game_id", "play_id", "offense_formation", "number_of_pass_rushers", "time_to_throw", "was_pressure", "route", "defense_coverage_type",
            "defenders_in_box", *men]
    charted = ["nflverse_game_id", "nflverse_play_id", "is_play_action", "is_qb_out_of_pocket", "is_throw_away", "is_trick_play", "n_offense_backfield"]
    seasons, passes, rosters, charts = [], [], [], []
    for year in SEASONS:
        plays = pd.read_parquet(read(cache, "pbp", f"play_by_play_{year}.parquet"), columns=[*played, "game_date", "away_team"])
        part = pd.read_parquet(read(cache, "pbp_participation", f"pbp_participation_{year}.parquet"), columns=seen)
        chart = pd.read_parquet(read(cache, "ftn_charting", f"ftn_charting_{year}.parquet"), columns=charted)
        seasons.append(join(plays, part, chart))
        passes.append(regular_season(plays, part))
        rosters.append(pd.read_parquet(read(cache, "weekly_rosters", f"roster_weekly_{year}.parquet"), columns=["season", "week", "gsis_id", "ngs_position", "weight"]))
        chart = pd.read_parquet(read(cache, "depth_charts", f"depth_charts_{year}.parquet"))
        charts.append(by_week(chart, plays) if "dt" in chart else chart.rename(columns={"depth_position": "spot", "depth_team": "place"}))
    ngs = pd.read_parquet(read(cache, "nextgen_stats", "ngs_receiving.parquet"))
    ngs = ngs[ngs.season.isin(SEASONS) & (ngs.season_type == "REG")]
    return pd.concat(seasons, ignore_index=True), pd.concat(passes, ignore_index=True), ngs, what_is_known(pd.concat(rosters), pd.concat(charts))


def join(plays: pd.DataFrame, part: pd.DataFrame, chart: pd.DataFrame) -> pd.DataFrame:
    """The throws of a season that can be used: aimed at someone, and with everything the model asks for."""
    part = part.rename(columns={"nflverse_game_id": "game_id"}).astype({"play_id": float})
    chart = chart.rename(columns={"nflverse_game_id": "game_id", "nflverse_play_id": "play_id"}).astype({"play_id": float})
    plays = plays[(plays.pass_attempt == 1) & (plays.sack == 0) & (plays.qb_spike == 0) & (plays.two_point_attempt == 0)]
    throws = plays.dropna(subset=["air_yards", "receiver_player_id", "down", "yardline_100"]).astype({"play_id": float})
    throws = throws.merge(part, on=["game_id", "play_id"], validate="1:1").merge(chart, on=["game_id", "play_id"], how="left", validate="1:1")
    for flag in ("is_play_action", "is_qb_out_of_pocket", "is_throw_away", "is_trick_play"):
        throws[flag] = throws[flag].fillna(0).astype(bool)
    known = throws.route.isin(ROUTES) & throws.defense_coverage_type.isin(COVERAGES) & throws.pass_location.isin(SIDES)
    known &= throws.time_to_throw.notna() & throws.was_pressure.notna()
    # 0 stands for not counted.
    known &= throws.number_of_pass_rushers.between(1, 11)
    odd = (throws.air_yards <= 0) & throws.route.isin(DOWNFIELD)
    throws = throws[known & ~odd & ~throws.is_throw_away]
    throws = throws.assign(man=throws.defense_coverage_type.isin(MAN).astype(float), pressure=throws.was_pressure.astype(float))
    return throws.sort_values(["game_id", "play_id"], kind="stable").reset_index(drop=True)


def regular_season(plays: pd.DataFrame, part: pd.DataFrame) -> pd.DataFrame:
    """Every play of the regular season on which the passer dropped back, with the coverage. Unlike `join`, it keeps what the model can't use."""
    part = part.rename(columns={"nflverse_game_id": "game_id"}).astype({"play_id": float})[["game_id", "play_id", "defense_coverage_type"]]
    plays = plays[(plays.week <= 18) & (plays.qb_dropback == 1) & (plays.two_point_attempt == 0)]
    return plays.astype({"play_id": float}).merge(part, on=["game_id", "play_id"], how="left", validate="1:1")


def by_week(daily: pd.DataFrame, plays: pd.DataFrame) -> pd.DataFrame:
    """Depth charts that come out every day, as those of the weeks: for each game, the last one before it."""
    games = plays[["season", "week", "game_date", "home_team", "away_team"]].drop_duplicates()
    games = pd.concat([games.rename(columns={side: "team"})[["season", "week", "game_date", "team"]] for side in ("home_team", "away_team")])
    daily = daily.assign(day=daily.dt.str[:10])
    days = games.merge(daily[["team", "day"]].drop_duplicates(), on="team")
    last = days[days.day <= days.game_date].groupby(["season", "week", "team"], as_index=False).day.max()
    charts = last.merge(daily, on=["team", "day"]).rename(columns={"pos_abb": "spot", "pos_rank": "place"})
    return charts[["season", "week", "gsis_id", "spot", "place"]]


def what_is_known(rosters: pd.DataFrame, charts: pd.DataFrame) -> Line:
    """By season, week and man, what the weekly rosters and the depth charts say about where he lined up."""
    rosters = rosters.dropna(subset=["gsis_id"]).drop_duplicates(["season", "week", "gsis_id"])
    seen = rosters.dropna(subset=["ngs_position"])
    inside = seen.ngs_position.isin(["INTERIOR_LINE", "SLOT_CB"]).groupby(seen.gsis_id).mean().to_dict()

    charts = charts[charts.spot.isin(list(CHART_UNITS))].dropna(subset=["gsis_id", "week"])
    share = 1 / pd.to_numeric(charts.place, errors="coerce").clip(lower=1).fillna(9)
    charts = charts.assign(unit=charts.spot.map(lambda spot: CHART_UNITS[spot][0]), share=share, left=share * charts.spot.map(lambda spot: CHART_UNITS[spot][1]))
    weeks = charts.groupby(["season", "week", "gsis_id"]).left.sum()
    seasons, ever = weeks.groupby(["season", "gsis_id"]).mean().to_dict(), weeks.groupby("gsis_id").mean().to_dict()
    weeks = weeks.to_dict()
    charted: Dict[tuple, Dict[str, float]] = {}
    for (season, week, man, unit), value in charts.groupby(["season", "week", "gsis_id", "unit"]).share.max().items():
        charted.setdefault((season, week, man), {})[unit] = value
    out = {}
    for season, week, man, ngs, weight in rosters[["season", "week", "gsis_id", "ngs_position", "weight"]].itertuples(index=False):
        key = (season, week, man)
        # The chart of the week decides. The rest of the season counts if it doesn't, and other seasons if that doesn't either.
        left = 100 * weeks.get(key, 0) + 10 * seasons.get((season, man), 0) + ever.get(man, 0)
        out[key] = Known(ngs if isinstance(ngs, str) else None, left, charted.get(key, {}), inside.get(man, 0.0), weight)
    return out


def unit_of(pos: str, known: Known, units: Tuple[str, ...]) -> Optional[str]:
    """Which of these units he was in: by what he did that day, and otherwise by the roster. None if neither says."""
    return next((unit for unit in (NGS_UNITS.get(known.ngs), ROSTER_UNITS.get(pos)) if unit in units), None)


def by_side(men: Iterable[int], known: List[Known]) -> List[int]:
    """From left to right, as their own team sees it."""
    return sorted(men, key=lambda i: (-known[i].left, i))


def offense_roles(positions: List[str], known: List[Known], passer: int, target: int, backfield: Optional[float]) -> Optional[List[str]]:
    """Each man's role in the line-up: QB, the linemen from LT to RT, TE beside them, WR outside, SL in the slot, and RB in the backfield.

    `backfield` is how many were counted there, without the passer. None if five of them can't be the line.
    """
    linemen = [i for i, pos in enumerate(positions) if ROSTER_UNITS.get(pos) in ("T", "G", "C") and i != passer]
    if len(linemen) < 5:
        return None

    def fit(kind: str, men: Tuple[int, ...]) -> float:
        return sum(4 * (NGS_UNITS.get(known[i].ngs) == kind) + 2 * known[i].charted.get(kind, 0) + (ROSTER_UNITS[positions[i]] == kind) for i in men)

    lines = [((center,), guards, tackles) for center in linemen for guards in combinations([i for i in linemen if i != center], 2)
             for tackles in combinations([i for i in linemen if i != center and i not in guards], 2)]
    (center,), guards, tackles = max(lines, key=lambda line: sum(fit(kind, men) for kind, men in zip("CGT", line)))
    roles = {passer: "QB", center: "C", **dict(zip(by_side(guards, known), ("LG", "RG"))), **dict(zip(by_side(tackles, known), ("LT", "RT")))}

    others = [i for i in range(len(positions)) if i not in roles]
    units = {i: unit_of(positions[i], known[i], ("TE", "WR", "SL", "RB")) or ("TE" if i in linemen else "SL") for i in others}
    backs = sum(unit == "RB" for unit in units.values())
    count = backs if backfield is None or not 0 <= backfield <= 3 else int(backfield)
    # Backs first, and a halfback before a fullback. Then a tight end is the likeliest. The man thrown to is easier to have left it.
    likely = sorted(others, key=lambda i: (units[i] != "RB", "FB" in (positions[i], known[i].ngs), i == target, ["RB", "TE", "SL", "WR"].index(units[i])))
    roles.update({i: "RB" if i in likely[:count] else "SL" if units[i] == "RB" else units[i] for i in others})
    return [roles[i] for i in range(len(positions))]


def defense_roles(positions: List[str], known: List[Known]) -> List[str]:
    """Each man's role in the line-up: the line from LDE to RDE, LB behind it, LCB and RCB outside, NB in the slot and S. Left and right are as the defense sees them."""
    units = [unit_of(pos, man, ("I", "E", "LB", "CB", "NB", "S")) or "LB" for pos, man in zip(positions, known)]
    # Whoever came up to the line for some plays doesn't make a bigger line of it. If he is a corner, he is the one in the slot.
    trades = [ROSTER_UNITS.get(pos) for pos in positions]
    units = ["NB" if trade == "CB" and unit in ("I", "E", "LB") else "LB" if (unit, trade) in (("I", "LB"), ("I", "S"), ("E", "S")) else unit for trade, unit in zip(trades, units)]
    roles = dict(enumerate(units))

    line = [i for i, unit in enumerate(units) if unit in ("I", "E")]
    # Of too many edge rushers, the one who does it most plays inside, or the heaviest. Of too few, it is the other way round.
    line.sort(key=lambda i: (units[i] != "E", known[i].inside, known[i].weight, -i))
    ends, inner = (line[:2], line[2:]) if len(line) > 1 else ([], line)
    roles.update(zip(by_side(ends, known), ("LDE", "RDE")))
    nose = max(inner, key=lambda i: (positions[i] == "NT", known[i].weight)) if len(inner) % 2 else None
    rest = by_side([i for i in inner if i != nose], known)
    roles.update({man: "LDT" if i < len(rest) / 2 else "RDT" for i, man in enumerate(rest)})
    if nose is not None:
        roles[nose] = "NT"

    # Two corners are outside. If too few were that day, the others who are corners by trade move there.
    able = [i for i, unit in enumerate(units) if "CB" in (unit, trades[i])]
    able.sort(key=lambda i: (["CB", "NB", "S"].index(units[i]), known[i].charted.get("NB", 0), known[i].inside, -known[i].weight))
    outside = by_side(able[:2], known)
    roles.update({i: "NB" for i in able[2:] if units[i] == "CB"})
    roles.update(zip(outside, ("LCB", "RCB") if len(outside) == 2 or (outside and known[outside[0]].left > 0) else ("RCB",)))
    return [roles[i] for i in range(len(positions))]


def route_depths(throws: pd.DataFrame) -> Dict[str, dict]:
    """For each route: how deep it is thrown on average, where it gets deeper than usual, and what is still seen now and then."""
    out = {}
    for route in ROUTES:
        yards = throws.air_yards[throws.route == route]
        low, usual, high = (int(q) for q in yards.quantile([0.02, 0.75, 0.98], interpolation="nearest"))
        out[route] = {"mean": round(float(yards.mean()), 1), "far": usual, "from": low, "to": high}
    return out


def features(t: pd.DataFrame, depths: Dict[str, dict]) -> Dict[str, pd.DataFrame]:
    """What the chance is made of, in the groups that the page shows. web/src/simulator/model.ts does the same, and a test compares them.

    Rushers and time count from the usual, so that what they do at some depth isn't mistaken for what the depth does.
    """
    goal = t.yardline_100.astype(float)
    # Play-by-play measures a throw into the end zone to the goal line, however deep it was.
    depth = t.air_yards.clip(-8, 50).clip(upper=goal).astype(float)
    short = goal - t.air_yards
    pressure, rushers, time = t.pressure, t.number_of_pass_rushers.clip(3, 7).astype(float), t.time_to_throw.clip(1, 6)
    ahead = depth.clip(0, 20) / 10
    route = {name: (t.route == name).astype(float) for name in ROUTES}
    return {
        "depth": pd.DataFrame({
            "depth": depth, **{f"depth>{k}": (depth - k).clip(lower=0) for k in KNOTS},
            **{f"{name} depth": is_it * (depth - depths[name]["mean"]) for name, is_it in route.items()},
            **{f"{name} far": is_it * (depth - depths[name]["far"]).clip(lower=0) for name, is_it in route.items()},
            "past sticks": (t.air_yards >= t.ydstogo).astype(float),
            "near goal": (4 - short).clip(lower=0) * (short > 0), "end zone": (short <= 0).astype(float),
        }),
        "side": pd.DataFrame({"middle": (t.pass_location == "middle").astype(float)}),
        "route": pd.DataFrame(route),
        "coverage": pd.DataFrame({name: (t.defense_coverage_type == name).astype(float) for name in COVERAGES}),
        "rush": pd.DataFrame({"pressure": pressure, "pressure ahead": pressure * depth.clip(0, 15), "rushers": rushers - 4}),
        "time": pd.DataFrame({
            "time": time - 2.6, "time>4": (time - 4).clip(lower=0), "time ahead": (time - 2.6) * ahead, "time>4 ahead": (time - 4).clip(lower=0) * ahead,
        }),
        "situation": pd.DataFrame({
            "out of pocket": t.is_qb_out_of_pocket.astype(float), "play action": t.is_play_action.astype(float),
            "late down": (t.down >= 3).astype(float), "red zone": (20 - goal).clip(lower=0),
        }),
    }


def table(groups: Dict[str, pd.DataFrame]) -> pd.DataFrame:
    return pd.concat([groups[group] for group in GROUPS], axis=1)


def fit(x: pd.DataFrame, y: np.ndarray, ridge: float = RIDGE, route_ridge: float = ROUTE_RIDGE) -> pd.Series:
    """Logistic regression by Newton's method, with a ridge on the standardized features. The first weight is the constant."""
    mean, spread = x.mean().to_numpy(), x.std(ddof=0).to_numpy()
    spread = np.where(spread > 0, spread, 1)
    z = np.column_stack([np.ones(len(x)), (x.to_numpy() - mean) / spread])
    held = np.array([0.0] + [route_ridge if name.endswith((" depth", " far")) else ridge for name in x.columns])
    w = np.zeros(z.shape[1])
    w[0] = np.log(y.mean() / (1 - y.mean()))
    for _ in range(50):
        p = 1 / (1 + np.exp(-z @ w))
        step = np.linalg.solve((z * (p * (1 - p))[:, None]).T @ z + np.diag(held), z.T @ (y - p) - held * w)
        w += step
        if np.abs(step).max() < 1e-10:
            break
    else:
        raise RuntimeError("The fit didn't settle, so its weights can't be used.")
    raw = w[1:] / spread
    return pd.Series(np.concatenate([[w[0] - raw @ mean], raw]), index=["constant", *x.columns])


def predict(weights: pd.Series, x: pd.DataFrame) -> np.ndarray:
    return 1 / (1 + np.exp(-(weights["constant"] + x.to_numpy() @ weights[x.columns].to_numpy())))


def fit_both(throws: pd.DataFrame, x: pd.DataFrame) -> Tuple[pd.Series, pd.Series]:
    """The weights for a catch, and those for a pick among the throws that aren't caught. So the chances of the three endings always make 1."""
    caught, picked = throws.complete_pass.to_numpy(), throws.interception.to_numpy()
    missed = caught == 0
    return fit(x, caught), fit(x[missed], picked[missed], PICK_RIDGE, PICK_ROUTE_RIDGE)


def chances(weights: Tuple[pd.Series, pd.Series], x: pd.DataFrame) -> pd.DataFrame:
    """How likely each throw is caught, and how likely picked. What is left is the chance that it falls incomplete."""
    caught, stolen = (predict(part, x) for part in weights)
    return pd.DataFrame({"caught": caught, "picked": (1 - caught) * stolen}, index=x.index)


def log_loss(y: np.ndarray, p: np.ndarray) -> float:
    p = np.clip(p, 1e-9, 1 - 1e-9)
    return float(-(y * np.log(p) + (1 - y) * np.log(1 - p)).mean())


def ranked_right(y: np.ndarray, p: np.ndarray) -> float:
    """How often a throw that was caught (or picked) got a higher chance of it than one that wasn't (the area under the ROC curve)."""
    rank, hits = pd.Series(p).rank().to_numpy(), y.sum()
    return float((rank[y == 1].sum() - hits * (hits + 1) / 2) / (hits * (len(y) - hits)))


def in_tenths(y: np.ndarray, p: np.ndarray) -> List[Tuple[float, float]]:
    """The throws in ten equal parts, from the lowest chance to the highest: what it said on average and how often it happened, in percent."""
    order = np.argsort(p, kind="stable")
    return [(round(100 * float(p[part].mean()), 1), round(100 * float(y[part].mean()), 1)) for part in np.array_split(order, 10)]


def widest(tenths: List[Tuple[float, float]]) -> float:
    return max(round(abs(said - was), 1) for said, was in tenths)


def held_out(throws: pd.DataFrame, x: pd.DataFrame) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """The chances of every throw from models that never saw its season, and what the rates of the other seasons alone would say."""
    said, plain = [], []
    for season in SEASONS:
        now = throws.season == season
        others = throws[~now]
        said.append(chances(fit_both(others, x[~now]), x[now]))
        plain.append(pd.DataFrame({"caught": others.complete_pass.mean(), "picked": others.interception.mean()}, index=x.index[now]))
    return pd.concat(said).loc[x.index], pd.concat(plain).loc[x.index]


def accuracy(throws: pd.DataFrame, said: pd.DataFrame, plain: pd.DataFrame) -> dict:
    y, chance = throws.complete_pass.to_numpy(), said.caught.to_numpy()
    seasons = []
    for season in SEASONS:
        # Against the chance that comes with play-by-play, on the throws that have one.
        k = ((throws.season == season) & throws.cp.notna()).to_numpy()
        seasons.append({"season": season, "throws": int(k.sum()), "ranked": round(ranked_right(y[k], chance[k]), 3), "logLoss": round(log_loss(y[k], chance[k]), 4),
                        "plain": round(log_loss(y[k], plain.caught.to_numpy()[k]), 4), "nflverse": round(log_loss(y[k], throws.cp.to_numpy()[k]), 4)})
    tenths = in_tenths(y, chance)
    return {"throws": len(throws), "right": round(100 * float(((chance >= 0.5) == (y == 1)).mean()), 1), "always": round(100 * float(y.mean()), 1),
            "widest": widest(tenths), "tenths": [{"said": says, "caught": was} for says, was in tenths], "seasons": seasons,
            "picked": pick_accuracy(throws, said.picked.to_numpy(), plain.picked.to_numpy())}


def pick_accuracy(throws: pd.DataFrame, chance: np.ndarray, plain: np.ndarray) -> dict:
    """The same for the chance of a pick. Play-by-play has none to compare it with."""
    y, season = throws.interception.to_numpy(), throws.season.to_numpy()
    seasons = [{"season": year, "logLoss": round(log_loss(y[season == year], chance[season == year]), 4),
                "plain": round(log_loss(y[season == year], plain[season == year]), 4)} for year in SEASONS]
    return {"seasons": seasons, "ranked": round(ranked_right(y, chance), 3), "widest": widest(in_tenths(y, chance))}


def real_throws(t: pd.DataFrame) -> dict:
    """How many throws there were, how many were caught, and the yards each catch gained: by depth, side, zone or man, and without or with pressure."""
    yards, caught = t.air_yards.to_numpy(), t.complete_pass.astype(int).to_numpy()
    band = np.where(t.air_yards >= t.yardline_100, len(BANDS) + 1 + np.searchsorted(END_ZONE_BANDS, yards, side="right"), np.searchsorted(BANDS, yards, side="right"))
    where = (band, t.pass_location.map(SIDES.index).to_numpy(), t.man.astype(int).to_numpy(), t.pressure.astype(int).to_numpy())
    out = np.zeros((len(BANDS) + len(END_ZONE_BANDS) + 2, len(SIDES), 2, 2, 3), dtype=int)
    for i, value in enumerate((1, caught, caught * t.yards_gained.fillna(0).astype(int).to_numpy())):
        np.add.at(out, (*where, i), value)

    def cell(counts):
        return [cell(inner) for inner in counts] if isinstance(counts[0], list) else [*counts[:2], round(counts[2] / max(counts[1], 1), 1)]

    return {"bands": BANDS, "endZoneBands": END_ZONE_BANDS, "throws": cell(out.tolist())}


def records(passes: pd.DataFrame) -> Dict[tuple, list]:
    """Every passer's season, at each depth: his throws, how many were caught, his touchdowns and his picks. As in official figures, but without spikes."""
    thrown = passes[(passes.pass_attempt == 1) & (passes.sack == 0) & passes.air_yards.notna()]
    out: Dict[tuple, list] = {}
    for (season, passer, band), own in thrown.groupby(["season", "passer_player_id", np.searchsorted(PASSER_BANDS, thrown.air_yards, side="right")]):
        counts = [len(own), *(int(own[what].sum()) for what in ("complete_pass", "pass_touchdown", "interception"))]
        out.setdefault((season, passer), [[0] * 4 for _ in range(len(PASSER_BANDS) + 1)])[band] = counts
    return out


def habits(passes: pd.DataFrame) -> Dict[str, Dict[str, List[int]]]:
    """On how many of a hundred passes each defense played each of the COVERAGES, season by season. "NFL" is all defenses together."""
    known = passes[passes.defense_coverage_type.isin(COVERAGES)]

    def shares(own: pd.DataFrame) -> List[int]:
        return [round(100 * float((own.defense_coverage_type == name).mean())) for name in COVERAGES]

    return {str(season): {"NFL": shares(league), **{team: shares(own) for team, own in league.groupby("defteam")}} for season, league in known.groupby("season")}


def averages(throws: pd.DataFrame, ngs: pd.DataFrame) -> pd.DataFrame:
    """Every receiver's season: his Next Gen Stats averages, and how often he was thrown to against man coverage."""
    season = ngs[ngs.week == 0].drop_duplicates(["season", "player_gsis_id"]).set_index(["season", "player_gsis_id"])
    aimed = throws[throws.week <= 18].groupby(["season", "receiver_player_id"]).man.mean()
    season = season[["avg_separation", "avg_intended_air_yards", "targets"]].join(aimed.rename_axis(season.index.names), how="inner")
    return season.rename(columns={"avg_separation": "separation", "avg_intended_air_yards": "airYards", "man": "manShare"}).sort_index()


def fit_separation(throws: pd.DataFrame, ngs: pd.DataFrame, receivers: pd.DataFrame) -> dict:
    """How a receiver's space changes with the depth and with man coverage, from his weeks against his own season.

    Next Gen Stats only publishes averages. So this shows how his average moves in weeks when he is thrown to differently, not what
    happens on one throw, which is far more random. It is good enough to place a defender in a simulation, and is used for nothing else.
    """
    parts = ["behind", "short", "deep", "man"]
    yards = throws.air_yards
    throws = throws.assign(behind=yards.clip(upper=0), short=yards.clip(0, 10), deep=(yards - 10).clip(lower=0))
    keys = ["season", "week", "player_gsis_id"]
    weeks = ngs[ngs.week > 0].drop_duplicates(keys).set_index(keys)[["avg_separation", "targets"]]
    weeks = weeks.join(throws.groupby(["season", "week", "receiver_player_id"])[parts].mean().rename_axis(keys), how="inner").dropna().sort_index()
    season = weeks.index.get_level_values("season").to_numpy()
    who = [season, weeks.index.get_level_values("player_gsis_id")]
    size = weeks.pop("targets")
    off = weeks - weeks.mul(size, axis=0).groupby(who).transform("sum").div(size.groupby(who).transform("sum"), axis=0)
    x, y, root = off[parts].to_numpy(), off.avg_separation.to_numpy(), np.sqrt(size.to_numpy())

    def solve(k: np.ndarray) -> np.ndarray:
        return np.linalg.lstsq(x[k] * root[k, None], y[k] * root[k], rcond=None)[0]

    left = np.zeros(len(y))
    for year in sorted(set(season)):
        left[season == year] = y[season == year] - x[season == year] @ solve(season != year)
    miss, without = (float(np.sqrt(np.average(gap ** 2, weights=size))) for gap in (left, y))
    slopes = solve(np.ones(len(y), dtype=bool))

    # What the depth does to his usual throws isn't in his averages, but follows closely from his average depth.
    curve = (throws[parts[:3]] @ slopes[:3]).groupby([throws.season, throws.receiver_player_id]).mean().rename_axis(receivers.index.names)
    slope, start = np.polyfit(receivers.airYards, curve.reindex(receivers.index), 1)
    league = receivers[["separation", "airYards", "manShare"]].mul(receivers.targets, axis=0).sum() / receivers.targets.sum()
    return {**{part: round(float(value), 4) for part, value in zip(parts, slopes)}, "usual": [round(float(start), 4), round(float(slope), 4)],
            "league": league.round(2).to_dict(),
            "test": {"weeks": len(y), "explained": round(100 * (1 - miss ** 2 / without ** 2), 1), "miss": round(miss, 2), "missWithout": round(without, 2)}}


def same_man(name: str, short: str) -> bool:
    """Whether "Amon-Ra St. Brown" is the "A.St. Brown" of play-by-play. First names differ too often to be of use, so only the last ones count."""
    def last(text: str) -> str:
        letters = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
        return re.sub(r"[^a-z]", "", re.sub(r" (jr\.?|sr\.?|ii|iii|iv|v)$", "", letters.strip()))

    end = last(short.partition(".")[2])
    return bool(end) and last(name).endswith(end)


def men(row, side: str) -> List[dict]:
    lists = (getattr(row, f"{side}_{what}").split(";") for what in ("names", "positions", "numbers"))
    return [{"name": name, "pos": pos, "number": int(number) if number.isdigit() else None} for name, pos, number in zip(*lists)]


def as_setup(row) -> dict:
    return {"route": row.route, "airYards": int(row.air_yards), "side": row.pass_location, "coverage": row.defense_coverage_type,
            "rushers": int(min(max(row.number_of_pass_rushers, 3), 7)), "pressure": bool(row.pressure), "timeToThrow": round(float(row.time_to_throw), 1)}


def as_situation(row) -> dict:
    return {"down": int(row.down), "toGo": int(row.ydstogo), "yardsToEndZone": int(row.yardline_100),
            "outOfPocket": bool(row.is_qb_out_of_pocket), "playAction": bool(row.is_play_action)}


def as_play(row, receivers: pd.DataFrame, passers: Dict[tuple, list], line: Line) -> Optional[dict]:
    """A throw as the page wants it (Play in types.ts), or None if the lists of players don't fit it."""
    sides = {side: men(row, side) for side in ("offense", "defense")}
    ids, others = row.offense_players.split(";"), row.defense_players.split(";")
    if any(len(side) != 11 or not all(man["name"] and man["pos"] for man in side) for side in sides.values()) or not len(set(ids)) == len(set(others)) == 11:
        return None
    if row.passer_player_id not in ids or row.receiver_player_id not in ids:
        return None
    passer, target = ids.index(row.passer_player_id), ids.index(row.receiver_player_id)
    thrower, catcher = sides["offense"][passer], sides["offense"][target]
    if thrower["pos"] != "QB" or catcher["pos"] not in ("WR", "TE", "RB", "FB"):
        return None
    if not same_man(thrower["name"], row.passer_player_name) or not same_man(catcher["name"], row.receiver_player_name):
        return None
    intercepted = bool(row.interception)
    interceptor = others.index(row.interception_player_id) if intercepted and row.interception_player_id in others else None
    if intercepted and (interceptor is None or not same_man(sides["defense"][interceptor]["name"], row.interception_player_name)):
        return None
    ours, theirs = ([line.get((row.season, row.week, man), Known()) for man in team] for team in (ids, others))
    backfield, box = (None if pd.isna(counted) else int(counted) for counted in (row.n_offense_backfield, row.defenders_in_box))
    roles = offense_roles([man["pos"] for man in sides["offense"]], ours, passer, target, backfield)
    if not roles:
        return None
    roles += defense_roles([man["pos"] for man in sides["defense"]], theirs)
    for man, role in zip([*sides["offense"], *sides["defense"]], roles):
        man["role"] = role
    season = (row.season, row.receiver_player_id)
    receiver = receivers.loc[season] if season in receivers.index else None
    complete = bool(row.complete_pass)
    return {
        "id": f"{row.game_id}-{int(row.play_id)}", "season": int(row.season), "week": int(row.week), "offense": row.posteam, "defense": row.defteam,
        "home": row.home_team, "quarter": int(row.qtr), "clock": row.time, "score": [int(row.posteam_score), int(row.defteam_score)],
        "formation": row.offense_formation, "box": box, "attackers": sides["offense"], "defenders": sides["defense"],
        "passer": passer, "target": target,
        "setup": as_setup(row), "situation": as_situation(row),
        "result": {"complete": complete, "yards": int(row.yards_gained) if complete else 0, "touchdown": complete and bool(row.pass_touchdown),
                   "intercepted": intercepted, "interceptor": interceptor, "returned": intercepted and row.return_touchdown == 1 and row.td_team == row.defteam,
                   "before": round(100 * float(row.wp), 1), "swing": round(100 * float(row.wpa), 1)},
        # Who only threw in the playoffs has no regular season.
        "passing": passers.get((row.season, row.passer_player_id), [[0] * 4] * 3),
        "receiver": None if receiver is None else {
            "separation": round(float(receiver.separation), 1), "airYards": round(float(receiver.airYards), 1), "manShare": round(float(receiver.manShare), 2)},
    }


def pick_plays(throws: pd.DataFrame, depths: Dict[str, dict], receivers: pd.DataFrame, passers: Dict[tuple, list], line: Line) -> List[dict]:
    """Each offense's throws that moved its chance to win the most, up or down. Some always went wrong, and no man or game takes over the list."""
    low, high = (throws.route.map(lambda route: depths[route][end]) for end in ("from", "to"))
    plain = (throws.play_type == "pass") & (throws.penalty != 1) & (throws.fumble != 1) & (throws.lateral_reception != 1) & ~throws.is_trick_play
    fits = throws.offense_formation.isin(FORMATIONS) & throws.number_of_pass_rushers.between(3, 7) & throws.time_to_throw.between(0.7, 8)
    fits &= throws.air_yards.between(low, high)
    lists = [f"{side}_{what}" for side in ("offense", "defense") for what in ("players", "names", "positions", "numbers")]
    whole = throws[["wp", "wpa", "time", "posteam_score", "defteam_score", "yards_gained", "passer_player_name", "receiver_player_name", *lists]].notna().all(axis=1)
    # A first down that still cost the offense was about the clock or something else that the page can't explain.
    whole &= ~((throws.complete_pass == 1) & (throws.yards_gained >= throws.ydstogo) & (throws.wpa < 0))
    order = throws[plain & fits & whole].assign(size=lambda t: t.wpa.abs())
    order = order.sort_values(["posteam", "size", "game_id", "play_id"], ascending=[True, False, True, True], kind="stable")
    out = []
    for _, group in order.groupby("posteam", sort=True):
        chosen: List[tuple] = []

        def add(rows, until: int) -> None:
            for row in rows:
                if len(chosen) >= until:
                    return
                near = [other for other, _ in chosen]
                if any(row.Index == other.Index for other in near) or sum(row.receiver_player_id == other.receiver_player_id for other in near) >= 3:
                    continue
                if sum(row.game_id == other.game_id for other in near) >= 2 or sum(row.route == other.route for other in near) >= 4:
                    continue
                play = as_play(row, receivers, passers, line)
                if play:
                    chosen.append((row, play))

        add(group[group.complete_pass == 0].itertuples(), MISSES)
        add(group.itertuples(), PLAYS)
        out += [play for row, play in sorted(chosen, key=lambda pair: -pair[0].size)]
    return out


def checks(throws: pd.DataFrame, weights: Tuple[pd.Series, pd.Series], depths: Dict[str, dict]) -> List[dict]:
    """Setups with the chances worked out here, to test that the page works them out the same way: real ones, and made up ones at every edge."""
    real = throws.iloc[np.linspace(0, len(throws) - 1, 21).astype(int)]
    # The lists have different lengths, so that everything meets everything else.
    goals, times, downs = [99, 1, 40, 3, 20, 7, 60, 21, 4, 12, 90], [0.7, 8, 2.6, 4, 1, 4.1, 6, 3.3], [(1, 10), (2, 3), (3, 15), (4, 1), (2, 30)]
    rows = [{
        "route": route, "air_yards": min(depths[route][end], goals[i % 11]), "pass_location": SIDES[i % 3], "defense_coverage_type": COVERAGES[(i + i // 8) % 8],
        "number_of_pass_rushers": 3 + i % 5, "pressure": float(i // 2 % 2), "time_to_throw": times[(i + i // 8) % 8], "yardline_100": goals[i % 11],
        "down": downs[i % 5][0], "ydstogo": min(downs[i % 5][1], goals[i % 11]), "is_qb_out_of_pocket": i % 3 == 0, "is_play_action": i % 4 == 0,
    } for i, (end, route) in enumerate((end, route) for end in ("from", "far", "to") for route in ROUTES)]
    rows = pd.concat([real, pd.DataFrame(rows)], ignore_index=True)
    # As the page has them, which is rounded.
    rows = rows.assign(time_to_throw=rows.time_to_throw.round(1), number_of_pass_rushers=rows.number_of_pass_rushers.clip(3, 7))
    said = chances(weights, table(features(rows, depths)))
    return [{"setup": as_setup(row), "situation": as_situation(row), "chance": round(float(caught), 6), "picked": round(float(picked), 6)}
            for row, caught, picked in zip(rows.itertuples(), said.caught, said.picked)]


def write(path: Path, content, deep: int = 1) -> None:
    """Small, but with a line for each entry down to this level, so that a change can be read."""
    def text(value, level: int) -> str:
        entries = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
        if not level or not any(isinstance(entry, (dict, list)) for entry in entries):
            return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
        rows = [text(entry, level - 1) for entry in entries]
        if isinstance(value, dict):
            return "{\n" + ",\n".join(f"{json.dumps(key)}:{row}" for key, row in zip(value, rows)) + "\n}"
        return "[\n" + ",\n".join(rows) + "\n]"

    path.write_text(text(content, deep) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path(".simulator-cache"), help="folder for the downloads, kept between runs")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    throws, passes, ngs, line = load(args.cache)
    depths = route_depths(throws)
    groups = features(throws, depths)
    x = table(groups)
    tested = accuracy(throws, *held_out(throws, x))
    weights, pick_weights = (part.round(5) for part in fit_both(throws, x))
    receivers, passers = averages(throws, ngs), records(passes)
    space = fit_separation(throws, ngs, receivers)
    catches = predict(weights, x[throws.complete_pass == 1])

    OUT.mkdir(parents=True, exist_ok=True)
    write(OUT / "model.json", {
        "seasons": SEASONS[::-1], "knots": KNOTS, "routes": depths, "constant": float(weights["constant"]),
        # `average` is what the group adds to the average throw.
        "groups": {name: {"average": round(float((group @ weights[group.columns]).mean()), 5), "weights": weights[group.columns].to_dict()}
                   for name, group in groups.items()},
        "real": real_throws(throws), "separation": space, "accuracy": tested,
        "picked": {"constant": float(pick_weights["constant"]), "weights": pick_weights[x.columns].to_dict()},
        # The chance that each hundredth of all catches stayed under, to say how hard one was.
        "catches": [round(100 * float(chance), 1) for chance in np.quantile(catches, np.arange(1, 100) / 100)],
        "coverages": habits(passes),
        "rates": {"caught": round(float(throws.complete_pass.mean()), 5), "picked": round(float(throws.interception.mean()), 5)},
    }, deep=3)
    write(OUT / "checks.json", checks(throws, (weights, pick_weights), depths))
    for season in SEASONS:
        plays = pick_plays(throws[throws.season == season], depths, receivers, passers, line)
        write(OUT / f"plays-{season}.json", plays)
        print(f"{season}: {len(plays)} plays")
    print(json.dumps({"accuracy": tested, "separation": space}, indent=1))
    print("If the plays or the chances changed, deal the rounds of the guessing game again: npm run deal, in web/")


if __name__ == "__main__":
    main()
