"""Endpoints added for the web app, and serving its build."""
import re
import threading
from html import unescape

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from src.api import main, web
from src.api.web import mount_web
from src.db.models import FantasyPlayer, PlayerStat, ScoutingDossier
from src.db.session import get_db
from tests.conftest import UNIT_VECTOR


@pytest.fixture
def client(two_seasons):
    main.app.dependency_overrides[get_db] = lambda: two_seasons
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_trend_lists_weeks_without_the_season_total(client):
    receiver = client.get("/api/analytics/player-trend/wr1?season=2024").json()
    assert receiver["weeks"] == [{"week": 1, "targets": 20, "separation": 9.0, "cushion": 6.0}]

    passer = client.get("/api/analytics/player-trend/qb1").json()
    assert passer["season"] == 2025
    assert passer["weeks"] == [{"week": 1, "attempts": 30, "time_to_throw": 2.7, "passer_rating": 1.0}]


def test_trend_is_empty_for_a_player_without_weekly_rows(client):
    assert client.get("/api/analytics/player-trend/wr2?season=2024").json()["weeks"] == []


def test_trend_has_every_season_newest_first_with_the_figures_of_the_lists(client):
    seasons = client.get("/api/analytics/player-trend/wr1?season=2024").json()["seasons"]
    assert [(row["season"], row["separation"]) for row in seasons] == [(2025, 4.0), (2024, 2.0)]
    listed = client.get("/api/analytics/receivers?season=2025").json()["data"][0]
    assert seasons[0].items() <= listed.items()

    passer = client.get("/api/analytics/player-trend/qb1").json()["seasons"]
    assert [(row["season"], row["passer_rating"]) for row in passer] == [(2025, 110.0), (2024, 80.0)]
    assert [row["season"] for row in client.get("/api/analytics/player-trend/wr2").json()["seasons"]] == [2024]
    assert client.get("/api/analytics/player-trend/nobody").json()["seasons"] == []


def test_saved_dossier_is_read_per_season_and_never_generated(client, two_seasons):
    two_seasons.add(ScoutingDossier(player_id="wr1", player_name="WR", season=2024, dossier_text="Saved"))
    two_seasons.commit()

    saved = client.get("/api/scout/dossier/wr1?season=2024").json()
    assert (saved["dossier"], saved["indexed"]) == ("Saved", False)
    assert client.get("/api/scout/dossier/wr1?season=2025").json()["dossier"] is None
    assert two_seasons.query(ScoutingDossier).count() == 1


@pytest.mark.parametrize("key, configured", [("", False), ("your_ai_gateway_api_key_here", False), ("real", True)])
def test_status_reports_index_size_and_the_ai_key(client, two_seasons, monkeypatch, key, configured):
    monkeypatch.setenv("AI_GATEWAY_API_KEY", key)
    two_seasons.add_all([
        ScoutingDossier(player_id="a", player_name="A", season=2024, dossier_text="x", embedding=UNIT_VECTOR),
        ScoutingDossier(player_id="old", player_name="O", season=2024, dossier_text="from another model", embedding=[0.02] * 768),
        ScoutingDossier(player_id="b", player_name="B", season=2024, dossier_text="not searchable"),
    ])
    two_seasons.commit()

    status = client.get("/api/system/status").json()
    assert status["seasons"] == [2025, 2024]
    assert status["indexed_dossiers"] == {"2024": 1}
    assert status["ai_configured"] is configured
    assert status["ai_model"] == "openai/gpt-4o-mini"


def test_other_websites_may_not_read_the_api(client):
    response = client.get("/api/analytics/seasons", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


@pytest.mark.parametrize("change, says", [
    ({"query": "x" * 301}, "300 characters"), ({"limit": 21}, "1 to 20"), ({"limit": -1}, "1 to 20"),
])
def test_a_search_too_large_is_refused_in_a_sentence(client, change, says):
    response = client.post("/api/analytics/semantic-search", json={"query": "deep threat", **change})
    assert response.status_code == 422 and says in response.json()["detail"]


def test_built_web_app_is_served_without_hiding_the_api(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "app.js").write_text("js")
    (tmp_path / "index.html").write_text("web app")
    app = FastAPI()
    app.get("/api/thing")(lambda: "thing")
    assert mount_web(app, tmp_path)
    client = TestClient(app)

    assert client.get("/").text == "web app"
    assert client.get("/compare").text == "web app"
    script = client.get("/assets/app.js")
    assert script.text == "js" and "immutable" in script.headers["cache-control"]
    assert "immutable" not in client.get("/").headers["cache-control"]
    assert client.get("/api/thing").json() == "thing"
    assert client.get("/api/unknown").status_code == 404


def test_api_runs_without_a_web_build(tmp_path):
    assert not mount_web(FastAPI(), tmp_path)


@pytest.fixture
def site(tmp_path, session_factory, monkeypatch):
    """The built web app with two players in the database. Call it with an address to get the page."""
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<head>\n    <title>Apex-NGS</title>\n  </head>")
    (tmp_path / "share.png").write_bytes(b"png")
    for name in ("VERCEL", "VERCEL_ENV", "VERCEL_PROJECT_PRODUCTION_URL", "ALLOWED_ORIGINS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(web, "SessionLocal", session_factory)
    with session_factory() as db:
        for player_id, name in [("00-1", "Jahmyr Gibbs"), ("00-2", 'Chuba "<b>" O\'Hubbard')]:
            db.add(FantasyPlayer(player_id=player_id, player_name=name, search_name=name, position="RB", last_season=2026))
        db.add(PlayerStat(player_id="00-7", player_name="Roquan Smith", position="lb", team="BAL", season=2026, week=0, stats={}))
        db.commit()
    app = FastAPI()
    mount_web(app, tmp_path)
    client = TestClient(app, base_url="http://localhost:8000")
    return lambda address, **headers: client.get(address, headers=headers)


def tag(page, name):
    found = re.search(f'<meta (?:property|name)="{name}" content="([^"]*)" />', page.text)
    return unescape(found[1]) if found else None


def title(page):
    return unescape(re.search("<title>(.*)</title>", page.text)[1])


def test_each_page_says_what_it_is(site):
    first, search = site("/"), site("/Search/")
    assert title(first) == "Apex-NGS: Next Gen Stats for everyday fans" and title(search) == "Search | Apex-NGS"
    assert "start or sit" in tag(first, "description")
    assert tag(first, "og:description") == tag(first, "description") != tag(search, "description")
    assert tag(first, "og:image") == "http://localhost:8000/share.png"
    assert tag(first, "twitter:card") == "summary_large_image"
    for name in ("title", "description", "image", "image:alt"):
        assert tag(first, f"twitter:{name}") == tag(first, f"og:{name}")
    assert title(site("/nothing")) == "Not found | Apex-NGS" and tag(site("/nothing"), "og:url") is None


def test_the_simulator_names_both_of_its_parts(site):
    about = tag(site("/simulator?round=2"), "description")
    assert "chance of a catch" in about and "caught or picked" in about
    assert len(about) <= 160  # Search engines cut what is longer.


@pytest.mark.parametrize("address, expected", [
    ("/start-sit?p=00-1,00-2&week=16", 'Jahmyr Gibbs or Chuba "<b>" O\'Hubbard'),
    ("/start-sit?p=00-1", "Start/Sit"),
    ("/start-sit?p=00-1,00-9", "Start/Sit"),
    ("/compare?a=00-1&b=00-2", 'Jahmyr Gibbs and Chuba "<b>" O\'Hubbard compared'),
    ("/compare?a=00-1&b=00-1", "Compare"),
    ("/receivers?wr=00-1", "Jahmyr Gibbs"),
    ("/?wr=00-1&season=2026", "Jahmyr Gibbs"),
    ("/?q=gibbs", "Wide receivers"),
    ("/linebackers?player=00-7", "Roquan Smith"),
    ("/linebackers?player=00-9", "Linebackers"),
    ("/quarterbacks?wr=00-1", "Quarterbacks"),
    ("/simulator?play=2025_09_CHI_CIN-5069&cover=cover-1", "Simulator"),
    ("/simulator?round=12", "Caught or picked? Round 12"),
    ("/simulator?round=<b>1", "Caught or picked?"),
])
def test_links_about_players_and_rounds_name_them(site, address, expected):
    page = site(address)
    assert title(page) == tag(page, "og:title") == f"{expected} | Apex-NGS"
    assert "<b>" not in page.text


@pytest.mark.parametrize("address", [
    '/start-sit?p="><script>alert(1)</script>,00-1', "/compare?a=%22%3E%3Cscript%3E&b='onload=x", '/receivers?wr="><script>&"><script>=1',
    "/%22%3E%3Cscript%3E", "/quarterbacks?qb=" + "x" * 5000,
])
def test_an_address_cannot_add_markup(site, address):
    page = site(address, host='localhost"><script>')
    assert page.status_code == 200
    assert "<script" not in page.text and "onload=x" not in page.text.replace("%27onload%3Dx", "")
    assert set(re.sub(r"<title>[^<>]*</title>|<meta (property|name)=\"[a-z:_]+\" content=\"[^\"<>]*\" />", "", page.text).split()) == {"<head>", "</head>"}


def test_a_shared_lineup_keeps_the_roster_out_of_the_preview(site):
    page = site("/lineup?roster=00-1,00-2")
    assert "00-1" not in page.text and "Gibbs" not in page.text
    assert title(page) == "Lineup | Apex-NGS" and tag(page, "og:url") is None
    assert tag(site("/lineup"), "og:url") == "http://localhost:8000/lineup"


def test_tags_only_name_an_address_that_is_known_to_be_this_site(site, monkeypatch):
    assert tag(site("/", host="evil.example"), "og:image") is None
    assert tag(site("/", host="evil.example"), "twitter:card") == "summary"
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://stats.example.com")
    assert tag(site("/", host="evil.example"), "og:image") == "https://stats.example.com/share.png"
    monkeypatch.setenv("VERCEL", "1")
    assert tag(site("/", host="preview.vercel.app"), "og:url") == "https://preview.vercel.app/"
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("VERCEL_PROJECT_PRODUCTION_URL", "apex.example")
    assert tag(site("/start-sit?p=00-1,00-2", host="other.example"), "og:url") == "https://apex.example/start-sit?p=00-1%2C00-2"


def test_pages_load_without_names_when_the_database_is_down_or_slow(site, monkeypatch):
    def down():
        raise OperationalError("select", {}, Exception("down"))

    monkeypatch.setattr(web, "SessionLocal", down)
    assert title(site("/receivers?wr=00-1")) == "Wide receivers | Apex-NGS"

    release = threading.Event()
    monkeypatch.setattr(web, "NAMES_TIMEOUT", 0.05)
    monkeypatch.setattr(web, "_read_names", lambda ids: release.wait(5))
    try:
        for _ in range(4):
            assert title(site("/receivers?wr=00-1")) == "Wide receivers | Apex-NGS"
    finally:
        release.set()


def test_the_preview_picture_is_served_as_a_picture(site):
    picture = site("/share.png")
    assert picture.content == b"png" and picture.headers["content-type"] == "image/png"
    assert "max-age=86400" in picture.headers["cache-control"]
    assert "<title>" in site("/index.html").text and "<title>" in site("/%2e%2e/share.png").text
