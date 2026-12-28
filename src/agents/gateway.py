"""Calls the AI models through Vercel AI Gateway, in OpenAI's format.

The gateway goes to another provider by itself when one is down, so there is one model here and no fallback.
"""
import json
import logging
import math
import os
import re
import time
from typing import AsyncIterator, List, Optional

import httpx

logger = logging.getLogger(__name__)

URL = "https://ai-gateway.vercel.sh/v1"
VECTOR_SIZE = 768  # what the database stores
PLACEHOLDER = "your_ai_gateway_api_key_here"  # .env.example ships it, and it is not a key
OPTIONS = {"gateway": {"disallowPromptTraining": True}}


# The prompts forbid both, but models slip. The joiner and the last two hold parts of an emoji together.
EMOJI = re.compile("[\U0001f000-\U0001faff\u2300-\u23ff\u2600-\u27bf\u2b00-\u2bff\u200d\ufe0f\u20e3]")


def clean(text: str) -> str:
    """What the AI wrote, without emoji and long dashes. Dashes stay readable, and scores keep the en dash."""
    return EMOJI.sub("", text).replace("\u2014", "\u2013")


class Failed(Exception):
    """One request gave nothing usable. The text never holds the key or what the gateway said."""

    def __init__(self, reason: str, final: bool = False, sent: bool = True, wait: Optional[float] = None):
        super().__init__(reason)
        self.wait = wait  # set when too much was asked at once: the seconds to wait, 0 if the gateway didn't say
        self.final = final  # trying again would fail the same way
        self.sent = sent  # the model may have done the work, and it may have been charged for


def api_key() -> str:
    key = os.getenv("AI_GATEWAY_API_KEY", "").strip()
    return "" if key == PLACEHOLDER else key


def model() -> str:
    return os.getenv("AI_MODEL", "").strip() or "openai/gpt-4o-mini"


def embedding_model() -> str:
    return os.getenv("AI_EMBEDDING_MODEL", "").strip() or "openai/text-embedding-3-small"


def _address(path: str) -> str:
    # tests/fake_gateway.py stands in for the gateway on a developer's computer. A deployed site only knows the real one.
    base = "" if os.getenv("VERCEL") else os.getenv("AI_GATEWAY_URL", "").strip().rstrip("/")
    return f"{base or URL}/{path}"


def _refusal(response: httpx.Response, content: bytes) -> Failed:
    status, kind = response.status_code, None
    after = response.headers.get("retry-after", "")
    wait = float(after) if after.isdecimal() else 0.0
    try:
        error = json.loads(content)
        nested = error.get("error")
        kind = (nested if isinstance(nested, dict) else error).get("type")
    except (ValueError, AttributeError):
        pass
    # Only its type. The message can repeat what the visitor wrote.
    kind = kind if isinstance(kind, str) and kind.replace("_", "").isalnum() and len(kind) <= 60 else "no type"
    return Failed(f"HTTP {status}, {kind}", final=status not in (408, 429) and status < 500, sent=False,
                  wait=wait if status == 429 else None)


def _lost(error: httpx.HTTPError) -> Failed:
    unsent = isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout))
    return Failed(type(error).__name__, sent=not unsent)


def _request(key: str, body: dict, seconds: float) -> dict:
    seconds = max(seconds, 0.1)
    return {
        "headers": {"Authorization": f"Bearer {key}"}, "json": {**body, "providerOptions": OPTIONS},
        "timeout": httpx.Timeout(seconds, connect=min(seconds, 5.0)),
    }


def _log(name: str, started: float, used: Optional[dict]) -> None:
    used = used if isinstance(used, dict) else {}
    logger.info("Model %s replied in %.1f s, %s tokens in, %s out", name, time.monotonic() - started,
                used.get("prompt_tokens", "?"), used.get("completion_tokens", "?"))


def _post(client: httpx.Client, key: str, path: str, body: dict, seconds: float) -> dict:
    started = time.monotonic()
    try:
        response = client.post(_address(path), **_request(key, body, seconds))
    except httpx.HTTPError as error:
        raise _lost(error) from None
    if response.status_code != 200:
        raise _refusal(response, response.content)
    try:
        reply = response.json()
    except ValueError:
        reply = None
    if not isinstance(reply, dict):
        raise Failed("unreadable response")
    _log(body["model"], started, reply.get("usage"))
    return reply


def complete(client: httpx.Client, key: str, body: dict, seconds: float) -> dict:
    """The JSON reply to one chat request, or Failed after at most about `seconds`."""
    return _post(client, key, "chat/completions", {"model": model(), **body}, seconds)


def embed(client: httpx.Client, key: str, texts: List[str], seconds: float) -> List[List[float]]:
    """One vector of length 1 for each text, in the same order."""
    body = {"model": embedding_model(), "input": texts, "dimensions": VECTOR_SIZE}
    reply = _post(client, key, "embeddings", body, seconds)
    try:
        found = {item["index"]: [float(value) for value in item["embedding"]] for item in reply["data"]}
        vectors = [found[number] for number in range(len(texts))]
        lengths = [math.hypot(*vector) for vector in vectors]
    except (KeyError, TypeError, ValueError):
        raise Failed("unreadable vectors") from None
    if any(len(vector) != VECTOR_SIZE or not 0 < length < math.inf for vector, length in zip(vectors, lengths)):
        raise Failed("unusable vectors")
    # Search tells these from the vectors of an earlier model by their length.
    return [[value / length for value in vector] for vector, length in zip(vectors, lengths)]


async def _lines(response: httpx.Response) -> AsyncIterator[str]:
    """Split at line feeds only. httpx also splits at characters that may stand inside the text, such as U+2028."""
    rest = b""
    async for part in response.aiter_bytes():
        *lines, rest = (rest + part).split(b"\n")
        for line in lines:
            yield line.decode("utf-8", "replace")
    yield rest.decode("utf-8", "replace")


async def stream(client: httpx.AsyncClient, key: str, body: dict, seconds: float) -> AsyncIterator[dict]:
    """The choices of one chat request as they arrive. Raises Failed if the stream ends before its last line.

    `seconds` is how long to wait for each part. The caller limits the whole.
    """
    started, used = time.monotonic(), None
    body = {"model": model(), "stream": True, **body}
    try:
        async with client.stream("POST", _address("chat/completions"), **_request(key, body, seconds)) as response:
            if response.status_code != 200:
                raise _refusal(response, await response.aread())
            async for line in _lines(response):
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    _log(body["model"], started, used)
                    return
                try:
                    part = json.loads(data)
                    if part.get("error"):
                        raise Failed("the stream reported an error")
                    used = part.get("usage") or used
                    choices = part.get("choices") or []
                    choice = choices[0] if choices else None
                except (ValueError, AttributeError, TypeError, LookupError):
                    raise Failed("unreadable stream") from None
                if isinstance(choice, dict):
                    yield choice
    except httpx.HTTPError as error:
        raise _lost(error) from None
    raise Failed("the stream was cut off")


def text_of(reply: dict) -> Optional[str]:
    """The text of a finished answer."""
    try:
        choice = reply["choices"][0]
        if choice.get("finish_reason") not in (None, "stop"):
            return None
        return clean(choice["message"].get("content") or "").strip() or None
    except (KeyError, IndexError, TypeError, AttributeError):
        return None
