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
        self.sent = True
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
    # The visitor's own count and the site's two, each for the first report only.
    assert [row.count for row in two_seasons.query(AiUsage)] == [1, 1, 1]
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


def test_a_pdf_saves_the_report_it_paid_for(client, ai, two_seasons):
    for _ in range(2):
        assert client.get("/api/scout/export-pdf/wr1?season=2025").content.startswith(b"%PDF")
    assert (ai.calls, stored(two_seasons).dossier_text, stored(two_seasons).season) == (1, "AI report 1", 2025)
    assert client.post("/api/scout/receiver/wr1?season=2025").json()["dossier"] == "AI report 1"
    assert read(client)["indexed"] is True and ai.calls == 1


def test_a_pdf_never_replaces_a_saved_report(client, ai, two_seasons, monkeypatch):
    monkeypatch.setattr(limits, "is_owner", lambda request: True)
    save(two_seasons, "wr1", "Old")
    assert client.get("/api/scout/export-pdf/wr1?season=2025").status_code == 200
    assert (ai.calls, stored(two_seasons).dossier_text) == (0, "Old")


@pytest.mark.parametrize("meanwhile", [None, "From another visitor", "Tactical Scouting Profile: X"])
def test_a_pdf_is_made_when_the_ai_fails(client, ai, two_seasons, meanwhile):
    ai.text = None
    if meanwhile:
        ai.meanwhile = lambda: save(two_seasons, "wr1", meanwhile)
    response = client.get("/api/scout/export-pdf/wr1?season=2025")
    assert (response.status_code, response.content[:4]) == (200, b"%PDF")
    text = stored(two_seasons).dossier_text
    assert text == meanwhile if meanwhile else is_built_in(text)


def test_a_player_below_the_cutoff_gets_the_same_prompt_from_a_pdf(client, ai, two_seasons, monkeypatch):
    two_seasons.query(main.NGSRecipientMetric).update({"targets": 3})
    two_seasons.commit()
    prompts = []
    monkeypatch.setattr(ai, "_call_resilient_llm", lambda prompt: prompts.append(prompt) or "AI report")
    client.get("/api/scout/export-pdf/wr1?season=2025")
    two_seasons.query(ScoutingDossier).delete()
    two_seasons.commit()
    client.post("/api/scout/receiver/wr1?season=2025")
    assert len(prompts) == 2 and prompts[0] == prompts[1]


@pytest.fixture
def printed(monkeypatch):
    """The texts that went into the PDFs."""
    texts, real = [], main.generate_scouting_pdf
    monkeypatch.setattr(main, "generate_scouting_pdf", lambda **data: texts.append(data["dossier_text"]) or real(**data))
    return texts


def test_a_pdf_made_during_an_outage_does_not_keep_the_template(client, ai, two_seasons, printed):
    pdf = "/api/scout/export-pdf/wr1?season=2025"
    ai.text = None
    assert [client.get(pdf).status_code for _ in range(2)] == [200, 200]  # the second try fails as well
    ai.text = "AI report"
    assert [client.get(pdf).status_code for _ in range(2)] == [200, 200]

    assert [is_built_in(text) for text in printed] == [True, True, False, False]
    assert ai.calls == 3 and stored(two_seasons).dossier_text == printed[-1] == "AI report 3"


@pytest.mark.parametrize("limit, key", [("0", "test-key"), ("20", None)])
def test_a_pdf_uses_the_built_in_text_when_no_report_can_be_written(client, ai, two_seasons, monkeypatch, printed, limit, key):
    monkeypatch.setenv("AI_REPORTS_PER_VISITOR", limit)
    ai.api_key = key
    save(two_seasons, "wr1", "Tactical Scouting Profile: X", VECTOR)
    assert client.get("/api/scout/export-pdf/wr1?season=2025").status_code == 200
    assert (printed, ai.calls) == (["Tactical Scouting Profile: X"], 0)


def test_a_player_below_the_cutoff_gets_the_leaderboards_separation_index(client, two_seasons):
    listed = main.receiver_numbers(two_seasons, "wr1", 2025)["route_separation_index"]
    two_seasons.query(main.NGSRecipientMetric).update({"targets": 3})
    two_seasons.commit()
    assert main.receiver_numbers(two_seasons, "wr1", 2025)["route_separation_index"] == listed


OLD_TEMPLATE = """### Tactical Scouting Dossier: X
*(Synthesized via Spatial Tracking Telemetry & NFL Coaching Heuristics)*

**1. Separation & Route Profile:**
- Old numbers

**2. Coverage Vulnerabilities:**
- Can be contained with disciplined Cover 3 match principles.
"""


def test_an_old_built_in_report_is_shown_with_todays_advice_and_stays_as_saved(client, ai, two_seasons, printed):
    ai.api_key = None
    save(two_seasons, "wr1", OLD_TEMPLATE)
    fresh = ai._synthesize_analytical_receiver_dossier("X", main.receiver_numbers(two_seasons, "wr1", 2025)).split("\n", 1)[1]

    client.get("/api/scout/export-pdf/wr1?season=2025")
    shown = [read(client)["dossier"], client.post("/api/scout/receiver/wr1?season=2025").json()["dossier"], *printed]
    assert [text.split("\n", 1)[1] for text in shown] == [fresh] * 3
    assert stored(two_seasons).dossier_text == OLD_TEMPLATE


def test_an_index_text_is_shown_without_its_unmeasured_praise(client, two_seasons):
    text = "Tactical Scouting Profile: X. Targets 80. Archetype: winning against press coverage."
    save(two_seasons, "wr1", text, VECTOR)
    assert read(client)["dossier"] == "Tactical Scouting Profile: X. Targets 80."
    assert stored(two_seasons).dossier_text == text


def test_an_ai_report_is_shown_as_it_was_written(client, two_seasons):
    text = "**1. Separation & Route Profile:** Archetype: use Cover 3."
    save(two_seasons, "wr1", text)
    assert read(client)["dossier"] == text


def test_an_old_built_in_quarterback_report_is_shown_without_its_unmeasured_claims(client, ai, two_seasons):
    ai.api_key = None
    old = """### Tactical Scouting Dossier: X
*(Synthesized via Passing Pressure Telemetry & NFL Front-Seven Heuristics)*

**1. Pocket Timing & Release Mechanics:**
- **Mechanics Analysis:** Extends plays outside the pocket but invites strip-sacks.
"""
    save(two_seasons, "qb1", old)
    fresh = ai._synthesize_analytical_qb_dossier("QB qb1", main.qb_numbers(two_seasons, "qb1", 2025))

    assert read(client, "qb1")["dossier"] == client.post("/api/scout/qb/qb1?season=2025").json()["dossier"] == fresh
    assert "strip-sacks" not in fresh and stored(two_seasons, "qb1").dossier_text == old


def test_a_quarterback_below_the_cutoff_gets_a_report_too(client, two_seasons):
    listed = main.qb_numbers(two_seasons, "qb1", 2025)
    two_seasons.query(main.NGSPassingMetric).update({"attempts": 3})
    two_seasons.commit()
    few = main.qb_numbers(two_seasons, "qb1", 2025)
    assert {key: listed[key] for key in few} == {**few, "pressure_risk_index": listed["pressure_risk_index"]}
