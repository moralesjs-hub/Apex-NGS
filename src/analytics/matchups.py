from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session
from src.analytics.metrics import calculate_receiver_efficiency, find_player_record, route_separation_index
from src.db.models import NGSRecipientMetric

ESTIMATE_NOTE = (
    "These are estimates from hand-written rules and season averages, not measured results. "
    "They have not been shown to predict how a receiver will do."
)
CHANCES_NOTE = "Chances depend mostly on the estimated separation and partly on the coverage, not on the change from his average."

ADVANTAGE, NEUTRAL, LOCKDOWN = "OFFENSIVE ADVANTAGE", "NEUTRAL", "DEFENSIVE LOCKDOWN"
# The receiver's chances, in the one wording that the page, the PDF and the built-in report show.
CHANCES = {ADVANTAGE: "High", NEUTRAL: "Medium", LOCKDOWN: "Low"}

# How far downfield a receiver is targeted on average, and how close defenders line up, in yards.
SHORT, DEEP = 7.0, 11.5
CLOSE, LOOSE = 5.5, 6.5

OFFENSE_NOTES = {
    1: {
        "short": "Throw to him quickly, while only one defender covers him.",
        "medium": "Throw as he breaks away from the one defender who covers him.",
        "deep": "Throw deep to him, away from the only safety who stays back.",
    },
    2: {
        "short": "Throw short to him, in front of the two deep safeties.",
        "medium": "Throw to him in the gap between the short defenders and the two deep safeties.",
        "deep": "Send him deep between the two safeties.",
    },
    3: {
        "short": "Throw short to him, in front of the three deep defenders.",
        "medium": "Throw to him in the gap behind the short defenders and in front of the three deep ones.",
        "deep": "Send him deep, into the gaps between the three deep defenders.",
    },
    4: {
        "short": "Throw short to him. Four defenders stay deep, so fewer are left close by.",
        "medium": "Throw to him in front of the four deep defenders.",
        "deep": "Four defenders wait deep, so throw to him only in the gaps between them.",
    },
    6: {
        "short": "Throw short to him on the side where two defenders stay deep.",
        "medium": "Throw to him in front of the deep defenders, on the side where two of them stay back.",
        "deep": "Send him deep on the side with only one deep safety.",
    },
}
DEFENSE_NOTES = {
    2: {
        "short": "Keep the cornerback on his side close to the line, ready for short throws.",
        "medium": "Close the gap between the cornerback and the deep safety on his side.",
        "deep": "Keep the deep safety on his side behind him.",
    },
    3: {
        "short": "Move the short defenders toward him, and leave the deep throws to the three behind them.",
        "medium": "Have the short defenders drop back, to close the gap in front of the three deep ones.",
        "deep": "Keep one of the three deep defenders behind him at all times.",
    },
    4: {
        "short": "Have the safety on his side step up when he stays short.",
        "medium": "Have the safety on his side close in on throws in front of the four deep defenders.",
        "deep": "Keep both deep defenders on his side behind him.",
    },
    6: {
        "short": "Put him on the side with one deep safety, where the cornerback can stay close to the line.",
        "medium": "Close the gap between the short and the deep defenders on his side.",
        "deep": "Put him on the side where two defenders stay deep.",
    },
}


def target_depth(air_yards: float) -> str:
    return "short" if air_yards < SHORT else ("deep" if air_yards >= DEEP else "medium")


def target_distance(air_yards: float) -> str:
    return f"{air_yards:.1f} yards downfield" if air_yards >= 0 else f"{-air_yards:.1f} yards behind the line of scrimmage"


def coaching_note(cover: int, side: str, cushion: float, separation: float, air_yards: float) -> str:
    """Advice for one side against one coverage, worded from the player's own averages."""
    if cover == 1 and side == "defense":
        if cushion >= LOOSE:
            return f"Line up closer to him. Defenders start {cushion:.1f} yards away from him on average, which gives him room."
        where = "Keep lining up close to him" if cushion < CLOSE else "Line up close to him"
        return (
            f"{where} and stay with him. Defenders start {cushion:.1f} yards away on average, "
            f"and are {separation:.1f} yards away when the ball arrives."
        )
    action = (OFFENSE_NOTES if side == "offense" else DEFENSE_NOTES)[cover][target_depth(air_yards)]
    if cover == 1:
        return f"{action} He is {separation:.1f} yards from the nearest defender on average when the ball arrives."
    return f"{action} His average target is {target_distance(air_yards)}."


def estimate_coverages(cushion: float, separation: float, air_yards: float, rsi: float) -> List[Dict[str, Any]]:
    """The estimates that the coverage table, the PDF and the built-in report all use."""
    # 1. Cover 1 (Press-Man)
    c1_mult = 1.20 if (cushion < 5.5 and separation >= 2.8) else (0.80 if cushion >= 6.5 else 0.94)
    c1_sep = round(separation * c1_mult, 2)
    c1_win = round(min(97.0, max(25.0, (c1_sep / 3.0) * 65.0 + (rsi * 7.5))), 1)

    # 2. Cover 2 (Two-High Zone / Cloud)
    c2_mult = 1.16 if (air_yards < 10.0 and separation >= 3.0) else (0.76 if air_yards > 13.0 else 0.90)
    c2_sep = round(separation * c2_mult, 2)
    c2_win = round(min(97.0, max(25.0, (c2_sep / 3.0) * 60.0 + (5.0 if air_yards < 10 else -10.0))), 1)

    # 3. Cover 3 (Single-High Deep Thirds)
    c3_mult = 1.18 if (air_yards >= 11.5 and rsi >= 1.2) else (0.86 if air_yards < 7.0 else 0.98)
    c3_sep = round(separation * c3_mult, 2)
    c3_win = round(min(97.0, max(25.0, (c3_sep / 3.0) * 62.0 + (rsi * 6.5))), 1)

    # 4. Cover 4 (Quarters / Match)
    c4_mult = 1.14 if rsi >= 1.4 else (0.78 if separation < 2.5 else 0.88)
    c4_sep = round(separation * c4_mult, 2)
    c4_win = round(min(97.0, max(25.0, (c4_sep / 3.0) * 60.0 + (rsi * 8.5))), 1)

    # 5. Cover 6 (Split Field Quarter-Quarter-Half)
    c6_mult = 1.10 if (separation >= 3.0 and rsi >= 1.1) else 0.86
    c6_sep = round(separation * c6_mult, 2)
    c6_win = round(min(97.0, max(25.0, (c6_sep / 3.0) * 61.0)), 1)

    def scheme(cover: int, detail: str, projected: float, win_rate: float) -> Dict[str, Any]:
        rating = ADVANTAGE if win_rate >= 65 else (NEUTRAL if win_rate >= 50 else LOCKDOWN)
        side = "offense" if rating == ADVANTAGE else "defense"
        return {
            "scheme": f"Cover {cover} ({detail})",
            "projected_separation": projected,
            "baseline_diff": round(projected - separation, 2),
            "win_rate": win_rate,  # not shown: it looks more exact than these rules are
            "leverage_rating": rating,
            "chances": CHANCES[rating],
            "coaching_note_for": side,
            "coaching_mandate": coaching_note(cover, side, cushion, separation, air_yards),
        }

    return [
        scheme(1, "Press-Man", c1_sep, c1_win),
        scheme(2, "Two-High Zone", c2_sep, c2_win),
        scheme(3, "Single-High Zone", c3_sep, c3_win),
        scheme(4, "Quarters / Match", c4_sep, c4_win),
        scheme(6, "Split Field", c6_sep, c6_win),
    ]


def simulate_coverage_matchups(player_id: str, db: Session, season: Optional[int] = None) -> Dict[str, Any]:
    """Estimates separation and the receiver's chances against each coverage, with hand-written rules."""
    receivers = calculate_receiver_efficiency(db=db, min_targets=5, season=season)
    matched = next((r for r in receivers if str(r["player_id"]) == str(player_id)), None)

    if not matched:
        record = find_player_record(db, NGSRecipientMetric, player_id, season)
        if not record:
            return {"error": "Player not found"}
        matched = {
            "player_id": record.player_id,
            "season": record.season,
            "player_name": record.player_name,
            "team": record.team,
            "cushion": float(record.avg_cushion or 0.0),
            "separation": float(record.avg_separation or 0.0),
            "route_separation_index": route_separation_index(
                float(record.avg_separation or 0.0),
                float(record.avg_cushion or 0.0),
                float(record.avg_intended_air_yards or 0.0),
            ),
            "air_yards": float(record.avg_intended_air_yards or 0.0),
            "catch_pct": float(record.catch_percentage or 0.0),
            "targets": int(record.targets or 0),
        }

    cushion = float(matched["cushion"])
    separation = float(matched["separation"])
    air_yards = float(matched["air_yards"])
    rsi = float(matched["route_separation_index"])

    return {
        "player_id": matched["player_id"],
        "player_name": matched["player_name"],
        "team": matched["team"],
        "season": matched["season"],
        "baseline_separation": separation,
        "baseline_cushion": cushion,
        "air_yards": air_yards,
        "route_separation_index": rsi,
        "note": ESTIMATE_NOTE,
        "schemes": estimate_coverages(cushion, separation, air_yards, rsi),
    }
