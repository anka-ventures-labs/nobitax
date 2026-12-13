"""Tests for S1a/S2a-HKD live-formula Excel workbooks, PIT summary, and `.ics` calendar."""

from __future__ import annotations

import io
import re
from typing import Any

import pytest
from openpyxl import load_workbook

from constants import UNFILLED_ADMIN_CELL_MARKER, format_draft_watermark
from renderers.hkd_workbook import (
    render_hkd_workbook,
    render_penalty_workbook,
    render_pit_summary_workbook,
)
from renderers.ics_calendar import render_tax_calendar_ics


def _sample_g08_snapshot(*, resident: bool = True, relief_rate: float = 0.30) -> dict[str, Any]:
    """Golden case G08: goods distribution, 1.5B VND annual revenue, S2a percentage method."""
    return {
        "as_of_date": "2026-12-13",
        "tax_year": 2026,
        "ledger_type": "S2a",
        "method": "percentage",
        "version_set": "vs-2026-12-13",
        "evidence_snapshot_hash": "hash-g08-0001",
        "entity": {
            "name": "HKD Cửa Hàng An Nhiên",
            # Optional admin fields intentionally omitted to verify [CẦN BẠN ĐIỀN]
        },
        "entries": [
            {
                "date": "2026-02-15",
                "voucher_no": "HD001",
                "description": "Bán lẻ hàng hóa Q1",
                "quarter": "Q1",
                "sector_line": "Phân phối, cung cấp hàng hóa",
                "gross_revenue_vnd": 300_000_000,
                "platform_vat_withheld_vnd": 1_000_000,
                "platform_pit_withheld_vnd": 500_000,
                "source_note": "Shopee + TCB",
            },
            {
                "date": "2026-05-20",
                "voucher_no": "HD002",
                "description": "Bán lẻ hàng hóa Q2",
                "quarter": "Q2",
                "sector_line": "Phân phối, cung cấp hàng hóa",
                "gross_revenue_vnd": 400_000_000,
                "platform_vat_withheld_vnd": 0,
                "platform_pit_withheld_vnd": 0,
                "source_note": "TCB",
            },
            {
                "date": "2026-08-18",
                "voucher_no": "HD003",
                "description": "Bán lẻ hàng hóa Q3",
                "quarter": "Q3",
                "sector_line": "Phân phối, cung cấp hàng hóa",
                "gross_revenue_vnd": 350_000_000,
                "platform_vat_withheld_vnd": 0,
                "platform_pit_withheld_vnd": 0,
                "source_note": "TCB",
            },
            {
                "date": "2026-11-25",
                "voucher_no": "HD004",
                "description": "Bán lẻ hàng hóa Q4",
                "quarter": "Q4",
                "sector_line": "Phân phối, cung cấp hàng hóa",
                "gross_revenue_vnd": 450_000_000,
                "platform_vat_withheld_vnd": 0,
                "platform_pit_withheld_vnd": 0,
                "source_note": "MISA eShop",
            },
        ],
        "person_year_other_revenue_vnd": 0,
        "thresholds": {
            "exemption_vnd": 1_000_000_000,
            "profit_mandatory_vnd": 3_000_000_000,
        },
        "comparison": {
            "vat_rate": 0.01,
            "pit_rate": 0.005,
            "profit_tax_rate": 0.15,
            "deductible_expenses_vnd": 1_450_000_000,  # 50M profit
            "resident": resident,
            "decree_398_relief_rate": relief_rate,
            "decree_398_revenue_ceiling_vnd": 10_000_000_000,
        },
        "rule_versions": [
            {
                "provision": "Luật 109/2025/QH15 Điều 7",
                "effective_interval": "2026-01-01..",
                "applicability_interval": "Kỳ thuế 2026",
                "tier": 1,
                "note": "Ngưỡng miễn thuế 1 tỷ & thuế suất HKD",
            },
            {
                "provision": "Nghị định 398/2026/NĐ-CP Điều 2",
                "effective_interval": "2026-10-29..",
                "applicability_interval": "Kỳ thuế 2026–2027",
                "tier": 1,
                "note": "Giảm thuế TNCN kinh doanh (không áp dụng GTGT)",
            },
        ],
    }


def _eval_simple_excel_formula(wb: Any, ws_name: str, cell_ref: str) -> Any:
    """Deterministic evaluator for classic Excel formulas used in our workbooks."""
    ws = wb[ws_name]
    raw = ws[cell_ref].value
    if not isinstance(raw, str) or not raw.startswith("="):
        return raw
    expr = raw[1:].strip()

    # Cross-sheet direct reference: Sheet!Cell
    m_xref = re.fullmatch(r"([A-Za-z0-9_]+)!([A-Z]+\d+)", expr)
    if m_xref:
        return _eval_simple_excel_formula(wb, m_xref.group(1), m_xref.group(2))

    # Direct cell reference
    if re.fullmatch(r"[A-Z]+\d+", expr):
        return _eval_simple_excel_formula(wb, ws_name, expr)

    # SUM(ColStart:ColEnd)
    m_sum = re.fullmatch(r"SUM\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)", expr)
    if m_sum:
        c1, r1, c2, r2 = m_sum.group(1), int(m_sum.group(2)), m_sum.group(3), int(m_sum.group(4))
        assert c1 == c2
        return sum(_eval_simple_excel_formula(wb, ws_name, f"{c1}{r}") for r in range(r1, r2 + 1))

    # SUMIF($E$9:$E$12,"Q1",$G$9:$G$12)
    m_sumif = re.fullmatch(
        r'SUMIF\(\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+),"([^"]+)",\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+)\)',
        expr,
    )
    if m_sumif:
        cc, r1, _, r2, crit, vc, vr1, _, vr2 = m_sumif.groups()
        assert (r1, r2) == (vr1, vr2)
        total = 0
        for r in range(int(r1), int(r2) + 1):
            if _eval_simple_excel_formula(wb, ws_name, f"{cc}{r}") == crit:
                total += _eval_simple_excel_formula(wb, ws_name, f"{vc}{r}")
        return total

    # MAX(0, A-B)
    m_max = re.fullmatch(r"MAX\(0,([A-Z]+\d+)-([A-Z]+\d+)\)", expr)
    if m_max:
        return max(
            0,
            _eval_simple_excel_formula(wb, ws_name, m_max.group(1))
            - _eval_simple_excel_formula(wb, ws_name, m_max.group(2)),
        )

    # ROUND(A*B,0)
    m_round_mul = re.fullmatch(r"ROUND\(([A-Z]+\d+)\*([A-Z]+\d+),0\)", expr)
    if m_round_mul:
        return round(
            _eval_simple_excel_formula(wb, ws_name, m_round_mul.group(1))
            * _eval_simple_excel_formula(wb, ws_name, m_round_mul.group(2))
        )

    # IF(AND(C11="Có",C5<=C13),ROUND(C24*C12,0),0)
    m_relief = re.fullmatch(
        r'IF\(AND\(([A-Z]+\d+)="Có",([A-Z]+\d+)<=([A-Z]+\d+)\),ROUND\(([A-Z]+\d+)\*([A-Z]+\d+),0\),0\)',
        expr,
    )
    if m_relief:
        res_val = _eval_simple_excel_formula(wb, ws_name, m_relief.group(1))
        rev_val = _eval_simple_excel_formula(wb, ws_name, m_relief.group(2))
        ceil_val = _eval_simple_excel_formula(wb, ws_name, m_relief.group(3))
        base_val = _eval_simple_excel_formula(wb, ws_name, m_relief.group(4))
        rate_val = _eval_simple_excel_formula(wb, ws_name, m_relief.group(5))
        return round(base_val * rate_val) if (res_val == "Có" and rev_val <= ceil_val) else 0

    # IF(C10>0,ROUND(C24/C10,0),0)
    m_be_prof = re.fullmatch(r"IF\(([A-Z]+\d+)>0,ROUND\(([A-Z]+\d+)/([A-Z]+\d+),0\),0\)", expr)
    if m_be_prof:
        denom = _eval_simple_excel_formula(wb, ws_name, m_be_prof.group(1))
        num = _eval_simple_excel_formula(wb, ws_name, m_be_prof.group(2))
        return round(num / denom) if denom > 0 else 0

    # IF(F19>0,G18/F19,0)
    m_ratio = re.fullmatch(r"IF\(([A-Z]+\d+)>0,([A-Z]+\d+)/([A-Z]+\d+),0\)", expr)
    if m_ratio:
        denom = _eval_simple_excel_formula(wb, ws_name, m_ratio.group(1))
        num = _eval_simple_excel_formula(wb, ws_name, m_ratio.group(2))
        return num / denom if denom > 0 else 0

    # IF(A<=B,0,ROUND(C*D,0))
    m_exempt_vat = re.fullmatch(
        r"IF\(([A-Z]+\d+)<=([A-Z]+\d+),0,ROUND\(([A-Z]+\d+)\*([A-Z]+\d+),0\)\)",
        expr,
    )
    if m_exempt_vat:
        rev = _eval_simple_excel_formula(wb, ws_name, m_exempt_vat.group(1))
        thresh = _eval_simple_excel_formula(wb, ws_name, m_exempt_vat.group(2))
        if rev <= thresh:
            return 0
        return round(
            _eval_simple_excel_formula(wb, ws_name, m_exempt_vat.group(3))
            * _eval_simple_excel_formula(wb, ws_name, m_exempt_vat.group(4))
        )

    # IF(A<=B,0,MAX(0,C-D))
    m_exempt_prof = re.fullmatch(
        r"IF\(([A-Z]+\d+)<=([A-Z]+\d+),0,MAX\(0,([A-Z]+\d+)-([A-Z]+\d+)\)\)",
        expr,
    )
    if m_exempt_prof:
        rev = _eval_simple_excel_formula(wb, ws_name, m_exempt_prof.group(1))
        thresh = _eval_simple_excel_formula(wb, ws_name, m_exempt_prof.group(2))
        if rev <= thresh:
            return 0
        return max(
            0,
            _eval_simple_excel_formula(wb, ws_name, m_exempt_prof.group(3))
            - _eval_simple_excel_formula(wb, ws_name, m_exempt_prof.group(4)),
        )

    # MAX(0,A)+MAX(0,B)
    m_max_add = re.fullmatch(r"MAX\(0,([A-Z]+\d+)\)\+MAX\(0,([A-Z]+\d+)\)", expr)
    if m_max_add:
        return max(0, _eval_simple_excel_formula(wb, ws_name, m_max_add.group(1))) + max(
            0, _eval_simple_excel_formula(wb, ws_name, m_max_add.group(2))
        )

    # Binary/ternary add/sub: A+B, A-B, A-B-C
    m_add = re.fullmatch(r"([A-Z]+\d+)\+([A-Z]+\d+)", expr)
    if m_add:
        return _eval_simple_excel_formula(wb, ws_name, m_add.group(1)) + _eval_simple_excel_formula(wb, ws_name, m_add.group(2))

    m_sub2 = re.fullmatch(r"([A-Z]+\d+)-([A-Z]+\d+)", expr)
    if m_sub2:
        return _eval_simple_excel_formula(wb, ws_name, m_sub2.group(1)) - _eval_simple_excel_formula(wb, ws_name, m_sub2.group(2))

    m_sub3 = re.fullmatch(r"([A-Z]+\d+)-([A-Z]+\d+)-([A-Z]+\d+)", expr)
    if m_sub3:
        return (
            _eval_simple_excel_formula(wb, ws_name, m_sub3.group(1))
            - _eval_simple_excel_formula(wb, ws_name, m_sub3.group(2))
            - _eval_simple_excel_formula(wb, ws_name, m_sub3.group(3))
        )

    raise AssertionError(f"Unhandled formula syntax in test evaluator: {raw}")


def test_s2a_hkd_workbook_live_formulas_match_g08_engine_totals() -> None:
    snap = _sample_g08_snapshot(resident=True, relief_rate=0.30)
    xlsx_bytes, meta = render_hkd_workbook(snap)

    assert meta.sheet_names == ("S1a_S2a_Doanh_Thu", "So_Sanh_Phuong_Phap", "Thong_Tin_Phap_Ly")
    expected_wm = format_draft_watermark("2026-12-13")
    assert meta.watermark == expected_wm

    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=False)
    # 1. Exact watermark on EVERY sheet
    for sheet_name in meta.sheet_names:
        assert wb[sheet_name]["A1"].value == expected_wm

    # 2. Live Excel formulas exist (not hard-coded numbers) and evaluate to exact engine totals
    s1_cells = meta.formula_cells["S1a_S2a_Doanh_Thu"]
    assert str(wb["S1a_S2a_Doanh_Thu"][s1_cells["annual_gross_revenue"]].value).startswith("=SUM(")
    assert str(wb["S1a_S2a_Doanh_Thu"][s1_cells["quarter_Q1"]].value).startswith("=SUMIF(")

    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["annual_gross_revenue"]) == 1_500_000_000
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["quarter_Q1"]) == 300_000_000
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["quarter_Q2"]) == 400_000_000
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["quarter_Q3"]) == 350_000_000
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["quarter_Q4"]) == 450_000_000
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["threshold_1b_progress"]) == pytest.approx(1.5)
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["threshold_1b_remaining"]) == 0
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", s1_cells["threshold_3b_remaining"]) == 1_500_000_000

    # 3. Sheet 2 comparison formulas: G08 exact figures + Decree 398 PIT-only relief (VAT untouched!)
    s2_cells = meta.formula_cells["So_Sanh_Phuong_Phap"]
    # VAT base = 1% * 1.5B = 15,000,000; withheld 1,000,000 -> due 14,000,000 in BOTH columns!
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", "C21") == 15_000_000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", "D21") == 15_000_000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["vat_due_pct"]) == 14_000_000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["vat_due_profit"]) == 14_000_000

    # PIT base (% method) = 0.5% * (1.5B - 1B) = 2,500,000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_base_pct"]) == 2_500_000
    # Decree 398 relief (30% on PIT only) = 750,000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_relief_pct"]) == 750_000
    # PIT due (% method) = 2,500,000 - 750,000 - 500,000 = 1,250,000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_due_pct"]) == 1_250_000

    # Profit method: profit = 50M -> base PIT = 15% * 50M = 7,500,000 -> relief 30% = 2,250,000 -> minus 500k withheld = 4,750,000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_base_profit"]) == 7_500_000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_relief_profit"]) == 2_250_000
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_due_profit"]) == 4_750_000

    # Break-even profit = 2,500,000 / 0.15 = 16,666,667; break-even expenses = 1,500,000,000 - 16,666,667 = 1,483,333,333
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["breakeven_profit"]) == 16_666_667
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["breakeven_expenses"]) == 1_483_333_333

    # 4. [CẦN BẠN ĐIỀN] appears ONLY on optional administrative cells (never tax cells!)
    ws1 = wb["S1a_S2a_Doanh_Thu"]
    assert ws1["E4"].value == UNFILLED_ADMIN_CELL_MARKER  # MST
    assert ws1["B5"].value == UNFILLED_ADMIN_CELL_MARKER  # Owner name
    assert ws1["E5"].value == UNFILLED_ADMIN_CELL_MARKER  # Address
    ws2 = wb["So_Sanh_Phuong_Phap"]
    assert ws2["C39"].value == UNFILLED_ADMIN_CELL_MARKER  # Preparer
    assert ws2["C40"].value == UNFILLED_ADMIN_CELL_MARKER  # Signature date
    # Verify NO tax parameter or formula cell contains [CẦN BẠN ĐIỀN]
    for r in range(5, 36):
        assert ws2[f"C{r}"].value != UNFILLED_ADMIN_CELL_MARKER
        assert ws2[f"D{r}"].value != UNFILLED_ADMIN_CELL_MARKER


def test_g08_non_resident_gets_zero_decree_398_relief() -> None:
    snap = _sample_g08_snapshot(resident=False, relief_rate=0.30)
    xlsx_bytes, meta = render_hkd_workbook(snap)
    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=False)
    s2_cells = meta.formula_cells["So_Sanh_Phuong_Phap"]
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_relief_pct"]) == 0
    assert _eval_simple_excel_formula(wb, "So_Sanh_Phuong_Phap", s2_cells["pit_relief_profit"]) == 0


def test_s1a_exempt_workbook_and_missing_tax_inputs_refused() -> None:
    snap = _sample_g08_snapshot(resident=True, relief_rate=0.0)
    snap["ledger_type"] = "S1a"
    snap["method"] = "exempt"
    snap["entries"] = [snap["entries"][0]]  # 300M <= 1B
    snap["comparison"]["deductible_expenses_vnd"] = 200_000_000
    xlsx_bytes, meta = render_hkd_workbook(snap)
    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=False)
    assert meta.ledger_type == "S1a"
    assert _eval_simple_excel_formula(wb, "S1a_S2a_Doanh_Thu", meta.formula_cells["S1a_S2a_Doanh_Thu"]["threshold_1b_remaining"]) == 700_000_000

    # Missing deductible_expenses_vnd MUST raise (no implicit 0!)
    bad_missing_exp = _sample_g08_snapshot()
    del bad_missing_exp["comparison"]["deductible_expenses_vnd"]
    with pytest.raises(ValueError, match="deductible_expenses_vnd"):
        render_hkd_workbook(bad_missing_exp)

    # Blurry [?] revenue MUST raise
    bad_blurry = _sample_g08_snapshot()
    bad_blurry["entries"][0]["gross_revenue_vnd"] = "[?]"
    with pytest.raises(ValueError, match="Unconfirmed"):
        render_hkd_workbook(bad_blurry)

    # Profit method rejected with unsupported_method
    bad_profit = _sample_g08_snapshot()
    bad_profit["method"] = "profit"
    with pytest.raises(ValueError, match="unsupported_method"):
        render_hkd_workbook(bad_profit)


def test_penalty_and_pit_workbooks_and_ics_calendar() -> None:
    # Penalty workbook omitted when empty
    assert render_penalty_workbook({"as_of_date": "2026-12-13", "tax_year": 2026, "penalties": []}) is None

    # Penalty workbook with G17 (42 days late, 12M tax -> interest 151,200)
    p_out = render_penalty_workbook(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "entity": {"name": "HKD Mây"},
            "penalties": [
                {
                    "obligation": "Tờ khai Quý 3/2026",
                    "due_date": "2026-10-31",
                    "days_late": 42,
                    "tax_amount_vnd": 12_000_000,
                    "daily_interest_rate": {"num": 3, "den": 10000},
                    "penalty_min_vnd": 2_500_000,
                    "penalty_max_vnd": 4_000_000,
                    "legal_basis": "NĐ 125/2020 Đ.13 (cá nhân = 1/2 tổ chức)",
                }
            ],
        }
    )
    assert p_out is not None
    p_bytes, p_meta = p_out
    p_wb = load_workbook(io.BytesIO(p_bytes), data_only=False)
    assert p_wb["Uoc_Tinh_Phat_Cham_Nop"]["F6"].value == "=ROUND(E6*D6*3/10000,0)"

    # PIT summary rejects missing certificate
    with pytest.raises(ValueError, match="certificate"):
        render_pit_summary_workbook(
            {
                "as_of_date": "2026-12-13",
                "tax_year": 2026,
                "entity": {"name": "Cá nhân Lương"},
                "pit_sources": [
                    {
                        "payer_label": "Công ty B",
                        "income_vnd": 120_000_000,
                        "insurance_vnd": 12_600_000,
                        "tax_withheld_vnd": 5_000_000,
                        "months": 12,
                        "certificate_received": False,
                    }
                ],
            }
        )

    # ICS calendar deterministic & RFC 5545 formatted
    ics_snap = {
        "as_of_date": "2026-12-13",
        "tax_year": 2026,
        "entity": {"name": "HKD Mây"},
        "calendar_items": [
            {
                "id": "q4-2026",
                "obligation": "Nộp tờ khai & thuế Quý 4/2026",
                "period": "Q4/2026",
                "due_date": "2027-02-01",
                "shifted_from": "2027-01-31",
                "form": "01/CNKD",
            }
        ],
    }
    ics_1, fname_1 = render_tax_calendar_ics(ics_snap)
    ics_2, fname_2 = render_tax_calendar_ics(ics_snap)
    assert ics_1 == ics_2  # Byte-identical deterministic output
    assert fname_1 == fname_2
    assert "\r\n" in ics_1
    assert "BEGIN:VCALENDAR" in ics_1
    assert "DTSTART;VALUE=DATE:20270201" in ics_1
    assert "TRIGGER:-P7D" in ics_1
    assert format_draft_watermark("2026-12-13") in ics_1.replace("\r\n ", "")
