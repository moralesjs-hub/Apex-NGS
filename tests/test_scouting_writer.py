"""Scouting reports against a scripted model."""
import json
import math
import re

import httpx
import pytest

from src.agents import gateway, scouting_writer
from src.agents.scouting_writer import ScoutingAgent
from src.analytics.matchups import estimate_coverages
from src.analytics.metrics import route_separation_index

METRICS = {"catch_pct": 75.3, "targets": 100}


def reply(text):
    return httpx.Response(200, json={"choices": [{"message": {"content": text}, "finish_reason": "stop"}]})


@pytest.fixture
def write(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(gateway.time, "monotonic", lambda: clock[0])

    def _write(*replies):
        requests, waiting = [], list(replies)

        def server(request):
            requests.append(request)
            answer = waiting.pop(0)
            if isinstance(answer, Exception):
                clock[0] += request.extensions["timeout"]["read"]
                raise answer
            return answer

        agent = ScoutingAgent(api_key="secret-key", transport=httpx.MockTransport(server))
        return agent.generate_receiver_dossier("Puka Nacua", METRICS), requests, clock[0]
    return _write


def test_the_catch_rate_is_not_called_over_expected(write):
    text, requests, _ = write(reply("A report."))
    prompt = json.loads(requests[0].content)["messages"][0]["content"]
    assert text == "A report."
    assert "Catch Rate" in prompt and "75.3%" in prompt and "over expected" not in prompt.lower()


def test_a_report_has_no_emoji(write):
    text, requests, _ = write(reply("\U0001f3c8 A report \u2705"))
    assert text == "A report" and "Never use emoji" in json.loads(requests[0].content)["messages"][0]["content"]


def test_a_hanging_model_leaves_time_for_the_template_and_the_search_vector(write):
    slow = httpx.ReadTimeout("slow")
    text, _, waited = write(slow)
    assert "Tactical Scouting Dossier: Puka Nacua" in text
    # Two tries at the vector still fit in the 90 seconds that the web app waits.
    assert waited == scouting_writer.REPORT_TIME
    assert waited + 2 * scouting_writer.EMBEDDING_TIME < 90


def test_the_key_never_reaches_the_log(write, caplog):
    text, requests, _ = write(httpx.Response(400, json={"error": {"message": "bad key secret-key", "type": "invalid_request"}}))
    assert len(requests) == 1 and "HTTP 400, invalid_request" in caplog.text and "secret-key" not in caplog.text


def test_embedding_asks_for_the_size_the_database_stores():
    def server(request):
        assert str(request.url) == "https://ai-gateway.vercel.sh/v1/embeddings"
        body = json.loads(request.content)
        assert (body["model"], body["dimensions"], body["input"]) == ("openai/text-embedding-3-small", 768, ["a"])
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [1] * 768}]})

    vector = ScoutingAgent(api_key="k", transport=httpx.MockTransport(server)).embed_text("a")
    assert len(vector) == 768 and math.hypot(*vector) == pytest.approx(1)


def test_the_sites_own_numbers_are_explained(write):
    _, requests, _ = write(reply("A report."))
    prompt = json.loads(requests[0].content)["messages"][0]["content"]
    assert "separation minus his cushion" in prompt and "don't compare him with the league" in prompt


def test_the_log_names_the_model_and_what_it_used(write, caplog):
    caplog.set_level("INFO", "src")
    answer = reply("A report.").json()
    answer["usage"] = {"prompt_tokens": 900, "completion_tokens": 250}
    write(httpx.Response(200, json=answer))
    assert f"{gateway.model()} replied in 0.0 s, 900 tokens in, 250 out" in caplog.text


@pytest.mark.parametrize("reply_with, sent", [
    (httpx.Response(503), False), (httpx.Response(400), False), (httpx.ConnectError("down"), False),
    (httpx.ReadTimeout("slow"), True), (httpx.Response(200, json={}), True), (httpx.Response(200, text="?"), True),
])
def test_the_writer_says_whether_the_ai_may_have_charged(reply_with, sent):
    def server(request):
        if isinstance(reply_with, Exception):
            raise reply_with
        return reply_with

    for use in (lambda agent: agent.embed_text("a"), lambda agent: agent._call_resilient_llm("a")):
        agent = ScoutingAgent(api_key="k", transport=httpx.MockTransport(server))
        assert not use(agent) and agent.sent is sent


def numbers(cushion, separation, air_yards):
    return {
        "cushion": cushion, "separation": separation, "air_yards": air_yards, "targets": 80, "catch_pct": 60.0,
        "route_separation_index": route_separation_index(separation, cushion, air_yards),
    }


def built_in(metrics):
    return ScoutingAgent()._synthesize_analytical_receiver_dossier("A Player", metrics)


@pytest.mark.parametrize("cushion", [4.0, 5.5, 6.0, 6.5, 8.0])
@pytest.mark.parametrize("separation", [1.8, 2.4, 2.6, 3.0, 3.6, 5.0])
def test_the_built_in_report_agrees_with_the_coverage_table(cushion, separation):
    for air_yards in (2.0, 6.9, 7.0, 9.9, 11.5, 13.1, 20.0):
        metrics = numbers(cushion, separation, air_yards)
        table = estimate_coverages(cushion, separation, air_yards, metrics["route_separation_index"])
        named = {band: {s["scheme"][:7] for s in table if s["chances"] == band} for band in ("Low", "Medium", "High")}
        best = named["Low"] or named["Medium"]
        finding, plan = built_in(metrics).split("**2. Coverage")[1].split("**3. Defensive")
        advised = set(re.findall(r"Cover \d", plan.split("- Avoid")[0]))

        for band, coverages in named.items():
            if len(coverages) == 5:
                assert f"His chances are {band.lower()} against all five" in finding
            elif coverages:
                part = re.search(rf"{band.lower()} against ((?:Cover \d|, (?=Cover)| and (?=Cover))+)", finding)[1]
                assert set(re.findall(r"Cover \d", part)) == coverages
        assert advised == best
        assert ("No coverage favors the defense" in finding) == (not named["Low"] and bool(named["Medium"]))
        assert ("- Avoid" in plan) == (bool(best) and bool(named["High"]))
        if "- Avoid" in plan:
            assert set(re.findall(r"Cover \d", plan.split("- Avoid")[1])) == named["High"]


def test_coverages_with_the_same_chances_are_all_named():
    report = built_in(numbers(7.0, 0.5, -1.5))
    assert "Use Cover 1, Cover 2, Cover 3, Cover 4 or Cover 6. The estimates don't tell these apart." in report
    assert "short, 1.5 yards behind the line of scrimmage" in report


def test_three_levels_of_chances_read_as_one_sentence():
    schemes = [{"scheme": f"Cover {n} (X)", "chances": chances, "coaching_mandate": "Note."}
               for n, chances in [(1, "High"), (2, "Medium"), (3, "Medium"), (4, "Low"), (6, "Low")]]
    assert scouting_writer.coverage_advice(schemes) == {
        "finding": "His chances are low against Cover 4 and Cover 6, medium against Cover 2 and Cover 3, and high against Cover 1.",
        "plan": "Use Cover 4 or Cover 6. The estimates don't tell these apart.\n- Avoid Cover 1, where his chances are high.",
    }


@pytest.mark.parametrize("cpoe, said", [
    (6.62, "6.6 percentage points above"), (-3.1, "3.1 percentage points below"), (-0.04, "as many passes as expected"),
])
@pytest.mark.parametrize("seconds", [2.4, 3.1])
def test_the_built_in_quarterback_report_only_says_what_the_numbers_say(cpoe, said, seconds):
    metrics = {"time_to_throw": seconds, "aggressiveness": 16.9, "cpoe": cpoe, "passer_rating": 99.0, "pressure_risk_index": 4.1}
    report = ScoutingAgent()._synthesize_analytical_qb_dossier("A Passer", metrics)
    assert said in report and f"{seconds:.2f} seconds" in report and "16.9% of his passes" in report
    assert "-0.0" not in report and "don't count pressures, hits or sacks" in report
    assert not re.search(r"strip|scrambl|slant|struggle|vulnerab|collapse|disguise", report, re.I)
