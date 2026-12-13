"""Unit tests for Tax Rescue (590k SKU #3) live-formula workbook & remediation dossier."""

from __future__ import annotations

from io import BytesIO
from openpyxl import load_workbook

from renderers.tax_rescue import render_tax_rescue_html, render_tax_rescue_workbook


def test_tax_rescue_workbook_has_live_formulas_and_prefilled_admin_fields():
    snapshot = {
        "entity_name": "HKD Quán Phở An",
        "tax_year": 2026,
        "as_of_date": "2026-12-13",
        "version_set": "v2026-12",
        "entity": {
            "name": "HKD Quán Phở An",
            "owner_name": "Nguyễn Minh An",
            "tax_code": "0109888777",
            "address": "12 Nguyễn Huệ, Quận 1, TP.HCM",
            "tax_authority": "Chi cục Thuế Quận 1",
            "sign_date": "2026-12-13",
        },
        "tax_principal_vnd": 18_000_000,
        "days_late": 40,
        "late_interest_vnd": 216_000,
        "penalty_min_vnd": 1_000_000,
        "penalty_max_vnd": 2_500_000,
        "rescue_periods": [
            {
                "period_label": "Quý 4/2025",
                "tax_year": 2025,
                "threshold_vnd": 100_000_000,
                "revenue_vnd": 400_000_000,
                "tax_principal_vnd": 18_000_000,
                "days_late": 40,
                "late_interest_vnd": 216_000,
                "penalty_min_vnd": 1_000_000,
            }
        ],
        "advisor_memo": {
            "headline": "Chiến lược gỡ rối Quý 4/2025",
            "executiveDiagnosis": ["Cần ưu tiên nộp 01/KHBS trước kiểm tra."],
            "taxOfficerPriorities": [{"title": "Khớp sao kê", "detail": "Đối chiếu ngân hàng."}],
            "strategicRecommendations": ["Nộp 01/KHBS qua HTKK và thuedientu."],
            "officerQaPrep": [{"question": "Vì sao chậm?", "guidance": "Giải trình trung thực."}],
            "explanationReasonParagraph": "Do sót tổng hợp doanh thu chuyển khoản quý 4/2025.",
        },
    }

    xlsx_bytes, meta = render_tax_rescue_workbook(snapshot)
    assert xlsx_bytes[:4] == b"PK\x03\x04"
    assert "Tong_Hop_Nhieu_Nam!G8" in meta.formula_cells
    wb = load_workbook(BytesIO(xlsx_bytes), data_only=False)
    assert set(wb.sheetnames) == {"Tong_Hop_Nhieu_Nam", "Trinh_Tu_01_KHBS", "Can_Cu_Phap_Ly"}
    ws = wb["Tong_Hop_Nhieu_Nam"]
    assert ws["G8"].value == "=ROUND(E8*0.0003*F8,0)"
    assert ws["I9"].value == "=SUM(I8:I8)"

    report = render_tax_rescue_html(snapshot, try_pdf=False)
    assert "CÔNG VĂN GIẢI TRÌNH" in report.html_content
    assert "0109888777" in report.html_content
    assert "Chi cục Thuế Quận 1" in report.html_content
    assert "[CẦN BẠN ĐIỀN]" not in report.html_content
    assert "Chiến lược gỡ rối Quý 4/2025" in report.html_content
