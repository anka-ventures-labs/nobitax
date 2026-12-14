#!/usr/bin/env python3
"""Regenerate public/samples/{risk-audit,filing-pack,tax-rescue}-sample.html directly from
the real Python worker renderers (zero hand-edited drift, TA-1..TA-12 compliant).
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "worker"))

from renderers.docx_letter import detect_docx_capability, render_tax_rescue_letter_docx
from renderers.report_html import render_filing_pack_html, render_risk_audit_html
from renderers.tax_rescue import render_tax_rescue_html


def main() -> None:
    samples_dir = REPO_ROOT / "public" / "samples"
    samples_dir.mkdir(parents=True, exist_ok=True)

    # 1. Risk Audit Sample (190k) — includes eTax Mobile 3-screen debt-check walkthrough!
    risk_snapshot = {
        "as_of_date": "2026-12-13",
        "tax_year": 2026,
        "version_set": "vset_2026_12_seed_01",
        "evidence_snapshot_hash": "a1b2c3d4e5f67890",
        "evidence_complete": True,
        "legal_data_stale": False,
        "entity": {"name": "HKD Minh An Shop (Bản mẫu)", "type": "hkd"},
        "advisor_memo": {
            "headline": "Chẩn đoán rủi ro thuế năm 2026 trên doanh thu đối chiếu 1.800.000.000đ",
            "executiveDiagnosis": [
                "Hồ sơ mẫu minh họa hộ kinh doanh phân phối hàng hóa TMĐT đạt 1.800.000.000đ trong năm 2026 (vượt ngưỡng miễn thuế 1 tỷ đồng; thuế GTGT 1% = 18.000.000đ, thuế TNCN 0,5% sau giảm 30% NĐ 398/2026 = 2.800.000đ).",
                "Ba nhóm hạng mục cần xử lý ưu tiên trong 30 ngày là khớp doanh thu sàn Shopee với sao kê ngân hàng (R08), hoàn thiện chứng từ khấu trừ thuế tại nguồn từ sàn (R10) và kiểm tra hóa đơn điện tử đầu ra (R05).",
            ],
            "taxOfficerPriorities": [
                {
                    "title": "1. Đối chiếu dòng tiền ngân hàng và doanh thu sàn TMĐT",
                    "detail": "Tách bạch rõ khoản chuyển khoản không phải doanh thu (hoàn tiền, vay mượn, chuyển nội bộ) kèm chứng từ chứng minh.",
                },
                {
                    "title": "2. Hóa đơn điện tử đầu ra cho đơn bán ngoài sàn",
                    "detail": "Đảm bảo xuất hóa đơn đúng thời điểm theo từng lần phát sinh và khớp tổng với bảng kê doanh thu.",
                },
                {
                    "title": "3. Lưu chứng từ khấu trừ thuế sàn TMĐT",
                    "detail": "Chỉ các khoản thuế sàn đã khấu trừ có chứng từ hợp lệ mới được đưa vào đối trừ khi tính số thuế phải nộp.",
                },
            ],
            "strategicRecommendations": [
                "Trong 7 ngày: Tra cứu mục Nghĩa vụ thuế trên eTax Mobile theo hình minh họa bên dưới để kiểm tra nợ ẩn.",
                "Trong 14 ngày: Tải chứng từ khấu trừ thuế theo kỳ trên Shopee Seller Centre và đối khớp vào Kho hồ sơ.",
                "Trong 30 ngày: Hoàn thiện Bảng kê doanh thu (định dạng Nobitax) và cài lịch nhắc hạn thuế (.ics).",
            ],
        },
        "findings": [
            {"id": "R01", "severity": "yellow", "summary": "Doanh thu năm 1,8 tỷ vượt ngưỡng miễn thuế 1 tỷ đồng năm 2026.", "evidence_used": "Sao kê + Shopee Q1–Q4", "legal_basis": "Luật 109/2025 Đ.7; NĐ 141/2026 Đ.1", "effective_dates": "2026-01-01..", "next_step": "Chuẩn bị kê khai theo tỷ lệ % doanh thu nhóm phân phối hàng hóa."},
            {"id": "R02", "severity": "green", "summary": "Đã đăng ký hộ kinh doanh và sử dụng số định danh cá nhân đồng bộ.", "evidence_used": "Hồ sơ đối chiếu", "legal_basis": "TT 86/2024/TT-BTC", "effective_dates": "2025-07-01..", "next_step": "Duy trì cập nhật thông tin khi thay đổi địa chỉ."},
            {"id": "R03", "severity": "green", "summary": "Chưa ghi nhận tờ khai quá hạn trong kỳ 2026.", "evidence_used": "Thông báo tiếp nhận Q1–Q3", "legal_basis": "NĐ 125/2020 Đ.13", "effective_dates": "2026-01-01..", "next_step": "Nộp kỳ Q4 trước hạn theo lịch .ics."},
            {"id": "R04", "severity": "green", "summary": "Chưa phát sinh khoản nợ tiền chậm nộp trên chứng từ đã tải.", "evidence_used": "Biên lai nộp ngân sách", "legal_basis": "Luật 108/2025 Đ.16", "effective_dates": "2026-01-01..", "next_step": "Kiểm tra lại trực tiếp trên eTax Mobile."},
            {"id": "R05", "severity": "yellow", "summary": "Cần kiểm tra thời điểm lập hóa đơn điện tử cho các đơn hàng chuyển khoản ngoài sàn.", "evidence_used": "Sao kê ngân hàng Q1–Q4", "legal_basis": "NĐ 123/2020; NĐ 70/2025", "effective_dates": "2026-01-01..", "next_step": "Đối chiếu bảng kê hóa đơn điện tử đầu ra theo tháng."},
            {"id": "R06", "severity": "green", "summary": "Đã khai báo tài khoản ngân hàng nhận tiền kinh doanh.", "evidence_used": "Hồ sơ ngân hàng", "legal_basis": "Luật QLT", "effective_dates": "2026-01-01..", "next_step": "Cập nhật ngay nếu mở thêm tài khoản bán hàng mới."},
            {"id": "R07", "severity": "green", "summary": "Đang theo dõi bảng kê doanh thu theo từng quý.", "evidence_used": "Bảng kê Q1–Q4", "legal_basis": "TT 152/2025/TT-BTC", "effective_dates": "2026-01-01..", "next_step": "Lưu chứng từ tối thiểu 5 năm theo quy định HKD."},
            {"id": "R08", "severity": "red", "summary": "Chênh lệch 42.000.000đ giữa tiền vào tài khoản ngân hàng và báo cáo doanh thu sàn Shopee.", "evidence_used": "Sao kê VCB vs Shopee Q3", "legal_basis": "Luật 108/2025", "effective_dates": "2026-01-01..", "next_step": "Tách rõ giao dịch không phải doanh thu (chuyển nội bộ / hoàn tiền) kèm ghi chú."},
            {"id": "R09", "severity": "green", "summary": "Chỉ có 1 hộ kinh doanh đứng tên cá nhân trong năm 2026.", "evidence_used": "Khai báo chủ thể", "legal_basis": "NĐ 141/2026", "effective_dates": "2026-01-01..", "next_step": "Nếu mở thêm cửa hàng, phải cộng gộp doanh thu cùng cá nhân."},
            {"id": "R10", "severity": "yellow", "summary": "Chưa tải bản PDF Chứng từ khấu trừ thuế sàn Shopee Quý 3/2026.", "evidence_used": "Báo cáo quyết toán Shopee", "legal_basis": "NĐ 252/2026", "effective_dates": "2026-01-01..", "next_step": "Tải chứng từ khấu trừ từ Trung tâm trợ giúp Shopee trước khi đối trừ."},
            {"id": "R11", "severity": "not_applicable", "summary": "Không áp dụng (hộ kinh doanh, không phải cá nhân có nhiều nguồn lương).", "evidence_used": "—", "legal_basis": "—", "effective_dates": "—", "next_step": "—"},
            {"id": "R12", "severity": "not_applicable", "summary": "Không áp dụng (chỉ áp dụng thu nhập tiền lương, tiền công).", "evidence_used": "—", "legal_basis": "—", "effective_dates": "—", "next_step": "—"},
            {"id": "R13", "severity": "not_applicable", "summary": "Không áp dụng cho diện hộ kinh doanh nộp thuế theo tỷ lệ % doanh thu.", "evidence_used": "—", "legal_basis": "—", "effective_dates": "—", "next_step": "—"},
            {"id": "R14", "severity": "green", "summary": "Đã xếp đúng nhóm ngành phân phối hàng hóa (GTGT 1%, TNCN 0,5%).", "evidence_used": "Phân loại hồ sơ", "legal_basis": "Luật 48/2024; Luật 109/2025", "effective_dates": "2026-01-01..", "next_step": "Giữ nguyên phân nhóm khi bán lẻ hàng hóa thương mại."},
        ],
        "action_plan_30d": [
            {"title": "Tra cứu mục Nghĩa vụ thuế trên eTax Mobile để kiểm tra nợ ẩn", "target_date": "2026-12-20", "form_or_guide": "eTax Mobile · Tra cứu", "done_criteria": "Lưu ảnh chụp màn hình nghĩa vụ thuế"},
            {"title": "Tách rõ khoản chênh lệch 42.000.000đ trên sao kê ngân hàng Q3", "target_date": "2026-12-27", "form_or_guide": "Sao kê VCB + Shopee", "done_criteria": "Ghi chú đủ nguồn từng khoản chuyển nội bộ/hoàn tiền"},
            {"title": "Tải Chứng từ khấu trừ thuế sàn Shopee Q3/2026", "target_date": "2027-01-03", "form_or_guide": "Shopee Seller Centre", "done_criteria": "Lưu PDF chứng từ khấu trừ vào Kho hồ sơ"},
        ],
        "visual_walkthroughs": [
            {
                "id": "etax_debt_check",
                "portalName": "eTax Mobile",
                "title": "Kiểm tra nhanh tình trạng nghĩa vụ & nợ thuế trên eTax Mobile",
                "steps": [
                    {"id": "d1", "stepNumber": 1, "title": "Mở mục Tra cứu", "appBarTitle": "eTax Mobile · Trang chủ", "screenFrame": "phone", "breadcrumb": "Đăng nhập VNeID mức 2 → Trang chủ", "highlightedButton": {"label": "Tra cứu nghĩa vụ thuế", "calloutNumber": 1}},
                    {"id": "d2", "stepNumber": 2, "title": "Chọn cơ quan thuế & Tra cứu", "appBarTitle": "eTax Mobile · Tra cứu nghĩa vụ thuế", "screenFrame": "phone", "fields": [{"label": "Cơ quan thuế quản lý trực tiếp", "value": "Thuế cơ sở Quận 1 — Thuế TP.HCM", "highlight": True, "calloutNumber": 1}], "highlightedButton": {"label": "Bấm [Tra cứu]", "calloutNumber": 2}},
                    {"id": "d3", "stepNumber": 3, "title": "Đọc 3 dòng kết quả chính", "appBarTitle": "eTax Mobile · Kết quả tra cứu", "screenFrame": "phone", "fields": [{"label": "Thuế còn phải nộp", "value": "Số của bạn hiện ở đây", "highlight": True, "calloutNumber": 1}, {"label": "Thuế nộp thừa", "value": "Số của bạn hiện ở đây", "highlight": True, "calloutNumber": 2}, {"label": "Tiền chậm nộp (nếu có)", "value": "Số của bạn hiện ở đây", "highlight": True, "calloutNumber": 3}]},
                ],
            }
        ],
    }
    risk_report = render_risk_audit_html(risk_snapshot, try_pdf=True)
    (samples_dir / "risk-audit-sample.html").write_text(risk_report.html_content, encoding="utf-8")
    if risk_report.pdf_bytes:
        (samples_dir / "risk-audit-sample.pdf").write_bytes(risk_report.pdf_bytes)

    # 2. Filing Pack Sample (390k) — HKD distribution 1.8B -> 18M VAT / 2.8M PIT, 4-screen eTax Mobile mockup + sign box!
    filing_snapshot = {
        "as_of_date": "2026-12-13",
        "tax_year": 2026,
        "version_set": "vset_2026_12_seed_01",
        "variant": "hkd",
        "form_code": "01/CNKD",
        "filing_period": "Năm 2026",
        "profile_complete": True,
        "entity": {
            "name": "HKD Minh An Shop (Bản mẫu)",
            "owner_name": "Trần Thị Minh An",
            "tax_code": "079092001234",
            "address": "22 Lê Lợi, Phường Bến Nghé, TP. Hồ Chí Minh",
            "tax_authority": "Thuế cơ sở Quận 1 — Thuế TP.HCM",
            "sign_place": "TP. Hồ Chí Minh",
            "sign_date": "2026-12-15",
        },
        "advisor_memo": {
            "headline": "Lưu ý rà soát trước khi kê khai thuế kỳ 2026 (1.800.000.000đ)",
            "executiveDiagnosis": [
                "Hồ sơ mẫu đối chiếu đúng nhóm Phân phối, cung cấp hàng hóa (GTGT 1%, TNCN 0,5%): doanh thu năm 1.800.000.000đ, thuế GTGT tham chiếu 18.000.000đ và thuế TNCN sau giảm 30% theo NĐ 398/2026 là 2.800.000đ (giảm 1.200.000đ chỉ áp dụng trên TNCN, giữ nguyên GTGT).",
                "Bảng kê doanh thu (định dạng Nobitax) và hướng dẫn từng màn hình eTax Mobile bên dưới đã điền sẵn 100% số liệu để bạn đối chiếu và tự xác nhận OTP.",
            ],
            "taxOfficerPriorities": [
                {"title": "1. Xác nhận đúng nhóm ngành Phân phối hàng hóa", "detail": "Đảm bảo toàn bộ mặt hàng thương mại bán lẻ được gom đúng nhóm thuế suất GTGT 1%, TNCN 0,5%."},
                {"title": "2. Kiểm tra phần giảm 30% TNCN theo NĐ 398/2026", "detail": "Chỉ áp dụng cho cá nhân cư trú có doanh thu năm không vượt 10 tỷ đồng; không giảm trên phần GTGT."},
                {"title": "3. Lưu giữ đầy đủ chứng từ & biên bản tự đối chiếu", "detail": "Lưu file Excel công thức sống, bảng tự đối chiếu có chữ ký cá nhân, sao kê và biên lai nộp thuế."},
            ],
            "strategicRecommendations": [
                "Đối chiếu tổng số trên sheet S1a_S2a_Doanh_Thu trước khi nhập trên eTax Mobile.",
                "Giữ trống mục Nhân viên Đại lý thuế vì bạn tự kê khai.",
                "Nộp tờ khai trước hạn ít nhất 3 ngày làm việc và lưu thông báo tiếp nhận.",
            ],
        },
        "reconciled_summary": [
            {"label": "Tổng doanh thu đối chiếu năm 2026", "amount_vnd": 1_800_000_000, "legal_basis": "Bảng kê doanh thu (định dạng Nobitax)"},
            {"label": "Thuế GTGT dự kiến (1% nhóm phân phối — không giảm NĐ 398)", "amount_vnd": 18_000_000, "legal_basis": "Luật Thuế GTGT 48/2024/QH15 Đ.12"},
            {"label": "Thuế TNCN dự kiến sau giảm 30% NĐ 398/2026 (0,5% phần vượt 1 tỷ)", "amount_vnd": 2_800_000, "legal_basis": "Luật 109/2025 Đ.7; NĐ 398/2026 Đ.2"},
        ],
        "optimization_trace": [
            {"step": "Áp dụng giảm 30% thuế TNCN kinh doanh (NĐ 398/2026)", "detail": "Cá nhân cư trú, tổng doanh thu ≤ 10 tỷ đồng; chỉ giảm trên TNCN (4.000.000đ × 30%), giữ nguyên GTGT.", "amount_vnd": 1_200_000, "legal_basis": "NĐ 398/2026/NĐ-CP Điều 2"},
        ],
        "etax_field_mapping": [
            {"field_id": "taxpayer.id", "field_name": "Số định danh cá nhân / Mã số thuế", "value": "079092001234", "is_admin_field": True, "screen_path": "Thông tin người nộp thuế"},
            {"field_id": "taxpayer.name", "field_name": "Tên người nộp thuế / Hộ kinh doanh", "value": "Trần Thị Minh An", "is_admin_field": True, "screen_path": "Thông tin người nộp thuế"},
            {"field_id": "taxpayer.authority", "field_name": "Cơ quan thuế quản lý trực tiếp", "value": "Thuế cơ sở Quận 1 — Thuế TP.HCM", "is_admin_field": True, "screen_path": "Cơ quan thuế tiếp nhận"},
            {"field_id": "hkd.sector_category", "field_name": "Nhóm ngành nghề kê khai", "value": "Phân phối, cung cấp hàng hóa (GTGT 1%, TNCN 0,5%)", "is_admin_field": False, "screen_path": "Phân nhóm ngành (01/CNKD)"},
            {"field_id": "hkd.total_revenue", "field_name": "Tổng doanh thu đối chiếu năm 2026", "value": 1_800_000_000, "is_admin_field": False, "screen_path": "Mục doanh thu (01/CNKD)"},
            {"field_id": "hkd.vat_due", "field_name": "Thuế GTGT dự kiến (không giảm NĐ 398)", "value": 18_000_000, "is_admin_field": False, "screen_path": "Mục thuế GTGT theo nhóm ngành"},
            {"field_id": "hkd.pit_due", "field_name": "Thuế TNCN dự kiến sau giảm NĐ 398/2026", "value": 2_800_000, "is_admin_field": False, "screen_path": "Mục thuế TNCN theo nhóm ngành"},
        ],
        "visual_walkthroughs": [
            {
                "id": "etax_01_cnkd",
                "portalName": "eTax Mobile",
                "title": "Hướng dẫn kê khai hộ kinh doanh 01/CNKD (2026)",
                "steps": [
                    {"id": "c1", "stepNumber": 1, "title": "Vào phân hệ HKD", "appBarTitle": "eTax Mobile · Trang chủ", "screenFrame": "phone", "breadcrumb": "Đăng nhập VNeID mức 2 → Trang chủ", "highlightedButton": {"label": "Khai thuế → Hộ, cá nhân kinh doanh", "calloutNumber": 1}},
                    {"id": "c2", "stepNumber": 2, "title": "Chọn tờ khai & kỳ kê khai", "appBarTitle": "eTax Mobile · Chọn tờ khai", "screenFrame": "phone", "fields": [{"label": "Mẫu tờ khai", "value": "01/CNKD", "highlight": True, "calloutNumber": 1}, {"label": "Kỳ kê khai", "value": "Năm 2026", "highlight": True, "calloutNumber": 2}], "highlightedButton": {"label": "Tờ khai chính thức → Tiếp tục", "calloutNumber": 3}},
                    {"id": "c3", "stepNumber": 3, "title": "Nhập số liệu nhóm phân phối", "appBarTitle": "eTax Mobile · Doanh thu & Thuế", "screenFrame": "phone", "fields": [{"label": "Doanh thu đối chiếu theo nhóm ngành", "value": "1.800.000.000đ", "highlight": True, "calloutNumber": 1}, {"label": "Thuế GTGT tham chiếu", "value": "18.000.000đ", "highlight": True, "calloutNumber": 2}, {"label": "Thuế TNCN tham chiếu", "value": "2.800.000đ", "highlight": True, "calloutNumber": 3}]},
                    {"id": "c4", "stepNumber": 4, "title": "Xác nhận OTP & Nộp thuế", "appBarTitle": "eTax Mobile · Nộp tờ khai", "screenFrame": "phone", "fields": [{"label": "Mã OTP SMS", "value": "", "highlight": True, "calloutNumber": 1}], "highlightedButton": {"label": "Hoàn thành kê khai → sau đó vào mục [Nộp thuế]", "calloutNumber": 2, "note": "Bạn tự nhập trên điện thoại của mình — Nobi không bao giờ hỏi mã này"}},
                ],
            }
        ],
    }
    filing_report = render_filing_pack_html(filing_snapshot, try_pdf=True)
    (samples_dir / "filing-pack-sample.html").write_text(filing_report.html_content, encoding="utf-8")
    if filing_report.pdf_bytes:
        (samples_dir / "filing-pack-sample.pdf").write_bytes(filing_report.pdf_bytes)

    # 3. Tax Rescue Sample (590k) — 2025-Q3 (never_filed, 409 interest days) + 2026-Q1 (hkd_corrected_return, 224 interest days)
    rescue_snapshot = {
        "as_of_date": "2026-12-13",
        "tax_year": 2026,
        "version_set": "vset_2026_12_seed_01",
        "evidence_snapshot_hash": "f0e1d2c3b4a59687",
        "profile_complete": True,
        "daily_interest_rate": {"num": 3, "den": 10000},
        "escalation_required": True,
        "delay_reason": "Trong quá trình tự rà soát sao kê ngân hàng và báo cáo sàn Shopee kỳ Quý 3/2025 và Quý 1/2026, tôi phát hiện chưa nộp tờ khai Quý 3/2025 và tổng hợp thiếu doanh thu Quý 1/2026. Nay tôi chủ động khắc phục đầy đủ nghĩa vụ thuế.",
        "entity": {
            "name": "HKD Minh An Shop (Bản mẫu)",
            "owner_name": "Trần Thị Minh An",
            "tax_code": "079092001234",
            "address": "22 Lê Lợi, Phường Bến Nghé, TP. Hồ Chí Minh",
            "tax_authority": "Thuế cơ sở Quận 1 — Thuế TP.HCM",
            "sign_place": "TP. Hồ Chí Minh",
            "sign_date": "2026-12-15",
        },
        "tax_principal_vnd": 20_000_000,
        "days_late": 410,
        "interest_days": 409,
        "late_interest_vnd": 1_899_000,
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
                "revenue_vnd": 666_666_667,
                "vat_diff_vnd": 6_666_667,
                "pit_diff_vnd": 3_333_333,
                "tax_principal_vnd": 10_000_000,
                "statutory_due_date": "2025-10-31",
                "effective_due_date": "2025-10-31",
                "planned_payment_date": "2026-12-15",
                "days_late": 410,
                "interest_days": 409,
                "late_interest_vnd": 1_227_000,
                "penalty_min_vnd": 7_500_000,
                "penalty_max_vnd": 12_500_000,
            },
            {
                "period_label": "2026-Q1",
                "tax_year": 2026,
                "action_kind": "hkd_corrected_return",
                "action_label_vi": "Nộp tờ khai điều chỉnh HKD theo kỳ (thủ tục 1.008327 mục i.2)",
                "form_code": "01/CNKD",
                "threshold_vnd": 1_000_000_000,
                "revenue_vnd": 1_000_000_000,
                "vat_diff_vnd": 10_000_000,
                "pit_diff_vnd": 0,
                "tax_principal_vnd": 10_000_000,
                "statutory_due_date": "2026-04-30",
                "effective_due_date": "2026-05-04",
                "planned_payment_date": "2026-12-15",
                "days_late": 0,
                "interest_days": 224,
                "late_interest_vnd": 672_000,
                "penalty_min_vnd": 0,
                "penalty_max_vnd": 0,
            },
        ],
        "advisor_memo": {
            "headline": "Chiến lược xử lý tồn đọng 2025-Q3 & 2026-Q1 (tiền chậm nộp tạm tính 1.899.000đ)",
            "executiveDiagnosis": [
                "Hai kỳ tồn đọng áp dụng hai thủ tục khác nhau: Quý 3/2025 chưa từng nộp tờ khai nên nộp tờ khai lần đầu quá hạn (không dùng 01/KHBS); Quý 1/2026 đã nộp đúng hạn nên thực hiện nộp tờ khai điều chỉnh HKD theo kỳ theo thủ tục 1.008327 mục (i.2).",
                "Tiền chậm nộp 0,03%/ngày được tính loại trừ ngày nộp tiền (409 ngày cho 2025-Q3 = 1.227.000đ; 224 ngày cho 2026-Q1 = 672.000đ). Do kỳ 2025-Q3 đã quá mốc 90 ngày có phát sinh thuế, ưu tiên số một là nộp đủ tiền thuế gốc + tiền chậm nộp trước khi có quyết định kiểm tra và nên trao đổi cùng Đại lý thuế.",
            ],
            "taxOfficerPriorities": [
                {"title": "1. Xử lý từ kỳ cũ nhất (2025-Q3) trước 2026-Q1", "detail": "Nộp tờ khai lần đầu quá hạn kỳ 2025-Q3 trước, sau đó nộp tờ khai điều chỉnh kỳ 2026-Q1."},
                {"title": "2. Nộp đủ 20.000.000đ thuế gốc + tiền chậm nộp sớm", "detail": "Lưu biên lai nộp ngân sách nhà nước làm căn cứ ghi nhận tự giác khắc phục."},
                {"title": "3. Chuẩn bị văn bản giải trình & sao kê đối chiếu", "detail": "Sử dụng tệp Word Van_ban_giai_trinh_2026.docx đi kèm khi cơ quan thuế quản lý trực tiếp yêu cầu giải trình bằng văn bản."},
            ],
            "strategicRecommendations": [
                "Mở file Excel Tong_Hop_Nhieu_Nam và cập nhật cột K (Ngày dự kiến nộp tiền) nếu thay đổi ngày nộp.",
                "Nộp tờ khai và tiền thuế theo đúng thứ tự sheet Trinh_Tu_Xu_Ly.",
                "Trao đổi cùng Đại lý thuế / kế toán hành nghề đối với kỳ quá mốc 90 ngày phát sinh thuế.",
            ],
            "officerQaPrep": [
                {"question": "Doanh thu đối chiếu lại lấy từ chứng từ nào?", "guidance": "Xuất trình bảng Excel Tong_Hop_Nhieu_Nam cùng sao kê ngân hàng và báo cáo sàn Shopee."},
                {"question": "Người nộp thuế đã nộp đủ tiền thuế thiếu và tiền chậm nộp chưa?", "guidance": "Đính kèm giấy nộp tiền vào ngân sách nhà nước từ eTax Mobile / ngân hàng."},
                {"question": "Vì sao kỳ 2025-Q3 chưa nộp tờ khai đúng hạn?", "guidance": "Trình bày trung thực, ngắn gọn đúng nguyên nhân thực tế của bạn theo văn bản đã xác nhận."},
                {"question": "Các khoản chuyển khoản không phải doanh thu đã tách chưa?", "guidance": "Đánh dấu rõ các khoản vay, hoàn tiền, chuyển nội bộ trên sao kê đối chiếu."},
            ],
        },
        "rule_versions": [
            {"provision": "Luật Quản lý thuế 108/2025/QH15 Điều 16 khoản 2", "note": "Tiền chậm nộp 0,03%/ngày; loại trừ ngày nộp tiền (NĐ 252/2026/NĐ-CP Điều 26)"},
            {"provision": "Nghị định 125/2020/NĐ-CP Điều 13", "note": "Khung phạt nộp chậm tờ khai (cá nhân áp dụng 50% mức phạt tổ chức theo Điều 7)"},
        ],
        "visual_walkthroughs": [
            {
                "id": "hkd_correction_flow",
                "portalName": "Cổng dịch vụ công thuế & eTax Mobile",
                "title": "Quy trình điều chỉnh hồ sơ HKD & nộp bổ sung nghĩa vụ thuế",
                "steps": [
                    {"id": "hc1", "stepNumber": 1, "title": "Xác định đúng thủ tục theo kỳ", "appBarTitle": "Thủ tục 1.008327 · Mục (i.2)", "screenFrame": "desktop", "highlightedButton": {"label": "Kỳ 2025-Q3: Nộp tờ khai lần đầu quá hạn → Kỳ 2026-Q1: Nộp tờ khai điều chỉnh HKD", "calloutNumber": 1}},
                    {"id": "hc2", "stepNumber": 2, "title": "Đối chiếu số liệu điều chỉnh", "appBarTitle": "Cổng thuế điện tử · Số liệu kỳ", "screenFrame": "desktop", "fields": [{"label": "Thuế gốc chênh lệch tổng hợp", "value": "20.000.000đ", "highlight": True, "calloutNumber": 1}, {"label": "Tiền chậm nộp tạm tính", "value": "1.899.000đ", "highlight": True, "calloutNumber": 2}]},
                    {"id": "hc3", "stepNumber": 3, "title": "Nộp tiền thuế & lưu biên lai", "appBarTitle": "eTax Mobile · Nộp thuế", "screenFrame": "phone", "fields": [{"label": "Mã OTP ngân hàng / eTax", "value": "", "highlight": True, "calloutNumber": 1}], "highlightedButton": {"label": "Nộp đủ tiền thuế gốc + tiền chậm nộp theo thông báo eTax", "calloutNumber": 2, "note": "Bạn tự nhập trên điện thoại của mình — Nobi không bao giờ hỏi mã này"}},
                ],
            }
        ],
    }
    rescue_report = render_tax_rescue_html(rescue_snapshot, try_pdf=True)
    (samples_dir / "tax-rescue-sample.html").write_text(rescue_report.html_content, encoding="utf-8")
    if rescue_report.pdf_bytes:
        (samples_dir / "tax-rescue-sample.pdf").write_bytes(rescue_report.pdf_bytes)
    if detect_docx_capability():
        docx_bytes, _ = render_tax_rescue_letter_docx(rescue_snapshot)
        (samples_dir / "tax-rescue-letter-sample.docx").write_bytes(docx_bytes)

    generated = [
        "risk-audit-sample.html",
        "filing-pack-sample.html",
        "tax-rescue-sample.html",
    ]
    if risk_report.pdf_bytes:
        generated.append(f"risk-audit-sample.pdf ({len(risk_report.pdf_bytes)}B)")
    if filing_report.pdf_bytes:
        generated.append(f"filing-pack-sample.pdf ({len(filing_report.pdf_bytes)}B)")
    if rescue_report.pdf_bytes:
        generated.append(f"tax-rescue-sample.pdf ({len(rescue_report.pdf_bytes)}B)")
    if detect_docx_capability():
        generated.append("tax-rescue-letter-sample.docx")
    print("OK: Regenerated " + ", ".join(generated))


if __name__ == "__main__":
    main()
