"""The seasons that the web app's own history files don't have yet, in the same columns."""
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from src.analytics.history import find_history
from src.db.session import get_db
from src.ingestion.history import COLUMNS

router = APIRouter()


@router.get("/api/analytics/history/{table}")
def get_history(table: str, response: Response, after: int = Query(ge=1998, le=2100), db: Session = Depends(get_db)):
    """The seasons after the given one: teams, games, qb, rb, wr or players. web/src/history/types.ts says what the columns mean."""
    if table not in COLUMNS:
        raise HTTPException(status_code=404, detail=f"There is no such table. There are {', '.join(COLUMNS)}.")
    found = find_history(db, table, after)
    if found["rows"]:  # they change three times a day, so a CDN may keep them for a while
        response.headers["Cache-Control"] = "public, max-age=600, s-maxage=1800"
    return found
