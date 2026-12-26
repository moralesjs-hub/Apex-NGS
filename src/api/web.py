"""Serves the built web app (web/dist) from the API, so both share one port and origin."""
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

DEFAULT_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


def mount_web(app: FastAPI, dist: Path = DEFAULT_DIST) -> bool:
    """Call after every API route is registered: this adds a catch-all. Does nothing if the app isn't built."""
    index = dist / "index.html"
    if not index.is_file():
        return False

    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="web-assets")

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str):
        # Screens such as /compare are routed in the browser, so they all load index.html.
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        # Asset names change on every build, so index.html must be revalidated.
        return FileResponse(index, headers={"Cache-Control": "no-cache"})

    return True
