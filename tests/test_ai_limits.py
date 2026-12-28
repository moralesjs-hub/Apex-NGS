"""Daily limits on AI requests, and who a visitor is."""
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import httpx
import pytest
from fastapi import HTTPException, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from src.api import limits, main
from src.db.models import AiUsage
from src.db.session import Base, get_db


@pytest.fixture(autouse=True)
def settings(monkeypatch):
    for name in ("AI_QUESTIONS_PER_VISITOR", "AI_REPORTS_PER_VISITOR", "AI_REQUESTS_PER_DAY", "TRUSTED_PROXIES"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("VISITOR_SALT", "test salt")


def visitor(peer="203.0.113.7", *forwarded, **headers):
    headers = [(name.replace("_", "-").encode(), value.encode()) for name, value in headers.items()]
    headers += [(b"x-forwarded-for", value.encode()) for value in forwarded]
    return Request({"type": "http", "client": (peer, 1234), "headers": headers})


def refused(db, request, kind="question"):
    with pytest.raises(HTTPException) as error:
        limits.spend(db, request, kind)
    return error.value


def counts(db):
    return {(row.kind, row.visitor == "site"): row.count for row in db.query(AiUsage)}


def test_each_visitor_gets_the_daily_number(db, monkeypatch):
    monkeypatch.setenv("AI_QUESTIONS_PER_VISITOR", "2")

    assert limits.left(db, visitor(), "question") == 2
    assert [limits.spend(db, visitor(), "question") for _ in range(2)] == [1, 0]
    error = refused(db, visitor())
    assert (error.status_code, "(2 per visitor)" in error.detail) == (429, True)
    assert limits.left(db, visitor(), "question") == 0

    assert limits.spend(db, visitor("203.0.113.8"), "question") == 1
    assert limits.spend(db, visitor(), "report") == 19


def test_defaults(db):
    assert (limits.left(db, visitor(), "question"), limits.left(db, visitor(), "report")) == (15, 20)


def test_the_whole_site_has_one_limit_for_every_kind(db, monkeypatch):
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "2")
    limits.spend(db, visitor("203.0.113.1"), "question")
    assert limits.spend(db, visitor("203.0.113.2"), "report") == 0

    assert "This site" in refused(db, visitor("203.0.113.3")).detail
    assert limits.left(db, visitor("203.0.113.3"), "question") == 0


def test_a_refused_request_uses_up_nothing(db, monkeypatch):
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "1")
    monkeypatch.setenv("AI_QUESTIONS_PER_VISITOR", "1")
    limits.spend(db, visitor(), "question")
    for _ in range(3):
        refused(db, visitor())  # over the visitor's own limit
        refused(db, visitor("203.0.113.9"))  # over the site's
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "2")

    assert limits.spend(db, visitor("203.0.113.9"), "question") == 0


def test_refund_gives_back_the_visitor_and_the_site_once(db):
    request = visitor()
    limits.spend(db, visitor(), "question")
    limits.spend(db, request, "question")
    limits.refund(db, request)
    limits.refund(db, request)
    assert counts(db) == {("question", False): 1, ("question", True): 1, ("all", True): 1}


def test_one_request_can_count_as_several(db, monkeypatch):
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "25")
    first = visitor()
    assert limits.spend(db, first, "report", 10) == 7  # two thirds of 25, less 10
    assert limits.spend(db, visitor(), "report") == 6
    with pytest.raises(HTTPException) as error:
        limits.spend(db, visitor(), "report", 10)
    assert "counts as 10" in error.value.detail
    assert counts(db) == {("report", False): 11, ("report", True): 11, ("all", True): 11}
    limits.refund(db, first)
    assert counts(db) == {("report", False): 1, ("report", True): 1, ("all", True): 1}


def test_requests_at_the_same_moment_stay_within_the_limit(tmp_path, monkeypatch):
    monkeypatch.setenv("AI_QUESTIONS_PER_VISITOR", "5")
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "12")
    engine = create_engine(f"sqlite:///{tmp_path}/usage.db", connect_args={"timeout": 30})
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)

    def one(number):
        with sessions() as session:
            try:
                limits.spend(session, visitor(f"203.0.113.{number % 3}"), "question")
                return 1
            except HTTPException:
                return 0

    with ThreadPoolExecutor(8) as pool:
        assert sum(pool.map(one, range(45))) == 8
    with sessions() as session:
        rows = session.query(AiUsage).all()
        mine = [row.count for row in rows if row.visitor != "site"]
        assert (sum(mine), max(mine) <= 5) == (8, True)
        assert {row.kind: row.count for row in rows if row.visitor == "site"} == {"question": 8, "all": 8}


def test_the_limit_resets_the_next_day_and_old_visitors_are_forgotten(db, monkeypatch):
    monkeypatch.setenv("AI_QUESTIONS_PER_VISITOR", "1")
    monkeypatch.setattr(limits, "_today", lambda: date(2026, 12, 1))
    limits.spend(db, visitor(), "question")
    first = {row.visitor for row in db.query(AiUsage)}
    monkeypatch.setattr(limits, "_today", lambda: date(2026, 12, 10))

    assert limits.spend(db, visitor(), "question") == 0
    rows = db.query(AiUsage).all()
    assert {row.day for row in rows if row.visitor != "site"} == {date(2026, 12, 10)}
    assert first & {row.visitor for row in rows} == {"site"}


def test_missing_table_is_created_or_the_request_is_refused(monkeypatch):
    engine = create_engine("sqlite://")
    with sessionmaker(bind=engine)() as session:
        assert limits.left(session, visitor(), "question") == 15
        assert limits.spend(session, visitor(), "question") == 14

    AiUsage.__table__.drop(engine)
    monkeypatch.setattr(limits, "CreateTable", lambda *args, **options: limits.select(limits.USAGE))  # not allowed to
    with sessionmaker(bind=engine)() as session:
        assert refused(session, visitor()).status_code == 503


# Who a visitor is

@pytest.mark.parametrize("proxies, forwarded, address", [
    (None, ["198.51.100.1"], "203.0.113.7"),
    ("0", ["198.51.100.1"], "203.0.113.7"),
    ("1", ["1.1.1.1, 198.51.100.1"], "198.51.100.1"),
    ("1", ["1.1.1.1", "198.51.100.1"], "198.51.100.1"),
    ("2", ["1.1.1.1, 198.51.100.1, 10.0.0.2"], "198.51.100.1"),
    ("2", ["198.51.100.1"], "203.0.113.7"),  # did not come through both proxies
    ("1", ["not an address"], "203.0.113.7"),
    ("1", ["198.51.100.1:5050"], "198.51.100.1"),
    ("1", ["[2001:db8:1:2::9]:443"], "2001:db8:1:2::/64"),
    ("1", [], "203.0.113.7"),
    ("lots", ["198.51.100.1"], "203.0.113.7"),
])
def test_forwarded_addresses_count_only_from_trusted_proxies(monkeypatch, proxies, forwarded, address):
    if proxies is not None:
        monkeypatch.setenv("TRUSTED_PROXIES", proxies)
    assert limits.client_address(visitor("203.0.113.7", *forwarded)) == address


def test_ipv6_visitors_count_per_network():
    same = {limits.client_address(visitor(host)) for host in ("2001:db8:1:2::1", "2001:db8:1:2:ffff::1")}
    assert len(same) == 1
    assert limits.client_address(visitor("2001:db8:1:3::1")) not in same
    assert limits.client_address(visitor("::ffff:203.0.113.7")) == "203.0.113.7"


def test_addresses_are_not_stored_or_logged(db, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setenv("AI_QUESTIONS_PER_VISITOR", "1")
    limits.spend(db, visitor(), "question")
    refused(db, visitor())
    assert "203.0.113.7" not in caplog.text + str([(row.visitor, row.kind) for row in db.query(AiUsage)])


def test_the_salt_is_never_a_fixed_value(monkeypatch):
    monkeypatch.delenv("VISITOR_SALT")
    monkeypatch.setattr(limits, "DATABASE_URL", "postgresql://a")
    first = limits._visitor(visitor(), date(2026, 1, 1))
    monkeypatch.setattr(limits, "DATABASE_URL", "postgresql://b")
    assert limits._visitor(visitor(), date(2026, 1, 1)) != first


# The endpoints that use the AI

class CountingAgent(main.ScoutingAgent):
    def _call_resilient_llm(self, prompt):
        self.sent = True
        return "text"

    def embed_text(self, text):
        self.sent = True
        return [0.1] * 768 if text.strip() else []


@pytest.fixture
def client(two_seasons, monkeypatch):
    monkeypatch.delenv("ADMIN_TOKEN", raising=False)
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    monkeypatch.setattr(main, "get_agent", lambda: CountingAgent(api_key="a key"))
    main.app.dependency_overrides[get_db] = lambda: two_seasons

    async def from_docker(scope, receive, send):  # a browser on the owner's computer, through Docker
        await main.app({**scope, "client": ("172.18.0.1", 50000)}, receive, send)

    yield TestClient(from_docker, base_url="http://localhost:8000")
    main.app.dependency_overrides.clear()


PAID = [
    ("POST", "/api/scout/receiver/wr1", None, 1), ("POST", "/api/scout/qb/qb1", None, 1),
    ("POST", "/api/scout/batch-index?season=2024", None, 10), ("GET", "/api/scout/export-pdf/wr2?season=2024", None, 1),
    ("POST", "/api/analytics/semantic-search", {"query": "deep threat"}, 1),
]


@pytest.mark.parametrize("method, path, body, cost", PAID)
def test_paid_endpoints_are_counted(client, two_seasons, monkeypatch, method, path, body, cost):
    monkeypatch.setenv("AI_REPORTS_PER_VISITOR", str(cost))

    assert client.request(method, path, json=body).status_code == 200
    assert counts(two_seasons) == {("report", False): cost, ("report", True): cost, ("all", True): cost}
    if "export-pdf" not in path:
        assert client.request(method, path, json=body).status_code == 429


@pytest.mark.parametrize("method, path, body, cost", PAID)
def test_paid_endpoints_refuse_before_counting(client, two_seasons, monkeypatch, method, path, body, cost):
    foreign = client.request(method, path, json=body, headers={"Origin": "https://evil.example"})
    monkeypatch.setitem(limits.AT_ONCE, "report", threading.BoundedSemaphore(1))
    with limits.slot("report"):
        full = client.request(method, path, json=body)
    assert (foreign.status_code, full.status_code, full.json()["detail"]) == (403, 503, limits.BUSY)
    assert counts(two_seasons) == {}


def test_building_the_index_is_for_the_owner(client, two_seasons, monkeypatch):
    path = "/api/scout/batch-index?season=2024"
    refused = client.post(path, headers={"X-Forwarded-For": "198.51.100.4"})
    assert refused.status_code == 403 and "ADMIN_TOKEN" in refused.json()["detail"]

    monkeypatch.setenv("ADMIN_TOKEN", "long random text")
    for headers in ({}, {"X-Admin-Token": "guess"}):
        assert client.post(path, headers=headers).status_code == 403
    assert counts(two_seasons) == {}
    remote = {"X-Forwarded-For": "198.51.100.4", "X-Admin-Token": "long random text"}
    assert client.post(path, headers=remote).json()["indexed_count"] == 3


@pytest.mark.parametrize("local, proxies, host, peer, forwarded", [
    (True, "0", "127.0.0.1:8000", "127.0.0.1", []),  # the Vite dev proxy
    (True, "0", "localhost:8000", "172.18.0.1", []),  # a browser, through Docker
    (True, "0", "192.168.1.20:8000", "192.168.1.31", []),
    (True, "1", "localhost", "172.18.0.1", ["192.168.1.31"]),
    (False, "0", "203.0.113.9:8000", "203.0.113.7", []),
    (False, "0", "localhost", "203.0.113.7", []),
    (False, "0", "stats.example.com", "10.0.0.2", []),  # a proxy that reports nothing
    (False, "0", "localhost", "10.0.0.2", ["203.0.113.7"]),  # a proxy nobody configured
    (False, "1", "localhost", "10.0.0.2", ["203.0.113.7"]),
    (False, "1", "localhost", "10.0.0.2", ["203.0.113.7, 10.0.0.3"]),  # one proxy more than configured
    (False, "1", "localhost", "10.0.0.2", ["127.0.0.1, 203.0.113.7"]),  # the visitor typed the first one
    (False, "1", "localhost", "10.0.0.2", []),  # not through the proxy
    (False, "0", "localhost", "10.0.0.2", ["unknown"]),
])
def test_who_counts_as_the_local_network(monkeypatch, local, proxies, host, peer, forwarded):
    monkeypatch.setenv("TRUSTED_PROXIES", proxies)
    assert limits.from_this_network(visitor(peer, *forwarded, host=host)) is local


@pytest.mark.parametrize("ok, headers", [
    (True, dict(host="stats.example.com")),  # not a browser
    (True, dict(host="stats.example.com", origin="https://stats.example.com")),  # https ends at the proxy
    (True, dict(host="stats.example.com", origin="https://stats.example.com:8443")),
    (True, dict(host="app:8000", x_forwarded_host="stats.example.com", origin="https://stats.example.com")),
    (True, dict(host="127.0.0.1:8000", origin="http://localhost:5173")),  # Vite
    (True, dict(host="[::1]:8000", origin="http://[::1]:8000")),
    (True, dict(host="app:8000", origin="https://allowed.example")),
    (True, dict(host="stats.example.com", sec_fetch_site="cross-site", sec_fetch_dest="document")),  # a PDF link
    (True, dict(host="stats.example.com", sec_fetch_site="same-origin", sec_fetch_dest="empty")),
    (False, dict(host="stats.example.com", sec_fetch_site="cross-site", sec_fetch_dest="image")),
    (False, dict(host="stats.example.com", origin="https://evil.example")),
    (False, dict(host="stats.example.com", origin="https://stats.example.com.evil.example")),
    (False, dict(host="stats.example.com", origin="null")),
    (False, dict(host="stats.example.com", origin="http://localhost:5173")),
    (False, dict(host="127.0.0.1:8000", origin="https://evil.example")),
    (False, dict(host="app:8000", origin="http://allowed.example")),  # another scheme
])
def test_only_the_sites_own_pages_may_spend(monkeypatch, ok, headers):
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://other.example, https://allowed.example/")
    if ok:
        limits.own_pages_only(visitor(**headers))
    else:
        with pytest.raises(HTTPException) as error:
            limits.own_pages_only(visitor(**headers))
        assert error.value.status_code == 403


def test_a_saved_report_as_pdf_and_a_missing_player_are_free(client, two_seasons):
    client.post("/api/scout/receiver/wr1?season=2024")
    before = counts(two_seasons)
    assert client.get("/api/scout/export-pdf/wr1?season=2024").status_code == 200
    assert client.post("/api/scout/receiver/nobody").status_code == 404
    assert client.post("/api/analytics/semantic-search", json={"query": " "}).status_code == 400
    assert counts(two_seasons) == before


@pytest.mark.parametrize("key", [None, "your_ai_gateway_api_key_here"])
def test_nothing_is_counted_without_a_key(client, two_seasons, monkeypatch, key):
    monkeypatch.setenv("AI_GATEWAY_API_KEY", key or "")
    monkeypatch.setattr(main, "get_agent", CountingAgent)
    assert client.post("/api/scout/receiver/wr1").status_code == 200
    assert counts(two_seasons) == {}


def test_a_charge_above_the_daily_limit_does_not_say_to_wait(db, monkeypatch):
    monkeypatch.setenv("AI_REPORTS_PER_VISITOR", "5")
    with pytest.raises(HTTPException) as error:
        limits.spend(db, visitor(), "report", 10)
    assert "more than this site allows in a day" in error.value.detail


def test_a_question_the_ai_may_have_charged_for_still_counts_for_the_site(db):
    request = visitor()
    limits.spend(db, request, "question")
    limits.refund(db, request, site=False)
    assert counts(db) == {("question", False): 0, ("question", True): 1, ("all", True): 1}


def test_on_vercel_its_proxy_is_trusted_without_a_setting(monkeypatch):
    request = visitor("127.0.0.1", "198.51.100.4")
    assert limits.client_address(request) == "127.0.0.1"

    monkeypatch.setenv("VERCEL", "1")
    assert limits.client_address(request) == "198.51.100.4"
    monkeypatch.setenv("TRUSTED_PROXIES", "0")
    assert limits.client_address(request) == "127.0.0.1"


# Each kind's share of the site's limit

def use_up(db, kind, amount, start=0):
    """Spends from as many addresses as it takes. Returns how many requests were let through."""
    done = 0
    for number in range(amount):
        try:
            limits.spend(db, visitor(f"203.0.{start + number // 200}.{number % 200}"), kind)
            done += 1
        except HTTPException:
            pass
    return done


@pytest.mark.parametrize("first, second, out", [
    ("question", "report", "AI questions"), ("report", "question", "AI reports and searches"),
])
def test_one_kind_cannot_use_up_the_sites_whole_limit(db, first, second, out):
    assert use_up(db, first, 205) == 200
    error = refused(db, visitor("198.51.100.1"), first)
    assert error.status_code == 429 and "This site" in error.detail and out in error.detail
    assert (limits.left(db, visitor("198.51.100.1"), first), limits.left(db, visitor("198.51.100.1"), second) > 0) == (0, True)

    assert use_up(db, second, 105, start=10) == 100  # and both together stay at 300
    assert "AI limit for today" in refused(db, visitor("198.51.100.1"), second).detail
    assert counts(db)[("all", True)] == 300


@pytest.mark.parametrize("total, share", [(0, 0), (1, 1), (2, 2), (3, 2), (4, 3), (30, 20), (300, 200)])
def test_the_share_of_small_limits(db, monkeypatch, total, share):
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", str(total))
    assert limits.left(db, visitor("198.51.100.1"), "question") == min(share, 15)
    assert use_up(db, "question", total + 1) == share
    assert use_up(db, "report", total + 1, start=10) == total - share


def test_a_small_limit_still_has_room_for_one_index_build(db, monkeypatch):
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "10")
    assert limits.spend(db, visitor(), "report", 10) == 0
    assert counts(db)[("all", True)] == 10


def test_a_refund_gives_the_kind_its_place_back(db, monkeypatch):
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "3")
    request = visitor()
    limits.spend(db, visitor(), "question")
    limits.spend(db, request, "question")
    refused(db, visitor())
    limits.refund(db, request)
    assert limits.left(db, visitor(), "question") == 1
    assert limits.spend(db, visitor(), "question") == 0


# What a failure of the AI costs

def scripted(monkeypatch, write, embed):
    """The real writer with a stand-in for the gateway. Returns the requests it gets."""
    requests = []

    def server(request):
        embedding = request.url.path.endswith("/embeddings")
        requests.append("embed" if embedding else "write")
        reply = embed if embedding else write
        if isinstance(reply, Exception):
            raise reply
        return httpx.Response(reply) if isinstance(reply, int) else httpx.Response(200, json=reply)

    transport = httpx.MockTransport(server)
    monkeypatch.setattr(main, "get_agent", lambda: main.ScoutingAgent(api_key="a key", transport=transport))
    return requests


VECTOR = {"data": [{"index": 0, "embedding": [0.1] * 768}]}
REPORT = {"choices": [{"message": {"content": "A report."}, "finish_reason": "stop"}]}
CUT_OFF = {"choices": [{"message": {"content": "A rep"}, "finish_reason": "length"}]}
SLOW = httpx.ReadTimeout("slow")
REPORT_PATHS = [("POST", "/api/scout/receiver/wr1"), ("POST", "/api/scout/qb/qb1"), ("GET", "/api/scout/export-pdf/wr1")]


@pytest.mark.parametrize("method, path", REPORT_PATHS)
@pytest.mark.parametrize("write, embed, cost", [
    (503, 503, 0),
    (httpx.ConnectError("down"), httpx.ConnectError("down"), 0),
    (503, VECTOR, 0),  # nothing is paid to make a template searchable
    (SLOW, VECTOR, 1),  # the AI may have charged for it
    (CUT_OFF, VECTOR, 1),
    (REPORT, 503, 1),
    (REPORT, SLOW, 1),
])
def test_what_a_failed_report_costs(client, two_seasons, monkeypatch, method, path, write, embed, cost):
    requests = scripted(monkeypatch, write, embed)
    assert client.request(method, path).status_code == 200
    assert counts(two_seasons) == {("report", False): cost, ("report", True): cost, ("all", True): cost}
    assert ("embed" in requests) is (write is REPORT)


@pytest.mark.parametrize("embed, cost", [
    (503, 0), (403, 0), (httpx.ConnectTimeout("slow"), 0), (SLOW, 1), ({"data": []}, 1),
])
def test_what_a_failed_search_costs(client, two_seasons, monkeypatch, embed, cost):
    scripted(monkeypatch, 503, embed)
    assert client.post("/api/analytics/semantic-search", json={"query": "deep threat"}).status_code == 400
    assert counts(two_seasons) == {("report", False): cost, ("report", True): cost, ("all", True): cost}


def test_an_index_build_that_indexed_nobody_is_given_back(client, two_seasons, monkeypatch):
    scripted(monkeypatch, 503, 503)
    assert client.post("/api/scout/batch-index?season=2024").json()["indexed_count"] == 0
    assert set(counts(two_seasons).values()) == {0}


def test_failures_the_ai_may_charge_for_end_at_the_visitors_limit(client, two_seasons, monkeypatch):
    monkeypatch.setenv("AI_REPORTS_PER_VISITOR", "2")
    requests = scripted(monkeypatch, 503, SLOW)
    codes = [client.post("/api/analytics/semantic-search", json={"query": "deep"}).status_code for _ in range(5)]
    assert codes == [400, 400, 429, 429, 429]
    assert len(requests) == 4  # two tries for each search


def test_trying_a_failed_report_again_stays_free(client, two_seasons, monkeypatch):
    requests = scripted(monkeypatch, 503, VECTOR)
    monkeypatch.setattr(limits, "is_owner", lambda request: False)
    codes = [client.post("/api/scout/receiver/wr1").status_code for _ in range(4)]
    assert codes == [200, 503, 503, 503]
    assert "embed" not in requests and set(counts(two_seasons).values()) == {0}
