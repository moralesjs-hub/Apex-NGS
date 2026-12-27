"""Expected values are worked out by hand from the documented formulas."""
import pytest

from src.analytics.matchups import ESTIMATE_NOTE, simulate_coverage_matchups
from src.analytics.metrics import calculate_qb_pressure_profile, calculate_receiver_efficiency
from src.services import pdf_report


def test_receiver_formulas(db, add_receiver):
    add_receiver("a", avg_separation=3.0, avg_cushion=5.9, avg_intended_air_yards=10.0)

    [row] = calculate_receiver_efficiency(db)

    assert row["route_separation_index"] == 1.0  # 3.0 / (5.9 + 0.1) * (1 + 10 / 10)
    assert row["cushion_delta"] == -2.9  # 3.0 - 5.9


def test_qb_pressure_risk_formula(db, add_qb):
    add_qb("a", avg_time_to_throw=2.5, aggressiveness_pct=20.0)

    [row] = calculate_qb_pressure_profile(db)

    assert row["pressure_risk_index"] == 5.0  # 2.5 * 20 / 10


@pytest.mark.parametrize(
    "calculate, fixture, volume",
    [
        (calculate_receiver_efficiency, "add_receiver", "targets"),
        (calculate_qb_pressure_profile, "add_qb", "attempts"),
    ],
)
class TestCohortSelection:
    def test_minimum_volume_is_inclusive(self, request, db, calculate, fixture, volume):
        add = request.getfixturevalue(fixture)
        add("under", **{volume: 14})
        add("at", **{volume: 15})

        assert [row["player_id"] for row in calculate(db)] == ["at"]

    def test_season_totals_win_over_weekly_rows(self, request, db, calculate, fixture, volume):
        add = request.getfixturevalue(fixture)
        add("a", week=0, **{volume: 100})
        add("a", week=1, **{volume: 20})

        assert [(row["week"], row[volume]) for row in calculate(db)] == [(0, 100)]

    def test_weekly_rows_used_without_season_totals(self, request, db, calculate, fixture, volume):
        add = request.getfixturevalue(fixture)
        add("a", week=3, **{volume: 20})

        assert [row["week"] for row in calculate(db)] == [3]

    def test_empty_table(self, request, db, calculate, fixture, volume):
        assert calculate(db) == []


def test_missing_tracking_values_become_zero(db, add_receiver):
    add_receiver("a", avg_cushion=None, avg_separation=None, avg_intended_air_yards=None)

    [row] = calculate_receiver_efficiency(db)

    assert (row["cushion"], row["separation"], row["route_separation_index"]) == (0.0, 0.0, 0.0)


def test_matchup_projection_for_each_coverage(db, add_receiver):
    # RSI = 3.0 / 5.1 * 1.8 = 1.059
    add_receiver("a", avg_separation=3.0, avg_cushion=5.0, avg_intended_air_yards=8.0)

    result = simulate_coverage_matchups("a", db)

    assert [
        (s["scheme"][:7], s["projected_separation"], s["win_rate"], s["leverage_rating"], s["chances"])
        for s in result["schemes"]
    ] == [
        ("Cover 1", 3.6, 85.9, "OFFENSIVE ADVANTAGE", "High"),
        ("Cover 2", 3.48, 74.6, "OFFENSIVE ADVANTAGE", "High"),
        ("Cover 3", 2.94, 67.6, "OFFENSIVE ADVANTAGE", "High"),
        ("Cover 4", 2.64, 61.8, "NEUTRAL", "Medium"),
        ("Cover 6", 2.58, 52.5, "NEUTRAL", "Medium"),
    ]


@pytest.mark.parametrize("separation, expected", [(0.0, 25.0), (12.0, 97.0)])
def test_matchup_win_rates_are_clamped(db, add_receiver, separation, expected):
    add_receiver("a", avg_separation=separation)

    result = simulate_coverage_matchups("a", db)

    assert {s["win_rate"] for s in result["schemes"]} == {expected}


def test_matchup_covers_low_volume_receiver(db, add_receiver):
    add_receiver("a", targets=2)

    assert len(simulate_coverage_matchups("a", db)["schemes"]) == 5


def test_matchup_index_is_the_same_formula_for_a_low_volume_receiver(db, add_receiver):
    add_receiver("a", targets=2, avg_separation=3.0, avg_cushion=5.9, avg_intended_air_yards=10.0)

    assert simulate_coverage_matchups("a", db)["route_separation_index"] == 1.0  # 3.0 / (5.9 + 0.1) * (1 + 10 / 10)


def test_matchup_unknown_player(db):
    assert simulate_coverage_matchups("nobody", db) == {"error": "Player not found"}


def test_matchups_say_that_they_are_estimates(db, add_receiver):
    add_receiver("a")
    assert simulate_coverage_matchups("a", db)["note"] == ESTIMATE_NOTE


def test_the_pdf_shows_chances_as_estimates_and_never_as_a_percentage(db, add_receiver, monkeypatch):
    add_receiver("a")
    texts = []
    real = pdf_report.Paragraph
    monkeypatch.setattr(pdf_report, "Paragraph", lambda text, style: texts.append(text) or real(text, style))

    pdf_report.generate_scouting_pdf({}, simulate_coverage_matchups("a", db)["schemes"], "")

    assert any(text.startswith(ESTIMATE_NOTE) for text in texts)
    table = texts[texts.index("His Chances"):]
    assert {"High", "Medium", "Low"} & set(table) and not any("%" in text or "ADVANTAGE" in text for text in table)


def test_the_pdf_names_both_teams_of_a_traded_player(monkeypatch):
    player = {"player_name": "A", "team": "IND"}
    assert "A, IND, now KC" in pdf_lines(monkeypatch, {**player, "now_team": "KC"}, [], "")
    assert "A, IND" in pdf_lines(monkeypatch, {**player, "now_team": None}, [], "")


@pytest.mark.parametrize("air_yards, word", [(5.7, "short"), (9.0, "gap"), (13.0, "deep")])
def test_coaching_notes_fit_the_players_own_numbers(db, add_receiver, air_yards, word):
    add_receiver("a", avg_separation=3.6, avg_cushion=5.0, avg_intended_air_yards=air_yards)
    cover_3 = simulate_coverage_matchups("a", db)["schemes"][2]
    assert (cover_3["leverage_rating"], cover_3["coaching_note_for"]) == ("OFFENSIVE ADVANTAGE", "offense")
    assert word in cover_3["coaching_mandate"] and f"{air_yards:.1f} yards downfield" in cover_3["coaching_mandate"]


def test_every_coaching_note_says_whom_it_is_for(db, add_receiver):
    add_receiver("a", avg_separation=2.9, avg_cushion=7.0, avg_intended_air_yards=14.0)
    schemes = simulate_coverage_matchups("a", db)["schemes"]
    assert {(s["leverage_rating"] == "OFFENSIVE ADVANTAGE", s["coaching_note_for"]) for s in schemes} <= {
        (True, "offense"), (False, "defense"),
    }
    assert schemes[0]["coaching_mandate"].startswith("Line up closer to him. Defenders start 7.0 yards away")


def pdf_lines(monkeypatch, player, schemes, report):
    texts, real = [], pdf_report.Paragraph
    monkeypatch.setattr(pdf_report, "Paragraph", lambda text, *args, **more: texts.append(text) or real(text, *args, **more))
    pdf_report.generate_scouting_pdf(player, schemes, report)
    return texts


def test_the_pdf_has_no_raw_formatting_marks(db, add_receiver, monkeypatch):
    add_receiver("a")
    report = (
        "## Report\n*(Synthesized via rules)*\n---\n1. **Separation & Route Profile**\n* Use `Cover 2` & <wait>\n"
        "  - ***Never*** \\*a\\* \\< or [link](https://example.com)\n- **a *b** c*\n5 * 3 = 15"
    )
    lines = pdf_lines(monkeypatch, {"player_name": "Ja'Marr Chase", "team": "CIN"}, simulate_coverage_matchups("a", db)["schemes"], report)

    assert "Ja&#x27;Marr Chase, CIN" in lines
    assert sum(line.startswith(("<b>For the offense:</b> ", "<b>For the defense:</b> ")) for line in lines) == 5
    start = lines.index("Report")
    assert lines[start:start + 5] == [
        "Report", "<i>(Synthesized via rules)</i>", "1. <b>Separation &amp; Route Profile</b>",
        "Use Cover 2 &amp; &lt;wait&gt;", "<b><i>Never</i></b> *a* &lt; or link",
    ]
    assert lines[-1] == "5 * 3 = 15"
