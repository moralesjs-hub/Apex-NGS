import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SESSION_MODULE = Path(__file__).resolve().parents[1] / "src" / "db" / "session.py"


def load_session_module(tmp_path, database_url):
    """Import a copy of session.py in a clean process, away from any local .env."""
    shutil.copy(SESSION_MODULE, tmp_path / "session.py")
    env = {k: v for k, v in os.environ.items() if k != "DATABASE_URL"}
    if database_url is not None:
        env["DATABASE_URL"] = database_url
    return subprocess.run(
        [sys.executable, "-c", "import session; print(session.engine.url.host)"],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize("database_url", [None, "", "   "])
def test_missing_database_url_stops_with_clear_error(tmp_path, database_url):
    result = load_session_module(tmp_path, database_url)

    assert result.returncode != 0
    assert "RuntimeError: DATABASE_URL is not set" in result.stderr


def test_engine_uses_database_url_from_environment(tmp_path):
    result = load_session_module(tmp_path, "postgresql://user:pw@db.example.test/app")

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "db.example.test"


def test_the_short_postgres_scheme_works(tmp_path):
    result = load_session_module(tmp_path, "postgres://user:pw@db.example.test/app")

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "db.example.test"
