"""S1a-HKD / S2a-HKD Excel Workbook Renderer (Circular 152/2025/TT-BTC).

Adapted from MIT `nguyenvansuai/skill-ho-kinh-doanh` (`tao_so_doanh_thu.py`).
Pure engine-fed serializer: all inputs come from a frozen verified snapshot JSON;
formulas are live Excel expressions (universal classic syntax: SUM, SUMIF, MAX,
IF, AND, ROUND) that recompute to exact engine totals.

Invariant highlights:
- Watermark on every sheet: `BẢN NHÁP THAM KHẢO — NOBITAX (Cập nhật luật đến {asOfDate} · Kiểm tra lại trước khi nộp)`
- `[CẦN BẠN ĐIỀN]` is used ONLY for optional administrative fields (name, address,
  MST, tax authority, preparer, signature date) — NEVER for missing tax inputs!
- Decree 398/2026/NĐ-CP Art. 2 relief applies to PIT ONLY — NEVER VAT.
- Profit-method HKD ledgers (S2b–S2e) are explicitly rejected (`unsupported_method`).
"""

from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from constants import (
    BLURRY_FIELD_MARKER,
    COPY_PACK_VERSION,
    NON_LEGAL_ADVICE_DISCLAIMER,
    UNFILLED_ADMIN_CELL_MARKER,
    format_draft_watermark,
)

SUPPORTED_HKD_LEDGERS = frozenset({"S1a", "S2a"})
SUPPORTED_QUARTERS = frozenset({"Q1", "Q2", "Q3", "Q4"})

# Nobitax palette styles (openpyxl uses 6-char hex without '#')
FILL_NAVY = PatternFill("solid", fgColor="16224A")
FILL_NAVY_SUB = PatternFill("solid", fgColor="26386B")
FILL_SUNFLOWER = PatternFill("solid", fgColor="F6C445")
FILL_PAPER = PatternFill("solid", fgColor="FBF8F0")
FILL_WHITE = PatternFill("solid", fgColor="FFFFFF")
FILL_TOTAL = PatternFill("solid", fgColor="EDE6D3")
FILL_ACCENT_SOFT = PatternFill("solid", fgColor="FFF6DB")

FONT_FAMILY = "Be Vietnam Pro"
FONT_WATERMARK = Font(name=FONT_FAMILY, size=10, bold=True, color="16224A")
FONT_TITLE = Font(name=FONT_FAMILY, size=13, bold=True, color="FFFFFF")
FONT_SECTION = Font(name=FONT_FAMILY, size=10, bold=True, color="16224A")
FONT_HEADER = Font(name=FONT_FAMILY, size=10, bold=True, color="FFFFFF")
FONT_BODY = Font(name=FONT_FAMILY, size=10, bold=False, color="20232B")
FONT_BOLD = Font(name=FONT_FAMILY, size=10, bold=True, color="20232B")
FONT_MUTED = Font(name=FONT_FAMILY, size=9, italic=True, color="5C6475")
FONT_ADMIN_TODO = Font(name=FONT_FAMILY, size=10, bold=True, color="946200")

THIN_SIDE = Side(style="thin", color="D5CCB6")
MED_NAVY = Side(style="medium", color="16224A")
BORDER_CELL = Border(left=THIN_SIDE, right=THIN_SIDE, top=THIN_SIDE, bottom=THIN_SIDE)
BORDER_TOTAL = Border(left=THIN_SIDE, right=THIN_SIDE, top=MED_NAVY, bottom=MED_NAVY)

VND_FORMAT = "#,##0"
PCT_FORMAT = "0.00%"


@dataclass(frozen=True)
class WorkbookMetadata:
    filename: str
    ledger_type: str
    as_of_date: str
    watermark: str
    sheet_names: tuple[str, ...]
    formula_cells: dict[str, dict[str, str]]


def _admin_value(value: Any) -> str:
    """Return stripped admin field value or exact `[CẦN BẠN ĐIỀN]` marker."""
    if value is None:
        return UNFILLED_ADMIN_CELL_MARKER
    text = str(value).strip()
    return text if text else UNFILLED_ADMIN_CELL_MARKER


def _require_int_vnd(value: Any, field_name: str) -> int:
    """Strictly require an integer VND input — never guess, default, or accept `[?]`."""
    if isinstance(value, bool) or value is None:
        raise ValueError(f"Missing required integer VND field: {field_name}")
    if isinstance(value, str):
        if BLURRY_FIELD_MARKER in value or UNFILLED_ADMIN_CELL_MARKER in value:
            raise ValueError(f"Unconfirmed or placeholder tax input not allowed for {field_name}")
        raise ValueError(f"Tax input {field_name} must be an exact integer VND, got str")
    if not isinstance(value, int):
        raise ValueError(f"Tax input {field_name} must be an exact integer VND, got {type(value).__name__}")
    return value


def _require_rate(value: Any, field_name: str) -> float:
    """Strictly require a numeric rate (0.0 <= rate <= 1.0)."""
    if isinstance(value, bool) or value is None or not isinstance(value, (int, float)):
        raise ValueError(f"Missing or invalid numeric rate for {field_name}")
    rate = float(value)
    if rate < 0.0 or rate > 1.0:
        raise ValueError(f"Rate {field_name} out of range [0, 1]: {rate}")
    return rate


def _apply_watermark_banner(ws: Any, last_col: int, watermark: str) -> None:
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last_col)
    cell = ws.cell(row=1, column=1, value=watermark)
    cell.font = FONT_WATERMARK
    cell.fill = FILL_SUNFLOWER
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 24


def _apply_title_banner(ws: Any, row: int, last_col: int, title: str) -> None:
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=last_col)
    cell = ws.cell(row=row, column=1, value=title)
    cell.font = FONT_TITLE
    cell.fill = FILL_NAVY
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[row].height = 28


def _style_table_header(ws: Any, row: int, headers: list[str]) -> None:
    ws.row_dimensions[row].height = 26
    for idx, text in enumerate(headers, start=1):
        c = ws.cell(row=row, column=idx, value=text)
        c.font = FONT_HEADER
        c.fill = FILL_NAVY_SUB
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = BORDER_CELL


def _set_column_widths(ws: Any, widths: dict[int, float]) -> None:
    for col_idx, width in widths.items():
        ws.column_dimensions[get_column_letter(col_idx)].width = width


def _configure_print(ws: Any, landscape: bool = True) -> None:
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE if landscape else ws.ORIENTATION_PORTRAIT
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0


def _sanitize_slug(text: str) -> str:
    allowed = []
    for ch in text.strip().replace(" ", "_"):
        if ch.isalnum() or ch in ("_", "-"):
            allowed.append(ch)
    return "".join(allowed)[:48] or "HKD"


def render_hkd_workbook(snapshot: dict[str, Any]) -> tuple[bytes, WorkbookMetadata]:
    """Render an S1a-HKD or S2a-HKD `.xlsx` workbook with live Excel formulas.

    Expected snapshot structure (frozen engine output):
      - as_of_date: str (YYYY-MM-DD)
      - tax_year: int (e.g., 2026)
      - ledger_type: "S1a" | "S2a"  (method="profit" raises ValueError("unsupported_method"))
      - method: "exempt" | "percentage" | "profit" (optional)
      - version_set: str
      - evidence_snapshot_hash: str
      - entity: { name, tax_code?, owner_name?, address?, tax_authority?, preparer_name?, signature_date? }
      - entries: list[{
            date, voucher_no, description, quarter ("Q1".."Q4"),
            sector_line, gross_revenue_vnd (int),
            platform_vat_withheld_vnd (int, default 0),
            platform_pit_withheld_vnd (int, default 0),
            source_note?
        }]
      - person_year_other_revenue_vnd: int (default 0)
      - thresholds: { exemption_vnd (default 1_000_000_000), profit_mandatory_vnd (default 3_000_000_000) }
      - comparison: {
            vat_rate (float), pit_rate (float), profit_tax_rate (float),
            deductible_expenses_vnd (int, REQUIRED - never defaulted),
            resident (bool),
            decree_398_relief_rate (float, default 0.0),
            decree_398_revenue_ceiling_vnd (int, default 10_000_000_000)
        }
      - rule_versions: list[{ provision, effective_interval, applicability_interval, tier, note? }]
      - zero_activity_declarations?: list[{ source, period, declared_at }]
    """
    as_of_date = str(snapshot.get("as_of_date") or "").strip()
    if not as_of_date:
        raise ValueError("as_of_date is required in workbook snapshot")

    method = str(snapshot.get("method") or "").strip().lower()
    ledger_type = str(snapshot.get("ledger_type") or "").strip()
    if method == "profit" or ledger_type not in SUPPORTED_HKD_LEDGERS:
        raise ValueError(
            "unsupported_method: v1 filing_pack supports S1a-HKD and S2a-HKD only "
            "(profit method requires ledgers S2b-S2e)"
        )

    tax_year = _require_int_vnd(snapshot.get("tax_year"), "tax_year")
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or "").strip()
    if not entity_name:
        raise ValueError("entity.name is required")

    entries = snapshot.get("entries")
    if entries is None or not isinstance(entries, list):
        raise ValueError("entries list is required")

    person_year_other_rev = _require_int_vnd(
        snapshot.get("person_year_other_revenue_vnd", 0), "person_year_other_revenue_vnd"
    )
    if person_year_other_rev < 0:
        raise ValueError("person_year_other_revenue_vnd must be >= 0")

    thresholds = snapshot.get("thresholds") or {}
    thresh_1b = _require_int_vnd(thresholds.get("exemption_vnd", 1_000_000_000), "thresholds.exemption_vnd")
    thresh_3b = _require_int_vnd(
        thresholds.get("profit_mandatory_vnd", 3_000_000_000), "thresholds.profit_mandatory_vnd"
    )

    comparison = snapshot.get("comparison")
    if not isinstance(comparison, dict):
        raise ValueError("comparison block is required for So_Sanh_Phuong_Phap sheet")

    vat_rate = _require_rate(comparison.get("vat_rate"), "comparison.vat_rate")
    pit_rate = _require_rate(comparison.get("pit_rate"), "comparison.pit_rate")
    profit_tax_rate = _require_rate(comparison.get("profit_tax_rate"), "comparison.profit_tax_rate")
    deductible_expenses = _require_int_vnd(
        comparison.get("deductible_expenses_vnd"), "comparison.deductible_expenses_vnd"
    )
    if deductible_expenses < 0:
        raise ValueError("comparison.deductible_expenses_vnd must be >= 0")

    resident_raw = comparison.get("resident")
    if not isinstance(resident_raw, bool):
        raise ValueError("comparison.resident must be an explicit boolean")
    resident_label = "Có" if resident_raw else "Không"

    relief_rate = _require_rate(
        comparison.get("decree_398_relief_rate", 0.0), "comparison.decree_398_relief_rate"
    )
    relief_ceiling = _require_int_vnd(
        comparison.get("decree_398_revenue_ceiling_vnd", 10_000_000_000),
        "comparison.decree_398_revenue_ceiling_vnd",
    )

    watermark = format_draft_watermark(as_of_date)
    wb = Workbook()

    # -----------------------------------------------------------------------
    # Sheet 1: S1a_S2a_Doanh_Thu
    # -----------------------------------------------------------------------
    ws1 = wb.active
    ws1.title = "S1a_S2a_Doanh_Thu"
    ws1.views.sheetView[0].showGridLines = True
    _apply_watermark_banner(ws1, 10, watermark)

    ledger_label = (
        "Phân loại tham chiếu S1a (doanh thu không vượt ngưỡng)"
        if ledger_type == "S1a"
        else "Phân loại tham chiếu S2a (phương pháp tỷ lệ % doanh thu)"
    )
    _apply_title_banner(
        ws1,
        2,
        10,
        f"BẢNG KÊ DOANH THU (ĐỊNH DẠNG NOBITAX) — {ledger_label}",
    )

    # Admin metadata block (TA-7: when profile_complete=True, zero [CẦN BẠN ĐIỀN] permitted!)
    owner_val = _admin_value(entity.get("owner_name") or entity.get("preparer_name"))
    tax_code_val = _admin_value(entity.get("tax_code"))
    address_val = _admin_value(entity.get("address"))
    authority_val = _admin_value(entity.get("tax_authority"))
    if snapshot.get("profile_complete"):
        for val in (owner_val, tax_code_val, address_val, authority_val):
            if val == UNFILLED_ADMIN_CELL_MARKER:
                raise ValueError("TA-7 violation: unfilled admin marker in HKD workbook with profile_complete=True")

    admin_rows = [
        ("Tên hộ kinh doanh:", entity_name, "Số định danh / MST:", tax_code_val, "Năm thuế:", tax_year),
        ("Người lập / Chủ hộ:", owner_val, "Địa chỉ kinh doanh:", address_val, "Cập nhật luật đến:", as_of_date),
        ("Cơ quan thuế quản lý:", authority_val, "Phân loại tham chiếu:", ledger_type, "Bộ phiên bản luật:", str(snapshot.get("version_set") or "v1-dev")),
    ]
    for offset, (l1, v1, l2, v2, l3, v3) in enumerate(admin_rows):
        r = 4 + offset
        ws1.row_dimensions[r].height = 20
        pairs = [(1, l1, 2, v1, 3), (4, l2, 5, v2, 7), (8, l3, 9, v3, 10)]
        for lbl_col, lbl_txt, val_start, val, val_end in pairs:
            lc = ws1.cell(row=r, column=lbl_col, value=lbl_txt)
            lc.font = FONT_BOLD
            lc.fill = FILL_PAPER
            lc.border = BORDER_CELL
            if val_end > val_start:
                ws1.merge_cells(start_row=r, start_column=val_start, end_row=r, end_column=val_end)
            vc = ws1.cell(row=r, column=val_start, value=val)
            vc.font = FONT_ADMIN_TODO if val == UNFILLED_ADMIN_CELL_MARKER else FONT_BODY
            vc.fill = FILL_ACCENT_SOFT if val == UNFILLED_ADMIN_CELL_MARKER else FILL_WHITE
            for c_i in range(val_start, val_end + 1):
                ws1.cell(row=r, column=c_i).border = BORDER_CELL

    header_row = 8
    _style_table_header(
        ws1,
        header_row,
        [
            "STT",
            "Ngày chứng từ",
            "Số chứng từ / HĐ",
            "Diễn giải nghiệp vụ",
            "Quý",
            "Nhóm ngành nghề",
            "Doanh thu gộp (VND)",
            "Thuế GTGT sàn khấu trừ (VND)",
            "Thuế TNCN sàn khấu trừ (VND)",
            "Nguồn / Ghi chú",
        ],
    )

    entry_start = 9
    if len(entries) == 0:
        # Zero-activity declared year: insert single zero row so SUM formulas remain valid
        ws1.cell(row=entry_start, column=1, value=1)
        ws1.cell(row=entry_start, column=2, value=f"{tax_year}-01-01")
        ws1.cell(row=entry_start, column=3, value="-")
        ws1.cell(row=entry_start, column=4, value="Không phát sinh doanh thu trong kỳ (người nộp thuế xác nhận)")
        ws1.cell(row=entry_start, column=5, value="Q1")
        ws1.cell(row=entry_start, column=6, value="Không phát sinh")
        ws1.cell(row=entry_start, column=7, value=0)
        ws1.cell(row=entry_start, column=8, value=0)
        ws1.cell(row=entry_start, column=9, value=0)
        ws1.cell(row=entry_start, column=10, value="zero_declared")
        for c_i in range(1, 11):
            c = ws1.cell(row=entry_start, column=c_i)
            c.font = FONT_BODY
            c.border = BORDER_CELL
            if c_i in (7, 8, 9):
                c.number_format = VND_FORMAT
                c.alignment = Alignment(horizontal="right")
        entry_end = entry_start
    else:
        for idx, item in enumerate(entries, start=1):
            r = entry_start + idx - 1
            quarter = str(item.get("quarter") or "").strip().upper()
            if quarter not in SUPPORTED_QUARTERS:
                raise ValueError(f"Entry #{idx} has invalid quarter: {quarter!r} (expected Q1..Q4)")
            gross = _require_int_vnd(item.get("gross_revenue_vnd"), f"entries[{idx - 1}].gross_revenue_vnd")
            vat_w = _require_int_vnd(
                item.get("platform_vat_withheld_vnd", 0), f"entries[{idx - 1}].platform_vat_withheld_vnd"
            )
            pit_w = _require_int_vnd(
                item.get("platform_pit_withheld_vnd", 0), f"entries[{idx - 1}].platform_pit_withheld_vnd"
            )
            row_vals = [
                idx,
                str(item.get("date") or ""),
                str(item.get("voucher_no") or ""),
                str(item.get("description") or ""),
                quarter,
                str(item.get("sector_line") or ""),
                gross,
                vat_w,
                pit_w,
                str(item.get("source_note") or ""),
            ]
            fill = FILL_PAPER if idx % 2 == 0 else FILL_WHITE
            for c_i, val in enumerate(row_vals, start=1):
                c = ws1.cell(row=r, column=c_i, value=val)
                c.font = FONT_BODY
                c.fill = fill
                c.border = BORDER_CELL
                if c_i in (1, 2, 5):
                    c.alignment = Alignment(horizontal="center")
                elif c_i in (7, 8, 9):
                    c.number_format = VND_FORMAT
                    c.alignment = Alignment(horizontal="right")
        entry_end = entry_start + len(entries) - 1

    # Annual total row (live SUM formulas)
    total_row = entry_end + 1
    ws1.merge_cells(start_row=total_row, start_column=1, end_row=total_row, end_column=6)
    lbl_total = ws1.cell(row=total_row, column=1, value="TỔNG CỘNG CẢ NĂM (HỒ SƠ NÀY)")
    lbl_total.font = FONT_BOLD
    lbl_total.alignment = Alignment(horizontal="right", vertical="center")
    ws1.cell(row=total_row, column=7, value=f"=SUM(G{entry_start}:G{entry_end})")
    ws1.cell(row=total_row, column=8, value=f"=SUM(H{entry_start}:H{entry_end})")
    ws1.cell(row=total_row, column=9, value=f"=SUM(I{entry_start}:I{entry_end})")
    ws1.cell(row=total_row, column=10, value="Công thức tổng trực tiếp")
    for c_i in range(1, 11):
        c = ws1.cell(row=total_row, column=c_i)
        c.fill = FILL_TOTAL
        c.border = BORDER_TOTAL
        if c_i in (7, 8, 9):
            c.font = FONT_BOLD
            c.number_format = VND_FORMAT
            c.alignment = Alignment(horizontal="right")
        elif c_i == 10:
            c.font = FONT_MUTED

    # Quarterly summary block (live SUMIF formulas)
    q_title_row = total_row + 2
    ws1.merge_cells(start_row=q_title_row, start_column=1, end_row=q_title_row, end_column=10)
    qt = ws1.cell(row=q_title_row, column=1, value="TỔNG HỢP DOANH THU & THUẾ SÀN KHẤU TRỪ THEO QUÝ")
    qt.font = FONT_SECTION
    qt.fill = FILL_PAPER

    q_header_row = q_title_row + 1
    ws1.merge_cells(start_row=q_header_row, start_column=1, end_row=q_header_row, end_column=6)
    ws1.cell(row=q_header_row, column=1, value="Kỳ kê khai").font = FONT_HEADER
    ws1.cell(row=q_header_row, column=7, value="Doanh thu gộp (VND)").font = FONT_HEADER
    ws1.cell(row=q_header_row, column=8, value="GTGT sàn khấu trừ (VND)").font = FONT_HEADER
    ws1.cell(row=q_header_row, column=9, value="TNCN sàn khấu trừ (VND)").font = FONT_HEADER
    ws1.cell(row=q_header_row, column=10, value="Ghi chú").font = FONT_HEADER
    for c_i in range(1, 11):
        c = ws1.cell(row=q_header_row, column=c_i)
        c.fill = FILL_NAVY_SUB
        c.border = BORDER_CELL
        c.alignment = Alignment(horizontal="center", vertical="center")

    q_start = q_header_row + 1
    q_formulas: dict[str, str] = {}
    for q_idx, q_code in enumerate(["Q1", "Q2", "Q3", "Q4"]):
        r = q_start + q_idx
        ws1.merge_cells(start_row=r, start_column=1, end_row=r, end_column=6)
        ws1.cell(row=r, column=1, value=f"Quý {q_idx + 1}/{tax_year} ({q_code})")
        f_rev = f'=SUMIF($E${entry_start}:$E${entry_end},"{q_code}",$G${entry_start}:$G${entry_end})'
        f_vat = f'=SUMIF($E${entry_start}:$E${entry_end},"{q_code}",$H${entry_start}:$H${entry_end})'
        f_pit = f'=SUMIF($E${entry_start}:$E${entry_end},"{q_code}",$I${entry_start}:$I${entry_end})'
        ws1.cell(row=r, column=7, value=f_rev)
        ws1.cell(row=r, column=8, value=f_vat)
        ws1.cell(row=r, column=9, value=f_pit)
        ws1.cell(row=r, column=10, value="SUMIF theo cột Quý")
        q_formulas[q_code] = f"G{r}"
        for c_i in range(1, 11):
            c = ws1.cell(row=r, column=c_i)
            c.font = FONT_BODY
            c.border = BORDER_CELL
            if c_i in (7, 8, 9):
                c.number_format = VND_FORMAT
                c.alignment = Alignment(horizontal="right")

    q_end = q_start + 3
    q_total_row = q_end + 1
    ws1.merge_cells(start_row=q_total_row, start_column=1, end_row=q_total_row, end_column=6)
    ws1.cell(row=q_total_row, column=1, value="Cộng 4 quý (đối chiếu cả năm)").font = FONT_BOLD
    ws1.cell(row=q_total_row, column=7, value=f"=SUM(G{q_start}:G{q_end})")
    ws1.cell(row=q_total_row, column=8, value=f"=SUM(H{q_start}:H{q_end})")
    ws1.cell(row=q_total_row, column=9, value=f"=SUM(I{q_start}:I{q_end})")
    ws1.cell(row=q_total_row, column=10, value=f'=IF(G{q_total_row}=G{total_row},"Khớp tổng năm","Lệch kiểm tra lại")')
    for c_i in range(1, 11):
        c = ws1.cell(row=q_total_row, column=c_i)
        c.fill = FILL_TOTAL
        c.border = BORDER_TOTAL
        if c_i in (7, 8, 9):
            c.font = FONT_BOLD
            c.number_format = VND_FORMAT
            c.alignment = Alignment(horizontal="right")

    # Threshold progress block (1B & 3B VND person-year thresholds)
    t_title_row = q_total_row + 2
    ws1.merge_cells(start_row=t_title_row, start_column=1, end_row=t_title_row, end_column=10)
    tt = ws1.cell(row=t_title_row, column=1, value="THEO DÕI NGƯỠNG DOANH THU CẢ NĂM (TỔNG HỢP THEO CÁ NHÂN · PERSON-YEAR)")
    tt.font = FONT_SECTION
    tt.fill = FILL_PAPER

    py_entity_row = t_title_row + 1
    py_other_row = py_entity_row + 1
    py_total_row = py_other_row + 1
    t1_row = py_total_row + 1
    t3_row = t1_row + 1

    def _write_summary_row(r: int, label: str, val: Any, note: str, bold: bool = False) -> None:
        ws1.merge_cells(start_row=r, start_column=1, end_row=r, end_column=6)
        ws1.cell(row=r, column=1, value=label)
        ws1.cell(row=r, column=7, value=val)
        ws1.merge_cells(start_row=r, start_column=8, end_row=r, end_column=10)
        ws1.cell(row=r, column=8, value=note)
        for c_i in range(1, 11):
            c = ws1.cell(row=r, column=c_i)
            c.font = FONT_BOLD if bold else FONT_BODY
            c.fill = FILL_TOTAL if bold else FILL_WHITE
            c.border = BORDER_TOTAL if bold else BORDER_CELL
            if c_i == 7:
                c.number_format = VND_FORMAT
                c.alignment = Alignment(horizontal="right")

    _write_summary_row(py_entity_row, "Doanh thu hồ sơ HKD này (VND)", f"=G{total_row}", "Liên kết từ dòng Tổng cộng")
    _write_summary_row(
        py_other_row,
        "Doanh thu các HKD khác cùng cá nhân trong năm (VND)",
        person_year_other_rev,
        "Cộng gộp theo mã cá nhân (person-year)",
    )
    _write_summary_row(
        py_total_row,
        "TỔNG DOANH THU CÁ NHÂN CẢ NĂM (VND)",
        f"=G{py_entity_row}+G{py_other_row}",
        "Căn cứ xác định ngưỡng 1 tỷ & 3 tỷ",
        bold=True,
    )

    # 1B & 3B progress rows
    for r, label, thresh_val, over_text, under_text in [
        (
            t1_row,
            "Tiến độ ngưỡng miễn thuế HKD (1 tỷ VND)",
            thresh_1b,
            "Vượt ngưỡng 1 tỷ",
            "Trong ngưỡng 1 tỷ",
        ),
        (
            t3_row,
            "Tiến độ ngưỡng bắt buộc PP lợi nhuận (3 tỷ VND)",
            thresh_3b,
            "Vượt ngưỡng 3 tỷ (bắt buộc PP lợi nhuận)",
            "Trong ngưỡng 3 tỷ",
        ),
    ]:
        ws1.merge_cells(start_row=r, start_column=1, end_row=r, end_column=5)
        ws1.cell(row=r, column=1, value=label).font = FONT_BOLD
        c_thresh = ws1.cell(row=r, column=6, value=thresh_val)
        c_thresh.number_format = VND_FORMAT
        c_thresh.alignment = Alignment(horizontal="right")
        c_pct = ws1.cell(row=r, column=7, value=f"=IF(F{r}>0,G{py_total_row}/F{r},0)")
        c_pct.number_format = PCT_FORMAT
        c_pct.alignment = Alignment(horizontal="right")
        c_rem = ws1.cell(row=r, column=8, value=f"=MAX(0,F{r}-G{py_total_row})")
        c_rem.number_format = VND_FORMAT
        c_rem.alignment = Alignment(horizontal="right")
        ws1.merge_cells(start_row=r, start_column=9, end_row=r, end_column=10)
        ws1.cell(row=r, column=9, value=f'=IF(G{py_total_row}>F{r},"{over_text}","{under_text}")')
        for c_i in range(1, 11):
            c = ws1.cell(row=r, column=c_i)
            c.border = BORDER_CELL
            if c_i not in (1,):
                c.font = FONT_BODY

    ws1.freeze_panes = "A9"
    _set_column_widths(ws1, {1: 8, 2: 14, 3: 18, 4: 34, 5: 8, 6: 22, 7: 18, 8: 18, 9: 18, 10: 24})
    _configure_print(ws1, landscape=True)

    # -----------------------------------------------------------------------
    # Sheet 2: So_Sanh_Phuong_Phap
    # -----------------------------------------------------------------------
    ws2 = wb.create_sheet(title="So_Sanh_Phuong_Phap")
    ws2.views.sheetView[0].showGridLines = True
    _apply_watermark_banner(ws2, 5, watermark)
    _apply_title_banner(
        ws2,
        2,
        5,
        f"SO SÁNH PHƯƠNG PHÁP TÍNH THUẾ HKD NĂM {tax_year}: % DOANH THU VS 15% LỢI NHUẬN",
    )

    ws2.merge_cells("A4:E4")
    s2a = ws2.cell(row=4, column=1, value="A. THÔNG SỐ ĐẦU VÀO ĐÃ ĐỐI CHIẾU (TỪ HỒ SƠ & BẢNG LUẬT)")
    s2a.font = FONT_SECTION
    s2a.fill = FILL_PAPER

    param_rows = [
        (5, "Tổng doanh thu cá nhân cả năm (VND)", f"=S1a_S2a_Doanh_Thu!G{py_total_row}", VND_FORMAT, "Liên kết từ Sheet 1 (person-year)"),
        (6, "Ngưỡng doanh thu miễn thuế TNCN (VND)", thresh_1b, VND_FORMAT, "Luật 109/2025/QH15 Đ.7 · NĐ 68/2026"),
        (7, "Chi phí hợp lệ có chứng từ được trừ (VND)", deductible_expenses, VND_FORMAT, "Số liệu người nộp thuế cung cấp & đối chiếu"),
        (8, "Thuế suất GTGT (% trên doanh thu)", vat_rate, PCT_FORMAT, "Áp dụng theo nhóm ngành nghề chính"),
        (9, "Thuế suất TNCN (% doanh thu vượt ngưỡng)", pit_rate, PCT_FORMAT, "Áp dụng cho phương pháp % doanh thu"),
        (10, "Thuế suất TNCN trên lợi nhuận", profit_tax_rate, PCT_FORMAT, "Áp dụng cho phương pháp lợi nhuận"),
        (11, "Cá nhân cư trú tại Việt Nam", resident_label, "@", "Điều kiện xét giảm thuế NĐ 398/2026/NĐ-CP Đ.2"),
        (12, "Tỷ lệ giảm thuế TNCN (NĐ 398/2026 Đ.2)", relief_rate, PCT_FORMAT, "Chỉ áp dụng cho TNCN — KHÔNG áp dụng cho GTGT"),
        (13, "Trần doanh thu hưởng giảm thuế NĐ 398/2026 (VND)", relief_ceiling, VND_FORMAT, "Ngưỡng tổng doanh thu kinh doanh cả năm"),
        (14, "Thuế GTGT sàn TMĐT đã khấu trừ (VND)", f"=S1a_S2a_Doanh_Thu!H{total_row}", VND_FORMAT, "Liên kết từ Sheet 1"),
        (15, "Thuế TNCN sàn TMĐT đã khấu trừ (VND)", f"=S1a_S2a_Doanh_Thu!I{total_row}", VND_FORMAT, "Liên kết từ Sheet 1"),
    ]
    for r, label, val, num_fmt, note in param_rows:
        ws2.cell(row=r, column=1, value=r - 4).alignment = Alignment(horizontal="center")
        ws2.cell(row=r, column=2, value=label)
        cv = ws2.cell(row=r, column=3, value=val)
        cv.number_format = num_fmt
        cv.alignment = Alignment(horizontal="right" if num_fmt != "@" else "center")
        ws2.merge_cells(start_row=r, start_column=4, end_row=r, end_column=5)
        ws2.cell(row=r, column=4, value=note)
        for c_i in range(1, 6):
            c = ws2.cell(row=r, column=c_i)
            c.font = FONT_MUTED if c_i >= 4 else FONT_BODY
            c.border = BORDER_CELL

    ws2.merge_cells("A17:E17")
    s2b = ws2.cell(row=17, column=1, value="B. SO SÁNH SỐ THUẾ PHẢI NỘP GIỮA HAI PHƯƠNG PHÁP (CÔNG THỨC TRỰC TIẾP)")
    s2b.font = FONT_SECTION
    s2b.fill = FILL_PAPER

    _style_table_header(
        ws2,
        18,
        [
            "STT",
            "Chỉ tiêu tính thuế",
            "Phương pháp % doanh thu (VND)",
            "Phương pháp 15% lợi nhuận (VND)",
            "Căn cứ pháp lý / Ghi chú",
        ],
    )

    pit_base_formula_pct = "=IF(C5<=C6,0,C5)" if tax_year < 2026 else "=MAX(0,C5-C6)"
    comp_rows = [
        (19, 1, "Doanh thu tính thuế cả năm", "=C5", "=C5", "Cùng cơ sở tổng doanh thu cá nhân (person-year)", False),
        (20, 2, "Cơ sở tính thuế TNCN (doanh thu tính thuế / lợi nhuận)", pit_base_formula_pct, "=IF(C5<=C6,0,MAX(0,C5-C7))", "PP %: theo quy tắc năm thuế · PP lợi nhuận: doanh thu − chi phí", False),
        (21, 3, "Thuế GTGT cơ bản (KHÔNG áp dụng giảm thuế NĐ 398/2026)", "=IF(C5<=C6,0,ROUND(C5*C8,0))", "=IF(C5<=C6,0,ROUND(C5*C8,0))", "Miễn thuế nếu doanh thu không vượt ngưỡng · NĐ 398 không giảm GTGT", False),
        (22, 4, "Trừ: Thuế GTGT sàn TMĐT đã khấu trừ hộ", "=C14", "=C14", "Đối chiếu chứng từ khấu trừ sàn", False),
        (23, 5, "Thuế GTGT còn phải nộp / (nộp thừa)", "=C21-C22", "=D21-D22", "Số âm thể hiện GTGT nộp thừa có thể đề nghị hoàn/bù trừ", True),
        (24, 6, "Thuế TNCN cơ bản (trước giảm thuế)", "=ROUND(C20*C9,0)", "=ROUND(D20*C10,0)", "Theo biểu thuế suất năm áp dụng", False),
        (
            25,
            7,
            "Trừ: Giảm thuế TNCN theo NĐ 398/2026/NĐ-CP Đ.2 (chỉ TNCN)",
            '=IF(AND(C11="Có",C5<=C13),ROUND(C24*C12,0),0)',
            '=IF(AND(C11="Có",C5<=C13),ROUND(D24*C12,0),0)',
            "Chỉ áp dụng cá nhân cư trú & doanh thu trong trần quy định",
            False,
        ),
        (26, 8, "Trừ: Thuế TNCN sàn TMĐT đã khấu trừ hộ", "=C15", "=C15", "Đối chiếu chứng từ khấu trừ sàn", False),
        (27, 9, "Thuế TNCN còn phải nộp / (nộp thừa)", "=C24-C25-C26", "=D24-D25-D26", "Số âm thể hiện TNCN nộp thừa có thể đề nghị hoàn/bù trừ", True),
        (28, 10, "TỔNG THUẾ CÒN PHẢI NỘP (GTGT + TNCN)", "=MAX(0,C23)+MAX(0,C27)", "=MAX(0,D23)+MAX(0,D27)", "Tổng nghĩa vụ thuế phải nộp (không bù trừ chéo âm giữa hai sắc thuế)", True),
    ]
    for r, idx, label, f_pct, f_prof, note, is_bold in comp_rows:
        ws2.cell(row=r, column=1, value=idx).alignment = Alignment(horizontal="center")
        ws2.cell(row=r, column=2, value=label)
        c_pct = ws2.cell(row=r, column=3, value=f_pct)
        c_prof = ws2.cell(row=r, column=4, value=f_prof)
        c_pct.number_format = VND_FORMAT
        c_prof.number_format = VND_FORMAT
        c_pct.alignment = Alignment(horizontal="right")
        c_prof.alignment = Alignment(horizontal="right")
        ws2.cell(row=r, column=5, value=note)
        for c_i in range(1, 6):
            c = ws2.cell(row=r, column=c_i)
            c.font = FONT_BOLD if is_bold else (FONT_MUTED if c_i == 5 else FONT_BODY)
            c.fill = FILL_TOTAL if r == 28 else (FILL_PAPER if is_bold else FILL_WHITE)
            c.border = BORDER_TOTAL if r == 28 else BORDER_CELL

    # Section C: Break-even & optimization formulas
    ws2.merge_cells("A30:E30")
    s2c = ws2.cell(row=30, column=1, value="C. PHÂN TÍCH ĐIỂM HÒA VỐN CHI PHÍ & LƯU Ý PHÁP LÝ")
    s2c.font = FONT_SECTION
    s2c.fill = FILL_PAPER

    breakeven_rows = [
        (31, "Chênh lệch tổng thuế (% doanh thu − 15% lợi nhuận)", "=C28-D28", VND_FORMAT, "Số dương: PP lợi nhuận thấp thuế hơn · Số âm: PP % doanh thu lợi hơn"),
        (32, "Phương pháp có số thuế thấp hơn", '=IF(C28<D28,"Phương pháp % doanh thu",IF(D28<C28,"Phương pháp 15% lợi nhuận","Hai phương pháp bằng nhau"))', "@", "Kết quả tự tính từ tổng thuế dòng 28"),
        (33, "Lợi nhuận hòa vốn (VND)", "=IF(C10>0,ROUND(C24/C10,0),0)", VND_FORMAT, "Mức lợi nhuận mà thuế TNCN hai phương pháp bằng nhau"),
        (34, "Chi phí hợp lệ hòa vốn (VND)", "=MAX(0,C5-C33)", VND_FORMAT, "Nếu chi phí có hóa đơn vượt mức này, PP lợi nhuận sẽ thấp thuế hơn"),
        (35, "Tỷ lệ chi phí hòa vốn / Doanh thu", "=IF(C5>0,C34/C5,0)", PCT_FORMAT, "Tỷ lệ chi phí tối thiểu có chứng từ hợp lệ"),
        (36, "Lưu ý khóa phương pháp & chế độ sổ sách", "Khóa tối thiểu 2 năm · Cần sổ S2b–S2e", "@", "Lưu ý: Bản v1 chưa hỗ trợ lập tự động bộ sổ S2b–S2e cho PP lợi nhuận"),
    ]
    for r, label, formula_val, num_fmt, note in breakeven_rows:
        ws2.cell(row=r, column=1, value=r - 30).alignment = Alignment(horizontal="center")
        ws2.cell(row=r, column=2, value=label)
        cv = ws2.cell(row=r, column=3, value=formula_val)
        cv.number_format = num_fmt
        cv.alignment = Alignment(horizontal="right" if num_fmt != "@" else "center")
        ws2.merge_cells(start_row=r, start_column=4, end_row=r, end_column=5)
        ws2.cell(row=r, column=4, value=note)
        for c_i in range(1, 6):
            c = ws2.cell(row=r, column=c_i)
            c.font = FONT_BOLD if r in (31, 32) and c_i <= 3 else (FONT_MUTED if c_i >= 4 else FONT_BODY)
            c.border = BORDER_CELL

    # Section D: Optional administrative sign-off (ONLY admin cells may show [CẦN BẠN ĐIỀN])
    ws2.merge_cells("A38:E38")
    ws2.cell(row=38, column=1, value="D. THÔNG TIN HÀNH CHÍNH KÝ DUYỆT (TÙY CHỌN)").font = FONT_SECTION
    ws2.cell(row=38, column=1).fill = FILL_PAPER
    for r, lbl, raw_val in [
        (39, "Người lập biểu / Đại diện hộ kinh doanh", entity.get("preparer_name")),
        (40, "Ngày lập bảng", entity.get("signature_date")),
    ]:
        val = _admin_value(raw_val)
        ws2.cell(row=r, column=2, value=lbl).font = FONT_BOLD
        vc = ws2.cell(row=r, column=3, value=val)
        vc.font = FONT_ADMIN_TODO if val == UNFILLED_ADMIN_CELL_MARKER else FONT_BODY
        vc.fill = FILL_ACCENT_SOFT if val == UNFILLED_ADMIN_CELL_MARKER else FILL_WHITE
        for c_i in range(1, 6):
            ws2.cell(row=r, column=c_i).border = BORDER_CELL

    ws2.freeze_panes = "A19"
    _set_column_widths(ws2, {1: 8, 2: 44, 3: 24, 4: 24, 5: 42})
    _configure_print(ws2, landscape=True)

    # -----------------------------------------------------------------------
    # Sheet 3: Thong_Tin_Phap_Ly
    # -----------------------------------------------------------------------
    ws3 = wb.create_sheet(title="Thong_Tin_Phap_Ly")
    ws3.views.sheetView[0].showGridLines = True
    _apply_watermark_banner(ws3, 5, watermark)
    _apply_title_banner(ws3, 2, 5, "THÔNG TIN PHÁP LÝ, PHIÊN BẢN QUY TẮC & TUYÊN BỐ MIỄN TRỪ TRÁCH NHIỆM")

    meta_rows = [
        ("Cập nhật văn bản pháp luật đến ngày (asOfDate)", as_of_date),
        ("Mã bộ phiên bản quy tắc (version_set)", str(snapshot.get("version_set") or "v1-dev")),
        ("Mã băm bộ chứng từ đóng băng (evidence_snapshot_hash)", str(snapshot.get("evidence_snapshot_hash") or "N/A")),
        ("Chủ thể thuế / Năm thuế", f"{entity_name} · Kỳ {tax_year}"),
        ("Loại sổ kết xuất", f"{ledger_type}-HKD (Thông tư 152/2025/TT-BTC)"),
        ("Phiên bản bộ quy chuẩn copy", COPY_PACK_VERSION),
    ]
    for idx, (k, v) in enumerate(meta_rows, start=4):
        ws3.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=2)
        ws3.merge_cells(start_row=idx, start_column=3, end_row=idx, end_column=5)
        ws3.cell(row=idx, column=1, value=k).font = FONT_BOLD
        ws3.cell(row=idx, column=1).fill = FILL_PAPER
        ws3.cell(row=idx, column=3, value=v).font = FONT_BODY
        for c_i in range(1, 6):
            ws3.cell(row=idx, column=c_i).border = BORDER_CELL

    rule_header_row = 11
    _style_table_header(
        ws3,
        rule_header_row,
        [
            "STT",
            "Văn bản / Điều khoản áp dụng",
            "Hiệu lực pháp lý",
            "Kỳ thuế áp dụng",
            "Mức độ tin cậy / Ghi chú",
        ],
    )
    rule_versions = snapshot.get("rule_versions") or []
    cur_row = rule_header_row + 1
    if not rule_versions:
        ws3.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=5)
        ws3.cell(row=cur_row, column=1, value="Chưa đính kèm chi tiết danh mục văn bản trong snapshot.")
        for c_i in range(1, 6):
            ws3.cell(row=cur_row, column=c_i).border = BORDER_CELL
        cur_row += 1
    else:
        for idx, rv in enumerate(rule_versions, start=1):
            ws3.cell(row=cur_row, column=1, value=idx).alignment = Alignment(horizontal="center")
            ws3.cell(row=cur_row, column=2, value=str(rv.get("provision") or ""))
            ws3.cell(row=cur_row, column=3, value=str(rv.get("effective_interval") or ""))
            ws3.cell(row=cur_row, column=4, value=str(rv.get("applicability_interval") or ""))
            tier_label = f"Tầng {rv.get('tier', 1)}"
            note_txt = str(rv.get("note") or "").strip()
            ws3.cell(row=cur_row, column=5, value=f"{tier_label} · {note_txt}" if note_txt else tier_label)
            for c_i in range(1, 6):
                c = ws3.cell(row=cur_row, column=c_i)
                c.font = FONT_BODY
                c.border = BORDER_CELL
            cur_row += 1

    # User zero-activity declarations (transparency invariant §4.5.1)
    declarations = snapshot.get("zero_activity_declarations") or []
    if declarations:
        cur_row += 1
        ws3.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=5)
        ws3.cell(row=cur_row, column=1, value="XÁC NHẬN KHÔNG PHÁT SINH CỦA NGƯỜI NỘP THUẾ").font = FONT_SECTION
        ws3.cell(row=cur_row, column=1).fill = FILL_PAPER
        cur_row += 1
        for decl in declarations:
            ws3.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=5)
            ws3.cell(
                row=cur_row,
                column=1,
                value=(
                    f"Nguồn: {decl.get('source', '')} · Kỳ: {decl.get('period', '')} "
                    f"· Người nộp thuế xác nhận ngày {decl.get('declared_at', '')}"
                ),
            ).font = FONT_BODY
            for c_i in range(1, 6):
                ws3.cell(row=cur_row, column=c_i).border = BORDER_CELL
            cur_row += 1

    # Disclaimer block
    cur_row += 1
    ws3.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=5)
    dh = ws3.cell(row=cur_row, column=1, value="TUYÊN BỐ MIỄN TRỪ TRÁCH NHIỆM & PHẠM VI THAM KHẢO")
    dh.font = FONT_SECTION
    dh.fill = FILL_SUNFLOWER
    cur_row += 1
    ws3.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row + 2, end_column=5)
    dc = ws3.cell(row=cur_row, column=1, value=NON_LEGAL_ADVICE_DISCLAIMER)
    dc.font = FONT_BODY
    dc.fill = FILL_PAPER
    dc.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    for rr in range(cur_row, cur_row + 3):
        ws3.row_dimensions[rr].height = 24
        for c_i in range(1, 6):
            ws3.cell(row=rr, column=c_i).border = BORDER_CELL

    _set_column_widths(ws3, {1: 8, 2: 36, 3: 24, 4: 22, 5: 38})
    _configure_print(ws3, landscape=True)

    buf = BytesIO()
    wb.save(buf)

    slug = _sanitize_slug(entity_name)
    meta = WorkbookMetadata(
        filename=f"So_doanh_thu_{ledger_type}_{slug}_{tax_year}.xlsx",
        ledger_type=ledger_type,
        as_of_date=as_of_date,
        watermark=watermark,
        sheet_names=tuple(wb.sheetnames),
        formula_cells={
            "S1a_S2a_Doanh_Thu": {
                "annual_gross_revenue": f"G{total_row}",
                "annual_vat_withheld": f"H{total_row}",
                "annual_pit_withheld": f"I{total_row}",
                "person_year_total": f"G{py_total_row}",
                "threshold_1b_progress": f"G{t1_row}",
                "threshold_1b_remaining": f"H{t1_row}",
                "threshold_3b_progress": f"G{t3_row}",
                "threshold_3b_remaining": f"H{t3_row}",
                **{f"quarter_{k}": v for k, v in q_formulas.items()},
            },
            "So_Sanh_Phuong_Phap": {
                "vat_due_pct": "C23",
                "vat_due_profit": "D23",
                "pit_base_pct": "C24",
                "pit_base_profit": "D24",
                "pit_relief_pct": "C25",
                "pit_relief_profit": "D25",
                "pit_due_pct": "C27",
                "pit_due_profit": "D27",
                "total_due_pct": "C28",
                "total_due_profit": "D28",
                "difference": "C31",
                "recommendation": "C32",
                "breakeven_profit": "C33",
                "breakeven_expenses": "C34",
            },
        },
    )
    return buf.getvalue(), meta


def render_penalty_workbook(snapshot: dict[str, Any]) -> tuple[bytes, WorkbookMetadata] | None:
    """Render `Bang_uoc_tinh_phat_{entity}_{year}.xlsx` ONLY when penalties exist."""
    penalties = snapshot.get("penalties") or []
    if not penalties:
        return None

    as_of_date = str(snapshot.get("as_of_date") or "").strip()
    if not as_of_date:
        raise ValueError("as_of_date is required")
    tax_year = _require_int_vnd(snapshot.get("tax_year"), "tax_year")
    entity_name = str((snapshot.get("entity") or {}).get("name") or "Ho_So").strip()
    watermark = format_draft_watermark(as_of_date)

    wb = Workbook()
    ws = wb.active
    ws.title = "Uoc_Tinh_Phat_Cham_Nop"
    _apply_watermark_banner(ws, 9, watermark)
    _apply_title_banner(
        ws,
        2,
        9,
        f"BẢNG ƯỚC TÍNH KHUNG PHẠT & TIỀN CHẬM NỘP (0,03%/NGÀY) — {entity_name} ({tax_year})",
    )
    ws.merge_cells("A3:I3")
    ws.cell(
        row=3,
        column=1,
        value="Lưu ý: Số liệu dưới đây là ƯỚC TÍNH THAM KHẢO đến ngày lập báo cáo, không thay thế quyết định xử phạt của cơ quan thuế.",
    ).font = FONT_MUTED

    _style_table_header(
        ws,
        5,
        [
            "STT",
            "Nghĩa vụ / Tờ khai",
            "Hạn nộp quy định",
            "Số ngày chậm",
            "Thuế chậm nộp (VND)",
            "Lãi chậm nộp 0,03%/ngày (VND)",
            "Khung phạt tối thiểu (VND)",
            "Khung phạt tối đa (VND)",
            "Căn cứ pháp lý",
        ],
    )
    start_row = 6
    for idx, item in enumerate(penalties, start=1):
        r = start_row + idx - 1
        days_late = _require_int_vnd(item.get("days_late"), f"penalties[{idx - 1}].days_late")
        tax_due = _require_int_vnd(item.get("tax_amount_vnd", 0), f"penalties[{idx - 1}].tax_amount_vnd")
        band_min = _require_int_vnd(item.get("penalty_min_vnd", 0), f"penalties[{idx - 1}].penalty_min_vnd")
        band_max = _require_int_vnd(item.get("penalty_max_vnd", 0), f"penalties[{idx - 1}].penalty_max_vnd")
        raw_rate = item.get("daily_interest_rate") or snapshot.get("daily_interest_rate")
        if isinstance(raw_rate, dict) and raw_rate.get("num") and raw_rate.get("den"):
            rate_expr = f"{int(raw_rate['num'])}/{int(raw_rate['den'])}"
        elif raw_rate is not None:
            rate_expr = str(raw_rate)
        else:
            raise ValueError(f"penalties[{idx - 1}].daily_interest_rate is required")

        ws.cell(row=r, column=1, value=idx).alignment = Alignment(horizontal="center")
        ws.cell(row=r, column=2, value=str(item.get("obligation") or ""))
        ws.cell(row=r, column=3, value=str(item.get("due_date") or "")).alignment = Alignment(horizontal="center")
        ws.cell(row=r, column=4, value=days_late).alignment = Alignment(horizontal="right")
        ws.cell(row=r, column=5, value=tax_due)
        ws.cell(row=r, column=6, value=f"=ROUND(E{r}*D{r}*{rate_expr},0)")
        ws.cell(row=r, column=7, value=band_min)
        ws.cell(row=r, column=8, value=band_max)
        ws.cell(row=r, column=9, value=str(item.get("legal_basis") or ""))
        for c_i in range(1, 10):
            c = ws.cell(row=r, column=c_i)
            c.font = FONT_BODY
            c.border = BORDER_CELL
            if c_i in (5, 6, 7, 8):
                c.number_format = VND_FORMAT
                c.alignment = Alignment(horizontal="right")

    end_row = start_row + len(penalties) - 1
    tot_row = end_row + 1
    ws.merge_cells(start_row=tot_row, start_column=1, end_row=tot_row, end_column=4)
    ws.cell(row=tot_row, column=1, value="TỔNG ƯỚC TÍNH").font = FONT_BOLD
    for c_i, col_let in [(5, "E"), (6, "F"), (7, "G"), (8, "H")]:
        c = ws.cell(row=tot_row, column=c_i, value=f"=SUM({col_let}{start_row}:{col_let}{end_row})")
        c.number_format = VND_FORMAT
        c.font = FONT_BOLD
        c.alignment = Alignment(horizontal="right")
    ws.cell(row=tot_row, column=9, value="Ước tính tham khảo")
    for c_i in range(1, 10):
        ws.cell(row=tot_row, column=c_i).fill = FILL_TOTAL
        ws.cell(row=tot_row, column=c_i).border = BORDER_TOTAL

    _set_column_widths(ws, {1: 7, 2: 30, 3: 15, 4: 14, 5: 18, 6: 22, 7: 20, 8: 20, 9: 32})
    _configure_print(ws, landscape=True)

    buf = BytesIO()
    wb.save(buf)
    slug = _sanitize_slug(entity_name)
    return (
        buf.getvalue(),
        WorkbookMetadata(
            filename=f"Bang_uoc_tinh_phat_{slug}_{tax_year}.xlsx",
            ledger_type="penalty_estimate",
            as_of_date=as_of_date,
            watermark=watermark,
            sheet_names=tuple(wb.sheetnames),
            formula_cells={"Uoc_Tinh_Phat_Cham_Nop": {"total_interest": f"F{tot_row}", "total_min": f"G{tot_row}", "total_max": f"H{tot_row}"}},
        ),
    )


def render_pit_summary_workbook(snapshot: dict[str, Any]) -> tuple[bytes, WorkbookMetadata]:
    """Render `Tong_hop_TNCN_{entity}_{year}.xlsx` for PIT filing_pack variant."""
    as_of_date = str(snapshot.get("as_of_date") or "").strip()
    if not as_of_date:
        raise ValueError("as_of_date is required")
    tax_year = _require_int_vnd(snapshot.get("tax_year"), "tax_year")
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or "").strip()
    if not entity_name:
        raise ValueError("entity.name is required")

    sources = snapshot.get("pit_sources")
    if not isinstance(sources, list) or len(sources) == 0:
        raise ValueError("pit_sources non-empty list is required for PIT summary workbook")

    watermark = format_draft_watermark(as_of_date)
    wb = Workbook()
    ws = wb.active
    ws.title = "Tong_Hop_TNCN"
    _apply_watermark_banner(ws, 8, watermark)
    _apply_title_banner(ws, 2, 8, f"BẢNG TỔNG HỢP THU NHẬP & THUẾ TNCN ĐA NGUỒN NĂM {tax_year}")

    _style_table_header(
        ws,
        5,
        [
            "STT",
            "Đơn vị chi trả (Mã hóa)",
            "Loại thu nhập",
            "Số tháng",
            "Thu nhập chịu thuế (VND)",
            "Bảo hiểm bắt buộc (VND)",
            "Thuế TNCN đã khấu trừ (VND)",
            "Chứng từ khấu trừ",
        ],
    )
    start_row = 6
    for idx, src in enumerate(sources, start=1):
        r = start_row + idx - 1
        if not src.get("certificate_received", False):
            raise ValueError(
                f"pit_sources[{idx - 1}] missing withholding certificate; cannot fill zero or finalize"
            )
        inc = _require_int_vnd(src.get("income_vnd"), f"pit_sources[{idx - 1}].income_vnd")
        ins = _require_int_vnd(src.get("insurance_vnd"), f"pit_sources[{idx - 1}].insurance_vnd")
        withheld = _require_int_vnd(src.get("tax_withheld_vnd"), f"pit_sources[{idx - 1}].tax_withheld_vnd")
        months = _require_int_vnd(src.get("months"), f"pit_sources[{idx - 1}].months")

        ws.cell(row=r, column=1, value=idx).alignment = Alignment(horizontal="center")
        ws.cell(row=r, column=2, value=str(src.get("payer_label") or f"Đơn vị #{idx}"))
        ws.cell(row=r, column=3, value=str(src.get("kind") or "contract_salary"))
        ws.cell(row=r, column=4, value=months).alignment = Alignment(horizontal="center")
        ws.cell(row=r, column=5, value=inc)
        ws.cell(row=r, column=6, value=ins)
        ws.cell(row=r, column=7, value=withheld)
        ws.cell(row=r, column=8, value="Đã nhận & đối khớp")
        for c_i in range(1, 9):
            c = ws.cell(row=r, column=c_i)
            c.font = FONT_BODY
            c.border = BORDER_CELL
            if c_i in (5, 6, 7):
                c.number_format = VND_FORMAT
                c.alignment = Alignment(horizontal="right")

    end_row = start_row + len(sources) - 1
    tot_row = end_row + 1
    ws.merge_cells(start_row=tot_row, start_column=1, end_row=tot_row, end_column=4)
    ws.cell(row=tot_row, column=1, value="TỔNG CỘNG CẢ NĂM").font = FONT_BOLD
    for c_i, col_let in [(5, "E"), (6, "F"), (7, "G")]:
        c = ws.cell(row=tot_row, column=c_i, value=f"=SUM({col_let}{start_row}:{col_let}{end_row})")
        c.number_format = VND_FORMAT
        c.font = FONT_BOLD
        c.alignment = Alignment(horizontal="right")
    ws.cell(row=tot_row, column=8, value="Đủ chứng từ")
    for c_i in range(1, 9):
        ws.cell(row=tot_row, column=c_i).fill = FILL_TOTAL
        ws.cell(row=tot_row, column=c_i).border = BORDER_TOTAL

    _set_column_widths(ws, {1: 7, 2: 26, 3: 18, 4: 12, 5: 20, 6: 20, 7: 22, 8: 22})
    _configure_print(ws, landscape=True)

    # Sheet 2: Bieu_Thue (real progressive brackets for 2025 [7 brackets] or 2026 [5 brackets])
    ws_b = wb.create_sheet("Bieu_Thue")
    _apply_watermark_banner(ws_b, 5, watermark)
    _apply_title_banner(ws_b, 2, 5, f"BIỂU THUẾ LŨY TIẾN TỪNG PHẦN ÁP DỤNG NĂM {tax_year}")
    _style_table_header(ws_b, 4, ["Bậc", "Thu nhập tính thuế từ (VND/năm)", "Đến (VND/năm)", "Thuế suất", "Ghi chú"])
    brackets = list(snapshot.get("pit_brackets") or [])
    for b_idx, br in enumerate(brackets, start=1):
        rb = 4 + b_idx
        ws_b.cell(row=rb, column=1, value=b_idx).alignment = Alignment(horizontal="center")
        ws_b.cell(row=rb, column=2, value=int(br.get("minAnnualVnd") or 0)).number_format = VND_FORMAT
        max_v = br.get("maxAnnualVnd")
        c_max = ws_b.cell(row=rb, column=3, value=int(max_v) if max_v is not None else "Không giới hạn")
        if max_v is not None:
            c_max.number_format = VND_FORMAT
        rate_num = int(br.get("rateNum") or 0)
        rate_den = int(br.get("rateDen") or 100)
        c_rate = ws_b.cell(row=rb, column=4, value=rate_num / rate_den if rate_den else 0)
        c_rate.number_format = PCT_FORMAT
        ws_b.cell(row=rb, column=5, value=f"Kỳ tính thuế {tax_year}")
        for ci in range(1, 6):
            ws_b.cell(row=rb, column=ci).border = BORDER_CELL
    _set_column_widths(ws_b, {1: 8, 2: 26, 3: 24, 4: 14, 5: 24})

    # Sheet 3: Quyet_Toan (live formulas tied to Tong_Hop_TNCN — ZERO VAT/GTGT!)
    ws_q = wb.create_sheet("Quyet_Toan")
    _apply_watermark_banner(ws_q, 4, watermark)
    _apply_title_banner(ws_q, 2, 4, f"BẢNG QUYẾT TOÁN THUẾ TNCN NĂM {tax_year} (THAM KHẢO)")
    _style_table_header(ws_q, 4, ["STT", "Chỉ tiêu quyết toán TNCN", "Giá trị (VND)", "Ghi chú"])
    pit_sum = snapshot.get("pit_summary") or {}
    q_rows = [
        (5, 1, "Tổng thu nhập chịu thuế trong năm", f"=Tong_Hop_TNCN!E{tot_row}", "Liên kết từ Sheet Tong_Hop_TNCN"),
        (6, 2, "Bảo hiểm bắt buộc được trừ", f"=Tong_Hop_TNCN!F{tot_row}", "Liên kết từ Sheet Tong_Hop_TNCN"),
        (7, 3, "Giảm trừ gia cảnh bản thân cả năm", int(pit_sum.get("personal_deduction_annual") or 0), f"Theo quy tắc kỳ {tax_year}"),
        (8, 4, "Giảm trừ người phụ thuộc cả năm", int(pit_sum.get("dependent_deduction_annual") or 0), "Theo hồ sơ đăng ký hợp lệ"),
        (9, 5, "Thu nhập tính thuế cả năm", "=MAX(0,C5-C6-C7-C8)", "Công thức tự động"),
        (10, 6, "Tổng số thuế TNCN phát sinh cả năm", int(pit_sum.get("annual_tax_liability") or 0), "Tính theo biểu thuế lũy tiến Sheet Bieu_Thue"),
        (11, 7, "Tổng số thuế TNCN đã khấu trừ theo chứng từ", f"=Tong_Hop_TNCN!G{tot_row}", "Liên kết từ Sheet Tong_Hop_TNCN"),
        (12, 8, "Số thuế TNCN còn phải nộp thêm", "=MAX(0,C10-C11)", "Nếu > 0: nộp bổ sung trước hạn"),
        (13, 9, "Số thuế TNCN nộp thừa (có thể đề nghị hoàn)", "=MAX(0,C11-C10)", "Số tiền hoàn thực tế do cơ quan thuế giải quyết"),
    ]
    for qr, qidx, qlbl, qval, qnote in q_rows:
        ws_q.cell(row=qr, column=1, value=qidx).alignment = Alignment(horizontal="center")
        ws_q.cell(row=qr, column=2, value=qlbl)
        cv = ws_q.cell(row=qr, column=3, value=qval)
        cv.number_format = VND_FORMAT
        cv.alignment = Alignment(horizontal="right")
        ws_q.cell(row=qr, column=4, value=qnote)
        for ci in range(1, 5):
            c = ws_q.cell(row=qr, column=ci)
            c.font = FONT_BOLD if qr in (9, 12, 13) else FONT_BODY
            c.border = BORDER_CELL
    _set_column_widths(ws_q, {1: 8, 2: 42, 3: 24, 4: 40})

    # Sheet 4: Thong_Tin_Phap_Ly
    ws_l = wb.create_sheet("Thong_Tin_Phap_Ly")
    _apply_watermark_banner(ws_l, 3, watermark)
    _apply_title_banner(ws_l, 2, 3, f"CĂN CỨ PHÁP LÝ ÁP DỤNG (Cập nhật đến {as_of_date})")
    _style_table_header(ws_l, 4, ["Điều khoản / Văn bản", "Phiên bản / Ghi chú", "Kỳ áp dụng"])
    for idx_rv, rv in enumerate(snapshot.get("rule_versions") or [], start=5):
        ws_l.cell(row=idx_rv, column=1, value=str(rv.get("provision") or "")).border = BORDER_CELL
        ws_l.cell(row=idx_rv, column=2, value=str(rv.get("note") or "")).border = BORDER_CELL
        ws_l.cell(row=idx_rv, column=3, value=str(rv.get("applicability_interval") or tax_year)).border = BORDER_CELL
    _set_column_widths(ws_l, {1: 48, 2: 46, 3: 18})

    wb.calculation.calcMode = "auto"
    wb.calculation.fullCalcOnLoad = True

    buf = BytesIO()
    wb.save(buf)
    slug = _sanitize_slug(entity_name)
    return (
        buf.getvalue(),
        WorkbookMetadata(
            filename=f"Tong_hop_TNCN_{slug}_{tax_year}.xlsx",
            ledger_type="PIT_summary",
            as_of_date=as_of_date,
            watermark=watermark,
            sheet_names=tuple(wb.sheetnames),
            formula_cells={
                "Tong_Hop_TNCN": {"total_income": f"E{tot_row}", "total_insurance": f"F{tot_row}", "total_withheld": f"G{tot_row}"},
                "Quyet_Toan": {"taxable_income": "C9", "tax_due": "C12", "tax_refund": "C13"},
            },
        ),
    )
