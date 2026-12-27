"""Makes the question sets of Go Long, the daily game: python scripts/build_go_long.py [--cache FOLDER]

It downloads player stats, Next Gen Stats and rosters since 2016 from nflverse, and writes web/src/goLong/data.
Run it again when a season ends. The sets are made in a fixed order, so do that between days, not twice in one.
"""
import argparse
import json
import random
import shutil
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Set

import httpx
import pandas as pd

SOURCE = "https://github.com/nflverse/nflverse-data/releases/download"
OUT = Path(__file__).resolve().parents[1] / "web" / "src" / "goLong" / "data"
FIRST = 2016
DAYS = 60
# Next Gen Stats, whole-league and one-team questions in a day.
MIX = {"ngs": 3, "league": 4, "team": 3}

TEAMS = {
    "ARI": "the Cardinals", "ATL": "the Falcons", "BAL": "the Ravens", "BUF": "the Bills", "CAR": "the Panthers",
    "CHI": "the Bears", "CIN": "the Bengals", "CLE": "the Browns", "DAL": "the Cowboys", "DEN": "the Broncos",
    "DET": "the Lions", "GB": "the Packers", "HOU": "the Texans", "IND": "the Colts", "JAX": "the Jaguars",
    "KC": "the Chiefs", "LA": "the Rams", "LAC": "the Chargers", "LV": "the Raiders", "MIA": "the Dolphins",
    "MIN": "the Vikings", "NE": "the Patriots", "NO": "the Saints", "NYG": "the Giants", "NYJ": "the Jets",
    "PHI": "the Eagles", "PIT": "the Steelers", "SEA": "the Seahawks", "SF": "the 49ers", "TB": "the Buccaneers",
    "TEN": "the Titans", "WAS": "Washington",
}

# Their best years were before the data starts, or they are better known than their numbers say.
HOUSEHOLD_NAMES = {
    "Tom Brady", "Drew Brees", "Aaron Rodgers", "Andrew Luck", "Rob Gronkowski", "J.J. Watt", "Cam Newton",
    "Ben Roethlisberger", "Philip Rivers", "Eli Manning", "Matt Ryan", "Jimmy Graham", "Von Miller", "Aaron Donald",
    "Greg Olsen", "Adrian Peterson", "Saquon Barkley", "Lamar Jackson", "Todd Gurley", "Ezekiel Elliott",
    "Le'Veon Bell", "Antonio Brown", "Julio Jones", "Odell Beckham Jr.", "Larry Fitzgerald", "Richard Sherman",
    "Colin Kaepernick", "Marshawn Lynch", "Johnny Manziel", "Tim Tebow", "Travis Hunter", "Jason Witten",
}
# They died young. Their names are right answers, but the game never holds them up as forgotten.
REMEMBERED = {
    "Rondale Moore", "Demaryius Thomas", "Dwayne Haskins", "Vincent Jackson", "Ronnie Hillman", "Doug Martin",
    "Jaylon Ferguson", "Jeff Gladney", "Marshawn Kneeland",
}


@dataclass
class Question:
    kind: str
    stat: str  # Two questions about the same one are kept apart.
    text: str
    unit: List[str]  # For one, and for any other number.
    rows: pd.DataFrame  # player_id, season, v
    bar: float
    decimals: int = 0
    under: bool = False
    since: int = FIRST

    def right(self) -> pd.Series:
        return self.rows.v < self.bar if self.under else self.rows.v >= self.bar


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


def load(cache: Path, last: int):
    seasons = range(FIRST, last + 1)
    weeks = pd.concat(
        (pd.read_parquet(read(cache, "stats_player", f"stats_player_week_{y}.parquet")) for y in seasons), ignore_index=True)
    weeks = weeks[weeks.season_type == "REG"].sort_values(["season", "week"])
    columns = ["season", "gsis_id", "position", "status"]
    rosters = pd.concat(pd.read_csv(read(cache, "rosters", f"roster_{y}.csv"), usecols=columns, low_memory=False) for y in seasons)
    ngs = {}
    for kind in ("passing", "rushing", "receiving"):
        table = pd.read_parquet(read(cache, "nextgen_stats", f"ngs_{kind}.parquet"))
        ngs[kind] = table[(table.season_type == "REG") & (table.week == 0) & table.season.between(FIRST, last)].rename(
            columns={"player_gsis_id": "player_id"})
    return weeks, rosters, ngs


def season_position(weeks: pd.DataFrame, rosters: pd.DataFrame) -> pd.Series:
    """The position a player had that season. The weekly stats give everyone the last one he played."""
    listed = rosters.dropna(subset=["gsis_id"]).drop_duplicates(["gsis_id", "season"], keep="last")
    listed = listed.set_index(["gsis_id", "season"]).position
    keys = pd.MultiIndex.from_frame(weeks[["player_id", "season"]])
    return pd.Series(listed.reindex(keys).to_numpy(), index=weeks.index).fillna(weeks.position)


def make_questions(weeks: pd.DataFrame, ngs: Dict[str, pd.DataFrame]) -> List[Question]:
    numbers = {
        "pass_yards": "passing_yards", "pass_tds": "passing_tds", "thrown_ints": "passing_interceptions", "sacked": "sacks_suffered",
        "rush_yards": "rushing_yards", "rush_tds": "rushing_tds", "catches": "receptions", "rec_yards": "receiving_yards",
        "rec_tds": "receiving_tds", "sacks": "def_sacks", "ints": "def_interceptions", "forced": "def_fumbles_forced",
        "defended": "def_pass_defended", "fg": "fg_made", "fg50": "fg_long_made", "kick_yards": "kickoff_return_yards",
    }
    weeks = weeks.assign(fg_long_made=weeks.fg_made_50_59.fillna(0) + weeks.fg_made_60_.fillna(0))
    games = weeks.rename(columns={old: new for new, old in numbers.items()})
    seasons = games.groupby(["player_id", "season", "pos"], as_index=False)[list(numbers)].sum()
    by_team = games.groupby(["player_id", "season", "pos", "team"], as_index=False)[list(numbers)].sum()

    def rows(table, stat, positions):
        chosen = table[table.pos.isin(positions)] if positions else table
        return chosen[["player_id", "season", stat]].rename(columns={stat: "v"})

    out: List[Question] = []

    def league(stat, positions, bars, text, one, many, table=seasons):
        where = "game" if table is games else "season"
        for bar in bars:
            out.append(Question("league", f"{where} {stat} {positions}", text.format(f"{bar:,}"), [one, many], rows(table, stat, positions), bar,
                                1 if stat == "sacks" else 0))

    qb, rb, wr, te, k = ["QB"], ["RB"], ["WR"], ["TE"], ["K"]
    league("rush_yards", rb, (800, 1000, 1200), "A running back who ran for {} yards in a season", "rushing yard", "rushing yards")
    league("rush_tds", rb, (8, 10, 12), "A running back who ran for {} touchdowns in a season", "rushing touchdown", "rushing touchdowns")
    league("catches", rb, (50, 60, 70), "A running back who caught {} passes in a season", "catch", "catches")
    league("rec_yards", rb, (400, 500), "A running back who had {} receiving yards in a season", "receiving yard", "receiving yards")
    league("pass_yards", qb, (4000, 4300), "A quarterback who threw for {} yards in a season", "passing yard", "passing yards")
    league("pass_tds", qb, (25, 30), "A quarterback who threw {} touchdowns in a season", "touchdown pass", "touchdown passes")
    league("thrown_ints", qb, (14, 16), "A quarterback who threw {} interceptions in a season", "interception", "interceptions")
    league("sacked", qb, (40, 45), "A quarterback who was sacked {} times in a season", "sack taken", "sacks taken")
    league("rush_yards", qb, (300, 400), "A quarterback who ran for {} yards in a season", "rushing yard", "rushing yards")
    league("rush_tds", qb, (5, 6), "A quarterback who ran for {} touchdowns in a season", "rushing touchdown", "rushing touchdowns")
    league("rec_yards", wr, (1100, 1200, 1300), "A wide receiver who had {} receiving yards in a season", "receiving yard", "receiving yards")
    league("rec_tds", wr, (9, 10), "A wide receiver who caught {} touchdowns in a season", "touchdown catch", "touchdown catches")
    league("catches", wr, (90, 100), "A wide receiver who caught {} passes in a season", "catch", "catches")
    league("rec_yards", te, (600, 700, 800), "A tight end who had {} receiving yards in a season", "receiving yard", "receiving yards")
    league("rec_tds", te, (6, 7, 8), "A tight end who caught {} touchdowns in a season", "touchdown catch", "touchdown catches")
    league("catches", te, (60, 70), "A tight end who caught {} passes in a season", "catch", "catches")
    league("sacks", None, (11, 12, 13), "A defender who had {} sacks in a season", "sack", "sacks")
    league("ints", None, (5, 6), "A defender who had {} interceptions in a season", "interception", "interceptions")
    league("forced", None, (4, 5), "A defender who forced {} fumbles in a season", "forced fumble", "forced fumbles")
    league("defended", None, (17, 19), "A defender who broke up {} passes in a season", "pass broken up", "passes broken up")
    league("fg", k, (30, 33), "A kicker who made {} field goals in a season", "field goal", "field goals")
    league("fg50", k, (6, 7), "A kicker who made {} field goals from 50 yards or longer in a season", "field goal from 50 or longer",
           "field goals from 50 or longer")
    league("kick_yards", None, (800, 1000), "A player who had {} kickoff return yards in a season", "return yard", "return yards")
    game = " in one game"
    league("rush_yards", rb, (170, 190), "A running back who ran for {} yards in one game", "rushing yard" + game, "rushing yards" + game, games)
    league("rush_tds", None, (3, 4), "A player who ran for {} touchdowns in one game", "rushing touchdown" + game, "rushing touchdowns" + game, games)
    league("rec_yards", None, (190, 200), "A player who had {} receiving yards in one game", "receiving yard" + game, "receiving yards" + game, games)
    league("rec_tds", None, (3,), "A player who caught {} touchdowns in one game", "touchdown catch" + game, "touchdown catches" + game, games)
    league("catches", None, (13, 14), "A player who caught {} passes in one game", "catch" + game, "catches" + game, games)
    league("pass_yards", qb, (420, 450), "A quarterback who threw for {} yards in one game", "passing yard" + game, "passing yards" + game, games)
    league("pass_tds", qb, (5,), "A quarterback who threw {} touchdowns in one game", "touchdown pass" + game, "touchdown passes" + game, games)
    league("sacks", None, (4,), "A defender who had {} sacks in one game", "sack" + game, "sacks" + game, games)
    league("ints", None, (3,), "A defender who had {} interceptions in one game", "interception" + game, "interceptions" + game, games)
    league("fg", k, (6,), "A kicker who made {} field goals in one game", "field goal" + game, "field goals" + game, games)

    def tracked(kind, column, bars, text, one, many, decimals=1, under=False, since=FIRST, positions=None):
        table = ngs[kind].dropna(subset=[column])
        if positions:
            table = table[table.player_position.isin(positions)]
        for bar in bars:
            out.append(Question("ngs", column, text.format(bar), [one, many], table[["player_id", "season", column]].rename(columns={column: "v"}),
                                bar, decimals, under, since))

    tracked("passing", "max_completed_air_distance", (58, 60), "A quarterback who completed a pass that flew {} yards in the air", "yard in the air", "yards in the air")
    tracked("passing", "avg_time_to_throw", (2.5, 2.55), "A quarterback who got rid of the ball in under {} seconds on average, for a season",
            "second to throw", "seconds to throw", 2, True)
    tracked("passing", "avg_time_to_throw", (2.95, 3.0), "A quarterback who held the ball {} seconds before throwing, on average, for a season",
            "second to throw", "seconds to throw", 2)
    tracked("passing", "aggressiveness", (19, 20), "A quarterback who threw {}% of his passes into tight coverage in a season",
            "% into tight coverage", "% into tight coverage")
    tracked("passing", "completion_percentage_above_expectation", (3, 4), "A quarterback who completed {}% more passes than expected in a season",
            "% more than expected", "% more than expected")
    tracked("passing", "avg_intended_air_yards", (9, 9.5), "A quarterback whose average throw went {} yards downfield in a season",
            "yard downfield per throw", "yards downfield per throw")
    tracked("rushing", "rush_yards_over_expected", (150, 200), "A running back who gained {} more yards than expected in a season",
            "yard over expected", "yards over expected", 0, since=2018, positions=rb)
    tracked("rushing", "rush_yards_over_expected_per_att", (0.6, 0.8), "A running back who gained {} more yards per run than expected in a season",
            "yard over expected per run", "yards over expected per run", 2, since=2018, positions=rb)
    tracked("rushing", "percent_attempts_gte_eight_defenders", (35, 38), "A running back who faced eight or more defenders near the line on {}% of his runs in a season",
            "% of runs against eight or more", "% of runs against eight or more", positions=rb)
    tracked("rushing", "avg_time_to_los", (2.95, 3.0), "A running back who took {} seconds to reach the line, on average, for a season",
            "second to the line", "seconds to the line", 2, positions=rb)
    tracked("receiving", "avg_yac", (7, 8), "A receiver or tight end who averaged {} yards after the catch in a season",
            "yard after each catch", "yards after each catch")
    tracked("receiving", "avg_separation", (3.8, 4), "A receiver or tight end who averaged {} yards of space from his defender in a season",
            "yard of space", "yards of space")
    tracked("receiving", "avg_cushion", (7.5, 7.8), "A receiver or tight end whose defender lined up {} yards off him, on average, for a season",
            "yard of cushion", "yards of cushion")
    tracked("receiving", "avg_intended_air_yards", (15, 16), "A receiver whose average target was {} yards downfield in a season",
            "yard downfield per target", "yards downfield per target")
    tracked("receiving", "percent_share_of_intended_air_yards", (42, 45), "A receiver who had {}% of his team's throwing distance aimed at him in a season",
            "% of his team's throwing distance", "% of his team's throwing distance")
    tracked("receiving", "catch_percentage", (78, 80), "A receiver or tight end who caught {}% of the passes thrown to him in a season",
            "% caught", "% caught")

    for code, team in TEAMS.items():
        mine = by_team[by_team.team == code]
        for stat, positions, bar, text, one, many in (
            ("pass_tds", qb, 1, "A quarterback who threw a touchdown pass for {}", "touchdown pass", "touchdown passes"),
            ("rush_tds", rb, 1, "A running back who ran for a touchdown for {}", "rushing touchdown", "rushing touchdowns"),
            ("rec_tds", None, 4, "A player who caught 4 touchdowns in a season for {}", "touchdown catch", "touchdown catches"),
            ("sacks", None, 5, "A defender who had 5 sacks in a season for {}", "sack", "sacks"),
            ("ints", None, 3, "A defender who had 3 interceptions in a season for {}", "interception", "interceptions"),
        ):
            out.append(Question("team", f"{stat} {code}", text.format(team), [f"{one} for {team}", f"{many} for {team}"],
                                rows(mine, stat, positions), bar, 1 if stat == "sacks" else 0))
    return out


def fame(weeks: pd.DataFrame, names: pd.Series, last: int) -> pd.Series:
    """How likely people are to think of him: what he produced, most of all lately. An estimate, not what people answer."""
    points = weeks.fantasy_points_ppr.fillna(0) + 12 * (weeks.def_sacks.fillna(0) + weeks.def_interceptions.fillna(0)) + 2 * weeks.fg_made.fillna(0)
    total = points.groupby(weeks.player_id).sum()
    lately = points[weeks.season >= last - 1].groupby(weeks.player_id).sum().reindex(total.index).fillna(0)
    known = total + 4 * lately
    household = known.index.map(names).isin(HOUSEHOLD_NAMES)
    return known.where(~household, known * 2.2 + 400)


def score(question: Question, known: pd.Series, names: pd.Series, active: Set[str]) -> Optional[dict]:
    """The distance of every right answer, 0 to 4, and how close everyone else came. None if it wouldn't be a fair question."""
    question.rows = question.rows[question.rows.player_id.isin(known.index)]
    hits = question.rows[question.right()]
    times = hits.groupby("player_id").season.nunique()
    order = (known.reindex(times.index) * times ** 0.5).sort_values(ascending=False, kind="stable").index.tolist()
    n = len(order)
    if not (8 if question.kind == "team" else 12) <= n <= 75:
        return None
    # Only a player who is out of the league can be a Hail Mary, and only if he is among the least known.
    late = n * (0.5 if question.kind == "team" else 0.7)
    gone = [p for i, p in enumerate(order) if i >= late and p not in active and names[p] not in REMEMBERED]
    if not gone:
        return None
    longest = set(gone[-max(1, round(n * 0.1)):])
    tiers = {}
    for i, player in enumerate(order):
        place = (i + 0.5) / n
        tier = 0 if place < 0.22 else 1 if place < 0.47 else 2 if place < 0.72 or names[player] in REMEMBERED else 3
        tiers[player] = 4 if player in longest else tier

    step = 10 ** -question.decimals
    best = question.rows.sort_values(["v", "season"], ascending=[question.under, True], kind="stable").drop_duplicates("player_id")
    values = {}
    for player, season, value in best[["player_id", "season", "v"]].itertuples(index=False):
        shown = round(float(value), question.decimals)
        # Rounding must not make a miss look like a right answer, or the other way round.
        if player in tiers and question.under and shown >= question.bar:
            shown = round(question.bar - step, question.decimals)
        elif player not in tiers and not question.under and shown >= question.bar:
            shown = round(question.bar - step, question.decimals)
        elif player not in tiers and question.under and shown < question.bar:
            shown = question.bar
        near = shown <= question.bar * 1.3 if question.under else shown >= question.bar * 0.5
        if player in tiers or near:
            values[player] = [int(shown) if shown == int(shown) else shown, int(season)]
    return {"values": values, "tiers": tiers}


def make_days(questions: List[Question], count: int) -> List[List[int]]:
    """Every question of a kind comes up once before any comes back, and never two about the same stat in a day."""
    dice = random.Random(2016)
    piles: Dict[str, List[int]] = {}

    def draw(kind: str, taken: List[int]) -> int:
        used = {questions[i].stat for i in taken}
        # Two about the same team, or two about sacks, would feel like the same question too.
        words = {word for stat in used for word in stat.split()} - {"season", "game"}
        for _ in range(3):
            pile = piles.setdefault(kind, [])
            for strict in (True, False):
                for i in pile:
                    stat = questions[i].stat
                    if stat in used or i in taken or (strict and words & set(stat.split())):
                        continue
                    pile.remove(i)
                    return i
            fresh = [i for i, q in enumerate(questions) if q.kind == kind and i not in pile]
            dice.shuffle(fresh)
            pile.extend(fresh)
        raise RuntimeError(f"Not enough different {kind} questions")

    days = []
    for _ in range(count):
        day: List[int] = []
        for kind in ("league", "team", "ngs", "league", "team", "ngs", "league", "team", "ngs", "league"):
            day.append(draw(kind, day))
        assert {kind: sum(questions[i].kind == kind for i in day) for kind in MIX} == MIX
        days.append(day)
    return days


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path(".go-long-cache"), help="folder for the downloads, kept between runs")
    parser.add_argument("--last", type=int, default=None, help="last season to include")
    args = parser.parse_args()
    today = datetime.now(timezone.utc)
    last = args.last or (today.year if today.month >= 9 else today.year - 1)
    args.cache.mkdir(parents=True, exist_ok=True)

    weeks, rosters, ngs = load(args.cache, last)
    weeks["pos"] = season_position(weeks, rosters)
    people = weeks.drop_duplicates("player_id", keep="last").set_index("player_id")
    names = people.player_display_name
    known = fame(weeks, names, last)
    listed = rosters[(rosters.season == last) & (rosters.status != "RET")].gsis_id.dropna()
    active = set(weeks[weeks.season >= last - 1].player_id) | set(listed)

    questions, scored = [], []
    for question in make_questions(weeks, ngs):
        result = score(question, known, names, active)
        if result:
            questions.append(question)
            scored.append(result)
    days = make_days(questions, DAYS)

    # Best known first, so the list under the box starts with whom people most likely mean.
    used = {player for result in scored for player in result["values"]}
    order = known.sort_values(ascending=False, kind="stable").index
    pool = [p for i, p in enumerate(order) if i < 2500 or p in used]
    number = {player: i for i, player in enumerate(pool)}

    shutil.rmtree(OUT, ignore_errors=True)
    (OUT / "days").mkdir(parents=True)

    def write(path: Path, content) -> None:
        path.write_text(json.dumps(content, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")

    write(OUT / "players.json", [[names[p], people.pos[p]] for p in pool])
    for d, day in enumerate(days, 1):
        write(OUT / "days" / f"{d}.json", [{
            "text": questions[i].text, "unit": questions[i].unit, "ngs": questions[i].kind == "ngs", "since": questions[i].since, "last": last,
            "best": {number[p]: v for p, v in scored[i]["values"].items()},
            "tiers": {number[p]: t for p, t in scored[i]["tiers"].items()},
        } for i in day])
    through = int(weeks[weeks.season == last].week.max())
    write(OUT / "about.json", {"days": DAYS, "last": last, "week": through})
    kinds = {kind: sum(q.kind == kind for q in questions) for kind in MIX}
    print(f"{DAYS} days from {len(questions)} questions {kinds}, {len(pool)} players, through week {through} of {last}")


if __name__ == "__main__":
    main()
