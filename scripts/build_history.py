"""Makes the finished seasons of the History page: python scripts/build_history.py [--cache FOLDER] [--through SEASON]

It downloads the schedule, box scores, play-by-play and Next Gen Stats since 1999 from nflverse, about 560 MB, and writes
web/src/history/data. Run it again after a Super Bowl. The same downloads always give the same files.
"""
import argparse
import gzip
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web" / "src" / "history" / "data"
FIRST = 1999

sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
os.environ.setdefault("DATABASE_URL", "sqlite://")  # the app's code asks for one, but nothing here uses it

from build_go_long import read  # noqa: E402
from src.fantasy.sources import STATS  # noqa: E402
from src.ingestion import history, team_stats  # noqa: E402

BOX_SCORES = ["player_id", "player_display_name", "position", "season", "week", "season_type", "team", "completions", *STATS]


def make(cache: Path, schedule: pd.DataFrame, through: int) -> Dict[str, Dict[str, Any]]:
    """Every table, packed, by its name."""
    schedule = history.tidy_schedule(schedule[schedule.season.between(FIRST, through)])
    weeks, plays = [], []
    for year in range(FIRST, through + 1):
        weeks.append(pd.read_parquet(read(cache, "stats_player", f"stats_player_week_{year}.parquet"), columns=BOX_SCORES))
        plays += team_stats.tidy(year, {
            "plays": pd.read_parquet(read(cache, "pbp", f"play_by_play_{year}.parquet"), columns=team_stats.COLUMNS["plays"]),
            "totals": pd.read_parquet(read(cache, "stats_team", f"stats_team_week_{year}.parquet"), columns=team_stats.COLUMNS["totals"]),
        })
    weeks = history.tidy_weeks(pd.concat(weeks, ignore_index=True))
    tracking = history.tidy_tracking(*(
        pd.read_parquet(read(cache, "nextgen_stats", f"ngs_{kind}.parquet")) for kind in ("passing", "rushing", "receiving")))
    players = {name: history.player_seasons(name, weeks, tracking[name]) for name in history.KINDS}
    tables = {
        "teams": history.teams(schedule, weeks, pd.DataFrame(plays)), "games": history.finished(schedule), **players,
        "players": history.people(list(players.values())),
    }
    return {name: history.pack(name, table) for name, table in tables.items()}


def text(table: Dict[str, Any]) -> str:
    """As JSON with a row on each line, so that a change is easy to see."""
    def line(value: Any) -> str:
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False)

    rows = ",\n".join(line(row) for row in table["rows"])
    return f'{{"through":{table["through"]},"columns":{line(table["columns"])},"rows":[\n{rows}\n]}}\n'


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path(".history-cache"), help="folder for the downloads, kept between runs")
    parser.add_argument("--through", type=int, help="last season to include, otherwise the last one with a finished Super Bowl")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    schedule = pd.read_parquet(read(args.cache, "schedules", "games.parquet"))
    over = schedule[(schedule.game_type == "SB") & schedule.home_score.notna()].season.max()
    through = args.through or int(over)
    for name, table in make(args.cache, schedule, through).items():
        content = text(table).encode()
        (OUT / f"{name}.json").write_bytes(content)
        print(f"{name:8} {len(table['rows']):6,} rows {len(content) / 1024:6,.0f} KB, {len(gzip.compress(content)) / 1024:4,.0f} KB compressed")
    (OUT / "about.json").write_text(json.dumps({"through": through}) + "\n", encoding="utf-8")
    print(f"Every season from {FIRST} through {through}")


if __name__ == "__main__":
    main()
