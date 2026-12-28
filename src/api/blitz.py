"""What the Blitz site asks of this one: the site's own figures, reports and projections. docs/specs/blitz-integration.md has the contract.

Anyone may ask, because it all stands on this site's pages too. Only a search of the reports costs anything, so only that is counted.
"""
from typing import Any, Dict, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from src.api import limits
from src.api.fantasy import _at_most
from src.blitz import tools
from src.db.session import SessionLocal
from src.fantasy.lookups import LookupFailed

BODY_BYTES = 8 * 1024
UNREADABLE = "This lookup couldn't be read."

router = APIRouter()


class Lookup(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: str = Field(max_length=60)
    arguments: Dict[str, Any] = {}
    scoring: Literal["ppr", "half", "standard"] = "ppr"


def _run(request: Request, lookup: Lookup) -> dict:
    with limits.slot("lookup"):
        try:
            arguments = tools.check(lookup.name, lookup.arguments)
            if lookup.name == "search_scouting_reports":
                with SessionLocal() as db:
                    limits.spend(db, request, "lookup")
            return {"result": tools.run(lookup.name, arguments, lookup.scoring)}
        except LookupFailed as error:
            return {"error": str(error)}  # for the model to read, so not a failed request


@router.post("/api/blitz/lookup")
async def look_up(request: Request):
    limits.own_pages_only(request)  # the Blitz site's server sends no Origin
    try:
        lookup = Lookup.model_validate_json(await _at_most(request, BODY_BYTES).body())
    except ValidationError:
        raise HTTPException(400, UNREADABLE) from None
    return await run_in_threadpool(_run, request, lookup)
