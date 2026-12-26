"""Who may replace a saved scouting report."""
import pytest
from fastapi.testclient import TestClient

from src.agents.scouting_writer import ScoutingAgent, is_built_in
from src.api import limits, main
from src.db.models import AiUsage, ScoutingDossier
from src.db.session import get_db

VECTOR = [0.1] * 768
PLAYERS = [("receiver", "wr1"), ("qb", "qb1")]


class Gemini(ScoutingAgent):
    """Writes "AI report 1", "AI report 2" and so on. `text` None stands for every model failing."""

    def __init__(self):
        super().__init__(api_key="test-key")
        self.calls = 0
        self.text = "AI report"
        self.vector = VECTOR
        self.meanwhile = lambda: None

    def _call_resilient_llm(self, prompt):
        self.calls += 1
        self.meanwhile()
        return self.text and f"{self.text} {self.calls}"

    def embed_text(self, text):
        return self.vector


@pytest.fixture
def ai(monkeypatch):
    monkeypatch.setenv("VISITOR_SALT", "test salt")
    monkeypatch.delenv("ADMIN_TOKEN", raising=False)
    agent = Gemini()
    monkeypatch.setattr(main, "get_agent", lambda: agent)
    return agent


@pytest.fixture
def client(ai, two_seasons):
    main.app.dependency_overrides[get_db] = lambda: two_seasons
    yield TestClient(main.app)  # its address isn't local, so it is a visitor
    main.app.dependency_overrides.clear()


def save(db, player_id, text, embedding=None):
    db.add(ScoutingDossier(player_id=player_id, player_name="X", season=2025, dossier_text=text, embedding=embedding))
    db.commit()


def stored(db, player_id="wr1"):
    db.expire_all()
    [row] = db.query(ScoutingDossier).filter(ScoutingDossier.player_id == player_id)
    return row


def read(client, player_id="wr1"):
    return client.get(f"/api/scout/dossier/{player_id}?season=2025").json()


@pytest.mark.parametrize("kind, player_id", PLAYERS)
def test_a_visitor_gets_the_saved_report_instead_of_replacing_it(client, ai, two_seasons, kind, player_id):
    first = client.post(f"/api/scout/{kind}/{player_id}?season=2025").json()
    second = client.post(f"/api/scout/{kind}/{player_id}?season=2025").json()

    assert first["dossier"] == second["dossier"] == stored(two_seasons, player_id).dossier_text == "AI report 1"
    assert (second["indexed"], second["can_rewrite"], ai.calls) == (True, False, 1)
    # The visitor's own count and the site's, each for the first report only.
    assert [row.count for row in two_seasons.query(AiUsage)] == [1, 1]
    assert read(client, player_id)["can_rewrite"] is False


@pytest.mark.parametrize("kind, player_id", PLAYERS)
def test_the_owner_can_replace_a_saved_report(client, two_seasons, monkeypatch, kind, player_id):
    monkeypatch.setenv("ADMIN_TOKEN", "secret")
    save(two_seasons, player_id, "Old")
    url = f"/api/scout/{kind}/{player_id}?season=2025"

    assert client.post(url, headers={"X-Admin-Token": "wrong"}).json()["dossier"] == "Old"
    assert client.post(url, headers={"X-Admin-Token": "secret"}).json()["dossier"] == "AI report 1"
    assert stored(two_seasons, player_id).dossier_text == "AI report 1"


def test_the_owners_computer_may_rewrite_when_no_token_is_set(client, two_seasons, monkeypatch):
    save(two_seasons, "wr1", "Old")
    assert read(client)["can_rewrite"] is False
    monkeypatch.setattr(limits, "from_this_network", lambda request: True)
    assert read(client)["can_rewrite"] is True


def test_a_visitor_can_have_a_built_in_text_replaced_by_an_ai_report(client, ai, two_seasons):
    main.index_players(ai, two_seasons, main.select_index_leaders(two_seasons, season=2025)[0], [])
    assert is_built_in(stored(two_seasons).dossier_text)
    assert read(client)["can_rewrite"] is True

    assert client.post("/api/scout/receiver/wr1?season=2025").json()["dossier"] == "AI report 1"
    assert read(client)["can_rewrite"] is False


@pytest.mark.parametrize("kind, player_id", PLAYERS)
def test_reports_from_the_template_count_as_built_in(client, ai, two_seasons, kind, player_id):
    ai.text = None
    assert is_built_in(client.post(f"/api/scout/{kind}/{player_id}?season=2025").json()["dossier"])
    assert not is_built_in("### Scouting report\n\n1. **Separation & Route Profile**")


def test_without_a_key_a_visitor_cannot_replace_an_indexed_text(client, ai, two_seasons):
    save(two_seasons, "wr1", "Tactical Scouting Profile: X", VECTOR)
    ai.api_key = None
    assert read(client)["can_rewrite"] is False
    assert client.post("/api/scout/receiver/wr1?season=2025").json()["indexed"] is True
    assert ai.calls == 0


@pytest.mark.parametrize("text", ["Old AI report", "Tactical Scouting Profile: X"])
def test_a_failed_ai_run_keeps_the_saved_report(client, ai, two_seasons, monkeypatch, text):
    monkeypatch.setattr(limits, "from_this_network", lambda request: True)
    save(two_seasons, "wr1", text, VECTOR)
    ai.text = None
    answer = client.post("/api/scout/receiver/wr1?season=2025")

    assert (answer.status_code, "saved report was kept" in answer.json()["detail"]) == (503, True)
    assert (stored(two_seasons).dossier_text, stored(two_seasons).embedding is None) == (text, False)


def test_a_failed_embedding_does_not_drop_the_player_from_search(client, ai, two_seasons):
    save(two_seasons, "wr1", "Tactical Scouting Profile: X", VECTOR)
    ai.vector = []
    assert client.post("/api/scout/receiver/wr1?season=2025").json()["indexed"] is True
    assert (stored(two_seasons).dossier_text, stored(two_seasons).embedding is None) == ("AI report 1", False)


def test_a_report_saved_while_another_was_being_written_is_kept(client, ai, two_seasons):
    ai.meanwhile = lambda: save(two_seasons, "wr1", "From another visitor")
    assert client.post("/api/scout/receiver/wr1?season=2025").json()["dossier"] == "From another visitor"
    assert stored(two_seasons).dossier_text == "From another visitor"
