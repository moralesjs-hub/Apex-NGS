"""Calls Gemini over REST, for scouting reports and start/sit questions.

The pinned SDK had no time limits, and dropped the thought signatures that Gemini 3 needs back between function calls.
When a model is slow, overloaded or over its quota, it is tried last for a while, so that the next visitor doesn't
wait for it too.
"""
import logging
import os
import re
import threading
import time
from typing import Dict, List, Optional

import httpx

logger = logging.getLogger(__name__)

PRIMARY_MODEL = os.getenv("PRIMARY_MODEL") or "gemini-3.8-flash"
FALLBACK_MODEL = os.getenv("FALLBACK_MODEL") or "gemini-3.6-flash"
# A smaller model, so usually still quick when the others are overloaded.
LAST_MODEL = os.getenv("LAST_MODEL") or "gemini-3.5-flash-lite"
EMBEDDING_MODEL = "gemini-embedding-001"
URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:{method}"

REST = 60.0  # seconds a model that failed is tried last
LONG_REST = 3600.0  # when waiting a minute can't help: the daily quota is used up, or there is no such model

_resting: Dict[str, float] = {}  # model: when it may go first again
_lock = threading.Lock()


class Failed(Exception):
    """One request gave nothing usable. The text never holds the key."""

    def __init__(self, reason: str, final: bool = False, sent: bool = True, wait: float = 0.0):
        super().__init__(reason)
        self.final = final  # another model would fail the same way
        self.sent = sent  # Gemini may have done the work, and charged for it
        self.wait = wait  # seconds before this model can work again


def models() -> List[str]:
    """Every model once, the ones that failed lately at the end."""
    now = time.monotonic()
    with _lock:
        until = {model: end for model, end in _resting.items() if end > now}
    return sorted(dict.fromkeys([PRIMARY_MODEL, FALLBACK_MODEL, LAST_MODEL]), key=lambda model: until.get(model, 0.0))


def _rest(model: str, seconds: float) -> None:
    with _lock:
        _resting[model] = time.monotonic() + seconds


def thinking(model: str) -> dict:
    """The generationConfig entry for quick answers. Models before Gemini 3 reject it."""
    version = re.match(r"gemini-(\d+)", model)
    return {"thinkingConfig": {"thinkingLevel": "low"}} if version is None or int(version[1]) >= 3 else {}


def _refusal(response: httpx.Response, key: str) -> Failed:
    status = response.status_code
    said, quotas, wait = "no details", [], 0.0
    try:
        error = response.json()["error"]
        said = str(error["message"])[:200]
        for detail in error.get("details") or []:
            quotas += [f"{v.get('quotaId')} (limit {v.get('quotaValue')})" for v in detail.get("violations") or []]
            if re.fullmatch(r"[\d.]+s", str(detail.get("retryDelay"))):
                wait = float(detail["retryDelay"][:-1])
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    if status == 404 or any("PerDay" in quota for quota in quotas):
        wait = LONG_REST
    text = f"HTTP {status}, {said}" + (f" Quota: {', '.join(quotas)}" if quotas else "")
    retryable = status in (404, 408, 429) or status >= 500
    return Failed(text.replace(key, "[key]"), final=not retryable, sent=False, wait=wait)


def post(client: httpx.Client, key: str, model: str, body: dict, seconds: float, method: str = "generateContent") -> dict:
    """The JSON reply to one request, or Failed after at most about `seconds`."""
    seconds, started = max(seconds, 0.1), time.monotonic()
    try:
        response = client.post(
            URL.format(model=model, method=method),
            headers={"x-goog-api-key": key},
            json=body,
            timeout=httpx.Timeout(seconds, connect=min(seconds, 5.0)),
        )
    except httpx.HTTPError as error:
        _rest(model, REST)
        unsent = isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout))
        raise Failed(type(error).__name__, sent=not unsent) from None
    if response.status_code != 200:
        failure = _refusal(response, key)
        if not failure.final:
            _rest(model, max(REST, failure.wait))
        raise failure
    with _lock:
        _resting.pop(model, None)
    try:
        reply = response.json()
    except ValueError:
        raise Failed("unreadable response") from None
    # What it used is what it costs. Output includes thinking.
    used = (reply.get("usageMetadata") if isinstance(reply, dict) else None) or {}
    output = (used.get("candidatesTokenCount") or 0) + (used.get("thoughtsTokenCount") or 0)
    logger.info("Gemini model %s replied in %.1f s, %s tokens in, %s out",
                model, time.monotonic() - started, used.get("promptTokenCount", "?"), output)
    return reply


def text_of(reply: dict) -> Optional[str]:
    """The text of a finished answer, without the model's thinking."""
    try:
        candidate = reply["candidates"][0]
        if candidate.get("finishReason") not in (None, "STOP"):
            return None
        parts = candidate["content"]["parts"]
        return "".join(part.get("text") or "" for part in parts if not part.get("thought")).strip() or None
    except (KeyError, IndexError, TypeError, AttributeError):
        return None
