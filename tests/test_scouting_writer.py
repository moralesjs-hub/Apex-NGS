"""Scouting reports against a scripted Gemini."""
import json

import httpx
import pytest

from src.agents import gemini, scouting_writer
from src.agents.scouting_writer import ScoutingAgent

METRICS = {"catch_pct": 75.3, "targets": 100}


def reply(text):
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [
        {"text": "hm", "thought": True}, {"text": text},
    ]}, "finishReason": "STOP"}]})


@pytest.fixture
def write(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(gemini.time, "monotonic", lambda: clock[0])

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
    prompt = json.loads(requests[0].content)["contents"][0]["parts"][0]["text"]
    assert text == "A report."
    assert "Catch Rate" in prompt and "75.3%" in prompt and "over expected" not in prompt.lower()


def test_an_overloaded_model_is_skipped(write):
    text, requests, _ = write(httpx.Response(503), reply("A report."))
    assert text == "A report."
    used = [request.url.path.split("/")[-1].split(":")[0] for request in requests]
    assert used == [gemini.PRIMARY_MODEL, gemini.FALLBACK_MODEL]


def test_hanging_models_leave_time_for_the_template_and_the_search_vector(write):
    slow = httpx.ReadTimeout("slow")
    text, _, waited = write(slow, slow, slow)
    assert "Tactical Scouting Dossier: Puka Nacua" in text
    # Two tries at the vector still fit in the 90 seconds that the web app waits.
    assert waited == scouting_writer.REPORT_TIME
    assert waited + 2 * scouting_writer.EMBEDDING_TIME < 90


def test_the_key_never_reaches_the_log(write, caplog):
    text, requests, _ = write(httpx.Response(400, json={"error": {"message": "bad key secret-key"}}))
    assert len(requests) == 1 and "HTTP 400" in caplog.text and "secret-key" not in caplog.text


def test_embedding_asks_for_the_size_the_database_stores():
    def server(request):
        assert request.url.path.endswith("/gemini-embedding-001:embedContent")
        assert json.loads(request.content)["outputDimensionality"] == 768
        return httpx.Response(200, json={"embedding": {"values": [1] * 768}})

    assert len(ScoutingAgent(api_key="k", transport=httpx.MockTransport(server)).embed_text("a")) == 768


def test_the_sites_own_numbers_are_explained(write):
    _, requests, _ = write(reply("A report."))
    prompt = json.loads(requests[0].content)["contents"][0]["parts"][0]["text"]
    assert "separation minus his cushion" in prompt and "don't compare him with the league" in prompt


def test_the_log_names_the_model_and_what_it_used(write, caplog):
    caplog.set_level("INFO", "src")
    answer = reply("A report.").json()
    answer["usageMetadata"] = {"promptTokenCount": 900, "candidatesTokenCount": 200, "thoughtsTokenCount": 50}
    write(httpx.Response(200, json=answer))
    assert f"{gemini.PRIMARY_MODEL} replied in 0.0 s, 900 tokens in, 250 out" in caplog.text


@pytest.mark.parametrize("reply_with, sent", [
    (httpx.Response(503), False), (httpx.Response(400), False), (httpx.ConnectError("down"), False),
    (httpx.ReadTimeout("slow"), True), (httpx.Response(200, json={}), True), (httpx.Response(200, text="?"), True),
])
def test_the_writer_says_whether_gemini_may_have_charged(reply_with, sent):
    def server(request):
        if isinstance(reply_with, Exception):
            raise reply_with
        return reply_with

    for use in (lambda agent: agent.embed_text("a"), lambda agent: agent._call_resilient_llm("a")):
        agent = ScoutingAgent(api_key="k", transport=httpx.MockTransport(server))
        assert not use(agent) and agent.sent is sent
