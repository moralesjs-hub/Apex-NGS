import logging
import os
import time
from typing import Any, Dict, List, Optional

import httpx
from dotenv import load_dotenv

load_dotenv()

from src.agents import gemini  # noqa: E402  (it reads the model names from .env)

logger = logging.getLogger(__name__)

# Together less than the 90 seconds the web app waits for a report.
REPORT_TIME = 65.0
MODEL_TIME = 25.0  # for one model, unless it is the last one left
EMBEDDING_TIME = 8.0

NO_COMPARISON = """These are all the numbers there are. No league averages, rankings or results against single coverages are
given, so don't claim any, and don't compare him with the league. Give each number the meaning stated above."""

# How the texts that no AI wrote begin: the ones made for the search index, and the templates below.
INDEX_TEXT = "Tactical Scouting Profile:"
TEMPLATE_NOTE = "*(Synthesized via"


def is_built_in(report: str) -> bool:
    """True for a text made by this site's own rules, false for one that Gemini wrote."""
    return report.startswith(INDEX_TEXT) or TEMPLATE_NOTE in report


class ScoutingAgent:
    def __init__(self, api_key: Optional[str] = None, transport: Optional[httpx.BaseTransport] = None):
        self.api_key = api_key or os.getenv("GEMINI_API_KEY")
        self._transport = transport
        self.sent = False  # whether Gemini may have charged for anything this agent asked for

    def _post(self, client: httpx.Client, *args, **options) -> dict:
        try:
            reply = gemini.post(client, self.api_key, *args, **options)
        except gemini.Failed as failure:
            self.sent = self.sent or failure.sent
            raise
        self.sent = True
        return reply

    def _call_resilient_llm(self, prompt: str) -> Optional[str]:
        if not self.api_key:
            return None
        deadline = time.monotonic() + REPORT_TIME
        models = gemini.models()
        with httpx.Client(transport=self._transport) as client:
            for model in models:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                body = {
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                    "generationConfig": gemini.thinking(model),
                }
                seconds = remaining if model == models[-1] else min(remaining, MODEL_TIME)
                try:
                    text = gemini.text_of(self._post(client, model, body, seconds))
                except gemini.Failed as failure:
                    logger.warning("Gemini model %s failed: %s", model, failure)
                    if failure.final:
                        break
                    continue
                if text:
                    return text
                logger.warning("Gemini model %s gave no report", model)

        logger.warning("No Gemini model wrote the report, so it comes from the built-in template")
        return None

    def embed_text(self, text: str) -> List[float]:
        """A vector of 768 numbers for pgvector, or an empty list if Gemini can't make one."""
        if not text or not text.strip() or not self.api_key:
            return []
        body = {
            "model": f"models/{gemini.EMBEDDING_MODEL}",
            "content": {"parts": [{"text": text.strip()}]},
            "outputDimensionality": 768,
        }
        with httpx.Client(transport=self._transport) as client:
            for _ in range(2):
                try:
                    reply = self._post(client, gemini.EMBEDDING_MODEL, body, EMBEDDING_TIME, method="embedContent")
                    return [float(x) for x in reply["embedding"]["values"]][:768]
                except gemini.Failed as failure:
                    logger.warning("Embedding failed: %s", failure)
                    if failure.final:
                        break
                except (KeyError, TypeError, ValueError):
                    logger.warning("Embedding failed: unreadable response")
        return []

    def _synthesize_analytical_receiver_dossier(self, player_name: str, metrics: Dict[str, Any]) -> str:
        """Rules-based NFL scouting synthesizer activated during 429 quota limits."""
        cushion = metrics.get("cushion", 0.0)
        separation = metrics.get("separation", 0.0)
        rsi = metrics.get("route_separation_index", 0.0)
        air_yards = metrics.get("air_yards", 0.0)
        catch_pct = metrics.get("catch_pct", 0.0)
        targets = metrics.get("targets", 0)

        vertical_archetype = air_yards > 11.5
        slot_archetype = cushion > 6.0 and separation > 3.0

        if vertical_archetype:
            archetype_desc = "Explosive vertical burner pushing boundary safeties deep. Wins with pure straight-line acceleration and late-phase separation."
            vuln_desc = "Vulnerable to two-high shell (Cover 2 / Cover 4) with safety bracket help over the top."
            mandate_desc = "Bail technique at snap; do not allow clean outside release. Safety must favor his third on play-action."
        elif slot_archetype:
            archetype_desc = "High-efficiency slot technician who exploits soft cushions and off-coverage leverage with sharp interior cuts."
            vuln_desc = "Vulnerable to physical press-man at the line of scrimmage and congested nickel zone underneath."
            mandate_desc = "Play tight press-man inside; eliminate clean free release into horizontal crossing routes."
        else:
            archetype_desc = "Balanced possession pass-catcher operating effectively on intermediate dig, out, and curl routes."
            vuln_desc = "Can be contained with disciplined Cover 3 match principles."
            mandate_desc = "Disrupt timing on 5-to-7 yard stems and contest physical catch radius at target point."

        return f"""### Tactical Scouting Dossier: {player_name}
*(Synthesized via Spatial Tracking Telemetry & NFL Coaching Heuristics)*

**1. Separation & Route Profile:**
- **Tracking Profile:** Cushion: {cushion:.2f} yds | Separation: {separation:.2f} yds | RSI: {rsi:.2f} | Air Yards: {air_yards:.1f} yds | Catch%: {catch_pct:.1f}% ({targets} targets)
- **Profile Analysis:** {archetype_desc}

**2. Coverage Vulnerabilities:**
- {vuln_desc}

**3. Defensive Game Plan Mandate:**
- {mandate_desc}
"""

    def _synthesize_analytical_qb_dossier(self, player_name: str, metrics: Dict[str, Any]) -> str:
        """Rules-based NFL pressure synthesizer activated during 429 quota limits."""
        ttt = metrics.get("time_to_throw", 0.0)
        agg = metrics.get("aggressiveness", 0.0)
        cpoe = metrics.get("cpoe", 0.0)
        rating = metrics.get("passer_rating", 0.0)
        risk = metrics.get("pressure_risk_index", 0.0)

        holding_ball = ttt > 2.8

        if holding_ball:
            mech_desc = f"Deliberate pocket passer averaging {ttt:.2f}s release. Extends plays outside the pocket but invites strip-sacks."
            vuln_desc = f"Vulnerable to delayed blitz packages and boundary edge stunts (Pressure Risk Index: {risk:.2f})."
            mandate_desc = "Collapse the pocket through coordinated edge contain rush; do not flush him into open scramble lanes."
        else:
            mech_desc = f"Quick-strike rhythm distributor operating on timing ({ttt:.2f}s time to throw). Attacks quick slants and boundary screens."
            vuln_desc = "Struggles when first read is disrupted by rolled coverage or interior jam on tight ends."
            mandate_desc = "Disguise post-snap coverages; drop seven into underneath zone to force him off his initial rhythm throw."

        return f"""### Tactical Scouting Dossier: {player_name}
*(Synthesized via Passing Pressure Telemetry & NFL Front-Seven Heuristics)*

**1. Pocket Timing & Release Mechanics:**
- **Tracking Profile:** TTT: {ttt:.2f}s | Tight Window: {agg:.1f}% | CPOE: {cpoe:.1f}% | Passer Rating: {rating:.1f}
- **Mechanics Analysis:** {mech_desc}

**2. Pressure Vulnerability:**
- {vuln_desc}

**3. Rush Scheme Mandate:**
- {mandate_desc}
"""

    def generate_receiver_dossier(self, player_name: str, metrics: Dict[str, Any]) -> str:
        prompt = f"""
You are an NFL Defensive Coordinator preparing a weekly game plan.
Analyze the following Next Gen Stats tracking profile for wide receiver {player_name}:
- Average Cushion: {metrics.get('cushion', 0.0):.2f} yards between him and the nearest defender at the snap
- Average Separation: {metrics.get('separation', 0.0):.2f} yards between him and the nearest defender when the ball arrives
- Route Separation Index (RSI): {metrics.get('route_separation_index', 0.0):.2f}. This site's own index: separation divided by cushion, counted up for deep targets
- Cushion Delta: {metrics.get('cushion_delta', 0.0):.2f} yards. This is only his separation minus his cushion, so it is usually negative
- Catch Rate (share of targets caught, not compared with expectation): {metrics.get('catch_pct', 0.0):.1f}%
- Intended Air Yard Depth: {metrics.get('air_yards', 0.0):.1f} yards
- Target Volume: {metrics.get('targets', 0)} targets

{NO_COMPARISON}

Provide a sharp, 3-section scouting dossier in Markdown:
1. **Separation & Route Profile**
2. **Coverage Vulnerabilities**
3. **Defensive Game Plan Mandate**
"""
        llm_result = self._call_resilient_llm(prompt)
        if llm_result:
            return llm_result
        return self._synthesize_analytical_receiver_dossier(player_name, metrics)

    def generate_qb_pressure_dossier(self, player_name: str, metrics: Dict[str, Any]) -> str:
        prompt = f"""
You are an NFL Defensive Coordinator designing a blitz package and front-seven game plan.
Analyze the following Next Gen Stats tracking metrics for quarterback {player_name}:
- Average Time to Throw (TTT): {metrics.get('time_to_throw', 0.0):.2f} seconds
- Aggressiveness: {metrics.get('aggressiveness', 0.0):.1f}% of his passes go into tight coverage, a defender within a yard of the receiver
- CPOE: {metrics.get('cpoe', 0.0):.1f} percentage points of completion rate above or below what his passes should have earned
- Passer Rating: {metrics.get('passer_rating', 0.0):.1f}
- Pressure Risk Index: {metrics.get('pressure_risk_index', 0.0):.2f}. This site's own index: time to throw multiplied by aggressiveness. It doesn't measure pressures or sacks

{NO_COMPARISON}

Provide a sharp, 3-section scouting dossier in Markdown:
1. **Pocket Timing & Release Mechanics**
2. **Pressure Vulnerability**
3. **Rush Scheme Mandate**
"""
        llm_result = self._call_resilient_llm(prompt)
        if llm_result:
            return llm_result
        return self._synthesize_analytical_qb_dossier(player_name, metrics)
