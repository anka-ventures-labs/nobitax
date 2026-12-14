"""Print-ready Vietnamese HTML & optional PDF report renderers for Nobitax.

Renders:
1. `risk_audit` report: overall traffic-light badge (code-computed, never green on
   incomplete evidence or stale legal data), 14-category R01–R14 scorecard table
   with legal basis & effective dates, penalty/0.03%-interest breakdown (when
   applicable), explicit "Phạm vi chưa kiểm tra" box, 30-day ordered action plan,
   and `.ics` calendar reference.
2. `filing_pack` guide (HKD & PIT variants): field-by-field eTax Mobile / HTKK
   mapping table, reconciled summary, method/deduction optimization trace, and
   pre-submission verification checklist.
3. Optional HTML-to-PDF conversion via `weasyprint` or headless Chromium if
   installed, gracefully falling back to print-ready HTML without crashing.
"""

from __future__ import annotations

import glob
import html
import importlib.util
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from constants import (
    BRAND_TOKENS,
    DISABLED_RULE_IDS,
    GREEN_SUBCOPY_TEMPLATE,
    NON_LEGAL_ADVICE_DISCLAIMER,
    RISK_CATEGORIES,
    RISK_CATALOG_VERSION,
    RULE_UNDER_REVIEW_BANNER_TEMPLATE,
    SEVERITY_BANNERS,
    STALE_LEGAL_DATA_BANNER_TEMPLATE,
    UNFILLED_ADMIN_CELL_MARKER,
    format_draft_watermark,
)
from .legal_links import linkify_legal_basis_html
from .visual_guides import (
    assert_no_unfilled_placeholders,
    render_visual_walkthroughs_html,
    visual_guides_css,
)

# Minimal geometric round-glasses SVG emblem (zero cartoon faces/manga — copy pack §1)
NOBITAX_GLASSES_SVG = (
    '<svg class="brand-emblem" viewBox="0 0 64 28" width="44" height="20" '
    'aria-hidden="true" xmlns="http://www.w3.org/2000/svg">'
    '<circle cx="17" cy="14" r="10.5" fill="none" stroke="#16224A" stroke-width="2.6"/>'
    '<circle cx="47" cy="14" r="10.5" fill="none" stroke="#16224A" stroke-width="2.6"/>'
    '<path d="M27.5 14 Q32 10 36.5 14" fill="none" stroke="#16224A" stroke-width="2.6" stroke-linecap="round"/>'
    '<line x1="2" y1="13" x2="6.5" y2="14" stroke="#16224A" stroke-width="2.4" stroke-linecap="round"/>'
    '<line x1="57.5" y1="14" x2="62" y2="13" stroke="#16224A" stroke-width="2.4" stroke-linecap="round"/>'
    "</svg>"
)

VALID_SEVERITIES = frozenset({"red", "yellow", "green", "insufficient_evidence", "not_applicable"})


@dataclass(frozen=True)
class PdfCapability:
    available: bool
    backend: str | None


@dataclass(frozen=True)
class RenderedReport:
    filename: str
    html_content: str
    pdf_bytes: bytes | None
    pdf_filename: str | None
    pdf_available: bool
    pdf_backend: str | None
    overall_severity: str | None
    watermark: str


def _find_chromium_binary() -> str | None:
    """Locate a headless Chromium / Chrome executable (env, PATH, Playwright cache, or macOS app)."""
    for env_key in ("NOBITAX_PDF_CHROME_BIN", "PLAYWRIGHT_CHROME_BIN", "CHROME_BIN"):
        env_path = os.environ.get(env_key, "").strip()
        if env_path and Path(env_path).is_file() and os.access(env_path, os.X_OK):
            return env_path

    for binary in ("chromium", "chromium-browser", "google-chrome", "chrome"):
        found = shutil.which(binary)
        if found:
            return found

    home = Path.home()
    glob_patterns = [
        str(home / ".cache/ms-playwright/chromium-*/chrome-linux*/chrome"),
        str(home / ".cache/ms-playwright/chromium_headless_shell-*/chrome-linux*/headless_shell"),
        str(home / "Library/Caches/ms-playwright/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium"),
        str(home / "Library/Caches/ms-playwright/chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        "/root/.cache/ms-playwright/chromium-*/chrome-linux*/chrome",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
    for pattern in glob_patterns:
        matches = sorted(glob.glob(pattern), reverse=True)
        for match in matches:
            p = Path(match)
            if p.is_file() and os.access(p, os.X_OK):
                return str(p)
    return None


def detect_pdf_capability() -> PdfCapability:
    """Detect available PDF backends (prefers headless Chromium for exact Grid/Flex parity, falls back to WeasyPrint)."""
    chrome = _find_chromium_binary()
    if chrome:
        return PdfCapability(available=True, backend=chrome)

    if importlib.util.find_spec("weasyprint") is not None:
        try:
            import weasyprint  # noqa: F401

            return PdfCapability(available=True, backend="weasyprint")
        except Exception:
            pass

    return PdfCapability(available=False, backend=None)


def render_html_to_pdf(html_content: str, *, allow_pdf: bool = True) -> tuple[bytes | None, PdfCapability]:
    """Convert HTML to real `%PDF-` bytes if a backend is installed; never crashes on fallback."""
    if not allow_pdf:
        return None, PdfCapability(available=False, backend=None)

    cap = detect_pdf_capability()
    if not cap.available or cap.backend is None:
        return None, cap

    if cap.backend == "weasyprint":
        try:
            import weasyprint

            pdf_bytes = weasyprint.HTML(string=html_content).write_pdf()
            if pdf_bytes and pdf_bytes.startswith(b"%PDF-"):
                return pdf_bytes, cap
        except Exception:
            return None, PdfCapability(available=False, backend=None)
        return None, PdfCapability(available=False, backend=None)

    # Headless Chromium / Chrome CLI (supports modern CSS Grid, Flexbox, Vietnamese fonts & print colors)
    try:
        with tempfile.TemporaryDirectory(prefix="nobitax-pdf-") as tmpdir:
            html_path = Path(tmpdir) / "report.html"
            pdf_path = Path(tmpdir) / "report.pdf"
            html_path.write_text(html_content, encoding="utf-8")
            for headless_flag in ("--headless=new", "--headless"):
                cmd = [
                    cap.backend,
                    headless_flag,
                    "--disable-gpu",
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--no-pdf-header-footer",
                    "--print-to-pdf-no-header",
                    f"--print-to-pdf={pdf_path}",
                    html_path.as_uri(),
                ]
                proc = subprocess.run(cmd, capture_output=True, timeout=45, check=False)
                if proc.returncode == 0 and pdf_path.exists() and pdf_path.stat().st_size > 0:
                    pdf_bytes = pdf_path.read_bytes()
                    if pdf_bytes.startswith(b"%PDF-"):
                        return pdf_bytes, cap
    except Exception:
        pass
    return None, PdfCapability(available=False, backend=None)


def _render_advisor_memo_html(memo: dict[str, Any] | None) -> str:
    """Render Layer 2 personalized tax-advisor narrative inside any Nobitax HTML report."""
    if not memo or not isinstance(memo, dict):
        return ""
    headline = _esc(memo.get("headline") or "Nhận định & Phân tích chuyên sâu cho hồ sơ của bạn")
    diag_items = memo.get("executiveDiagnosis") or []
    diag_html = "".join(f"<p style='margin:0 0 8px;'>{_esc(p)}</p>" for p in diag_items)
    priorities = memo.get("taxOfficerPriorities") or []
    prio_html = "".join(
        "<div style='padding:10px 12px;border-radius:10px;background:#FAF7F0;border:1px solid #E8DFC8;margin-top:8px;'>"
        f"<div style='font-weight:700;font-size:13.5px;color:#1B2952;'>{_esc(p.get('title') or '')}</div>"
        f"<div style='font-size:13px;color:#334155;margin-top:3px;'>{_esc(p.get('detail') or '')}</div>"
        "</div>"
        for p in priorities
        if isinstance(p, dict)
    )
    recs = memo.get("strategicRecommendations") or []
    rec_html = "".join(f"<li style='margin-bottom:5px;'>{_esc(r)}</li>" for r in recs)
    return (
        '<div class="section">'
        f"<h2>Nhận định &amp; Phân tích chuyên sâu — {headline}</h2>"
        f"{diag_html}"
        + (
            "<div style='margin-top:12px;'><div style='font-weight:700;font-size:13.5px;color:#26386B;'>"
            "Những điểm cơ quan thuế thường rà soát trước tiên với hồ sơ này:</div>"
            f"{prio_html}</div>"
            if prio_html
            else ""
        )
        + (
            "<div style='margin-top:12px;'><div style='font-weight:700;font-size:13.5px;color:#26386B;'>"
            "Khuyến nghị xử lý ưu tiên:</div>"
            f"<ul style='margin:6px 0 0;padding-left:20px;font-size:13.5px;'>{rec_html}</ul></div>"
            if rec_html
            else ""
        )
        + "</div>"
    )


def _esc(value: Any) -> str:
    return html.escape(str(value if value is not None else ""), quote=True)


def _fmt_vnd(amount: Any) -> str:
    if isinstance(amount, bool) or amount is None:
        return "—"
    if isinstance(amount, (int, float)):
        return f"{int(round(amount)):,}đ".replace(",", ".")
    return _esc(amount)


def _sanitize_filename(value: str) -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in ("_", "-") else "_" for ch in value.strip())
    while "__" in cleaned:
        cleaned = cleaned.replace("__", "_")
    return cleaned.strip("_")[:48] or "Ho_So"


def compute_overall_severity(
    findings_by_id: dict[str, dict[str, Any]],
    *,
    legal_data_stale: bool = False,
    evidence_complete: bool = True,
) -> str:
    """Compute overall scorecard severity deterministically (ARCHITECTURE_PLAN §4.1).

    Order: red > yellow > insufficient_evidence > green.
    Green is NEVER permitted when any row is `insufficient_evidence`,
    when `evidence_complete` is False, or when `legal_data_stale` is True.
    """
    severities = [str(f.get("severity") or "insufficient_evidence") for f in findings_by_id.values()]
    if "red" in severities:
        return "red"
    if "yellow" in severities:
        return "yellow"
    if (
        legal_data_stale
        or not evidence_complete
        or "insufficient_evidence" in severities
        or not any(s == "green" for s in severities)
    ):
        return "insufficient_evidence"
    return "green"


def _base_css(watermark: str) -> str:
    escaped_wm = watermark.replace("\\", "\\\\").replace('"', '\\"')
    return f"""
:root {{
  --sunflower: {BRAND_TOKENS['sunflower']};
  --paper: {BRAND_TOKENS['paper']};
  --card: {BRAND_TOKENS['card']};
  --navy: {BRAND_TOKENS['navy']};
  --navy-deep: {BRAND_TOKENS['navy_deep']};
  --ink: {BRAND_TOKENS['ink']};
  --muted: {BRAND_TOKENS['muted']};
  --border: {BRAND_TOKENS['border']};
}}
* {{ box-sizing: border-box; }}
@page {{
  size: A4 portrait;
  margin: 16mm 14mm 18mm 14mm;
  @bottom-center {{
    content: "{escaped_wm}";
    font-family: "Be Vietnam Pro", system-ui, -apple-system, sans-serif;
    font-size: 8pt;
    color: #5C6475;
  }}
}}
body {{
  margin: 0;
  padding: 24px 16px 48px;
  background: var(--paper);
  color: var(--ink);
  font-family: "Be Vietnam Pro", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.55;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}}
.page {{
  max-width: 980px;
  margin: 0 auto;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 8px 28px rgba(22, 34, 74, 0.06);
}}
.watermark-bar {{
  background: var(--sunflower);
  color: var(--navy-deep);
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.02em;
  text-align: center;
  padding: 9px 16px;
  border-bottom: 1px solid #DFB032;
}}
.header {{
  background: var(--navy-deep);
  color: #FFFFFF;
  padding: 24px 28px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}}
.brand-row {{
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}}
.brand-pill {{
  background: var(--sunflower);
  color: var(--navy-deep);
  border-radius: 999px;
  padding: 4px 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  font-size: 12px;
}}
.header h1 {{
  margin: 4px 0 6px;
  font-size: 21px;
  line-height: 1.3;
}}
.header-meta {{
  font-size: 12.5px;
  color: #D7E0F4;
}}
.meta-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  padding: 16px 28px;
  background: var(--paper);
  border-bottom: 1px solid var(--border);
}}
.meta-item {{
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 12px;
}}
.meta-label {{
  font-size: 11px;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}}
.meta-val {{
  font-size: 13.5px;
  font-weight: 600;
  color: var(--navy-deep);
  margin-top: 2px;
}}
.content {{
  padding: 24px 28px;
}}
.section {{
  margin-top: 24px;
}}
.section:first-child {{
  margin-top: 0;
}}
.section h2 {{
  margin: 0 0 12px;
  font-size: 16px;
  color: var(--navy-deep);
  border-left: 4px solid var(--sunflower);
  padding-left: 10px;
  break-after: avoid;
  page-break-after: avoid;
}}
.banner {{
  border-radius: 12px;
  padding: 16px 18px;
  border: 1.5px solid;
}}
.banner-title {{
  font-size: 16px;
  font-weight: 800;
  letter-spacing: 0.01em;
}}
.banner-sub {{
  margin-top: 6px;
  font-size: 13.5px;
}}
.alert-box {{
  margin-top: 12px;
  border-radius: 10px;
  padding: 12px 14px;
  background: #FFF6DB;
  border: 1px solid #F6C445;
  color: #5E3F00;
  font-size: 13px;
}}
table {{
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}}
th, td {{
  border: 1px solid var(--border);
  padding: 7px 8px;
  text-align: left;
  vertical-align: top;
  overflow-wrap: break-word;
  word-break: break-word;
}}
th {{
  background: var(--navy);
  color: #FFFFFF;
  font-weight: 600;
}}
tbody tr:nth-child(even) {{
  background: var(--paper);
}}
.num {{
  text-align: right;
  font-variant-numeric: tabular-nums;
}}
.badge {{
  display: inline-block;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11px;
  font-weight: 700;
  border: 1px solid;
  line-height: 1.25;
  max-width: 100%;
}}
.scope-box {{
  background: #F6F8FC;
  border: 1.5px dashed var(--navy);
  border-radius: 10px;
  padding: 14px 16px;
}}
.scope-box h3 {{
  margin: 0 0 8px;
  font-size: 14.5px;
  color: var(--navy-deep);
}}
.todo-marker {{
  display: inline-block;
  background: #FFF6DB;
  color: #946200;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid #F6C445;
}}
.disclaimer-footer {{
  margin-top: 20px;
  padding: 12px 16px;
  background: var(--paper);
  border-top: 2px solid var(--sunflower);
  font-size: 12px;
  color: var(--muted);
  break-inside: avoid;
}}
.usage-notice {{
  background: #EEF2FF;
  border-bottom: 1px solid #C7D2FE;
  color: #1E3A8A;
  font-size: 12.5px;
  font-weight: 600;
  padding: 9px 28px;
}}
.legal-link {{
  color: #1D4ED8;
  text-decoration: underline;
  text-underline-offset: 2px;
  font-weight: 500;
}}
@media print {{
  body {{ background: #FFFFFF; padding: 0; }}
  .page {{ border: none; box-shadow: none; border-radius: 0; max-width: none; }}
  tr, .banner, .scope-box {{ break-inside: avoid; }}
}}
{visual_guides_css()}
"""


def _severity_badge_html(severity: str) -> str:
    spec = SEVERITY_BANNERS.get(severity, SEVERITY_BANNERS["insufficient_evidence"])
    return (
        f'<span class="badge" style="color:{spec["color"]};background:{spec["bg"]};'
        f'border-color:{spec["border"]}">{_esc(spec["short"])}</span>'
    )


def render_risk_audit_html(snapshot: dict[str, Any], *, try_pdf: bool = False) -> RenderedReport:
    """Render the frozen `risk_audit` HTML report (+ optional PDF)."""
    as_of_date = str(snapshot.get("as_of_date") or "").strip()
    if not as_of_date:
        raise ValueError("as_of_date is required in risk_audit snapshot")
    tax_year = int(snapshot.get("tax_year") or 2026)
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or "Chủ thể thuế").strip()
    entity_type = str(entity.get("type") or "hkd").strip()
    version_set = str(snapshot.get("version_set") or "v1-dev")
    evidence_hash = str(snapshot.get("evidence_snapshot_hash") or "N/A")

    legal_data_stale = bool(snapshot.get("legal_data_stale", False))
    legal_data_last_updated = str(snapshot.get("legal_data_last_updated") or as_of_date)
    evidence_complete = bool(snapshot.get("evidence_complete", True))
    rules_under_review: list[str] = [str(x) for x in (snapshot.get("rules_under_review") or [])]

    watermark = format_draft_watermark(as_of_date)

    # Index findings strictly against the 14-category R01..R14 catalog; strip disabled rules (e.g. X2)
    raw_findings = snapshot.get("findings") or []
    findings_by_id: dict[str, dict[str, Any]] = {}
    for raw in raw_findings:
        rid = str(raw.get("id") or "").strip().upper()
        if rid in DISABLED_RULE_IDS or rid not in dict(RISK_CATEGORIES):
            continue
        sev = str(raw.get("severity") or "insufficient_evidence").strip().lower()
        if sev == "amber":
            sev = "yellow"
        if sev not in VALID_SEVERITIES:
            sev = "insufficient_evidence"
        # Enforce invariant: stale legal data or incomplete evidence prevents green rows
        if sev == "green" and (legal_data_stale or not evidence_complete):
            sev = "insufficient_evidence"
        findings_by_id[rid] = {**raw, "id": rid, "severity": sev}

    # Ensure all 14 categories exist (default missing ones to insufficient_evidence so nothing is hidden!)
    for rid, _label in RISK_CATEGORIES:
        if rid not in findings_by_id:
            findings_by_id[rid] = {
                "id": rid,
                "severity": "insufficient_evidence",
                "summary": "Chưa có đủ dữ liệu trong bộ chứng từ để kết luận hạng mục này.",
                "evidence_used": "Chưa cung cấp",
                "legal_basis": "—",
                "effective_dates": "—",
                "next_step": "Bổ sung chứng từ liên quan trong Kho hồ sơ.",
            }

    overall = compute_overall_severity(
        findings_by_id,
        legal_data_stale=legal_data_stale,
        evidence_complete=evidence_complete,
    )
    banner_spec = SEVERITY_BANNERS[overall]
    if overall == "green":
        overall_subcopy = GREEN_SUBCOPY_TEMPLATE.format(as_of_date=as_of_date)
    elif overall == "red":
        overall_subcopy = (
            f"Ghi nhận ít nhất một nghĩa vụ thuế có nguy cơ phạt theo quy định hiệu lực đến {as_of_date}. "
            "Ưu tiên xử lý theo kế hoạch 30 ngày bên dưới."
        )
    elif overall == "yellow":
        overall_subcopy = (
            f"Ghi nhận hạng mục cần xử lý sớm trước hạn hoặc đối chiếu chênh lệch (cập nhật luật đến {as_of_date})."
        )
    else:
        overall_subcopy = (
            f"Chưa thể kết luận không có rủi ro vì còn hạng mục thiếu chứng từ hoặc dữ liệu pháp lý đang đối chiếu "
            f"(tính đến {as_of_date})."
        )

    alerts_html = ""
    if legal_data_stale:
        alerts_html += (
            f'<div class="alert-box"><strong>Lưu ý dữ liệu pháp luật:</strong> '
            f'{_esc(STALE_LEGAL_DATA_BANNER_TEMPLATE.format(date=legal_data_last_updated))}</div>'
        )
    for doc_num in rules_under_review:
        alerts_html += (
            f'<div class="alert-box"><strong>Quy định đang rà soát:</strong> '
            f'{_esc(RULE_UNDER_REVIEW_BANNER_TEMPLATE.format(doc_number=doc_num))}</div>'
        )

    # Build 14-row scorecard table
    rows_html_parts: list[str] = []
    for rid, locked_label in RISK_CATEGORIES:
        f = findings_by_id[rid]
        tier_note = " (Công văn hướng dẫn · Tầng 2)" if int(f.get("tier", 1)) == 2 else ""
        legal_basis_txt = str(f.get("legal_basis") or "—") + tier_note
        eff_txt = str(f.get("effective_dates") or "—")
        rows_html_parts.append(
            "<tr>"
            f"<td><strong>{_esc(locked_label)}</strong></td>"
            f"<td>{_severity_badge_html(f['severity'])}</td>"
            f"<td>{_esc(f.get('summary') or '')}<br/><span style='color:#5C6475;font-size:12px;'>Chứng từ: {_esc(f.get('evidence_used') or '—')}</span></td>"
            f"<td>{linkify_legal_basis_html(legal_basis_txt)}<br/><span style='color:#5C6475;font-size:12px;'>Hiệu lực: {_esc(eff_txt)}</span></td>"
            f"<td>{_esc(f.get('next_step') or '—')}</td>"
            "</tr>"
        )

    # Penalty & 0.03%/day interest breakdown (only when applicable!)
    penalties = snapshot.get("penalties") or []
    penalties_html = ""
    if penalties:
        p_rows = []
        total_interest = 0
        total_min = 0
        total_max = 0
        for p in penalties:
            days = int(p.get("days_late") or 0)
            tax_amt = int(p.get("tax_amount_vnd") or 0)
            if p.get("interest_vnd") is not None:
                interest = int(p.get("interest_vnd"))
            else:
                raw_rate = p.get("daily_interest_rate") or snapshot.get("daily_interest_rate")
                if isinstance(raw_rate, dict) and raw_rate.get("num") and raw_rate.get("den"):
                    interest = round(tax_amt * int(raw_rate["num"]) * days / int(raw_rate["den"]))
                else:
                    interest = 0
            pmin = int(p.get("penalty_min_vnd") or 0)
            pmax = int(p.get("penalty_max_vnd") or 0)
            total_interest += interest
            total_min += pmin
            total_max += pmax
            p_rows.append(
                "<tr>"
                f"<td>{_esc(p.get('obligation') or '')}</td>"
                f"<td>{_esc(p.get('due_date') or '')}</td>"
                f"<td class='num'>{days} ngày</td>"
                f"<td class='num'>{_fmt_vnd(tax_amt)}</td>"
                f"<td class='num'>{_fmt_vnd(interest)}</td>"
                f"<td class='num'>{_fmt_vnd(pmin)} – {_fmt_vnd(pmax)}</td>"
                f"<td>{_esc(p.get('legal_basis') or '')}</td>"
                "</tr>"
            )
        penalties_html = (
            '<div class="section">'
            "<h2>Ước tính khung phạt hành chính &amp; tiền chậm nộp (0,03%/ngày)</h2>"
            "<p style='font-size:12.5px;color:#5C6475;margin-top:0;'>"
            "Các con số dưới đây là <strong>ước tính tham khảo</strong> tính đến ngày "
            f"{_esc(as_of_date)}; mức phạt thực tế do cơ quan thuế quyết định căn cứ tình tiết tăng nặng/giảm nhẹ."
            "</p>"
            '<div style="overflow-x:auto"><table><thead><tr>'
            "<th>Nghĩa vụ / Tờ khai</th><th>Hạn nộp</th><th class='num'>Số ngày chậm</th>"
            "<th class='num'>Tiền thuế chậm</th><th class='num'>Lãi 0,03%/ngày</th>"
            "<th class='num'>Khung phạt cá nhân</th><th>Căn cứ pháp lý</th>"
            "</tr></thead><tbody>"
            + "".join(p_rows)
            + "<tr style='font-weight:700;background:#EDE6D3;'>"
            f"<td colspan='4'>Tổng ước tính tham khảo</td>"
            f"<td class='num'>{_fmt_vnd(total_interest)}</td>"
            f"<td class='num'>{_fmt_vnd(total_min)} – {_fmt_vnd(total_max)}</td>"
            "<td>Ước tính</td>"
            "</tr></tbody></table></div></div>"
        )

    # Explicit "Phạm vi chưa kiểm tra" box (always present!)
    unchecked_items = list(snapshot.get("unchecked_scope") or [])
    if not unchecked_items:
        unchecked_items = [
            "Các tài khoản ngân hàng, ví điện tử hoặc dòng tiền mặt ngoài bộ chứng từ bạn đã tải lên.",
            "Các giao dịch phát sinh sau ngày đóng băng bộ chứng từ hoặc chứng từ bản giấy chưa được số hóa.",
        ]
    declarations = list(snapshot.get("zero_activity_declarations") or [])
    unchecked_li = "".join(f"<li>{_esc(item)}</li>" for item in unchecked_items)
    decl_html = ""
    if declarations:
        decl_items = "".join(
            f"<li>Nguồn <strong>{_esc(d.get('source'))}</strong> · Kỳ <strong>{_esc(d.get('period'))}</strong> "
            f"(người nộp thuế tự xác nhận không phát sinh ngày {_esc(d.get('declared_at'))})</li>"
            for d in declarations
        )
        decl_html = f"<p style='margin:10px 0 4px;font-weight:600;'>Các kỳ người nộp thuế tự xác nhận không phát sinh:</p><ul style='margin:0;padding-left:20px;'>{decl_items}</ul>"

    scope_html = (
        '<div class="section">'
        '<div class="scope-box">'
        "<h3>Phạm vi chưa kiểm tra</h3>"
        f"<ul style='margin:0;padding-left:20px;'>{unchecked_li}</ul>"
        f"{decl_html}"
        "</div></div>"
    )

    # 30-day ordered action plan
    action_plan = snapshot.get("action_plan_30d") or []
    if action_plan:
        plan_rows = []
        for idx, step in enumerate(action_plan, start=1):
            plan_rows.append(
                "<tr>"
                f"<td style='text-align:center;font-weight:700;'>{idx}</td>"
                f"<td><strong>{_esc(step.get('title') or '')}</strong></td>"
                f"<td>{_esc(step.get('target_date') or '')}</td>"
                f"<td>{_esc(step.get('form_or_guide') or '—')}</td>"
                f"<td>{_esc(step.get('done_criteria') or '')}</td>"
                "</tr>"
            )
        plan_table = (
            "<table><thead><tr>"
            "<th style='width:50px;'>Ưu tiên</th><th>Việc cần làm</th><th style='width:115px;'>Mốc xử lý</th>"
            "<th>Biểu mẫu / Hướng dẫn</th><th>Dấu hiệu hoàn tất</th>"
            "</tr></thead><tbody>"
            + "".join(plan_rows)
            + "</tbody></table>"
        )
    else:
        plan_table = "<p>Không có bước khắc phục khẩn cấp trong 30 ngày tới; tiếp tục lưu trữ chứng từ đầy đủ theo lịch thuế đính kèm.</p>"

    ics_filename = str(snapshot.get("ics_filename") or f"Lich_thue_{_sanitize_filename(entity_name)}_{tax_year}.ics")
    action_html = (
        '<div class="section">'
        "<h2>Kế hoạch xử lý gọn trong 30 ngày &amp; Lịch thuế cá nhân (.ics)</h2>"
        f"{plan_table}"
        f"<p style='margin-top:10px;font-size:13px;color:#26386B;'>"
        f"<strong>Tệp lịch thuế đính kèm:</strong> <code>{_esc(ics_filename)}</code> "
        "(nhập trực tiếp vào Apple Calendar, Google Calendar hoặc Outlook để nhận nhắc hạn 7 ngày &amp; 1 ngày trước hạn)."
        "</p></div>"
    )

    body_html = f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Báo cáo Phân Loại Rủi Ro Thuế 14 Hạng Mục — {_esc(entity_name)} ({tax_year})</title>
  <style>{_base_css(watermark)}</style>
</head>
<body>
  <div class="page">
    <div class="watermark-bar">{_esc(watermark)}</div>
    <div class="header">
      <div>
        <div class="brand-row">
          <span class="brand-pill">{NOBITAX_GLASSES_SVG} Nobitax · Nobi</span>
        </div>
        <h1>Báo Cáo Rà Soát Rủi Ro Thuế Toàn Diện</h1>
        <div class="header-meta">14 hạng mục tuân thủ thuế (Danh mục {_esc(RISK_CATALOG_VERSION)}) · Bản đông kết tham khảo</div>
      </div>
    </div>
    <div class="usage-notice">Tài liệu đối chiếu dành riêng cho bạn — nộp tờ khai chính thức trên eTax Mobile / HTKK (không nộp file báo cáo này cho cơ quan thuế).</div>
    <div class="meta-grid">
      <div class="meta-item"><div class="meta-label">Chủ thể thuế</div><div class="meta-val">{_esc(entity_name)}</div></div>
      <div class="meta-item"><div class="meta-label">Loại hình / Kỳ thuế</div><div class="meta-val">{_esc(entity_type.upper())} · Năm {tax_year}</div></div>
      <div class="meta-item"><div class="meta-label">Cập nhật luật đến</div><div class="meta-val">{_esc(as_of_date)}</div></div>
      <div class="meta-item"><div class="meta-label">Phiên bản / Mã chứng từ</div><div class="meta-val">{_esc(version_set)} · {_esc(evidence_hash[:12])}</div></div>
    </div>
    <div class="content">
      <div class="section">
        <div class="banner" style="color:{banner_spec['color']};background:{banner_spec['bg']};border-color:{banner_spec['border']};">
          <div class="banner-title">{_esc(banner_spec['full'])}</div>
          <div class="banner-sub">{_esc(overall_subcopy)}</div>
        </div>
        {alerts_html}
      </div>

      {_render_advisor_memo_html(snapshot.get('advisor_memo'))}

      <div class="section">
        <h2>Bảng Phân Loại 14 Hạng Mục Rủi Ro (R01–R14)</h2>
        <table>
          <thead>
            <tr>
              <th style="width:24%;">Hạng mục kiểm tra</th>
              <th style="width:14%;">Trạng thái</th>
              <th style="width:26%;">Ghi nhận &amp; chứng từ</th>
              <th style="width:20%;">Căn cứ pháp lý</th>
              <th style="width:16%;">Bước tiếp theo</th>
            </tr>
          </thead>
          <tbody>
            {''.join(rows_html_parts)}
          </tbody>
        </table>
      </div>

      {penalties_html}
      {render_visual_walkthroughs_html(snapshot.get('visual_walkthroughs'))}
      {scope_html}
      {action_html}

      <div class="disclaimer-footer">
        <strong>Lưu ý quan trọng:</strong> {_esc(NON_LEGAL_ADVICE_DISCLAIMER)}
      </div>
    </div>
  </div>
</body>
</html>
"""

    pdf_bytes, cap = render_html_to_pdf(body_html, allow_pdf=try_pdf)
    slug = _sanitize_filename(entity_name)
    return RenderedReport(
        filename=f"Bao_cao_rui_ro_{slug}_{tax_year}.html",
        html_content=body_html,
        pdf_bytes=pdf_bytes,
        pdf_filename=f"Bao_cao_rui_ro_{slug}_{tax_year}.pdf" if pdf_bytes else None,
        pdf_available=cap.available and pdf_bytes is not None,
        pdf_backend=cap.backend,
        overall_severity=overall,
        watermark=watermark,
    )


def render_filing_pack_html(snapshot: dict[str, Any], *, try_pdf: bool = False) -> RenderedReport:
    """Render the frozen `filing_pack` HTML guide (HKD & PIT variants) + optional PDF."""
    as_of_date = str(snapshot.get("as_of_date") or "").strip()
    if not as_of_date:
        raise ValueError("as_of_date is required in filing_pack snapshot")
    variant = str(snapshot.get("variant") or "hkd").strip().lower()
    if variant not in ("hkd", "pit"):
        raise ValueError(f"Unsupported filing_pack variant: {variant!r} (expected 'hkd' or 'pit')")

    tax_year = int(snapshot.get("tax_year") or 2026)
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or "Chủ thể thuế").strip()
    form_code = str(snapshot.get("form_code") or ("01/CNKD" if variant == "hkd" else "02/QTT-TNCN"))
    filing_period = str(snapshot.get("filing_period") or f"Năm {tax_year}")
    version_set = str(snapshot.get("version_set") or "v1-dev")
    watermark = format_draft_watermark(as_of_date)

    # Reconciled summary lines
    summary_lines = snapshot.get("reconciled_summary") or []
    summary_rows = "".join(
        "<tr>"
        f"<td><strong>{_esc(line.get('label') or '')}</strong></td>"
        f"<td class='num'>{_fmt_vnd(line.get('amount_vnd')) if 'amount_vnd' in line else _esc(line.get('value') or '—')}</td>"
        f"<td>{linkify_legal_basis_html(line.get('legal_basis') or '—')}</td>"
        "</tr>"
        for line in summary_lines
    )

    # Optimization / deduction / relief trace
    optimization_lines = snapshot.get("optimization_trace") or []
    opt_rows = "".join(
        "<tr>"
        f"<td>{_esc(line.get('step') or '')}</td>"
        f"<td>{_esc(line.get('detail') or '')}</td>"
        f"<td class='num'>{_fmt_vnd(line.get('amount_vnd')) if 'amount_vnd' in line else _esc(line.get('value') or '—')}</td>"
        f"<td>{linkify_legal_basis_html(line.get('legal_basis') or '—')}</td>"
        "</tr>"
        for line in optimization_lines
    )

    # Field-by-field named-field guide table (RV-1: structured field names, zero invented [nn] box codes!)
    # Enforce rule: [CẦN BẠN ĐIỀN] allowed ONLY when `is_admin_field=True` AND profile is not marked complete.
    mapping_fields = snapshot.get("etax_field_mapping") or []
    mapping_rows_parts = []
    for fld in mapping_fields:
        is_admin = bool(fld.get("is_admin_field", False))
        raw_val = fld.get("value")
        field_key = fld.get("field_id") or fld.get("box_code") or "—"
        if raw_val is None or str(raw_val).strip() == "":
            if not is_admin:
                raise ValueError(
                    f"Missing non-administrative tax field in filing_pack mapping: {field_key!r}"
                )
            display_val = f'<span class="todo-marker">{_esc(UNFILLED_ADMIN_CELL_MARKER)}</span>'
        elif str(raw_val).strip() == UNFILLED_ADMIN_CELL_MARKER:
            if not is_admin:
                raise ValueError(
                    f"[CẦN BẠN ĐIỀN] marker not permitted on tax calculation field: {field_key!r}"
                )
            display_val = f'<span class="todo-marker">{_esc(UNFILLED_ADMIN_CELL_MARKER)}</span>'
        else:
            display_val = _fmt_vnd(raw_val) if isinstance(raw_val, int) and not isinstance(raw_val, bool) else _esc(raw_val)

        mapping_rows_parts.append(
            "<tr>"
            f"<td><code>{_esc(field_key)}</code></td>"
            f"<td><strong>{_esc(fld.get('field_name') or '')}</strong></td>"
            f"<td class='num'>{display_val}</td>"
            f"<td>{_esc(fld.get('screen_path') or 'eTax Mobile')}</td>"
            f"<td>{_esc(fld.get('note') or '')}</td>"
            "</tr>"
        )

    checklist_items = list(snapshot.get("verification_checklist") or [])
    if not checklist_items:
        checklist_items = (
            [
                "Đối chiếu lại họ tên, số định danh cá nhân / MST, địa chỉ và kỳ quyết toán trước khi gửi trên eTax Mobile.",
                "Kiểm tra khớp tổng thu nhập và tổng thuế TNCN đã khấu trừ với từng chứng từ khấu trừ của đơn vị chi trả.",
                "Lưu giữ bảng tổng hợp Excel, bản hướng dẫn đối chiếu, chứng từ khấu trừ và thông báo tiếp nhận hồ sơ từ cơ quan thuế.",
            ]
            if variant == "pit"
            else [
                "Đối chiếu lại họ tên, số định danh cá nhân / MST, địa chỉ kinh doanh và nhóm ngành nghề trước khi gửi trên eTax Mobile.",
                "Kiểm tra khớp số tổng doanh thu với sao kê ngân hàng, báo cáo sàn TMĐT và hóa đơn điện tử gốc.",
                "Lưu giữ Bảng kê doanh thu Excel, bảng tự đối chiếu này cùng chứng từ gốc theo quy định lưu trữ hồ sơ kế toán.",
            ]
        )
    checklist_html = "".join(f"<li>{_esc(item)}</li>" for item in checklist_items)

    title = (
        f"Hướng Dẫn Đối Chiếu Khai Thuế HKD ({form_code})"
        if variant == "hkd"
        else f"Hướng Dẫn Đối Chiếu Quyết Toán Thuế TNCN ({form_code})"
    )
    subtitle = (
        "Bộ tài liệu tham khảo & bảng đối chiếu số liệu theo tên trường cho Hộ kinh doanh (không thay thế tờ khai chính thức)"
        if variant == "hkd"
        else "Bộ tài liệu tham khảo quyết toán thuế TNCN đa nguồn theo tên trường (không thay thế tờ khai chính thức)"
    )

    walkthrough_html = render_visual_walkthroughs_html(snapshot.get("visual_walkthroughs"))

    body_html = f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{_esc(title)} — {_esc(entity_name)}</title>
  <style>{_base_css(watermark)}</style>
</head>
<body>
  <div class="page">
    <div class="watermark-bar">{_esc(watermark)}</div>
    <div class="header">
      <div>
        <div class="brand-row">
          <span class="brand-pill">{NOBITAX_GLASSES_SVG} Nobitax · Nobi</span>
        </div>
        <h1>{_esc(title)}</h1>
        <div class="header-meta">{_esc(subtitle)}</div>
      </div>
    </div>
    <div class="usage-notice">Tài liệu đối chiếu dành riêng cho bạn — nộp tờ khai chính thức trên eTax Mobile / HTKK (không nộp file báo cáo này cho cơ quan thuế).</div>
    <div class="meta-grid">
      <div class="meta-item"><div class="meta-label">Chủ thể thuế</div><div class="meta-val">{_esc(entity_name)}</div></div>
      <div class="meta-item"><div class="meta-label">Mẫu tờ khai / Kỳ</div><div class="meta-val">{_esc(form_code)} · {_esc(filing_period)}</div></div>
      <div class="meta-item"><div class="meta-label">Cập nhật luật đến</div><div class="meta-val">{_esc(as_of_date)}</div></div>
      <div class="meta-item"><div class="meta-label">Phiên bản quy tắc</div><div class="meta-val">{_esc(version_set)}</div></div>
    </div>
    <div class="content">
      {_render_advisor_memo_html(snapshot.get('advisor_memo'))}
      <div class="section">
        <h2>1. Tóm tắt số liệu đã đối soát</h2>
        <table>
          <thead><tr><th>Chỉ tiêu</th><th class="num">Giá trị</th><th>Căn cứ pháp lý</th></tr></thead>
          <tbody>{summary_rows or '<tr><td colspan="3">Không có dữ liệu tóm tắt.</td></tr>'}</tbody>
        </table>
      </div>

      <div class="section">
        <h2>2. Dấu vết tối ưu giảm trừ / phương pháp tính thuế</h2>
        <table>
          <thead><tr><th>Bước / Khoản mục</th><th>Diễn giải chi tiết</th><th class="num">Số tiền / Giá trị</th><th>Căn cứ</th></tr></thead>
          <tbody>{opt_rows or '<tr><td colspan="4">Áp dụng theo phương pháp chuẩn hiện hành.</td></tr>'}</tbody>
        </table>
      </div>

      <div class="section">
        <h2>3. Bảng đối chiếu từng trường thông tin trên eTax Mobile</h2>
        <p style="font-size:12.5px;color:#5C6475;margin-top:0;">
          Bảng dưới đây liệt kê theo <strong>tên trường thông tin</strong> để bạn tự kiểm tra và đối chiếu trên cổng thuế chính thức.
          Mục <em>Đại lý thuế / Nhân viên đại lý thuế</em> luôn để trống vì bạn tự khai.
        </p>
        <table>
          <thead>
            <tr>
              <th style="width:16%;">Mã trường</th>
              <th style="width:27%;">Tên trường thông tin</th>
              <th class="num" style="width:19%;">Giá trị tham chiếu</th>
              <th style="width:20%;">Vị trí đối chiếu</th>
              <th style="width:18%;">Ghi chú</th>
            </tr>
          </thead>
          <tbody>{''.join(mapping_rows_parts) or '<tr><td colspan="5">Chưa có danh sách trường thông tin.</td></tr>'}</tbody>
        </table>
        <div class="agent-blank-box">
          <strong>Mục Nhân viên Đại lý thuế / Chứng chỉ hành nghề số:</strong> <em>Để trống — người nộp thuế tự khai và chịu trách nhiệm. Nobitax không phải Đại lý thuế.</em>
        </div>
      </div>

      {walkthrough_html}

      <div class="section">
        <div class="scope-box">
          <h3>4. Danh sách kiểm tra &amp; lưu giữ chứng từ (tối thiểu 5 năm)</h3>
          <ol style="margin:0;padding-left:20px;">{checklist_html}</ol>
          <p style="margin:10px 0 0;font-size:12.5px;color:#475569;">
            Tờ khai chính thức được nộp hoàn toàn điện tử trên eTax Mobile / HTKK bằng xác thực cá nhân của bạn — không cần in hay ký tay bản hướng dẫn này.
          </p>
        </div>
      </div>

      <div class="disclaimer-footer">
        <strong>Lưu ý quan trọng:</strong> {_esc(NON_LEGAL_ADVICE_DISCLAIMER)}
      </div>
    </div>
  </div>
</body>
</html>
"""

    assert_no_unfilled_placeholders(snapshot, body_html, "filing_guide_html")
    pdf_bytes, cap = render_html_to_pdf(body_html, allow_pdf=try_pdf)
    slug = _sanitize_filename(entity_name)
    form_slug = _sanitize_filename(form_code)
    return RenderedReport(
        filename=f"Huong_dan_dien_{form_slug}_{slug}_{tax_year}.html",
        html_content=body_html,
        pdf_bytes=pdf_bytes,
        pdf_filename=f"Huong_dan_dien_{form_slug}_{slug}_{tax_year}.pdf" if pdf_bytes else None,
        pdf_available=cap.available and pdf_bytes is not None,
        pdf_backend=cap.backend,
        overall_severity=None,
        watermark=watermark,
    )
