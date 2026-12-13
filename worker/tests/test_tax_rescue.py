"""Unit tests for Tax Rescue (590k SKU #3) live-formula workbook & remediation dossier."""

from __future__ import annotations

from io import BytesIO
import pytest
from openpyxl import load_workbook

from renderers.tax_rescue import render_tax_rescue_html, render_tax_rescue_workbook


def _sample_rescue_snapshot() -> dict:
    return {
        "entity_name": "HKD Quán Phở An",
        "tax_year": 2026,
        "as_of_date": "2026-12-13",
        "version_set": "v2026-12",
        "evidence_snapshot_hash": "abcdef1234567890",
        "profile_complete": True,
        "daily_interest_rate": {"num": 3, "den": 10000},
        "escalation_required": True,
        "delay_reason": "Người nộp thuế tự rà soát phát hiện sót doanh thu chuyển khoản Quý 3/2025.",
        "entity": {
            "name": "HKD Quán Phở An",
            "owner_name": "Nguyễn Minh An",
            "tax_code": "079092001234",
            "address": "12 Nguyễn Huệ, Phường Bến Nghé, TP.HCM",
            "tax_authority": "Thuế cơ sở Quận 1 — Thuế TP.HCM",
            "sign_place": "TP. Hồ Chí Minh",
            "sign_date": "2026-12-15",
        },
        "tax_principal_vnd": 18_000_000,
        "days_late": 410,
        "interest_days": 409,
        "late_interest_vnd": 2_208_600,
        "penalty_min_vnd": 7_500_000,
        "penalty_max_vnd": 12_500_000,
        "rescue_periods": [
            {
                "period_label": "2025-Q3",
                "tax_year": 2025,
                "action_kind": "never_filed_original",
                "action_label_vi": "Nộp tờ khai lần đầu quá hạn (01/CNKD) — không dùng 01/KHBS",
                "form_code": "01/CNKD",
                "threshold_vnd": 100_000_000,
                "declared_revenue_vnd": 0,
                "revenue_vnd": 600_000_000,
                "vat_diff_vnd": 12_000_000,
                "pit_diff_vnd": 6_000_000,
                "tax_principal_vnd": 18_000_000,
                "statutory_due_date": "2025-10-31",
                "effective_due_date": "2025-10-31",
                "planned_payment_date": "2026-12-15",
                "days_late": 410,
                "interest_days": 409,
                "late_interest_vnd": 2_208_600,
                "penalty_min_vnd": 7_500_000,
                "penalty_max_vnd": 12_500_000,
            }
        ],
        "rule_versions": [
            {
                "provision": "Luật Quản lý thuế 108/2025/QH15 Điều 16 khoản 2",
                "note": "Tiền chậm nộp 0,03%/ngày; loại trừ ngày nộp tiền (NĐ 252/2026 Đ.26)",
            }
        ],
        "visual_walkthroughs": [
            {
                "id": "etax_01_cnkd",
                "portalName": "eTax Mobile",
                "title": "Hướng dẫn nộp tờ khai lần đầu quá hạn",
                "steps": [
                    {
                        "id": "s1",
                        "stepNumber": 1,
                        "title": "Nhập số liệu",
                        "appBarTitle": "eTax Mobile · 01/CNKD",
                        "screenFrame": "phone",
                        "fields": [
                            {"label": "Doanh thu đối chiếu", "value": "600.000.000đ", "highlight": True, "calloutNumber": 1},
                            {"label": "Mã OTP SMS", "value": "", "highlight": True, "calloutNumber": 2},
                        ],
                    }
                ],
            }
        ],
        "advisor_memo": {
            "headline": "Chiến lược xử lý kỳ tồn đọng 2025-Q3",
            "executiveDiagnosis": ["Cần ưu tiên nộp tờ khai lần đầu và tiền thuế gốc trước kiểm tra."],
            "taxOfficerPriorities": [{"title": "Khớp sao kê", "detail": "Đối chiếu ngân hàng."}],
            "strategicRecommendations": ["Thực hiện theo sheet Trinh_Tu_Xu_Ly."],
            "officerQaPrep": [{"question": "Vì sao chậm?", "guidance": "Giải trình trung thực."}],
        },
    }


def test_tax_rescue_workbook_has_exclusive_day_formulas_and_prefilled_sign_box():
    snapshot = _sample_rescue_snapshot()

    xlsx_bytes, meta = render_tax_rescue_workbook(snapshot)
    assert xlsx_bytes[:4] == b"PK\x03\x04"
    assert "Tong_Hop_Nhieu_Nam!L8" in meta.formula_cells
    assert "Tong_Hop_Nhieu_Nam!M8" in meta.formula_cells
    wb = load_workbook(BytesIO(xlsx_bytes), data_only=False)
    assert set(wb.sheetnames) == {"Tong_Hop_Nhieu_Nam", "Trinh_Tu_Xu_Ly", "Can_Cu_Phap_Ly"}
    ws = wb["Tong_Hop_Nhieu_Nam"]
    assert ws["L8"].value == "=MAX(0,K8-J8-1)"
    assert ws["M8"].value == "=ROUND((G8+H8)*Can_Cu_Phap_Ly!$B$2*L8/Can_Cu_Phap_Ly!$B$3,0)"
    assert ws["P9"].value == "=SUM(P8:P8)"
    ws_legal = wb["Can_Cu_Phap_Ly"]
    assert ws_legal["B2"].value == 3
    assert ws_legal["B3"].value == 10000

    report = render_tax_rescue_html(snapshot, try_pdf=False)
    assert "VĂN BẢN GIẢI TRÌNH" in report.html_content
    assert "079092001234" in report.html_content
    assert "Thuế cơ sở Quận 1 — Thuế TP.HCM" in report.html_content
    assert "[CẦN BẠN ĐIỀN]" not in report.html_content
    assert 'data-sign-block="rescue_letter_taxpayer_sign"' in report.html_content
    assert "[KÝ &amp; GHI RÕ HỌ TÊN TẠI ĐÂY]" in report.html_content
    assert "Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức" in report.html_content
    assert "Khuyến nghị làm việc trực tiếp với Đại lý thuế" in report.html_content
    assert "sót doanh thu chuyển khoản Quý 3/2025" in report.html_content


def test_tax_rescue_fails_closed_when_profile_complete_true_but_admin_missing():
    bad = _sample_rescue_snapshot()
    bad["entity"]["tax_code"] = None
    with pytest.raises(ValueError, match="TA-7"):
        render_tax_rescue_workbook(bad)
    with pytest.raises(ValueError, match="TA-7"):
        render_tax_rescue_html(bad, try_pdf=False)
