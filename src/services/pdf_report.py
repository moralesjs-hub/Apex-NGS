import html
import re
from io import BytesIO
from typing import Any, Dict, List, Optional
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import (
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)
from src.analytics.matchups import CHANCES_NOTE, ESTIMATE_NOTE


# Characters that the PDF's built-in font can't draw.
REPLACEMENTS = str.maketrans({
    "\u2010": "-", "\u2011": "-", "\u2212": "-", "\u202f": " ", "\u2009": " ", "\u2264": "<=", "\u2265": ">=", "\u2192": "to",
})

# Markdown inside a line, and what it becomes here. The text is escaped before this.
INLINE_MARKS = [
    (r"!?\[([^\]]+)\]\([^)\s]*\)", r"\1"),
    (r"`+([^`]+)`+", r"\1"),
    (r"\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*", r"<b><i>\1</i></b>"),
    (r"\*\*(?=\S)(.+?)(?<=\S)\*\*", r"<b>\1</b>"),
    (r"\b__(?=\S)(.+?)(?<=\S)__\b", r"<b>\1</b>"),
    (r"\*(?=\S)(.+?)(?<=\S)\*", r"<i>\1</i>"),
    (r"\b_(?=\S)(.+?)(?<=\S)_\b", r"<i>\1</i>"),
]


def marked_up(text: str, style: ParagraphStyle, bullet: Optional[str] = None) -> Paragraph:
    """One line of Markdown as a paragraph."""
    # An escaped mark is moved to a private character, out of reach of the patterns, and back afterwards.
    text = re.sub(r"\\([!-/:-@\[-`{-~])", lambda m: chr(0xE000 + ord(m[1])), text.translate(REPLACEMENTS))
    text = html.escape(text, quote=False)
    for pattern, replacement in INLINE_MARKS:
        text = re.sub(pattern, replacement, text)
    text = re.sub("[\ue021-\ue07e]", lambda m: html.escape(chr(ord(m[0]) - 0xE000), quote=False), text)
    try:
        return Paragraph(text, style, bulletText=bullet)
    except ValueError:  # marks that overlap instead of nesting
        return Paragraph(re.sub(r"</?[bi]>", "", text), style, bulletText=bullet)


def report_paragraphs(report: str, body: ParagraphStyle, heading: ParagraphStyle) -> List[Any]:
    """The report's Markdown, as far as reports use it: headings, lists, bold and italic text."""
    parts = []
    for raw in report.split("\n"):
        line = raw.strip()
        if not line:
            parts.append(Spacer(1, 3))
        elif re.fullmatch(r"([-*_])( ?\1){2,}", line):
            continue  # a divider
        elif match := re.match(r"#{1,6}\s+(.+?)\s*#*$", line):
            parts.append(marked_up(match[1], heading))
        elif match := re.match(r"[-*+]\s+(.+)", line):
            indent = 10 + 5 * min(len(raw) - len(raw.lstrip()), 6)
            item = ParagraphStyle(f"Item{indent}", parent=body, leftIndent=indent, bulletIndent=indent - 10)
            parts.append(marked_up(match[1], item, "\u2022"))
        else:
            parts.append(marked_up(re.sub(r"^>\s*", "", line), body))
    return parts


def generate_scouting_pdf(player_data: Dict[str, Any], schemes_data: List[Dict[str, Any]], dossier_text: str) -> BytesIO:
    """Generates an executive, print-ready defensive scouting report in PDF format."""
    buffer = BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=36,
        leftMargin=36,
        topMargin=36,
        bottomMargin=36,
    )

    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "DocTitle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=18,
        leading=22,
        textColor=colors.HexColor("#0F172A"),
    )
    subtitle_style = ParagraphStyle(
        "DocSubTitle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=9,
        leading=13,
        textColor=colors.HexColor("#0284C7"),
    )
    section_heading = ParagraphStyle(
        "SectionHeading",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=11,
        leading=15,
        textColor=colors.HexColor("#1E293B"),
    )
    body_style = ParagraphStyle(
        "BodyTextCustom",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=12,
        textColor=colors.HexColor("#334155"),
    )
    table_text = ParagraphStyle(
        "TableText",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8,
        leading=10,
        textColor=colors.HexColor("#1E293B"),
    )
    table_header = ParagraphStyle(
        "TableHeader",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=8,
        leading=10,
        textColor=colors.white,
    )

    elements = []

    # Header Banner
    banner = "APEX-NGS | TACTICAL SCOUTING DOSSIER"
    if player_data.get("season"):
        banner += f" | {player_data['season']} SEASON"
    elements.append(Paragraph(banner, subtitle_style))
    elements.append(Spacer(1, 4))
    title = ", ".join(filter(None, [player_data.get("player_name") or "Target Player", player_data.get("team")]))
    if player_data.get("now_team"):
        title += f", now {player_data['now_team']}"
    elements.append(Paragraph(html.escape(title), title_style))
    elements.append(Spacer(1, 6))

    # Divider Line
    divider = Table([[""]], colWidths=[540], rowHeights=[2])
    divider.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#0284C7")),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    elements.append(divider)
    elements.append(Spacer(1, 10))

    # Spatial Tracking Baseline Metrics Table
    elements.append(Paragraph("NEXT GEN STATS SPATIAL TRACKING BASELINE", section_heading))
    elements.append(Spacer(1, 6))

    metrics_table_data = [
        [
            Paragraph("Avg Separation", table_header),
            Paragraph("Avg Cushion", table_header),
            Paragraph("Route Sep Index (RSI)", table_header),
            Paragraph("Intended Air Yards", table_header),
            Paragraph("Catch %", table_header),
            Paragraph("Target Volume", table_header),
        ],
        [
            Paragraph(f"{float(player_data.get('separation', 0.0)):.2f} yds", table_text),
            Paragraph(f"{float(player_data.get('cushion', 0.0)):.2f} yds", table_text),
            Paragraph(f"{float(player_data.get('route_separation_index', 0.0)):.2f}", table_text),
            Paragraph(f"{float(player_data.get('air_yards', 0.0)):.1f} yds", table_text),
            Paragraph(f"{float(player_data.get('catch_pct', 0.0)):.1f}%", table_text),
            Paragraph(str(player_data.get("targets", 0)), table_text),
        ],
    ]

    t_metrics = Table(metrics_table_data, colWidths=[90] * 6)
    t_metrics.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1E293B")),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
        ("BOX", (0, 0), (-1, -1), 1, colors.HexColor("#94A3B8")),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    elements.append(t_metrics)
    elements.append(Spacer(1, 12))

    # Defensive Scheme Vulnerability Matrix
    elements.append(Paragraph("DEFENSIVE SCHEME MATCHUP VULNERABILITY MATRIX", section_heading))
    elements.append(Paragraph(f"{ESTIMATE_NOTE} {CHANCES_NOTE}", body_style))
    elements.append(Spacer(1, 6))

    scheme_rows = [
        [
            Paragraph("Coverage Scheme", table_header),
            Paragraph("Estimated Separation", table_header),
            Paragraph("Change From Average", table_header),
            Paragraph("His Chances", table_header),
            Paragraph("Coaching Note", table_header),
        ]
    ]

    for s in schemes_data:
        scheme_rows.append([
            Paragraph(s["scheme"], table_text),
            Paragraph(f"{s['projected_separation']} yds", table_text),
            Paragraph(f"{s['baseline_diff']:+.2f} yds", table_text),
            Paragraph(s["chances"], table_text),
            Paragraph(f"<b>For the {s['coaching_note_for']}:</b> {html.escape(s['coaching_mandate'])}", table_text),
        ])

    t_schemes = Table(scheme_rows, colWidths=[125, 65, 75, 55, 220])
    t_schemes.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0F172A")),
        ("ALIGN", (0, 0), (-1, -1), "LEFT"),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
        ("BOX", (0, 0), (-1, -1), 1, colors.HexColor("#64748B")),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    elements.append(t_schemes)
    elements.append(Spacer(1, 12))

    # Tactical Game Plan Mandates
    elements.append(Paragraph("TACTICAL GAME PLAN & COACHING MANDATES", section_heading))
    elements.append(Spacer(1, 6))

    elements.extend(report_paragraphs(dossier_text, body_style, section_heading))

    doc.build(elements)
    buffer.seek(0)
    return buffer
