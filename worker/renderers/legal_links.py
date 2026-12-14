"""Official Vietnamese Public Legal Portal Auto-Linker (`vbpl.vn`).

Converts statutory citations (Luật, Nghị định, Thông tư, Công văn) in HTML/PDF reports into
clickable hyperlinks pointing to Vietnam's official National Database on Legal Normative Documents
(Bộ Tư pháp — https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx), with proper HTML escaping.
"""

from __future__ import annotations

import html
import re
from urllib.parse import quote

VBPL_SEARCH_BASE = "https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx?dvid=13&IsVietNamese=True&Keyword="

# Match Vietnamese legal document citations:
# - Luật (Thuế GTGT / Quản lý thuế / ...) 48/2024/QH15 | Luật 109/2025
# - Nghị định / NĐ 125/2020(/NĐ-CP)
# - Thông tư / TT 86/2024(/TT-BTC)
# - Công văn / CV 7403/CT-TMĐT
_CITATION_RE = re.compile(
    r"(?P<full>"
    r"(?P<kind>Luật(?:\s+(?:Thuế\s+GTGT|Thuế\s+TNCN|Quản\s+lý\s+thuế))?|Nghị\s+định|NĐ|Thông\s+tư|TT|Công\s+văn|CV)"
    r"\s+(?:số\s+)?"
    r"(?P<num>\d{1,5}/\d{4}(?:/[A-ZĐ0-9-]+)?)"
    r")",
    flags=re.UNICODE,
)


def canonical_doc_keyword(kind: str, num: str) -> str:
    """Normalize a Vietnamese legal citation into its canonical official document number for vbpl.vn."""
    k = kind.strip().lower()
    n = num.strip()
    if "/" in n and len(n.split("/")) >= 3:
        return n
    if k.startswith("luật"):
        return n
    if k in ("nđ", "nghị định"):
        return f"{n}/NĐ-CP"
    if k in ("tt", "thông tư"):
        return f"{n}/TT-BTC"
    return n


def build_vbpl_url(keyword: str) -> str:
    return f"{VBPL_SEARCH_BASE}{quote(keyword, safe='')}"


def linkify_legal_basis_html(raw_text: str | None) -> str:
    """HTML-escape `raw_text` and wrap every statutory citation in a clickable official `vbpl.vn` link."""
    text = str(raw_text if raw_text is not None else "")
    if not text or text.strip() == "—":
        return html.escape(text, quote=True)

    parts: list[str] = []
    last = 0
    for match in _CITATION_RE.finditer(text):
        start, end = match.span("full")
        if start > last:
            parts.append(html.escape(text[last:start], quote=True))
        full_label = match.group("full")
        keyword = canonical_doc_keyword(match.group("kind"), match.group("num"))
        href = build_vbpl_url(keyword)
        parts.append(
            f'<a class="legal-link" href="{html.escape(href, quote=True)}" '
            f'target="_blank" rel="noopener noreferrer" '
            f'title="Tra cứu văn bản gốc trên Cổng pháp luật quốc gia vbpl.vn">'
            f"{html.escape(full_label, quote=True)}</a>"
        )
        last = end
    if last < len(text):
        parts.append(html.escape(text[last:], quote=True))
    return "".join(parts)
