"""Generate realistic sample Nobitax deliverables for owner template review (OR-06)."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "worker"))

from constants import RISK_CATEGORIES
from renderers.hkd_workbook import render_hkd_workbook
from renderers.ics_calendar import render_tax_calendar_ics
from renderers.report_html import render_filing_pack_html, render_risk_audit_html


def main() -> None:
    out_dir = ROOT / "docs" / "samples"
    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. Sample risk_audit report (HKD Tiem Ca Phe May — 1.85B VND, Q3 late return + e-invoice amber/red)
    findings = []
    overrides = {
        "R01": ("yellow", "Doanh thu lũy kế năm 2026 đạt 1.850.000.000đ — đã vượt ngưỡng miễn thuế 1 tỷ đồng theo Nghị định 141/2026/NĐ-CP.", "Sổ S2a-HKD + sao kê Techcombank Q1–Q4/2026", "Luật 109/2025/QH15 Đ.7.1; NĐ 141/2026/NĐ-CP Đ.1", "2026-01-01..", "Kê khai đầy đủ doanh thu vượt ngưỡng và theo dõi sát mốc 3 tỷ."),
        "R03": ("red", "Tờ khai Quý 3/2026 nộp chậm 12 ngày (hạn 31/10/2026). Thuộc khung phạt chậm nộp 1–30 ngày (cá nhân/HKD = 50% mức tổ chức: 1.000.000đ – 2.500.000đ).", "Lịch sử nộp tờ khai + ngày xác nhận 12/11/2026", "NĐ 125/2020/NĐ-CP Đ.13 (sửa đổi bởi NĐ 310/2025 & NĐ 291/2026)", "2026-01-16..", "Nộp ngay số thuế còn thiếu và chuẩn bị biên lai nộp tiền chậm nộp."),
        "R04": ("yellow", "Phát sinh 12 ngày chậm nộp trên số thuế Quý 3 (20.101.500đ) — ước tính tiền chậm nộp 0,03%/ngày = 72.365đ.", "Số thuế phải nộp Quý 3 đối chiếu biên lai nộp", "Luật Quản lý thuế 108/2025/QH15 Đ.16", "2026-01-01..", "Chuyển nộp đủ tiền chậm nộp trên eTax Mobile để dừng phát sinh lãi."),
        "R05": ("yellow", "Đã vượt mốc 1 tỷ trong Quý 3/2026 — cần bảo đảm đăng ký hóa đơn điện tử từ máy tính tiền trong vòng 30 ngày kể từ cuối kỳ vượt mốc.", "Xác nhận mốc doanh thu Quý 3 + hồ sơ máy tính tiền", "NĐ 68/2026 Đ.8.5 (sửa đổi NĐ 141/2026); NĐ 254/2026 Đ.6", "2026-01-01..", "Kiểm tra lại thông báo chấp nhận mẫu 01/ĐKTĐ-HĐĐT trên cổng HĐĐT."),
        "R06": ("green", "Đã đối chiếu sao kê Techcombank (1.420.000.000đ) + báo cáo Shopee/GrabFood (430.000.000đ) khớp 100% với tổng doanh thu S2a-HKD (1.850.000.000đ).", "Sao kê TCB Q1–Q4 + Shopee Settlement + Sổ MISA eShop", "Luật 108/2025 Đ.44–45; NĐ 68/2026 Đ.13.5", "2026-01-01..", "Duy trì tách riêng tài khoản kinh doanh và cá nhân."),
        "R11": ("not_applicable", "Hồ sơ này là Hộ kinh doanh (HKD); nghĩa vụ quyết toán lương TNCN được kiểm tra riêng tại chủ thể Cá nhân của bạn.", "Hồ sơ chủ thể HKD", "NĐ 253/2026 Đ.51", "2026-07-01..", "Chuyển sang hồ sơ Cá nhân trong Kho hồ sơ nếu có thu nhập từ tiền lương."),
        "R12": ("not_applicable", "Không áp dụng cho chủ thể Hộ kinh doanh.", "Hồ sơ chủ thể HKD", "NĐ 253/2026 Đ.50", "2026-07-01..", "—"),
        "R13": ("not_applicable", "Giảm trừ gia cảnh/y tế/giáo dục áp dụng cho thu nhập từ tiền lương, không áp dụng cho doanh thu HKD.", "Hồ sơ chủ thể HKD", "NĐ 253/2026 Đ.47–49; TT 87/2026", "2026-01-01..", "—"),
    }
    for rid, _label in RISK_CATEGORIES:
        if rid in overrides:
            sev, summary, ev, basis, eff, nxt = overrides[rid]
        else:
            sev = "green"
            summary = f"Chưa ghi nhận sai sót trong phạm vi hồ sơ đã đối chiếu cho mục {rid}."
            ev = "Sao kê Techcombank + Sổ MISA eShop + Báo cáo Shopee Q1–Q4/2026"
            basis = "NĐ 68/2026/NĐ-CP; TT 152/2025/TT-BTC"
            eff = "2026-01-01.."
            nxt = "Lưu trữ chứng từ điện tử tối thiểu 5 năm."
        findings.append({
            "id": rid,
            "severity": sev,
            "summary": summary,
            "evidence_used": ev,
            "legal_basis": basis,
            "effective_dates": eff,
            "next_step": nxt,
        })

    risk_report = render_risk_audit_html(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "version_set": "vs-2026-12-13-dev",
            "evidence_snapshot_hash": "e8f9a10c4b2d7719",
            "entity": {"name": "HKD Tiệm Cà Phê Mây", "type": "hkd"},
            "evidence_complete": True,
            "legal_data_stale": False,
            "findings": findings,
            "penalties": [
                {
                    "obligation": "Tờ khai Quý 3/2026 (nộp chậm 12 ngày)",
                    "due_date": "2026-10-31",
                    "days_late": 12,
                    "tax_amount_vnd": 20_101_500,
                    "penalty_min_vnd": 1_000_000,
                    "penalty_max_vnd": 2_500_000,
                    "legal_basis": "NĐ 125/2020 Đ.13 (sửa đổi NĐ 310/2025 & NĐ 291/2026)",
                }
            ],
            "zero_activity_declarations": [
                {"source": "TikTok Shop", "period": "Q1–Q4/2026", "declared_at": "2026-12-13"}
            ],
            "action_plan_30d": [
                {
                    "title": "Nộp tiền chậm nộp Q3 (72.365đ) và kiểm tra thông báo phạt trên eTax Mobile",
                    "target_date": "2026-12-16",
                    "form_or_guide": "eTax Mobile → Tra cứu nghĩa vụ thuế → Nộp thuế điện tử",
                    "done_criteria": "Biên lai điện tử xác nhận số dư nợ thuế Q3 = 0đ",
                },
                {
                    "title": "Xác nhận thông báo chấp nhận HĐĐT khởi tạo từ máy tính tiền",
                    "target_date": "2026-12-20",
                    "form_or_guide": "Mẫu 01/ĐKTĐ-HĐĐT trên hoadondientu.gdt.gov.vn",
                    "done_criteria": "Có Thông báo chấp nhận của cơ quan thuế lưu trong Kho hồ sơ",
                },
                {
                    "title": "Chuẩn bị & nộp Tờ khai Quý 4/2026 đúng hạn trước Tết",
                    "target_date": "2027-01-25",
                    "form_or_guide": "Mẫu 01/CNKD + Sổ S2a-HKD (hạn chót 01/02/2027 sau lùi ngày nghỉ)",
                    "done_criteria": "Có Thông báo tiếp nhận tờ khai điện tử Q4/2026",
                },
            ],
        },
        try_pdf=False,
    )
    (out_dir / "risk-audit-hkd-sample.html").write_text(risk_report.html_content, encoding="utf-8")

    # 2. Sample filing_pack report (HKD S2a + method comparison + eTax Mobile field guide)
    filing_report = render_filing_pack_html(
        {
            "variant": "hkd",
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "form_code": "01/CNKD",
            "filing_period": "Quý 4/2026 (tổng hợp lũy kế cả năm 2026)",
            "version_set": "vs-2026-12-13-dev",
            "evidence_snapshot_hash": "e8f9a10c4b2d7719",
            "entity": {"name": "HKD Tiệm Cà Phê Mây"},
            "reconciled_summary": [
                {"label": "Doanh thu bán tại quán & chuyển khoản (TCB)", "amount_vnd": 1_420_000_000, "legal_basis": "S2a-HKD / Sao kê TCB"},
                {"label": "Doanh thu sàn TMĐT (Shopee / GrabFood)", "amount_vnd": 430_000_000, "legal_basis": "Báo cáo thu nhập sàn"},
                {"label": "Tổng doanh thu lũy kế năm 2026", "amount_vnd": 1_850_000_000, "legal_basis": "TT 152/2025/TT-BTC"},
                {"label": "Phần doanh thu tính thuế TNCN (sau trừ ngưỡng miễn 1 tỷ)", "amount_vnd": 850_000_000, "legal_basis": "NĐ 141/2026/NĐ-CP Đ.1"},
                {"label": "Thuế TNCN gốc (1,5% × 850.000.000đ)", "amount_vnd": 12_750_000, "legal_basis": "Luật 109/2025/QH15 Đ.7"},
                {"label": "Giảm 30% thuế TNCN (chỉ áp dụng TNCN, không giảm GTGT)", "amount_vnd": -3_825_000, "legal_basis": "NĐ 398/2026/NĐ-CP Đ.2"},
                {"label": "Thuế GTGT phải nộp (3% × 1.850.000.000đ — dịch vụ ăn uống)", "amount_vnd": 55_500_000, "legal_basis": "Luật GTGT; NĐ 68/2026"},
            ],
            "optimization_trace": [
                {"step": "So sánh % doanh thu vs 15% lợi nhuận", "detail": "Với chi phí thực tế 1.420.000.000đ (lợi nhuận 430.000.000đ), tính theo % doanh thu (TNCN gốc 12.750.000đ) lợi hơn 51.750.000đ so với phương pháp 15% lợi nhuận (64.500.000đ).", "amount_vnd": 51_750_000, "legal_basis": "Luật 109/2025 Đ.7.2–7.3"},
                {"step": "Áp dụng giảm 30% thuế TNCN năm 2026", "detail": "Cá nhân cư trú có tổng doanh thu kinh doanh trong hạn mức được giảm 30% số thuế TNCN phải nộp (không giảm GTGT).", "amount_vnd": 3_825_000, "legal_basis": "NĐ 398/2026/NĐ-CP Đ.2"},
                {"step": "Đối trừ thuế sàn đã khấu trừ hộ", "detail": "Đã khấu trừ 12.900.000đ GTGT và 6.450.000đ TNCN qua chứng từ sàn — tránh nộp trùng.", "amount_vnd": 19_350_000, "legal_basis": "NĐ 252/2026 Đ.43–45"},
            ],
            "etax_field_mapping": [
                {"box_code": "[04]", "field_name": "Mã số thuế người nộp thuế", "value": None, "is_admin_field": True, "screen_path": "eTax Mobile → Khai thuế → 01/CNKD → Thông tin chung"},
                {"box_code": "[08]", "field_name": "Địa chỉ kinh doanh", "value": None, "is_admin_field": True, "screen_path": "Thông tin chung"},
                {"box_code": "[28]", "field_name": "Doanh thu tính thuế GTGT (ăn uống/chế biến)", "value": 1_850_000_000, "is_admin_field": False, "screen_path": "Mục A · Nhóm ngành 3% GTGT / 1,5% TNCN"},
                {"box_code": "[29]", "field_name": "Số thuế GTGT phát sinh", "value": 55_500_000, "is_admin_field": False, "screen_path": "Mục A · Tự động tính kiểm tra lại"},
                {"box_code": "[30]", "field_name": "Doanh thu tính thuế TNCN (sau trừ ngưỡng 1 tỷ)", "value": 850_000_000, "is_admin_field": False, "screen_path": "Mục A · Phần TNCN"},
                {"box_code": "[31]", "field_name": "Số thuế TNCN sau giảm NĐ 398/2026", "value": 8_925_000, "is_admin_field": False, "screen_path": "Mục A · Đính kèm bảng kê giảm thuế"},
            ],
        },
        try_pdf=False,
    )
    (out_dir / "filing-pack-hkd-sample.html").write_text(filing_report.html_content, encoding="utf-8")

    # 3. Sample live-formula S2a-HKD Excel workbook
    wb_bytes, _wb_name = render_hkd_workbook(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "ledger_type": "S2a",
            "method": "percentage",
            "version_set": "vs-2026-12-13-dev",
            "evidence_snapshot_hash": "e8f9a10c4b2d7719",
            "entity": {"name": "HKD Tiệm Cà Phê Mây"},
            "entries": [
                {"date": "2026-02-15", "voucher_no": "MISA-Q1", "description": "Doanh thu quán + Shopee Q1/2026", "quarter": "Q1", "sector_line": "Sản xuất, vận tải, dịch vụ gắn hàng hóa (F&B)", "gross_revenue_vnd": 410_000_000, "platform_vat_withheld_vnd": 3_000_000, "platform_pit_withheld_vnd": 1_500_000, "source_note": "MISA + Shopee"},
                {"date": "2026-05-20", "voucher_no": "MISA-Q2", "description": "Doanh thu quán + Shopee Q2/2026", "quarter": "Q2", "sector_line": "Sản xuất, vận tải, dịch vụ gắn hàng hóa (F&B)", "gross_revenue_vnd": 460_000_000, "platform_vat_withheld_vnd": 3_300_000, "platform_pit_withheld_vnd": 1_650_000, "source_note": "MISA + Shopee"},
                {"date": "2026-08-18", "voucher_no": "MISA-Q3", "description": "Doanh thu quán + Shopee Q3/2026", "quarter": "Q3", "sector_line": "Sản xuất, vận tải, dịch vụ gắn hàng hóa (F&B)", "gross_revenue_vnd": 480_000_000, "platform_vat_withheld_vnd": 3_300_000, "platform_pit_withheld_vnd": 1_650_000, "source_note": "MISA + Shopee"},
                {"date": "2026-11-25", "voucher_no": "MISA-Q4", "description": "Doanh thu quán + Shopee Q4/2026", "quarter": "Q4", "sector_line": "Sản xuất, vận tải, dịch vụ gắn hàng hóa (F&B)", "gross_revenue_vnd": 500_000_000, "platform_vat_withheld_vnd": 3_300_000, "platform_pit_withheld_vnd": 1_650_000, "source_note": "MISA + Shopee"},
            ],
            "person_year_other_revenue_vnd": 0,
            "thresholds": {
                "exemption_vnd": 1_000_000_000,
                "profit_mandatory_vnd": 3_000_000_000,
            },
            "comparison": {
                "resident": True,
                "vat_rate": 0.03,
                "pit_rate": 0.015,
                "profit_tax_rate": 0.15,
                "deductible_expenses_vnd": 1_420_000_000,
                "decree_398_relief_rate": 0.30,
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
                    "note": "Giảm 30% thuế TNCN kinh doanh (không áp dụng GTGT)",
                },
            ],
        }
    )
    (out_dir / "S2a-HKD-2026-sample.xlsx").write_bytes(wb_bytes)

    # 4. Sample 12-month .ics tax calendar
    ics_text, _ics_name = render_tax_calendar_ics(
        {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "entity": {"id": "hkd-may-01", "name": "HKD Tiệm Cà Phê Mây"},
            "events": [
                {
                    "id": "q4-2026",
                    "date": "2027-02-01",
                    "title": "Hạn nộp tờ khai & thuế Q4/2026 (01/CNKD — đã lùi ngày nghỉ)",
                    "description": "Nộp trên eTax Mobile hoặc Thuedientu trước 23:59 ngày 01/02/2027.",
                },
                {
                    "id": "q1-2027",
                    "date": "2027-05-04",
                    "title": "Hạn nộp tờ khai & thuế Q1/2027 (đã lùi kỳ nghỉ 30/4–1/5)",
                    "description": "Kiểm tra sổ S2a-HKD và chứng từ khấu trừ sàn trước hạn.",
                },
            ],
        }
    )
    (out_dir / "tax-calendar-2026-sample.ics").write_text(ics_text, encoding="utf-8")
    print("Generated 4 sample deliverables in", out_dir)


if __name__ == "__main__":
    main()
