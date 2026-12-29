"""Security headers on every response, pages and files included: on Vercel too, FastAPI serves them all."""
import os
import re
from typing import Dict

from starlette.datastructures import MutableHeaders

# The toolbar that Vercel adds to preview deployments.
TOOLBAR = {
    "script-src": "https://vercel.live", "connect-src": "https://vercel.live wss://ws-us3.pusher.com",
    "img-src": "https://vercel.live https://vercel.com", "style-src": "https://vercel.live",
    "font-src": "https://vercel.live https://assets.vercel.com", "frame-src": "https://vercel.live",
}
_DEFAULT_BLITZ_URL = "https://sports-llm-web.vercel.app"
_ORIGIN_RE = re.compile(r"^https?://[A-Za-z0-9.-]+(?::\d{1,5})?$")
_raw_blitz = os.getenv("BLITZ_URL", "").strip().rstrip("/")
# The site that is shown as Blitz, also in web/src/blitz/Blitz.tsx. Only a clean origin may enter frame-src.
BLITZ_URL = _raw_blitz if _ORIGIN_RE.fullmatch(_raw_blitz) else _DEFAULT_BLITZ_URL
CSP = {
    "default-src": "'self'",
    "script-src": "'self' 'wasm-unsafe-eval'",  # the reader of screenshots is WebAssembly
    "worker-src": "'self' blob:",
    "style-src": "'self' 'unsafe-inline'",
    "img-src": "'self' data: blob:",
    "font-src": "'self' data:",
    "connect-src": "'self' data: blob: https://api.sleeper.app",
    "frame-src": f"'self' {BLITZ_URL}",
    "object-src": "'none'",
    "base-uri": "'self'",
    "form-action": "'self'",
    "frame-ancestors": "'none'",
}
HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Strict-Transport-Security": "max-age=63072000",
}
DOCS = ("/docs", "/redoc")  # FastAPI's own pages load their scripts from another site. They are off on Vercel


def content_policy() -> str:
    rules: Dict[str, str] = dict(CSP)
    if os.getenv("VERCEL_ENV") == "preview":
        for name, sources in TOOLBAR.items():
            rules[name] = f"{rules.get(name, '')} {sources}".strip()
    return "; ".join(f"{name} {sources}" for name, sources in rules.items())


def headers_for(path: str) -> Dict[str, str]:
    if path in DOCS and not os.getenv("VERCEL"):
        return HEADERS
    return {**HEADERS, "Content-Security-Policy": content_policy()}


class SecurityHeaders:
    """Works on the raw messages, because Starlette's BaseHTTPMiddleware would sit between a stream and its reader."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in headers_for(scope["path"]).items():
                    headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)
