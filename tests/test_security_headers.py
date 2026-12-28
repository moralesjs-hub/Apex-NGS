"""The headers that every response has."""
import pytest
from fastapi.testclient import TestClient

from src.api import main


@pytest.fixture
def policy(monkeypatch):
    def _policy(path="/health", environment=""):
        monkeypatch.setenv("VERCEL_ENV", environment)
        headers = TestClient(main.app).get(path).headers
        assert (headers["x-content-type-options"], headers["x-frame-options"]) == ("nosniff", "DENY")
        assert "max-age" in headers["strict-transport-security"] and headers["referrer-policy"] == "strict-origin-when-cross-origin"
        return headers.get("content-security-policy")
    return _policy


@pytest.mark.parametrize("path", ["/health", "/api/nothing", "/api/cron/refresh"])
def test_answers_and_errors_have_them(policy, path):
    rules = policy(path)
    assert "script-src 'self' 'wasm-unsafe-eval';" in rules and "frame-ancestors 'none'" in rules and "vercel" not in rules


def test_the_api_docs_can_load_their_scripts(policy):
    assert policy("/docs") is None


def test_only_previews_allow_the_toolbar(policy):
    assert "script-src 'self' 'wasm-unsafe-eval' https://vercel.live;" in policy(environment="preview")
    assert "vercel" not in policy(environment="production")
