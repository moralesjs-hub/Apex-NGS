"""The headers that every response has."""
import os
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from src.api import main
from src.api.headers import BLITZ_URL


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
    assert "script-src 'self' 'wasm-unsafe-eval';" in rules and "frame-ancestors 'none'" in rules and "vercel.live" not in rules
    assert f"frame-src 'self' {BLITZ_URL};" in rules


def test_the_api_docs_can_load_their_scripts(policy):
    assert policy("/docs") is None


def test_on_vercel_there_are_no_api_docs():
    show = ("from fastapi.testclient import TestClient; from src.api import main; client = TestClient(main.app)\n"
            "for path in ('/docs', '/redoc', '/openapi.json'):\n"
            "    r = client.get(path); print('content-security-policy' in r.headers, 'swagger' in r.text or 'redoc' in r.text or 'paths' in r.text)")
    shown = subprocess.run([sys.executable, "-c", show], env={**os.environ, "VERCEL": "1"}, capture_output=True, text=True, check=True)
    assert shown.stdout.split() == ["True", "False"] * 3


def test_an_unexpected_error_has_them_and_says_nothing_about_why(monkeypatch):
    def broken(*args):
        raise RuntimeError("postgresql://user:password@host")

    main.app.dependency_overrides[main.get_db] = lambda: None
    monkeypatch.setattr(main, "find_position_stats", broken)
    try:
        response = TestClient(main.app, raise_server_exceptions=False).get("/api/analytics/positions/cb?season=2025")
    finally:
        main.app.dependency_overrides.clear()
    assert response.status_code == 500 and "password" not in response.text
    assert response.headers["x-frame-options"] == "DENY" and "default-src 'self'" in response.headers["content-security-policy"]


def test_only_previews_allow_the_toolbar(policy):
    assert "script-src 'self' 'wasm-unsafe-eval' https://vercel.live;" in policy(environment="preview")
    assert "vercel.live" not in policy(environment="production")
