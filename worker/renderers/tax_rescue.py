"""Tax Rescue (590k SKU #3) Multi-Year Reconciliation Workbook & Remediation Dossier Renderer.

Generates:
1. Live-formula multi-year Excel workbook (`tax_rescue_reconciliation.xlsx`) with:
   - Sheet 1 `Tong_Hop_Nhieu_Nam`: period-by-period 2024/2025/2026 reconciliation with live
     Excel formulas (`=ROUND(D*0.0003*F,0)` late interest, `=SUM(...)` totals).
   - Sheet 2 `Trinh_Tu_01_KHBS`: chronological supplemental filing order (HTKK -> XML -> thuedientu).
   - Sheet 3 `Can_Cu_Phap_Ly`: statutory references (Luật QLT 38/2019, NĐ 125/2020, 310/2025, 291/2026).
2. Self-contained printable HTML Remediation Dossier (`tax_rescue_dossier.html`, optional PDF)
   including:
   - Executive Exposure Summary (principal + 0.03%/day interest + Decree 125/310/291 individual 50% band)
   - Layer 2 Personalized Advisor Strategy & Tax Officer Q&A Prep Sheet
   - Ordered 01/KHBS Filing Steps (HTKK & thuedientu.gdt.gov.vn)
   - Formal Pre-Filled Công Văn Giải Trình Thuế (zero [CẦN BẠN ĐIỀN] when filingProfile is provided!)
"""

from __future__ import annotations

import html
from dataclasses import dataclass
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

NAVY = "26386B"
SUN_SOFT = "FFF6DC"
PAPER = "FAF7F0"
BORDER_HEX = "D5DCE6"
THIN = Side(border_style="thin", color=BORDER_HEX)
BORDER_CELL = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


@dataclass(frozen=True)
class RescueWorkbookMeta:
    filename: str
    formula_cells: dict[str, str]


def render_tax_rescue_workbook(snapshot: dict[str, Any]) -> tuple[bytes, RescueWorkbookMeta]:
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or snapshot.get("entity_name") or "Hộ kinh doanh")
    tax_year = int(snapshot.get("tax_year") or 2026)
    as_of_date = str(snapshot.get("as_of_date") or "2026-12-13")
    watermark = format_draft_watermark(
        as_of_date=as_of_date,
        version_set=str(snapshot.get("version_set") or "v1-dev"),
    )

    periods: list[dict[str, Any]] = list(snapshot.get("rescue_periods") or [])
    if not periods:
        periods = [
            {
                "period_label": f"Kỳ {tax_year}",
                "tax_year": tax_year,
                "threshold_vnd": 1_000_000_000 if tax_year >= 2026 else 100_000_000,
                "revenue_vnd": int(snapshot.get("total_revenue_vnd") or 0),
                "tax_principal_vnd": int(snapshot.get("tax_principal_vnd") or 0),
                "days_late": int(snapshot.get("days_late") or 0),
                "penalty_min_vnd": int(snapshot.get("penalty_min_vnd") or 0),
                "penalty_max_vnd": int(snapshot.get("penalty_max_vnd") or 0),
            }
        ]

    wb = Workbook()
    ws1 = wb.active
    ws1.title = "Tong_Hop_Nhieu_Nam"
    ws1.merge_cells("A1:I1")
    ws1["A1"] = watermark
    ws1["A1"].font = Font(name="Calibri", size=9, italic=True, color="6B7280")
    ws1["A1"].fill = PatternFill("solid", fgColor=SUN_SOFT)

    ws1.merge_cells("A2:I2")
    ws1["A2"] = f"BẢNG ĐỐI SOÁT THUẾ TỒN ĐỌNG NHIỀU NĂM & TIỀN CHẬM NỘP 0,03%/NGÀY — {entity_name}"
    ws1["A2"].font = Font(name="Calibri", size=12, bold=True, color="FFFFFF")
    ws1["A2"].fill = PatternFill("solid", fgColor=NAVY)
    ws1.row_dimensions[2].height = 26

    meta_rows = [
        ("Người nộp thuế:", _admin_value(entity.get("owner_name") or entity_name), "Mã số thuế:", _admin_value(entity.get("tax_code"))),
        ("Địa chỉ:", _admin_value(entity.get("address")), "Cơ quan thuế:", _admin_value(entity.get("tax_authority"))),
    ]
    for idx, (k1, v1, k2, v2) in enumerate(meta_rows, start=4):
        ws1.cell(row=idx, column=1, value=k1).font = Font(name="Calibri", size=10, bold=True)
        ws1.merge_cells(start_row=idx, start_column=2, end_row=idx, end_column=4)
        ws1.cell(row=idx, column=2, value=v1)
        ws1.cell(row=idx, column=5, value=k2).font = Font(name="Calibri", size=10, bold=True)
        ws1.merge_cells(start_row=idx, start_column=6, end_row=idx, end_column=9)
        ws1.cell(row=idx, column=6, value=v2)

    headers = [
        "Kỳ tính thuế",
        "Năm",
        "Ngưỡng áp dụng (VND)",
        "Doanh thu đối chiếu (VND)",
        "Thuế gốc chênh lệch (VND)",
        "Số ngày chậm nộp",
        "Tiền chậm nộp 0,03%/ngày (VND)",
        "Khung phạt HC ước tính — Min (VND)",
        "Tổng thuế + chậm nộp (VND)",
    ]
    h_row = 7
    for c_idx, title in enumerate(headers, start=1):
        cell = ws1.cell(row=h_row, column=c_idx, value=title)
        cell.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor=NAVY)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = BORDER_CELL
    ws1.row_dimensions[h_row].height = 28

    formula_cells: dict[str, str] = {}
    start_row = 8
    for i, p in enumerate(periods):
        r = start_row + i
        ws1.cell(row=r, column=1, value=str(p.get("period_label") or f"Kỳ {i+1}"))
        ws1.cell(row=r, column=2, value=int(p.get("tax_year") or tax_year))
        ws1.cell(row=r, column=3, value=int(p.get("threshold_vnd") or 1_000_000_000))
        ws1.cell(row=r, column=4, value=int(p.get("revenue_vnd") or 0))
        ws1.cell(row=r, column=5, value=int(p.get("tax_principal_vnd") or 0))
        ws1.cell(row=r, column=6, value=int(p.get("days_late") or 0))

        f_interest = f"=ROUND(E{r}*0.0003*F{r},0)"
        ws1.cell(row=r, column=7, value=f_interest)
        formula_cells[f"Tong_Hop_Nhieu_Nam!G{r}"] = f_interest

        ws1.cell(row=r, column=8, value=int(p.get("penalty_min_vnd") or 0))

        f_total = f"=E{r}+G{r}"
        ws1.cell(row=r, column=9, value=f_total)
        formula_cells[f"Tong_Hop_Nhieu_Nam!I{r}"] = f_total

        for c_idx in range(1, 10):
            c = ws1.cell(row=r, column=c_idx)
            c.border = BORDER_CELL
            if c_idx in (3, 4, 5, 7, 8, 9):
                c.number_format = "#,##0"

    end_row = start_row + len(periods) - 1
    tot_row = end_row + 1
    ws1.cell(row=tot_row, column=1, value="TỔNG CỘNG").font = Font(name="Calibri", size=10, bold=True)
    for col_idx, col_let in [(4, "D"), (5, "E"), (7, "G"), (8, "H"), (9, "I")]:
        expr = f"=SUM({col_let}{start_row}:{col_let}{end_row})"
        cell = ws1.cell(row=tot_row, column=col_idx, value=expr)
        cell.font = Font(name="Calibri", size=10, bold=True)
        cell.number_format = "#,##0"
        cell.fill = PatternFill("solid", fgColor=PAPER)
        formula_cells[f"Tong_Hop_Nhieu_Nam!{col_let}{tot_row}"] = expr
    for c_idx in range(1, 10):
        ws1.cell(row=tot_row, column=c_idx).border = BORDER_CELL

    widths = [18, 8, 20, 22, 22, 16, 24, 24, 24]
    for idx, w in enumerate(widths, start=1):
        ws1.column_dimensions[get_column_letter(idx)].width = w

    # Sheet 2: Chronological 01/KHBS filing order
    ws2 = wb.create_sheet("Trinh_Tu_01_KHBS")
    ws2.merge_cells("A1:D1")
    ws2["A1"] = "TRÌNH TỰ NỘP HỒ SƠ KHAI BỔ SUNG (01/KHBS) TRÊN HTKK & THUEDIENTU.GDT.GOV.VN"
    ws2["A1"].font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    ws2["A1"].fill = PatternFill("solid", fgColor=NAVY)
    for idx, h in enumerate(["Bước", "Hành động", "Hệ thống / Mẫu biểu", "Ghi chú thực hiện"], start=1):
        c = ws2.cell(row=3, column=idx, value=h)
        c.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=NAVY)
        c.border = BORDER_CELL

    steps = list(snapshot.get("khbs_steps") or [
        ("1", "Mở kỳ tính thuế cũ nhất bị sai/thiếu trên HTKK", "HTKK → 01/CNKD → Khai bổ sung", "Sửa doanh thu theo Sheet 1 rồi bấm Ghi để tự sinh 01-1/KHBS."),
        ("2", "Kiểm tra chênh lệch & Kết xuất XML", "HTKK → Kết xuất XML", "Đảm bảo số thuế tăng thêm khớp cột E trên Sheet 1."),
        ("3", "Nộp tờ khai bổ sung lên Cổng Thuế điện tử", "thuedientu.gdt.gov.vn → Cá nhân → Nộp tờ khai XML", "Ký điện tử và lưu Thông báo tiếp nhận hồ sơ."),
        ("4", "Nộp ngay phần thuế gốc + tiền chậm nộp 0,03%/ngày", "eTax Mobile → Nộp thuế / QR Ngân hàng", "Chốt chặn tiền chậm nộp cộng dồn từng ngày."),
        ("5", "Gửi kèm Công văn giải trình (khi CQT yêu cầu)", "thuedientu → Nộp phụ lục rời / Bộ phận Một cửa", "Dùng bản Công văn giải trình đã điền sẵn trong hồ sơ HTML/PDF."),
    ])
    for r_offset, row_vals in enumerate(steps, start=4):
        for c_idx, val in enumerate(row_vals, start=1):
            c = ws2.cell(row=r_offset, column=c_idx, value=str(val))
            c.border = BORDER_CELL
            c.alignment = Alignment(wrap_text=True, vertical="top")
    for idx, w in enumerate([8, 34, 34, 48], start=1):
        ws2.column_dimensions[get_column_letter(idx)].width = w

    # Sheet 3: Legal basis
    ws3 = wb.create_sheet("Can_Cu_Phap_Ly")
    ws3["A1"] = f"CĂN CỨ PHÁP LÝ ÁP DỤNG (Cập nhật đến {as_of_date})"
    ws3["A1"].font = Font(name="Calibri", size=11, bold=True, color=NAVY)
    legal_rows = [
        ("Luật Quản lý thuế 38/2019/QH14 — Điều 47", "Khai bổ sung hồ sơ khai thuế trước khi cơ quan thuế công bố quyết định thanh tra/kiểm tra."),
        ("Luật Quản lý thuế 38/2019/QH14 — Điều 59", "Mức tính tiền chậm nộp 0,03%/ngày tính trên số tiền thuế chậm nộp."),
        ("Nghị định 125/2020/NĐ-CP & NĐ 310/2025/NĐ-CP & NĐ 291/2026/NĐ-CP", "Khung phạt chậm nộp hồ sơ khai thuế; cá nhân/HKD áp dụng bằng 1/2 mức phạt tổ chức."),
        ("Luật 109/2025/QH15 & NĐ 141/2026/NĐ-CP", "Ngưỡng miễn thuế 1 tỷ đồng/năm áp dụng từ kỳ tính thuế 2026 (2024–2025 áp dụng ngưỡng 100 triệu đồng/năm)."),
    ]
    for r_i, (law, desc) in enumerate(legal_rows, start=3):
        ws3.cell(row=r_i, column=1, value=law).font = Font(name="Calibri", size=10, bold=True)
        ws3.cell(row=r_i, column=2, value=desc).alignment = Alignment(wrap_text=True)
    ws3.column_dimensions["A"].width = 48
    ws3.column_dimensions["B"].width = 74

    buf = BytesIO()
    wb.save(buf)
    filename = f"Nobitax_GoRoi_DoiSoat_{tax_year}.xlsx"
    return buf.getvalue(), RescueWorkbookMeta(filename=filename, formula_cells=formula_cells)


def render_tax_rescue_html(snapshot: dict[str, Any], try_pdf: bool = False) -> RenderedReport:
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or snapshot.get("entity_name") or "Hộ kinh doanh")
    owner_name = _admin_value(entity.get("owner_name") or entity_name)
    tax_code = _admin_value(entity.get("tax_code"))
    address = _admin_value(entity.get("address"))
    tax_authority = _admin_value(entity.get("tax_authority"))
    sign_date = str(entity.get("sign_date") or snapshot.get("as_of_date") or "2026-12-13")
    tax_year = int(snapshot.get("tax_year") or 2026)
    as_of_date = str(snapshot.get("as_of_date") or "2026-12-13")
    watermark = format_draft_watermark(
        as_of_date=as_of_date,
        version_set=str(snapshot.get("version_set") or "v1-dev"),
    )

    principal_vnd = int(snapshot.get("tax_principal_vnd") or 0)
    interest_vnd = int(snapshot.get("late_interest_vnd") or 0)
    penalty_min = int(snapshot.get("penalty_min_vnd") or 0)
    penalty_max = int(snapshot.get("penalty_max_vnd") or 0)
    days_late = int(snapshot.get("days_late") or 0)
    periods = list(snapshot.get("rescue_periods") or [])
    memo = snapshot.get("advisor_memo") if isinstance(snapshot.get("advisor_memo"), dict) else None

    period_rows_html = "".join(
        "<tr>"
        f"<td><strong>{_esc(p.get('period_label') or '')}</strong></td>"
        f"<td class='num'>{int(p.get('tax_year') or tax_year)}</td>"
        f"<td class='num'>{_fmt_vnd(p.get('revenue_vnd'))}</td>"
        f"<td class='num'>{_fmt_vnd(p.get('tax_principal_vnd'))}</td>"
        f"<td class='num'>{int(p.get('days_late') or 0)} ngày</td>"
        f"<td class='num'>{_fmt_vnd(p.get('late_interest_vnd'))}</td>"
        "</tr>"
        for p in periods
    )

    memo_html = _render_advisor_memo_html(memo)

    qa_items = (memo or {}).get("officerQaPrep") or []
    qa_html = ""
    if qa_items:
        qa_cards = "".join(
            "<div class='qa-item'>"
            f"<div class='qa-q'>Hỏi: {_esc(item.get('question') or '')}</div>"
            f"<div class='qa-a'>Gợi ý trả lời: {_esc(item.get('guidance') or '')}</div>"
            "</div>"
            for item in qa_items
        )
        qa_html = f"""
        <section class="card">
          <h2>Chuẩn bị trả lời khi cán bộ thuế liên hệ</h2>
          <p class="muted">Các câu hỏi thực tế cơ quan thuế thường trao đổi khi tiếp nhận tờ khai bổ sung / nộp chậm:</p>
          {qa_cards}
        </section>
        """

    reason_text = str(
        (memo or {}).get("explanationReasonParagraph")
        or snapshot.get("delay_reason")
        or f"Trong quá trình tự rà soát chứng từ kỳ {tax_year}, hộ kinh doanh phát hiện sai sót tổng hợp doanh thu và chủ động lập hồ sơ khai bổ sung 01/KHBS kèm nộp đầy đủ nghĩa vụ thuế phát sinh."
    )

    unfilled_note = ""
    if UNFILLED_ADMIN_CELL_MARKER in (owner_name, tax_code, address, tax_authority):
        unfilled_note = "<p class='muted'>Lưu ý: Bạn có thể điền sẵn thông tin hành chính trong mục Gói dịch vụ để loại bỏ hoàn toàn các ô cần điền trước khi in.</p>"

    doc_html = f"""<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Hồ Sơ Gỡ Rối &amp; Giải Trình Thuế — {_esc(entity_name)}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #FAF7F0; color: #1B2952; margin: 0; padding: 24px 16px 48px; line-height: 1.55; }}
  .wrap {{ max-width: 920px; margin: 0 auto; }}
  .wm {{ background: #FFF6DC; border: 1px solid #EBD7A0; border-radius: 10px; padding: 8px 12px; font-size: 12px; color: #6B5300; margin-bottom: 16px; }}
  .hero {{ background: #26386B; color: #FFF; border-radius: 18px; padding: 22px 24px; margin-bottom: 18px; }}
  .hero h1 {{ margin: 0 0 6px; font-size: 22px; }}
  .hero p {{ margin: 0; opacity: 0.88; font-size: 14px; }}
  .kpis {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 18px; }}
  .kpi {{ background: #FFF; border: 1px solid #E2E6EF; border-radius: 14px; padding: 14px 16px; }}
  .kpi .lbl {{ font-size: 12px; color: #5B6478; }}
  .kpi .val {{ font-size: 19px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }}
  .card {{ background: #FFF; border: 1px solid #E2E6EF; border-radius: 16px; padding: 18px 20px; margin-bottom: 16px; }}
  .card h2 {{ margin: 0 0 10px; font-size: 16.5px; color: #1B2952; }}
  .muted {{ color: #5B6478; font-size: 13px; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13.5px; margin-top: 8px; }}
  th, td {{ border: 1px solid #E2E6EF; padding: 8px 10px; text-align: left; }}
  th {{ background: #F4F6FA; font-weight: 600; }}
  td.num {{ text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }}
  .letter {{ background: #FFFEFB; border: 1.5px solid #26386B; border-radius: 12px; padding: 22px 24px; font-size: 14px; }}
  .letter .hdr {{ text-align: center; font-weight: 700; margin-bottom: 12px; }}
  .qa-item {{ padding: 10px 12px; border-radius: 10px; background: #F8F9FC; border: 1px solid #E5E9F2; margin-top: 8px; }}
  .qa-q {{ font-weight: 700; font-size: 13.5px; }}
  .qa-a {{ font-size: 13.5px; color: #334155; margin-top: 4px; }}
  @media print {{ body {{ background: #FFF; padding: 0; }} .card, .hero {{ break-inside: avoid; }} }}
</style>
</head>
<body>
<div class="wrap">
  <div class="wm">{_esc(watermark)}</div>
  <header class="hero">
    <h1>Hồ Sơ Gỡ Rối &amp; Giải Trình Thuế Tồn Đọng</h1>
    <p>{_esc(entity_name)} · MST: {_esc(tax_code)} · Kỳ đối soát {tax_year} · Thông tin tham khảo, không phải tư vấn pháp lý chính thức</p>
  </header>

  <div class="kpis">
    <div class="kpi"><div class="lbl">Thuế gốc chênh lệch ước tính</div><div class="val">{_fmt_vnd(principal_vnd)}</div></div>
    <div class="kpi"><div class="lbl">Tiền chậm nộp 0,03%/ngày ({days_late} ngày)</div><div class="val">{_fmt_vnd(interest_vnd)}</div></div>
    <div class="kpi"><div class="lbl">Khung phạt HC cá nhân (ước tính)</div><div class="val">{_fmt_vnd(penalty_min)} – {_fmt_vnd(penalty_max)}</div></div>
    <div class="kpi"><div class="lbl">Tổng thuế + chậm nộp cần chuẩn bị</div><div class="val">{_fmt_vnd(principal_vnd + interest_vnd)}</div></div>
  </div>

  {memo_html}

  <section class="card">
    <h2>Bảng đối soát theo từng kỳ tồn đọng</h2>
    <table>
      <thead>
        <tr><th>Kỳ</th><th>Năm</th><th>Doanh thu đối chiếu</th><th>Thuế gốc</th><th>Số ngày chậm</th><th>Tiền chậm nộp 0,03%/ngày</th></tr>
      </thead>
      <tbody>{period_rows_html}</tbody>
    </table>
    <p class="muted" style="margin-top:8px;">Số liệu tính theo Luật Quản lý thuế 38/2019 (Điều 47, 59) và khung phạt cá nhân bằng 50% mức tổ chức theo NĐ 125/2020 + 310/2025 + 291/2026. Mức phạt thực tế do cơ quan thuế xem xét quyết định.</p>
  </section>

  {qa_html}

  <section class="card">
    <h2>Bản dự thảo Công văn giải trình (sẵn sàng rà soát, in &amp; ký nộp)</h2>
    {unfilled_note}
    <div class="letter">
      <div class="hdr">
        CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM<br/>
        Độc lập – Tự do – Hạnh phúc<br/>
        <span style="font-weight:400;">───────────</span>
      </div>
      <p style="text-align:right;font-style:italic;">Ngày {_esc(sign_date)}</p>
      <p style="text-align:center;font-weight:700;font-size:15px;">CÔNG VĂN GIẢI TRÌNH VỀ VIỆC KÊ KHAI BỔ SUNG / NỘP CHẬM HỒ SƠ THUẾ</p>
      <p><strong>Kính gửi:</strong> {_esc(tax_authority)}</p>
      <p>
        <strong>Người nộp thuế / Hộ kinh doanh:</strong> {_esc(owner_name)}<br/>
        <strong>Mã số thuế:</strong> {_esc(tax_code)}<br/>
        <strong>Địa chỉ kinh doanh:</strong> {_esc(address)}
      </p>
      <p><strong>1. Lý do khai bổ sung &amp; giải trình:</strong><br/>{_esc(reason_text)}</p>
      <p><strong>2. Số liệu tự rà soát và khắc phục:</strong><br/>
        - Số thuế chênh lệch kê khai bổ sung: <strong>{_fmt_vnd(principal_vnd)}</strong><br/>
        - Tiền chậm nộp tạm tính (0,03%/ngày): <strong>{_fmt_vnd(interest_vnd)}</strong><br/>
        Hồ sơ đối chiếu chi tiết theo từng kỳ và phụ lục 01-1/KHBS được gửi kèm cùng công văn này.
      </p>
      <p><strong>3. Cam kết:</strong> Tôi cam đoan các số liệu khai bổ sung nêu trên là trung thực và xin hoàn toàn chịu trách nhiệm trước pháp luật. Kính đề nghị Quý Cơ quan thuế xem xét, hướng dẫn và tiếp nhận hồ sơ khắc phục tự giác của người nộp thuế.</p>
      <p style="text-align:right;margin-top:24px;"><strong>NGƯỜI NỘP THUẾ / ĐẠI DIỆN HỘ KINH DOANH</strong><br/><span class="muted">(Ký, ghi rõ họ tên)</span><br/><br/><br/><strong>{_esc(owner_name)}</strong></p>
    </div>
  </section>
</div>
</body>
</html>
"""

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
