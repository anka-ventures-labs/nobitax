"""Tests for frozen HTML/PDF `risk_audit` and `filing_pack` report renderers."""

from __future__ import annotations

import html as html_lib

import pytest

from constants import (
    FORBIDDEN_GUARANTEE_PHRASES,
    GREEN_SUBCOPY_TEMPLATE,
    RISK_CATEGORIES,
    SEVERITY_BANNERS,
    UNFILLED_ADMIN_CELL_MARKER,
    format_draft_watermark,
)
from renderers.report_html import render_filing_pack_html, render_risk_audit_html


def _all_green_findings() -> list[dict[str, str]]:
    return [
        {
            "id": rid,
            "severity": "green",
            "summary": f"Đã đối chiếu đầy đủ cho {rid}.",
            "evidence_used": "Sao kê + sổ doanh thu đã đối khớp",
            "legal_basis": "Luật 109/2025/QH15",
            "effective_dates": "2026-01-01..",
            "next_step": "Lưu trữ chứng từ 5 năm.",
        }
        for rid, _ in RISK_CATEGORIES
    ]


def test_risk_audit_html_watermark_14_categories_scope_honesty_and_no_disabled_x2() -> None:
    findings = _all_green_findings()
    # Inject disabled rule X2 and an XSS attempt to verify stripping + escaping
    findings.append({"id": "X2", "severity": "red", "summary": "Exit ban exposure should never render"})
    findings[2]["severity"] = "red"
    findings[2]["summary"] = "Trễ hạn nộp tờ khai Q3 <script>alert(1)</script>"

    report = render_risk_audit_html(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "version_set": "vs-2026-12-13",
            "evidence_snapshot_hash": "deadbeef12345678",
            "entity": {"name": "HKD Cà Phê Mây", "type": "hkd"},
            "findings": findings,
            "penalties": [
                {
                    "obligation": "Tờ khai Quý 3/2026",
                    "due_date": "2026-10-31",
                    "days_late": 42,
                    "tax_amount_vnd": 12_000_000,
                    "daily_interest_rate": {"num": 3, "den": 10000},
                    "penalty_min_vnd": 2_500_000,
                    "penalty_max_vnd": 4_000_000,
                    "legal_basis": "NĐ 125/2020 Đ.13",
                }
            ],
            "zero_activity_declarations": [
                {"source": "Shopee", "period": "Q1/2026", "declared_at": "2026-12-10"}
            ],
            "action_plan_30d": [
                {
                    "title": "Nộp ngay tờ khai bổ sung Q3/2026",
                    "target_date": "2026-12-18",
                    "form_or_guide": "01/CNKD trên eTax Mobile",
                    "done_criteria": "Có thông báo tiếp nhận của cơ quan thuế",
                }
            ],
        },
        try_pdf=False,
    )

    html = report.html_content
    assert report.overall_severity == "red"
    assert format_draft_watermark("2026-12-13") in html
    assert SEVERITY_BANNERS["red"]["full"] in html
    assert "Phạm vi chưa kiểm tra" in html
    assert "0,03%/ngày" in html
    assert "151.200đ" in html
    assert "Kế hoạch xử lý gọn trong 30 ngày" in html
    assert "Lich_thue_" in html

    # All 14 locked labels R01..R14 present verbatim (HTML-escaped in markup)
    unescaped_html = html_lib.unescape(html)
    for _rid, locked_label in RISK_CATEGORIES:
        assert html_lib.escape(locked_label, quote=True) in html
        assert locked_label in unescaped_html

    # Disabled rule X2 MUST NOT appear anywhere (F1.6-02)
    assert "Exit ban exposure" not in html
    assert ">X2<" not in html

    # XSS escaped
    assert "<script>" not in html
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html

    # Zero forbidden guarantee wording
    lower_html = html.lower()
    for phrase in FORBIDDEN_GUARANTEE_PHRASES:
        assert phrase not in lower_html


def test_risk_audit_never_green_when_incomplete_or_stale() -> None:
    # 1. Incomplete findings -> MUST be insufficient_evidence, never green!
    partial = _all_green_findings()[:10]  # Missing R11..R14
    rep_incomplete = render_risk_audit_html(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "entity": {"name": "HKD Thiếu Chứng Từ", "type": "hkd"},
            "findings": partial,
        }
    )
    assert rep_incomplete.overall_severity == "insufficient_evidence"
    assert SEVERITY_BANNERS["green"]["full"] not in rep_incomplete.html_content
    assert SEVERITY_BANNERS["insufficient_evidence"]["full"] in rep_incomplete.html_content

    # 2. Stale legal data -> MUST withhold green!
    rep_stale = render_risk_audit_html(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "entity": {"name": "HKD Dữ Liệu Cũ", "type": "hkd"},
            "findings": _all_green_findings(),
            "legal_data_stale": True,
            "legal_data_last_updated": "2026-12-01",
        }
    )
    assert rep_stale.overall_severity == "insufficient_evidence"
    assert SEVERITY_BANNERS["green"]["full"] not in rep_stale.html_content
    assert "vbpl.vn / chinhphu.vn" in rep_stale.html_content

    # 3. Complete non-stale green run -> exact green banner + subcopy
    rep_green = render_risk_audit_html(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "entity": {"name": "HKD Đủ Hồ Sơ", "type": "hkd"},
            "findings": _all_green_findings(),
            "evidence_complete": True,
            "legal_data_stale": False,
        }
    )
    assert rep_green.overall_severity == "green"
    assert SEVERITY_BANNERS["green"]["full"] in rep_green.html_content
    assert GREEN_SUBCOPY_TEMPLATE.format(as_of_date="2026-12-13") in rep_green.html_content


def test_filing_pack_html_hkd_and_pit_variants_and_admin_marker_policy() -> None:
    rep_hkd = render_filing_pack_html(
        {
            "variant": "hkd",
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "form_code": "01/CNKD",
            "filing_period": "Quý 4/2026",
            "entity": {"name": "HKD An Nhiên"},
            "reconciled_summary": [
                {"label": "Tổng doanh thu Q4/2026", "amount_vnd": 450_000_000, "legal_basis": "S2a-HKD"}
            ],
            "optimization_trace": [
                {"step": "Giảm thuế NĐ 398/2026", "detail": "Chỉ áp dụng cho TNCN", "amount_vnd": 750_000, "legal_basis": "NĐ 398/2026 Đ.2"}
            ],
            "etax_field_mapping": [
                {"box_code": "[04]", "field_name": "Mã số thuế", "value": None, "is_admin_field": True, "screen_path": "Thông tin chung"},
                {"box_code": "[28]", "field_name": "Doanh thu tính thuế GTGT", "value": 450_000_000, "is_admin_field": False, "screen_path": "Mục A"},
            ],
        }
    )
    assert format_draft_watermark("2026-12-13") in rep_hkd.html_content
    assert UNFILLED_ADMIN_CELL_MARKER in rep_hkd.html_content
    assert "450.000.000đ" in rep_hkd.html_content

    # PIT variant renders cleanly
    rep_pit = render_filing_pack_html(
        {
            "variant": "pit",
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "form_code": "02/QTT-TNCN",
            "entity": {"name": "Cá nhân Lương & Freelance"},
            "etax_field_mapping": [
                {"box_code": "[22]", "field_name": "Tổng thu nhập chịu thuế", "value": 420_000_000, "is_admin_field": False}
            ],
        }
    )
    assert "02/QTT-TNCN" in rep_pit.html_content
    assert format_draft_watermark("2026-12-13") in rep_pit.html_content

    # Non-admin tax cell with [CẦN BẠN ĐIỀN] MUST be rejected!
    with pytest.raises(ValueError, match="not permitted"):
        render_filing_pack_html(
            {
                "variant": "hkd",
                "as_of_date": "2026-12-13",
                "tax_year": 2026,
                "entity": {"name": "HKD Lỗi"},
                "etax_field_mapping": [
                    {"box_code": "[28]", "field_name": "Doanh thu tính thuế", "value": UNFILLED_ADMIN_CELL_MARKER, "is_admin_field": False}
                ],
            }
        )


def test_legal_citations_link_to_vbpl_and_no_sign_box_or_tu_van():
    rep = render_filing_pack_html(
        {
            "variant": "hkd",
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "form_code": "01/CNKD",
            "entity": {"name": "HKD Link Test"},
            "reconciled_summary": [
                {
                    "label": "Thuế GTGT dự kiến",
                    "amount_vnd": 18_000_000,
                    "legal_basis": "Luật Thuế GTGT 48/2024/QH15 Đ.12; NĐ 398/2026 Đ.2",
                }
            ],
            "advisor_memo": {
                "headline": "Lưu ý rà soát kỳ 2026",
                "executiveDiagnosis": ["Đối chiếu số liệu trước khi kê khai."],
            },
        }
    )
    assert 'href="https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx?dvid=13&amp;IsVietNamese=True&amp;Keyword=48%2F2024%2FQH15"' in rep.html_content
    assert 'href="https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx?dvid=13&amp;IsVietNamese=True&amp;Keyword=398%2F2026%2FN%C4%90-CP"' in rep.html_content
    assert "data-sign-block=" not in rep.html_content
    assert "Nhận định &amp; Tư vấn" not in rep.html_content
    assert "không nộp file báo cáo này cho cơ quan thuế" in rep.html_content
