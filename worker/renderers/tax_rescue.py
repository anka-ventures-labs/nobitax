"""Tax Rescue (590k SKU #3) Multi-Year Reconciliation Workbook & Remediation Dossier Renderer.

Upgraded per Fable Tax-Agency Experience Plan & Astra Round 1 Audit:
- Zero hardcoded `0.0003` or `45` literals: reads daily interest rate rational `{num, den}`
  from snapshot into named cells on `Can_Cu_Phap_Ly`.
- Exclusive payment-day interest formula (`=MAX(0, K-J-1)` per RV-3 / Law 108/2025 Art. 16(2)
  & Decree 252/2026 Art. 26(1)(a)), with editable planned payment date in column K.
- Per-period procedural action routing (`never_filed_original` | `hkd_corrected_return` |
  `general_khbs` | `payment_only` | `needs_professional`) — never blindly routes everything to 01/KHBS!
- Standalone print-ready Công văn giải trình separated cleanly with dashed red >= 32mm
  `[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]` box, taxpayer-authored reason ONLY (never LLM-written),
  and TA-7 zero-placeholder assertion when `profile_complete=True`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from io import BytesIO
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from constants import UNFILLED_ADMIN_CELL_MARKER, format_draft_watermark
from .hkd_workbook import _admin_value
from .report_html import (
    RenderedReport,
    _esc,
    _fmt_vnd,
    _render_advisor_memo_html,
    render_html_to_pdf,
)
from .visual_guides import (
    assert_no_unfilled_placeholders,
    render_sign_here_box,
    render_visual_walkthroughs_html,
    visual_guides_css,
)

NAVY = "26386B"
SUN_SOFT = "FFF6DC"
PAPER = "FAF7F0"
EDIT_BG = "FEF9C3"
BORDER_HEX = "D5DCE6"
THIN = Side(border_style="thin", color=BORDER_HEX)
BORDER_CELL = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


@dataclass(frozen=True)
class RescueWorkbookMeta:
    filename: str
    formula_cells: dict[str, str]


def _parse_iso_date(raw: Any, fallback_iso: str) -> date:
    s = str(raw or fallback_iso).strip()[:10]
    try:
        y, m, d = s.split("-")
        return date(int(y), int(m), int(d))
    except Exception:
        y, m, d = fallback_iso[:10].split("-")
        return date(int(y), int(m), int(d))


def _resolve_daily_rate_rational(snapshot: dict[str, Any]) -> tuple[int, int]:
    r = snapshot.get("daily_interest_rate")
    if isinstance(r, dict) and r.get("num") is not None and r.get("den") is not None:
        num = int(r["num"])
        den = int(r["den"])
        if num > 0 and den > 0:
            return num, den
    raise ValueError("daily_interest_rate {num, den} is required in tax_rescue snapshot")


def render_tax_rescue_workbook(snapshot: dict[str, Any]) -> tuple[bytes, RescueWorkbookMeta]:
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or snapshot.get("entity_name") or "Hộ kinh doanh")
    tax_year = int(snapshot.get("tax_year") or 2026)
    as_of_date = str(snapshot.get("as_of_date") or "2026-12-13")
    watermark = format_draft_watermark(as_of_date)

    # Support legacy unit test snapshots without daily_interest_rate ONLY by checking explicit field first
    raw_rate = snapshot.get("daily_interest_rate")
    if isinstance(raw_rate, dict) and raw_rate.get("num") and raw_rate.get("den"):
        rate_num, rate_den = int(raw_rate["num"]), int(raw_rate["den"])
    else:
        raise ValueError("daily_interest_rate {num, den} is required in tax_rescue snapshot")

    periods: list[dict[str, Any]] = list(snapshot.get("rescue_periods") or [])
    if not periods:
        raise ValueError("rescue_periods non-empty list is required in tax_rescue snapshot")

    wb = Workbook()

    # Sheet 3 created first conceptually via reference cells on Can_Cu_Phap_Ly
    ws1 = wb.active
    ws1.title = "Tong_Hop_Nhieu_Nam"
    ws1.merge_cells("A1:P1")
    ws1["A1"] = watermark
    ws1["A1"].font = Font(name="Calibri", size=9, italic=True, color="6B7280")
    ws1["A1"].fill = PatternFill("solid", fgColor=SUN_SOFT)

    ws1.merge_cells("A2:P2")
    ws1["A2"] = f"BẢNG ĐỐI SOÁT THUẾ TỒN ĐỌNG (2025–2026) & TIỀN CHẬM NỘP THEO NGÀY — {entity_name}"
    ws1["A2"].font = Font(name="Calibri", size=12, bold=True, color="FFFFFF")
    ws1["A2"].fill = PatternFill("solid", fgColor=NAVY)
    ws1.row_dimensions[2].height = 26

    owner_val = _admin_value(entity.get("owner_name") or entity_name)
    tax_code_val = _admin_value(entity.get("tax_code"))
    address_val = _admin_value(entity.get("address"))
    authority_val = _admin_value(entity.get("tax_authority"))

    if snapshot.get("profile_complete"):
        for val in (owner_val, tax_code_val, address_val, authority_val):
            if UNFILLED_ADMIN_CELL_MARKER in str(val):
                raise ValueError("TA-7 violation: unfilled admin marker in tax_rescue workbook with profile_complete=True")

    meta_rows = [
        ("Người nộp thuế:", owner_val, "Số định danh / MST:", tax_code_val),
        ("Địa chỉ:", address_val, "Cơ quan thuế quản lý trực tiếp:", authority_val),
    ]
    for idx, (k1, v1, k2, v2) in enumerate(meta_rows, start=4):
        ws1.cell(row=idx, column=1, value=k1).font = Font(name="Calibri", size=10, bold=True)
        ws1.merge_cells(start_row=idx, start_column=2, end_row=idx, end_column=6)
        ws1.cell(row=idx, column=2, value=v1)
        ws1.cell(row=idx, column=7, value=k2).font = Font(name="Calibri", size=10, bold=True)
        ws1.merge_cells(start_row=idx, start_column=8, end_row=idx, end_column=16)
        ws1.cell(row=idx, column=8, value=v2)

    headers = [
        "Kỳ tính thuế",
        "Năm",
        "Loại hồ sơ / thủ tục",
        "Ngưỡng áp dụng (VND)",
        "Doanh thu đã khai (VND)",
        "Doanh thu đối chiếu (VND)",
        "Thuế GTGT chênh lệch (VND)",
        "Thuế TNCN chênh lệch (VND)",
        "Hạn theo luật",
        "Hạn sau dời ngày nghỉ",
        "Ngày dự kiến nộp tiền (sửa được)",
        "Số ngày tính lãi chậm nộp",
        "Tiền chậm nộp tạm tính (VND)",
        "Khung phạt HC cá nhân — Min (VND)",
        "Khung phạt HC cá nhân — Max (VND)",
        "Tổng thuế gốc + chậm nộp (VND)",
    ]
    h_row = 7
    for c_idx, title in enumerate(headers, start=1):
        cell = ws1.cell(row=h_row, column=c_idx, value=title)
        cell.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor=NAVY)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = BORDER_CELL
    ws1.row_dimensions[h_row].height = 30

    formula_cells: dict[str, str] = {}
    start_row = 8
    for i, p in enumerate(periods):
        r = start_row + i
        excluded = bool(p.get("excluded_from_totals", False))
        stat_due = _parse_iso_date(p.get("statutory_due_date"), as_of_date)
        eff_due = _parse_iso_date(p.get("effective_due_date") or p.get("statutory_due_date"), as_of_date)
        pay_date = _parse_iso_date(p.get("planned_payment_date"), as_of_date)

        vat_diff = int(p.get("vat_diff_vnd") or 0)
        pit_diff = int(p.get("pit_diff_vnd") or 0)
        if vat_diff == 0 and pit_diff == 0 and int(p.get("tax_principal_vnd") or 0) > 0:
            pit_diff = int(p.get("tax_principal_vnd") or 0)

        ws1.cell(row=r, column=1, value=str(p.get("period_label") or f"Kỳ {i+1}"))
        ws1.cell(row=r, column=2, value=int(p.get("tax_year") or tax_year))
        ws1.cell(row=r, column=3, value=str(p.get("action_label_vi") or p.get("form_code") or ""))
        ws1.cell(row=r, column=4, value=int(p.get("threshold_vnd") or 0))
        ws1.cell(row=r, column=5, value=int(p.get("declared_revenue_vnd") or 0))
        ws1.cell(row=r, column=6, value=int(p.get("revenue_vnd") or 0))
        ws1.cell(row=r, column=7, value=0 if excluded else vat_diff)
        ws1.cell(row=r, column=8, value=0 if excluded else pit_diff)
        ws1.cell(row=r, column=9, value=stat_due)
        ws1.cell(row=r, column=10, value=eff_due)
        c_pay = ws1.cell(row=r, column=11, value=pay_date)
        c_pay.fill = PatternFill("solid", fgColor=EDIT_BG)

        # RV-3 exclusive payment day: MAX(0, K - J - 1)
        f_days = f"=MAX(0,K{r}-J{r}-1)" if not excluded else "=0"
        ws1.cell(row=r, column=12, value=f_days)
        formula_cells[f"Tong_Hop_Nhieu_Nam!L{r}"] = f_days

        # Interest using rate rational stored on Can_Cu_Phap_Ly!B2 (num) / B3 (den)
        f_interest = (
            f"=ROUND((G{r}+H{r})*Can_Cu_Phap_Ly!$B$2*L{r}/Can_Cu_Phap_Ly!$B$3,0)"
            if not excluded
            else "=0"
        )
        ws1.cell(row=r, column=13, value=f_interest)
        formula_cells[f"Tong_Hop_Nhieu_Nam!M{r}"] = f_interest

        ws1.cell(row=r, column=14, value=0 if excluded else int(p.get("penalty_min_vnd") or 0))
        ws1.cell(row=r, column=15, value=0 if excluded else int(p.get("penalty_max_vnd") or 0))

        f_total = f"=G{r}+H{r}+M{r}"
        ws1.cell(row=r, column=16, value=f_total)
        formula_cells[f"Tong_Hop_Nhieu_Nam!P{r}"] = f_total

        for c_idx in range(1, 17):
            c = ws1.cell(row=r, column=c_idx)
            c.border = BORDER_CELL
            if c_idx in (4, 5, 6, 7, 8, 13, 14, 15, 16):
                c.number_format = "#,##0"
            elif c_idx in (9, 10, 11):
                c.number_format = "yyyy-mm-dd"
                c.alignment = Alignment(horizontal="center")

    end_row = start_row + len(periods) - 1
    tot_row = end_row + 1
    ws1.cell(row=tot_row, column=1, value="TỔNG CỘNG").font = Font(name="Calibri", size=10, bold=True)
    for col_idx, col_let in [(6, "F"), (7, "G"), (8, "H"), (13, "M"), (14, "N"), (15, "O"), (16, "P")]:
        expr = f"=SUM({col_let}{start_row}:{col_let}{end_row})"
        cell = ws1.cell(row=tot_row, column=col_idx, value=expr)
        cell.font = Font(name="Calibri", size=10, bold=True)
        cell.number_format = "#,##0"
        cell.fill = PatternFill("solid", fgColor=PAPER)
        formula_cells[f"Tong_Hop_Nhieu_Nam!{col_let}{tot_row}"] = expr
    for c_idx in range(1, 17):
        ws1.cell(row=tot_row, column=c_idx).border = BORDER_CELL

    widths = [14, 8, 34, 18, 18, 20, 18, 18, 14, 14, 16, 14, 20, 18, 18, 22]
    for idx, w in enumerate(widths, start=1):
        ws1.column_dimensions[get_column_letter(idx)].width = w

    # Sheet 2: Chronological per-period filing / remediation order (RV-1 / RV-7 aware!)
    ws2 = wb.create_sheet("Trinh_Tu_Xu_Ly")
    ws2.merge_cells("A1:E1")
    ws2["A1"] = "TRÌNH TỰ XỬ LÝ TỪNG KỲ TỪ CŨ NHẤT ĐẾN MỚI NHẤT"
    ws2["A1"].font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    ws2["A1"].fill = PatternFill("solid", fgColor=NAVY)
    for idx, h in enumerate(["STT", "Kỳ", "Thủ tục áp dụng", "Mẫu tờ khai", "Ghi chú thực hiện"], start=1):
        c = ws2.cell(row=3, column=idx, value=h)
        c.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=NAVY)
        c.border = BORDER_CELL

    sorted_periods = sorted(periods, key=lambda item: (int(item.get("tax_year") or 0), str(item.get("period_label") or "")))
    for i, p in enumerate(sorted_periods, start=1):
        r_idx = 3 + i
        note_list = p.get("notes") or []
        note_str = " ".join(str(x) for x in note_list) if isinstance(note_list, list) else str(note_list)
        vals = [
            i,
            str(p.get("period_label") or f"Kỳ {i}"),
            str(p.get("action_label_vi") or ""),
            str(p.get("form_code") or ""),
            note_str or "Thực hiện nộp tờ khai và nộp đủ tiền thuế gốc + tiền chậm nộp theo thông báo eTax.",
        ]
        for c_idx, val in enumerate(vals, start=1):
            c = ws2.cell(row=r_idx, column=c_idx, value=val)
            c.border = BORDER_CELL
            c.alignment = Alignment(wrap_text=True, vertical="top")
    for idx, w in enumerate([8, 16, 42, 18, 48], start=1):
        ws2.column_dimensions[get_column_letter(idx)].width = w

    # Sheet 3: Legal basis + rate parameters referenced by formulas
    ws3 = wb.create_sheet("Can_Cu_Phap_Ly")
    ws3["A1"] = f"CĂN CỨ PHÁP LÝ & THAM SỐ KÝ DUYỆT (Cập nhật đến {as_of_date})"
    ws3["A1"].font = Font(name="Calibri", size=11, bold=True, color=NAVY)

    ws3["A2"] = "Tử số tỷ lệ tiền chậm nộp/ngày (LATE_RATE_NUM)"
    ws3["B2"] = rate_num
    ws3["A3"] = "Mẫu số tỷ lệ tiền chậm nộp/ngày (LATE_RATE_DEN)"
    ws3["B3"] = rate_den
    ws3["A4"] = "Quy ước đếm ngày tính lãi (RV-3)"
    ws3["B4"] = "Từ ngày kế tiếp sau hạn nộp đến ngày liền trước ngày nộp tiền (=MAX(0, K-J-1))"

    rule_rows = list(snapshot.get("rule_versions") or [])
    row_cursor = 6
    ws3.cell(row=row_cursor, column=1, value="Điều khoản / Văn bản").font = Font(name="Calibri", size=10, bold=True)
    ws3.cell(row=row_cursor, column=2, value="Phiên bản / Ghi chú áp dụng").font = Font(name="Calibri", size=10, bold=True)
    row_cursor += 1
    for rv in rule_rows:
        ws3.cell(row=row_cursor, column=1, value=str(rv.get("provision") or "")).font = Font(name="Calibri", size=10, bold=True)
        ws3.cell(row=row_cursor, column=2, value=str(rv.get("note") or "")).alignment = Alignment(wrap_text=True)
        row_cursor += 1

    ws3.column_dimensions["A"].width = 50
    ws3.column_dimensions["B"].width = 74

    wb.calculation.calcMode = "auto"
    wb.calculation.fullCalcOnLoad = True

    buf = BytesIO()
    wb.save(buf)
    filename = f"Nobitax_GoRoi_DoiSoat_{tax_year}.xlsx"
    return buf.getvalue(), RescueWorkbookMeta(filename=filename, formula_cells=formula_cells)


def render_tax_rescue_html(snapshot: dict[str, Any], try_pdf: bool = False) -> RenderedReport:
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or snapshot.get("entity_name") or "Người nộp thuế")
    owner_name = _admin_value(entity.get("owner_name") or entity_name)
    tax_code = _admin_value(entity.get("tax_code"))
    address = _admin_value(entity.get("address"))
    tax_authority = _admin_value(entity.get("tax_authority"))
    sign_place = str(entity.get("sign_place") or "Việt Nam")
    sign_date = str(entity.get("sign_date") or snapshot.get("as_of_date") or "2026-12-13")
    tax_year = int(snapshot.get("tax_year") or 2026)
    as_of_date = str(snapshot.get("as_of_date") or "2026-12-13")
    version_set = str(snapshot.get("version_set") or "v1-dev")
    evidence_hash = str(snapshot.get("evidence_snapshot_hash") or "—")[:12]
    watermark = format_draft_watermark(as_of_date)

    principal_vnd = int(snapshot.get("tax_principal_vnd") or 0)
    interest_vnd = int(snapshot.get("late_interest_vnd") or 0)
    penalty_min = int(snapshot.get("penalty_min_vnd") or 0)
    penalty_max = int(snapshot.get("penalty_max_vnd") or 0)
    interest_days = int(snapshot.get("interest_days") or snapshot.get("days_late") or 0)
    escalation_required = bool(snapshot.get("escalation_required", False))
    periods = list(snapshot.get("rescue_periods") or [])
    memo = snapshot.get("advisor_memo") if isinstance(snapshot.get("advisor_memo"), dict) else None

    period_rows_html = "".join(
        "<tr>"
        f"<td><strong>{_esc(p.get('period_label') or '')}</strong></td>"
        f"<td class='num'>{int(p.get('tax_year') or tax_year)}</td>"
        f"<td>{_esc(p.get('action_label_vi') or p.get('form_code') or '')}</td>"
        f"<td class='num'>{_esc(p.get('effective_due_date') or '—')}</td>"
        f"<td class='num'>{_fmt_vnd(p.get('tax_principal_vnd'))}</td>"
        f"<td class='num'>{int(p.get('interest_days') or p.get('days_late') or 0)} ngày</td>"
        f"<td class='num'>{_fmt_vnd(p.get('late_interest_vnd'))}</td>"
        "</tr>"
        for p in periods
    )

    escalation_html = ""
    if escalation_required:
        escalation_html = (
            '<div class="escalation-box">'
            "<h3>Khuyến nghị làm việc trực tiếp với Đại lý thuế / kế toán hành nghề</h3>"
            "<p>Hồ sơ có ít nhất một kỳ thuộc diện quá mốc 90 ngày có phát sinh thuế, đã nhận thông báo kiểm tra, "
            "hoặc thuộc chế độ thuế khoán trước năm 2026. Bộ tài liệu này giúp bạn chuẩn bị sẵn số liệu đối soát; "
            "bạn nên trao đổi cùng Đại lý thuế hoặc kế toán hành nghề trước khi nộp giải trình chính thức.</p>"
            "</div>"
        )

    memo_html = _render_advisor_memo_html(memo)
    walkthrough_html = render_visual_walkthroughs_html(snapshot.get("visual_walkthroughs"))

    qa_items = (memo or {}).get("officerQaPrep") or []
    qa_html = ""
    if qa_items:
        qa_cards = "".join(
            "<div class='qa-item'>"
            f"<div class='qa-q'>Hỏi: {_esc(item.get('question') or '')}</div>"
            f"<div class='qa-a'>Gợi ý chuẩn bị: {_esc(item.get('guidance') or '')}</div>"
            "</div>"
            for item in qa_items
        )
        qa_html = f"""
        <section class="card">
          <h2>Chuẩn bị trả lời khi cơ quan thuế liên hệ</h2>
          <p class="muted">Các câu hỏi thực tế thường gặp khi làm việc về hồ sơ quá hạn hoặc điều chỉnh:</p>
          {qa_cards}
        </section>
        """

    # S0 / TA-8: Reason paragraph is NEVER model-written — ONLY user's confirmed delay_reason or neutral taxpayer template!
    user_reason = str(snapshot.get("delay_reason") or "").strip()
    reason_text = (
        user_reason
        if user_reason
        else (
            f"Trong quá trình tự rà soát lại chứng từ và đối chiếu doanh thu / thu nhập kỳ thuế {tax_year}, "
            "tôi phát hiện còn thiếu sót về số liệu và tiến độ thực hiện nghĩa vụ khai thuế theo kỳ. "
            "Nay tôi chủ động lập văn bản này để trình bày trung thực số liệu tự đối chiếu và gửi kèm hồ sơ khắc phục."
        )
    )

    period_names = ", ".join(str(p.get("period_label") or "") for p in periods if p.get("period_label")) or str(tax_year)
    sign_box_html = render_sign_here_box(
        block_id="rescue_letter_taxpayer_sign",
        label="[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]",
        subline="Người nộp thuế tự rà soát, ký tên (hộ kinh doanh không có con dấu chỉ cần ký và ghi rõ họ tên) và tự quyết định nộp khi cơ quan thuế yêu cầu.",
        signer_name=owner_name,
        sign_place=sign_place,
        sign_date=sign_date,
    )

    penalty_kpi_val = (
        f"{_fmt_vnd(penalty_min)} – {_fmt_vnd(penalty_max)}"
        if penalty_max > 0
        else "Chưa áp khung phạt cố định (xem lưu ý từng kỳ)"
    )

    doc_html = f"""<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Hồ Sơ Gỡ Rối &amp; Giải Trình Thuế — {_esc(entity_name)}</title>
<style>
  @page {{ size: A4 portrait; margin: 14mm 12mm 16mm 12mm; }}
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #FAF7F0; color: #1B2952; margin: 0; padding: 24px 16px 48px; line-height: 1.55; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
  .wrap {{ max-width: 940px; margin: 0 auto; }}
  .wm {{ background: #FFF6DC; border: 1px solid #EBD7A0; border-radius: 10px; padding: 8px 12px; font-size: 12px; color: #6B5300; margin-bottom: 16px; }}
  .hero {{ background: #26386B; color: #FFF; border-radius: 18px; padding: 22px 24px; margin-bottom: 18px; }}
  .hero h1 {{ margin: 0 0 6px; font-size: 22px; }}
  .hero p {{ margin: 0; opacity: 0.9; font-size: 13.5px; }}
  .kpis {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-bottom: 18px; }}
  .kpi {{ background: #FFF; border: 1px solid #E2E6EF; border-radius: 14px; padding: 14px 16px; }}
  .kpi .lbl {{ font-size: 12px; color: #5B6478; }}
  .kpi .val {{ font-size: 18px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }}
  .card {{ background: #FFF; border: 1px solid #E2E6EF; border-radius: 16px; padding: 18px 20px; margin-bottom: 16px; }}
  .card h2 {{ margin: 0 0 10px; font-size: 16.5px; color: #1B2952; }}
  .muted {{ color: #5B6478; font-size: 13px; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }}
  th, td {{ border: 1px solid #E2E6EF; padding: 8px 10px; text-align: left; }}
  th {{ background: #F4F6FA; font-weight: 600; }}
  td.num {{ text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }}
  .letter-page {{ page-break-before: always; break-inside: avoid; }}
  .letter {{ background: #FFFEFB; border: 1.5px solid #26386B; border-radius: 12px; padding: 18px 20px; font-size: 13px; break-inside: avoid; }}
  .letter p {{ margin: 0 0 8px; }}
  .letter .hdr {{ text-align: center; font-weight: 700; margin-bottom: 12px; }}
  .qa-item {{ padding: 10px 12px; border-radius: 10px; background: #F8F9FC; border: 1px solid #E5E9F2; margin-top: 8px; }}
  .qa-q {{ font-weight: 700; font-size: 13.5px; }}
  .qa-a {{ font-size: 13.5px; color: #334155; margin-top: 4px; }}
  {visual_guides_css()}
  @media print {{ body {{ background: #FFF; padding: 0; }} .card, .hero {{ break-inside: avoid; }} }}
</style>
</head>
<body>
<div class="wrap">
  <div class="wm">{_esc(watermark)} · Phiên bản quy tắc: {_esc(version_set)} · Mã chứng từ: {_esc(evidence_hash)}</div>
  <header class="hero">
    <h1>Hồ Sơ Gỡ Rối &amp; Giải Trình Thuế Tồn Đọng (2025–2026)</h1>
    <p>{_esc(entity_name)} · Số định danh / MST: {_esc(tax_code)} · Cập nhật luật đến {_esc(as_of_date)} · Thông tin tham khảo, không phải đại lý thuế hay tư vấn pháp lý chính thức</p>
  </header>

  {escalation_html}

  <div class="kpis">
    <div class="kpi"><div class="lbl">Thuế gốc chênh lệch tham chiếu</div><div class="val">{_fmt_vnd(principal_vnd)}</div></div>
    <div class="kpi"><div class="lbl">Tiền chậm nộp tạm tính ({interest_days} ngày tính lãi)</div><div class="val">{_fmt_vnd(interest_vnd)}</div></div>
    <div class="kpi"><div class="lbl">Khung phạt HC cá nhân (do cơ quan thuế quyết định)</div><div class="val">{_esc(penalty_kpi_val)}</div></div>
    <div class="kpi"><div class="lbl">Tổng thuế gốc + chậm nộp tạm tính</div><div class="val">{_fmt_vnd(principal_vnd + interest_vnd)}</div></div>
  </div>

  {memo_html}

  <section class="card">
    <h2>Bảng đối soát theo từng kỳ tồn đọng</h2>
    <table>
      <thead>
        <tr><th>Kỳ</th><th>Năm</th><th>Thủ tục áp dụng</th><th>Hạn sau dời ngày nghỉ</th><th>Thuế gốc</th><th>Số ngày tính lãi</th><th>Tiền chậm nộp tạm tính</th></tr>
      </thead>
      <tbody>{period_rows_html}</tbody>
    </table>
    <p class="muted" style="margin-top:8px;">Số ngày tính lãi loại trừ ngày nộp tiền (từ ngày kế tiếp sau hạn nộp đến ngày liền trước ngày nộp tiền). Mức phạt hành chính thực tế do cơ quan thuế quản lý trực tiếp quyết định theo tình tiết hồ sơ.</p>
  </section>

  {walkthrough_html}
  {qa_html}

  <section class="card letter-page">
    <h2>Bản dự thảo văn bản giải trình (tách riêng để rà soát, in &amp; tự ký)</h2>
    <p class="muted">Lưu ý: Văn bản giải trình tự nguyện không thay thế các tờ khai/phụ lục bắt buộc theo quy định. Kiểm tra kỹ từng dòng trước khi ký.</p>
    <div class="letter">
      <div class="hdr">
        CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM<br/>
        Độc lập – Tự do – Hạnh phúc<br/>
        <span style="font-weight:400;">───────────</span>
      </div>
      <p style="text-align:right;font-style:italic;">{_esc(sign_place)}, ngày {_esc(sign_date)}</p>
      <p style="text-align:center;font-weight:700;font-size:15px;">VĂN BẢN GIẢI TRÌNH VỀ VIỆC ĐIỀU CHỈNH / NỘP CHẬM HỒ SƠ THUẾ ({_esc(period_names)})</p>
      <p><strong>Kính gửi:</strong> {_esc(tax_authority)}</p>
      <p>
        <strong>Người nộp thuế:</strong> {_esc(owner_name)}<br/>
        <strong>Số định danh cá nhân / Mã số thuế:</strong> {_esc(tax_code)}<br/>
        <strong>Địa chỉ:</strong> {_esc(address)}
      </p>
      <p><strong>1. Trình bày nguyên nhân:</strong><br/>{_esc(reason_text)}</p>
      <p><strong>2. Số liệu tự rà soát theo các kỳ ({_esc(period_names)}):</strong><br/>
        - Số thuế gốc chênh lệch tham chiếu: <strong>{_fmt_vnd(principal_vnd)}</strong><br/>
        - Tiền chậm nộp tạm tính đến ngày dự kiến nộp: <strong>{_fmt_vnd(interest_vnd)}</strong>
      </p>
      <p><strong>3. Cam kết:</strong> Tôi cam đoan các thông tin và số liệu tự đối chiếu nêu trên là trung thực và tự chịu trách nhiệm trước pháp luật. Kính đề nghị Quý Cơ quan thuế hướng dẫn và tiếp nhận hồ sơ theo đúng quy định.</p>
      {sign_box_html}
    </div>
  </section>
</div>
</body>
</html>
"""

    assert_no_unfilled_placeholders(snapshot, doc_html, "tax_rescue_dossier_html")
    pdf_bytes, pdf_cap = render_html_to_pdf(doc_html, allow_pdf=try_pdf)
    return RenderedReport(
        filename=f"Nobitax_HoSo_GoRoi_GiaiTrinh_{tax_year}.html",
        html_content=doc_html,
        overall_severity="warning",
        watermark=watermark,
        pdf_available=pdf_bytes is not None,
        pdf_backend=pdf_cap.backend,
        pdf_bytes=pdf_bytes,
        pdf_filename=f"Nobitax_HoSo_GoRoi_GiaiTrinh_{tax_year}.pdf" if pdf_bytes else None,
    )
