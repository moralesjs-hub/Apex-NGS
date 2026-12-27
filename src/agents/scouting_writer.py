import logging
import os
import time
from typing import Any, Dict, List, Optional

import httpx
from dotenv import load_dotenv

load_dotenv()

from src.agents import gemini  # noqa: E402  (it reads the model names from .env)
from src.analytics.matchups import estimate_coverages, target_depth, target_distance  # noqa: E402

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
QB_HEADING = "**1. Pocket Timing & Release Mechanics:**"


def is_built_in(report: str) -> bool:
    """True for a text made by this site's own rules, false for one that Gemini wrote."""
    return report.startswith(INDEX_TEXT) or TEMPLATE_NOTE in report


def is_receiver_template(report: str) -> bool:
    return TEMPLATE_NOTE in report and RECEIVER_HEADING in report


def is_qb_template(report: str) -> bool:
    return TEMPLATE_NOTE in report and QB_HEADING in report


def without_archetype(report: str) -> str:
    """A text made for the search index, without its last sentence, which praises players for things nobody measured."""
    return report.split(" Archetype:")[0] if report.startswith(INDEX_TEXT) else report


def join_names(names: List[str], word: str = "and") -> str:
    return f" {word} ".join(filter(None, [", ".join(names[:-1]), names[-1]]))


def coverage_advice(schemes: List[Dict[str, Any]]) -> Dict[str, str]:
    """What the coverage estimates say, in words. It never recommends a coverage in which the receiver's chances are high."""
    groups: Dict[str, List[Dict[str, Any]]] = {"Low": [], "Medium": [], "High": []}
    for s in schemes:
        groups[s["chances"]].append(s)
    found = [(band.lower(), group) for band, group in groups.items() if group]
    if len(found) == 1:
        finding = f"His chances are {found[0][0]} against all five coverages."
    else:
        parts = [f"{band} against {join_names(cover_names(group))}" for band, group in found]
        finding = f"His chances are {', '.join(parts[:-1])}{',' if len(parts) > 2 else ''} and {parts[-1]}."

    band, best = found[0]
    if band == "high":
        return {"finding": finding, "plan": "These estimates give the defense no coverage to rely on."}
    note = best[0]["coaching_mandate"] if len(best) == 1 else "The estimates don't tell these apart."
    if band == "low":
        plan = f"Use {join_names(cover_names(best), 'or')}. {note}"
    else:
        finding += " No coverage favors the defense."
        plan = f"If the defense has to choose, {join_names(cover_names(best))} {'come' if len(best) > 1 else 'comes'} closest. {note}"
    if groups["High"]:
        plan += f"\n- Avoid {join_names(cover_names(groups['High']))}, where his chances are high."
    return {"finding": finding, "plan": plan}


def cover_names(schemes: List[Dict[str, Any]]) -> List[str]:
    return [s["scheme"].split(" (")[0] for s in schemes]


def completion_finding(cpoe: float) -> str:
    if cpoe == 0:
        return "He completes as many passes as expected for throws like his."
    return f"His completion rate is {abs(cpoe):.1f} percentage points {'above' if cpoe > 0 else 'below'} what is expected for throws like his."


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
        """The report for when Gemini can't write one. It only says what the numbers say: they hold nothing on pressures or sacks."""
        ttt = metrics.get("time_to_throw", 0.0)
        agg = metrics.get("aggressiveness", 0.0)
        cpoe = round(metrics.get("cpoe", 0.0), 1) + 0.0  # adding zero turns -0.0 into 0.0
        rating = metrics.get("passer_rating", 0.0)
        risk = metrics.get("pressure_risk_index", 0.0)

        return f"""### Tactical Scouting Dossier: {player_name}
{TEMPLATE_NOTE} this site's own rules, not by AI)*

{QB_HEADING}
- **Tracking Profile:** Time to throw: {ttt:.2f}s | Tight-window throws: {agg:.1f}% | CPOE: {cpoe:+.1f} | Passer rating: {rating:.1f}
- **Timing:** He throws {ttt:.2f} seconds after the snap on average. That is how long a pass rush has to reach him.
- **Accuracy:** {completion_finding(cpoe)}

**2. Risk:**
- {agg:.1f}% of his passes go to a receiver with a defender within a yard.
- His Pressure Risk Index is {risk:.2f}. It combines his time to throw with his share of tight-window throws.
- These numbers don't count pressures, hits or sacks, so they can't show how he handles a pass rush.

**3. Defensive Game Plan:**
- The numbers don't show which blitzes or coverages work against him, so this report recommends none.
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
