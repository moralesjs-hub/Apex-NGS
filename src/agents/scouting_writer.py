import logging
import os
import time
from typing import Any, Dict, List, Optional

import httpx
from dotenv import load_dotenv

load_dotenv()

from src.agents import gemini  # noqa: E402  (it reads the model names from .env)
from src.analytics.matchups import ADVANTAGE, LOCKDOWN, estimate_coverages, target_depth, target_distance  # noqa: E402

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
RECEIVER_HEADING = "**1. Separation & Route Profile:**"


def is_built_in(report: str) -> bool:
    """True for a text made by this site's own rules, false for one that Gemini wrote."""
    return report.startswith(INDEX_TEXT) or TEMPLATE_NOTE in report


def is_receiver_template(report: str) -> bool:
    return TEMPLATE_NOTE in report and RECEIVER_HEADING in report


def without_archetype(report: str) -> str:
    """A text made for the search index, without its last sentence, which praises players for things nobody measured."""
    return report.split(" Archetype:")[0] if report.startswith(INDEX_TEXT) else report


def join_names(names: List[str], word: str = "and") -> str:
    return f" {word} ".join(filter(None, [", ".join(names[:-1]), names[-1]]))


def coverage_advice(schemes: List[Dict[str, Any]]) -> Dict[str, str]:
    """What the coverage estimates say, in words. It never recommends a coverage that is rated as an advantage for the receiver."""
    lowest = min(s["win_rate"] for s in schemes)
    best = [s for s in schemes if s["win_rate"] == lowest]
    names = [s["scheme"].split(" (")[0] for s in best]
    name = join_names(names)
    have = "have" if len(best) > 1 else "has"
    note = best[0]["coaching_mandate"] if len(best) == 1 else "The estimates don't tell these apart."
    rating = best[0]["leverage_rating"]
    if rating == ADVANTAGE:
        return {
            "finding": f"No coverage favors the defense. All five are rated as an advantage for him, even {name}, where his estimate is lowest.",
            "plan": "These estimates give the defense no coverage to rely on.",
        }
    if rating == LOCKDOWN:
        finding = f"{name} {have} his lowest estimated win rate, and the rating favors the defense."
        plan = f"Use {join_names(names, 'or')}. {note}"
    else:
        finding = f"No coverage favors the defense. {name} {have} his lowest estimated win rate, but the rating is only neutral."
        plan = f"If the defense has to choose, {name} {'come' if len(best) > 1 else 'comes'} closest. {note}"
    avoid = [s["scheme"].split(" (")[0] for s in schemes if s["leverage_rating"] == ADVANTAGE]
    if avoid:
        plan += f"\n- Avoid {join_names(avoid)}, rated as an advantage for him."
    return {"finding": finding, "plan": plan}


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
        """The report for when Gemini can't write one. Its coverage advice comes from the same estimates as the coverage table."""
        cushion = metrics.get("cushion", 0.0)
        separation = metrics.get("separation", 0.0)
        rsi = metrics.get("route_separation_index", 0.0)
        air_yards = metrics.get("air_yards", 0.0)
        catch_pct = metrics.get("catch_pct", 0.0)
        targets = metrics.get("targets", 0)

        depth = {"short": "short", "medium": "at medium depth", "deep": "deep"}[target_depth(air_yards)]
        advice = coverage_advice(estimate_coverages(cushion, separation, air_yards, rsi))

        return f"""### Tactical Scouting Dossier: {player_name}
{TEMPLATE_NOTE} this site's own rules, not by AI)*

{RECEIVER_HEADING}
- **Tracking Profile:** Cushion: {cushion:.2f} yds | Separation: {separation:.2f} yds | RSI: {rsi:.2f} | Air Yards: {air_yards:.1f} yds | Catch%: {catch_pct:.1f}% ({targets} targets)
- **Profile Analysis:** On average he is targeted {depth}, {target_distance(air_yards)}. The nearest defender starts {cushion:.1f} yards away from him and is {separation:.1f} yards away when the ball arrives.

**2. Coverage Vulnerabilities:**
- {advice["finding"]}
- This comes from the site's coverage estimates, not from measured results.

**3. Defensive Game Plan Mandate:**
- {advice["plan"]}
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
