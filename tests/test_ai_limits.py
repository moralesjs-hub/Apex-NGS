"""Daily limits on AI requests, and who a visitor is."""
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import date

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


def visitor(host="203.0.113.7", *forwarded):
    headers = [(b"x-forwarded-for", value.encode()) for value in forwarded]
    return Request({"type": "http", "client": (host, 1234), "headers": headers})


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
    assert counts(db) == {("question", False): 1, ("all", True): 1}


def test_requests_at_the_same_moment_stay_within_the_limit(tmp_path, monkeypatch):
    monkeypatch.setenv("AI_QUESTIONS_PER_VISITOR", "5")
    monkeypatch.setenv("AI_REQUESTS_PER_DAY", "8")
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
        assert sum(row.count for row in rows if row.kind == "question") == 8
        assert all(row.count <= 5 for row in rows if row.kind == "question")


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


# The endpoints that already used Gemini

class CountingAgent(main.ScoutingAgent):
    def _call_resilient_llm(self, prompt):
        return "text"

    def embed_text(self, text):
        return [0.1] * 768 if text.strip() else []


@pytest.fixture
def client(two_seasons, monkeypatch):
    monkeypatch.setattr(main, "get_agent", lambda: CountingAgent(api_key="a key"))
    main.app.dependency_overrides[get_db] = lambda: two_seasons
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


PAID = [
    ("POST", "/api/scout/receiver/wr1", None), ("POST", "/api/scout/qb/qb1", None),
    ("POST", "/api/scout/batch-index?season=2024", None), ("GET", "/api/scout/export-pdf/wr2?season=2024", None),
    ("POST", "/api/analytics/semantic-search", {"query": "deep threat"}),
]


@pytest.mark.parametrize("method, path, body", PAID)
def test_paid_endpoints_count_as_one_report(client, two_seasons, monkeypatch, method, path, body):
    monkeypatch.setenv("AI_REPORTS_PER_VISITOR", "1")

    assert client.request(method, path, json=body).status_code == 200
    assert counts(two_seasons) == {("report", False): 1, ("all", True): 1}
    if "export-pdf" not in path:
        assert client.request(method, path, json=body).status_code == 429


def test_a_saved_report_as_pdf_and_a_missing_player_are_free(client, two_seasons):
    client.post("/api/scout/receiver/wr1?season=2024")
    before = counts(two_seasons)
    assert client.get("/api/scout/export-pdf/wr1?season=2024").status_code == 200
    assert client.post("/api/scout/receiver/nobody").status_code == 404
    assert client.post("/api/analytics/semantic-search", json={"query": " "}).status_code == 400
    assert counts(two_seasons) == before


@pytest.mark.parametrize("key", [None, "your_gemini_api_key_here"])
def test_nothing_is_counted_without_a_key(client, two_seasons, monkeypatch, key):
    monkeypatch.setattr(main, "get_agent", lambda: CountingAgent(api_key=key))
    assert client.post("/api/scout/receiver/wr1").status_code == 200
    assert counts(two_seasons) == {}
