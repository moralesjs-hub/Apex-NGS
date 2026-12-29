"""Upgrades Go Long datasets to cover 1999-2026 using only verified local nflverse data.

Sources (zero network calls, zero fabricated values):
  - web/src/history/data/{players,qb,rb,wr}.json (finished seasons 1999-2025)
  - web/src/goLong/data/{players,days/*.json} (verified 2016-2026 NGS + 2026 league stats)

Every generated day set has 10 questions:
  - 3 Next Gen Stats questions (ngs=true, since 2016 or 2018, last 2026)
  - 7 All-time questions (ngs=false, since 1999, last 2025 or 2026)
"""
import json
import random
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

ROOT = Path(__file__).resolve().parents[1]
GO_LONG_DATA = ROOT / "web" / "src" / "goLong" / "data"
HISTORY_DATA = ROOT / "web" / "src" / "history" / "data"
DAYS_DIR = GO_LONG_DATA / "days"
FIRST_ALL_TIME = 1999
DAYS = 60
MIN_GAMES_RATE = 8

RATE_NGS_MARKERS = (
    "on average", "average ", "averaged ", "% ", "more yards per run", "completed ",
)


def is_rate_ngs(q: dict) -> bool:
    if not q.get("ngs"):
        return False
    text = q["text"].lower()
    if "pass that flew" in text:
        return False  # single-throw distance feat, not a season average
    return True

TEAMS = {
    "ARI": "the Cardinals", "ATL": "the Falcons", "BAL": "the Ravens", "BUF": "the Bills", "CAR": "the Panthers",
    "CHI": "the Bears", "CIN": "the Bengals", "CLE": "the Browns", "DAL": "the Cowboys", "DEN": "the Broncos",
    "DET": "the Lions", "GB": "the Packers", "HOU": "the Texans", "IND": "the Colts", "JAX": "the Jaguars",
    "KC": "the Chiefs", "LA": "the Rams", "LAC": "the Chargers", "LV": "the Raiders", "MIA": "the Dolphins",
    "MIN": "the Vikings", "NE": "the Patriots", "NO": "the Saints", "NYG": "the Giants", "NYJ": "the Jets",
    "PHI": "the Eagles", "PIT": "the Steelers", "SEA": "the Seahawks", "SF": "the 49ers", "TB": "the Buccaneers",
    "TEN": "the Titans", "WAS": "Washington",
}

HOUSEHOLD_NAMES = {
    "Tom Brady", "Peyton Manning", "Drew Brees", "Aaron Rodgers", "Brett Favre", "Kurt Warner", "Andrew Luck",
    "Rob Gronkowski", "Tony Gonzalez", "Antonio Gates", "Jason Witten", "Travis Kelce", "George Kittle",
    "Randy Moss", "Terrell Owens", "Jerry Rice", "Marvin Harrison", "Reggie Wayne", "Larry Fitzgerald",
    "Calvin Johnson", "Julio Jones", "Antonio Brown", "Odell Beckham Jr.", "DeAndre Hopkins", "Davante Adams",
    "Tyreek Hill", "Justin Jefferson", "Ja'Marr Chase", "CeeDee Lamb", "Cooper Kupp", "Steve Smith", "Andre Johnson",
    "Adrian Peterson", "LaDainian Tomlinson", "Marshall Faulk", "Edgerrin James", "Shaun Alexander", "Frank Gore",
    "Marshawn Lynch", "Derrick Henry", "Christian McCaffrey", "Saquon Barkley", "Ezekiel Elliott", "Todd Gurley",
    "Le'Veon Bell", "Matt Forte", "Jamaal Charles", "Chris Johnson", "Arian Foster", "Priest Holmes", "Ricky Williams",
    "Ben Roethlisberger", "Philip Rivers", "Eli Manning", "Matt Ryan", "Cam Newton", "Russell Wilson", "Patrick Mahomes",
    "Josh Allen", "Lamar Jackson", "Joe Burrow", "Dak Prescott", "Matthew Stafford", "Kirk Cousins", "Jared Goff",
    "Carson Palmer", "Donovan McNabb", "Michael Vick", "Steve McNair", "Rich Gannon", "Daunte Culpepper", "Tony Romo",
    "Jimmy Graham", "Greg Olsen", "Mark Andrews", "Michael Thomas", "A.J. Brown", "Mike Evans", "Stefon Diggs",
    "T.Y. Hilton", "Julian Edelman", "Wes Welker", "Hines Ward", "Chad Johnson", "Anquan Boldin", "Torry Holt",
    "Isaac Bruce", "Jamal Lewis", "Clinton Portis", "Fred Taylor", "Corey Dillon", "Tiki Barber", "Curtis Martin",
    "Warrick Dunn", "Steven Jackson", "DeMarco Murray", "LeSean McCoy", "Alvin Kamara", "Nick Chubb", "Jonathan Taylor",
}

REMEMBERED = {
    "Rondale Moore", "Demaryius Thomas", "Dwayne Haskins", "Vincent Jackson", "Ronnie Hillman", "Doug Martin",
    "Jaylon Ferguson", "Jeff Gladney", "Marshawn Kneeland", "Steve McNair", "Sean Taylor", "Korey Stringer",
    "Darrent Williams", "Chris Henry", "Gaines Adams", "Joe McKnight", "Marion Barber",
}


def load_packed(name: str) -> List[dict]:
    raw = json.loads((HISTORY_DATA / f"{name}.json").read_text(encoding="utf-8"))
    cols = raw["columns"]
    return [dict(zip(cols, row)) for row in raw["rows"]]


def main():
    about = json.loads((GO_LONG_DATA / "about.json").read_text(encoding="utf-8"))
    go_players: List[List[str]] = json.loads((GO_LONG_DATA / "players.json").read_text(encoding="utf-8"))
    existing_days = [json.loads((DAYS_DIR / f"{d}.json").read_text(encoding="utf-8")) for d in range(1, about["days"] + 1)]

    # Preserve existing player indices 0..len-1 so all NGS questions stay 100% aligned.
    name_pos_to_idx: Dict[Tuple[str, str], int] = {}
    name_to_idxs: Dict[str, List[int]] = defaultdict(list)
    for i, (name, pos) in enumerate(go_players):
        norm_pos = "RB" if pos in ("FB", "HB") else ("WR" if pos == "WR" else pos)
        name_pos_to_idx[(name.lower(), norm_pos)] = i
        name_to_idxs[name.lower()].append(i)

    # Collect history games played by (player_name_lower, season) to filter 1-7 game flukes from rate/average NGS questions.
    hist_id_to_name: Dict[str, str] = {}
    for p in json.loads((HISTORY_DATA / "players.json").read_text(encoding="utf-8"))["rows"]:
        hist_id_to_name[p[0]] = p[1].lower()
    games_played: Dict[Tuple[str, int], int] = {}
    for table_name in ("qb", "rb", "wr"):
        raw = json.loads((HISTORY_DATA / f"{table_name}.json").read_text(encoding="utf-8"))
        cols = raw["columns"]
        pid_i, yr_i, g_i = cols.index("player_id"), cols.index("season"), cols.index("games")
        for r in raw["rows"]:
            nm = hist_id_to_name.get(r[pid_i])
            if nm is not None:
                key = (nm, r[yr_i])
                games_played[key] = max(games_played.get(key, 0), r[g_i])

    # Collect existing NGS questions (unique by text) + verified 2026 rows by question text.
    ngs_pool: Dict[str, dict] = {}
    verified_2026: Dict[str, Dict[int, float]] = defaultdict(dict)
    pruned_low_games = 0
    for day in existing_days:
        for q in day:
            if q["ngs"]:
                if q["text"] in ngs_pool:
                    continue
                if is_rate_ngs(q):
                    new_best = {}
                    new_tiers = {}
                    for idx_str, (val, yr) in q["best"].items():
                        nm = go_players[int(idx_str)][0].lower()
                        gp = games_played.get((nm, yr))
                        if yr <= 2025 and gp is not None and gp < MIN_GAMES_RATE:
                            if idx_str in q["tiers"]:
                                pruned_low_games += 1
                            continue
                        new_best[idx_str] = [val, yr]
                        if idx_str in q["tiers"]:
                            new_tiers[idx_str] = q["tiers"][idx_str]
                    if len(new_tiers) >= 8 and any(t == 4 for t in new_tiers.values()):
                        q = {**q, "best": new_best, "tiers": new_tiers, "minGames": MIN_GAMES_RATE}
                    else:
                        continue
                ngs_pool[q["text"]] = q
            else:
                for idx_str, (val, yr) in q["best"].items():
                    if yr == 2026:
                        verified_2026[q["text"]][int(idx_str)] = val
    print(f"Pruned {pruned_low_games} low-game (<{MIN_GAMES_RATE}g) answers from NGS rate/average questions")

    # Load 1999-2025 history tables.
    hist_players = load_packed("players")
    hist_qb = load_packed("qb")
    hist_rb = load_packed("rb")
    hist_wr = load_packed("wr")

    # Map history player_id -> goLong players.json index (append only missing players).
    hist_meta: Dict[str, dict] = {}
    pid_to_idx: Dict[str, int] = {}
    for p in hist_players:
        pid = p["player_id"]
        hist_meta[pid] = p
        key = (p["name"].lower(), p["position"])
        if key in name_pos_to_idx:
            idx = name_pos_to_idx[key]
        elif p["name"].lower() in name_to_idxs and len(name_to_idxs[p["name"].lower()]) == 1:
            idx = name_to_idxs[p["name"].lower()][0]
        else:
            idx = len(go_players)
            go_players.append([p["name"], p["position"]])
            name_pos_to_idx[key] = idx
            name_to_idxs[p["name"].lower()].append(idx)
        pid_to_idx[pid] = idx

    # Active players: played in 2025 (from history) OR appeared in 2026 verified rows.
    active: Set[int] = {pid_to_idx[p["player_id"]] for p in hist_players if p["last"] >= 2025}
    for rows_26 in verified_2026.values():
        active.update(rows_26.keys())

    # Fame score purely from real 1999-2025 stats (+ recency + household boost).
    fame: Dict[int, float] = defaultdict(float)
    def add_fame(rows, pts_fn):
        for r in rows:
            idx = pid_to_idx[r["player_id"]]
            pts = pts_fn(r)
            mult = 3.0 if r["season"] >= 2024 else 1.8 if r["season"] >= 2020 else 1.0
            fame[idx] += pts * mult

    add_fame(hist_qb, lambda r: r["yards"] * 0.04 + r["tds"] * 4.0 + r["rush_yards"] * 0.1 + r["rush_tds"] * 6.0)
    add_fame(hist_rb, lambda r: r["yards"] * 0.1 + r["tds"] * 6.0 + r["receptions"] * 0.8 + r["rec_yards"] * 0.1)
    add_fame(hist_wr, lambda r: r["yards"] * 0.1 + r["tds"] * 6.0 + r["receptions"] * 0.8)
    for idx, (name, _) in enumerate(go_players):
        if name in HOUSEHOLD_NAMES:
            fame[idx] = fame.get(idx, 100.0) * 2.5 + 800.0

    def build_question(
        kind: str,
        stat: str,
        text: str,
        unit: List[str],
        rows: List[Tuple[int, int, float]],
        bar: float,
        min_hits: int = 12,
        max_hits: int = 130,
    ) -> Optional[dict]:
        # Merge verified 2026 values if an identical existing question had them.
        has_2026 = False
        all_rows = list(rows)
        if text in verified_2026:
            for idx, val in verified_2026[text].items():
                all_rows.append((idx, 2026, val))
                has_2026 = True

        # Best (highest value, earliest season tie-break) per player.
        best_map: Dict[int, Tuple[float, int]] = {}
        hit_seasons: Dict[int, Set[int]] = defaultdict(set)
        for idx, season, val in all_rows:
            if val >= bar:
                hit_seasons[idx].add(season)
            prev = best_map.get(idx)
            if prev is None or val > prev[0] or (val == prev[0] and season < prev[1]):
                best_map[idx] = (val, season)

        hit_players = list(hit_seasons.keys())
        n = len(hit_players)
        if not (min_hits <= n <= max_hits):
            return None

        order = sorted(
            hit_players,
            key=lambda idx: fame.get(idx, 0.0) * (len(hit_seasons[idx]) ** 0.5),
            reverse=True,
        )
        late = n * (0.45 if kind == "team" else 0.65)
        gone = [
            idx for i, idx in enumerate(order)
            if i >= late and idx not in active and go_players[idx][0] not in REMEMBERED
        ]
        if not gone:
            return None

        longest = set(gone[-max(1, round(n * 0.12)):])
        tiers: Dict[str, int] = {}
        for i, idx in enumerate(order):
            place = (i + 0.5) / n
            tier = 0 if place < 0.22 else 1 if place < 0.47 else 2 if place < 0.72 or go_players[idx][0] in REMEMBERED else 3
            tiers[str(idx)] = 4 if idx in longest else tier

        # Store every qualifying player + near misses (within 20% below bar or top 120 overall).
        near_floor = bar * 0.7
        best_out: Dict[str, List] = {}
        for idx, (val, season) in sorted(best_map.items(), key=lambda kv: (-kv[1][0], kv[1][1])):
            if val >= near_floor or str(idx) in tiers:
                rounded = int(round(val)) if float(val).is_integer() else round(val, 1)
                best_out[str(idx)] = [rounded, season]
        if len(best_out) > 220:
            keep = set(tiers.keys())
            trimmed: Dict[str, List] = {}
            for k, v in best_out.items():
                if k in keep or len(trimmed) < 220:
                    trimmed[k] = v
            best_out = trimmed

        return {
            "_kind": kind,
            "_stat": stat,
            "text": text,
            "unit": unit,
            "ngs": False,
            "since": FIRST_ALL_TIME,
            "last": 2026 if has_2026 else 2025,
            "best": best_out,
            "tiers": tiers,
        }

    def rows_of(table: List[dict], col: str, pred=None) -> List[Tuple[int, int, float]]:
        out = []
        for r in table:
            if pred and not pred(r):
                continue
            val = r.get(col)
            if val is None:
                continue
            out.append((pid_to_idx[r["player_id"]], r["season"], float(val)))
        return out

    all_time_pool: List[dict] = []

    def add_league(stat, table, col, bars, fmt, one, many, pred=None, max_hits=140):
        raw = rows_of(table, col, pred)
        for bar in bars:
            q = build_question("league", stat, fmt.format(f"{bar:,}"), [one, many], raw, bar, min_hits=12, max_hits=max_hits)
            if q:
                all_time_pool.append(q)

    # Quarterbacks (1999-2025/2026)
    add_league("qb_pass_yards", hist_qb, "yards", (4000, 4300, 4500), "A quarterback who threw for {} yards in a season", "passing yard", "passing yards")
    add_league("qb_pass_tds", hist_qb, "tds", (25, 30, 35), "A quarterback who threw {} touchdowns in a season", "touchdown pass", "touchdown passes")
    add_league("qb_ints", hist_qb, "interceptions", (14, 16, 18), "A quarterback who threw {} interceptions in a season", "interception", "interceptions")
    add_league("qb_rush_yards", hist_qb, "rush_yards", (300, 400, 500), "A quarterback who ran for {} yards in a season", "rushing yard", "rushing yards")
    add_league("qb_rush_tds", hist_qb, "rush_tds", (5, 6), "A quarterback who ran for {} touchdowns in a season", "rushing touchdown", "rushing touchdowns")

    # Running backs (1999-2025/2026)
    add_league("rb_rush_yards", hist_rb, "yards", (1000, 1200, 1400), "A running back who ran for {} yards in a season", "rushing yard", "rushing yards", max_hits=170)
    add_league("rb_rush_tds", hist_rb, "tds", (8, 10, 12, 14), "A running back who ran for {} touchdowns in a season", "rushing touchdown", "rushing touchdowns", max_hits=170)
    add_league("rb_catches", hist_rb, "receptions", (50, 60, 70), "A running back who caught {} passes in a season", "catch", "catches")
    add_league("rb_rec_yards", hist_rb, "rec_yards", (400, 500, 600), "A running back who had {} receiving yards in a season", "receiving yard", "receiving yards")

    # Wide receivers (1999-2025/2026)
    is_wr = lambda r: r["position"] == "WR"
    is_te = lambda r: r["position"] == "TE"
    add_league("wr_rec_yards", hist_wr, "yards", (1100, 1200, 1300, 1400), "A wide receiver who had {} receiving yards in a season", "receiving yard", "receiving yards", is_wr, max_hits=160)
    add_league("wr_rec_tds", hist_wr, "tds", (9, 10, 12), "A wide receiver who caught {} touchdowns in a season", "touchdown catch", "touchdown catches", is_wr, max_hits=160)
    add_league("wr_catches", hist_wr, "receptions", (90, 100, 110), "A wide receiver who caught {} passes in a season", "catch", "catches", is_wr)

    # Tight ends (1999-2025/2026)
    add_league("te_rec_yards", hist_wr, "yards", (600, 700, 800, 900), "A tight end who had {} receiving yards in a season", "receiving yard", "receiving yards", is_te)
    add_league("te_rec_tds", hist_wr, "tds", (6, 7, 8), "A tight end who caught {} touchdowns in a season", "touchdown catch", "touchdown catches", is_te)
    add_league("te_catches", hist_wr, "receptions", (60, 70, 80), "A tight end who caught {} passes in a season", "catch", "catches", is_te)

    # Team-specific all-time questions (1999-2025/2026)
    team_pool: List[dict] = []
    for code, team_name in TEAMS.items():
        for stat, table, col, bar, text, one, many in (
            ("team_qb_td", hist_qb, "tds", 1, f"A quarterback who threw a touchdown pass for {team_name}", f"touchdown pass for {team_name}", f"touchdown passes for {team_name}"),
            ("team_rb_td", hist_rb, "tds", 1, f"A running back who ran for a touchdown for {team_name}", f"rushing touchdown for {team_name}", f"rushing touchdowns for {team_name}"),
            ("team_wr_td", hist_wr, "tds", 4, f"A player who caught 4 touchdowns in a season for {team_name}", f"touchdown catch for {team_name}", f"touchdown catches for {team_name}"),
        ):
            raw = rows_of(table, col, lambda r, c=code: r["team"] == c)
            q = build_question("team", f"{stat}_{code}", text, [one, many], raw, bar, min_hits=8, max_hits=100)
            if q:
                team_pool.append(q)

    ngs_list = list(ngs_pool.values())
    print(f"Built pools: NGS={len(ngs_list)}, All-time league={len(all_time_pool)}, All-time team={len(team_pool)}, Players={len(go_players)}")

    # Build 60 balanced sets: 3 NGS (2016+) + 5 All-time league (1999+) + 2 All-time team (1999+).
    rng = random.Random(19992026)
    ngs_uses: Dict[str, int] = defaultdict(int)
    league_uses: Dict[str, int] = defaultdict(int)
    team_uses: Dict[str, int] = defaultdict(int)

    def strip_internal(q: dict) -> dict:
        return {k: v for k, v in q.items() if not k.startswith("_")}

    for d in range(1, DAYS + 1):
        chosen: List[dict] = []
        used_stats: Set[str] = set()
        used_teams: Set[str] = set()

        # 3 NGS questions
        ngs_candidates = sorted(ngs_list, key=lambda q: (ngs_uses[q["text"]], rng.random()))
        for q in ngs_candidates:
            if len(chosen) >= 3:
                break
            chosen.append(strip_internal(q))
            ngs_uses[q["text"]] += 1

        # 5 All-time league questions (distinct stat categories)
        league_candidates = sorted(all_time_pool, key=lambda q: (league_uses[q["text"]], rng.random()))
        picked_league = 0
        for q in league_candidates:
            if picked_league >= 5:
                break
            if q["_stat"] in used_stats:
                continue
            used_stats.add(q["_stat"])
            chosen.append(strip_internal(q))
            league_uses[q["text"]] += 1
            picked_league += 1

        # 2 All-time team questions (distinct teams)
        team_candidates = sorted(team_pool, key=lambda q: (team_uses[q["text"]], rng.random()))
        picked_team = 0
        for q in team_candidates:
            if picked_team >= 2:
                break
            team_code = q["_stat"].rsplit("_", 1)[-1]
            if team_code in used_teams:
                continue
            used_teams.add(team_code)
            chosen.append(strip_internal(q))
            team_uses[q["text"]] += 1
            picked_team += 1

        assert len(chosen) == 10, f"Day {d} had {len(chosen)} questions"
        # Interleave so NGS and All-time questions feel varied from Q1 through Q10.
        rng.shuffle(chosen)
        (DAYS_DIR / f"{d}.json").write_text(json.dumps(chosen, separators=(",", ":")), encoding="utf-8")

    (GO_LONG_DATA / "players.json").write_text(json.dumps(go_players, separators=(",", ":")), encoding="utf-8")
    print("Wrote 60 updated day sets and merged players.json")


if __name__ == "__main__":
    main()
