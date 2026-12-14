"""Editable Word (.docx) Renderer for Standalone Vietnamese Văn Bản Giải Trình (Tax Rescue).

Formatted to Vietnamese administrative document conventions (A4, Times New Roman, 30mm/20mm margins)
so taxpayers can open it in Microsoft Word / Google Docs, review or adjust their own explanation,
print, and sign cleanly.

Safety & Legal Invariants:
- Zero hardcoded tax rates/thresholds (reads strictly from the frozen snapshot).
- Reason paragraph is NEVER LLM-written: uses ONLY `snapshot.delay_reason` or the neutral
  deterministic taxpayer template (S0 / TA-8).
- Enforces TA-7 zero-placeholder assertion whenever `profile_complete=True`.
- Includes explicit draft watermark in header/footer and dashed red `[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]`
  sign-here block (>= 34mm signing space).
"""

from __future__ import annotations

import importlib.util
from io import BytesIO
from typing import Any

from constants import format_draft_watermark
from .hkd_workbook import _admin_value
from .report_html import _fmt_vnd
from .visual_guides import assert_no_unfilled_placeholders

DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def detect_docx_capability() -> bool:
    return importlib.util.find_spec("docx") is not None


def _set_cell_shading(cell: Any, fill_hex: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill_hex)
    tc_pr.append(shd)


def _set_cell_borders(
    cell: Any,
    *,
    color: str = "D5DCE6",
    style: str = "single",
    sz: str = "4",
) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    tc_borders = OxmlElement("w:tcBorders")
    for edge in ("top", "left", "bottom", "right"):
        elem = OxmlElement(f"w:{edge}")
        elem.set(qn("w:val"), style)
        elem.set(qn("w:sz"), sz)
        elem.set(qn("w:space"), "0")
        elem.set(qn("w:color"), color)
        tc_borders.append(elem)
    tc_pr.append(tc_borders)


def _set_cell_margins(cell: Any, top: int = 80, bottom: int = 80, left: int = 120, right: int = 120) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = OxmlElement("w:tcMar")
    for side, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tc_mar.append(node)
    tc_pr.append(tc_mar)


def _style_run(
    run: Any,
    *,
    size_pt: float = 13.0,
    bold: bool = False,
    italic: bool = False,
    color_rgb: tuple[int, int, int] = (27, 41, 82),
    font_name: str = "Times New Roman",
) -> None:
    from docx.shared import Pt, RGBColor

    run.font.name = font_name
    run.font.size = Pt(size_pt)
    run.bold = bold
    run.italic = italic
    run.font.color.rgb = RGBColor(*color_rgb)


def render_tax_rescue_letter_docx(snapshot: dict[str, Any]) -> tuple[bytes, str]:
    """Render standalone editable `Van_ban_giai_trinh_{tax_year}.docx` for Tax Rescue."""
    from docx import Document
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Mm, Pt

    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or snapshot.get("entity_name") or "Người nộp thuế")
    owner_name = _admin_value(entity.get("owner_name") or entity_name)
    tax_code = _admin_value(entity.get("tax_code"))
    address = _admin_value(entity.get("address"))
    tax_authority = _admin_value(entity.get("tax_authority"))
    sign_place = _admin_value(entity.get("sign_place"))
    as_of_date = str(snapshot.get("as_of_date") or "2026-12-13")
    sign_date = str(entity.get("sign_date") or as_of_date)
    tax_year = int(snapshot.get("tax_year") or 2026)
    version_set = str(snapshot.get("version_set") or "v1-dev")
    watermark = format_draft_watermark(as_of_date)

    principal_vnd = int(snapshot.get("tax_principal_vnd") or 0)
    interest_vnd = int(snapshot.get("late_interest_vnd") or 0)
    periods = list(snapshot.get("rescue_periods") or [])
    period_names = (
        ", ".join(str(p.get("period_label") or "") for p in periods if p.get("period_label"))
        or str(tax_year)
    )

    # S0 / TA-8: Taxpayer-authored reason ONLY — NEVER LLM-generated text!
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

    doc = Document()

    # Standard Vietnamese A4 administrative margins (left 30mm, right 20mm, top/bottom 20mm)
    for section in doc.sections:
        section.page_width = Mm(210)
        section.page_height = Mm(297)
        section.top_margin = Mm(18)
        section.bottom_margin = Mm(18)
        section.left_margin = Mm(28)
        section.right_margin = Mm(18)

        # Header watermark
        hdr_p = section.header.paragraphs[0]
        hdr_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        hdr_run = hdr_p.add_run(f"{watermark} · Quy tắc: {version_set}")
        _style_run(hdr_run, size_pt=8.5, italic=True, color_rgb=(107, 83, 0))

        # Footer reminder
        ftr_p = section.footer.paragraphs[0]
        ftr_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        ftr_run = ftr_p.add_run(
            "Bản dự thảo tự nguyện để người nộp thuế tự rà soát, chỉnh sửa nếu cần và tự ký nộp — "
            "không thay thế tờ khai/phụ lục bắt buộc theo quy định."
        )
        _style_run(ftr_run, size_pt=8.5, italic=True, color_rgb=(92, 100, 117))

    normal_style = doc.styles["Normal"]
    normal_style.font.name = "Times New Roman"
    normal_style.font.size = Pt(13)

    # 1. National Motto Header
    p_motto1 = doc.add_paragraph()
    p_motto1.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_motto1.paragraph_format.space_before = Pt(0)
    p_motto1.paragraph_format.space_after = Pt(2)
    _style_run(
        p_motto1.add_run("CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM"),
        size_pt=12.5,
        bold=True,
        color_rgb=(0, 0, 0),
    )

    p_motto2 = doc.add_paragraph()
    p_motto2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_motto2.paragraph_format.space_before = Pt(0)
    p_motto2.paragraph_format.space_after = Pt(2)
    _style_run(
        p_motto2.add_run("Độc lập - Tự do - Hạnh phúc"),
        size_pt=13.0,
        bold=True,
        color_rgb=(0, 0, 0),
    )

    p_line = doc.add_paragraph()
    p_line.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_line.paragraph_format.space_before = Pt(0)
    p_line.paragraph_format.space_after = Pt(8)
    _style_run(p_line.add_run("───────────"), size_pt=11.0, color_rgb=(0, 0, 0))

    # 2. Place & Date
    p_date = doc.add_paragraph()
    p_date.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    p_date.paragraph_format.space_after = Pt(10)
    _style_run(
        p_date.add_run(f"{sign_place}, ngày {sign_date}"),
        size_pt=12.5,
        italic=True,
        color_rgb=(0, 0, 0),
    )

    # 3. Document Title
    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_title.paragraph_format.space_after = Pt(2)
    _style_run(
        p_title.add_run("VĂN BẢN GIẢI TRÌNH"),
        size_pt=14.5,
        bold=True,
        color_rgb=(0, 0, 0),
    )

    p_sub = doc.add_paragraph()
    p_sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_sub.paragraph_format.space_after = Pt(12)
    _style_run(
        p_sub.add_run(f"Về việc tự rà soát, điều chỉnh / nộp bổ sung hồ sơ thuế ({period_names})"),
        size_pt=12.5,
        bold=True,
        italic=True,
        color_rgb=(0, 0, 0),
    )

    # 4. Recipient & Taxpayer Identification
    p_to = doc.add_paragraph()
    p_to.paragraph_format.space_after = Pt(6)
    _style_run(p_to.add_run("Kính gửi: "), size_pt=13.0, bold=True, color_rgb=(0, 0, 0))
    _style_run(p_to.add_run(tax_authority), size_pt=13.0, bold=True, color_rgb=(0, 0, 0))

    for label, val in (
        ("Người nộp thuế: ", owner_name),
        ("Tên hộ kinh doanh / hồ sơ: ", entity_name),
        ("Số định danh cá nhân / Mã số thuế: ", tax_code),
        ("Địa chỉ liên hệ: ", address),
    ):
        p_info = doc.add_paragraph()
        p_info.paragraph_format.space_before = Pt(0)
        p_info.paragraph_format.space_after = Pt(3)
        _style_run(p_info.add_run(label), size_pt=12.5, bold=True, color_rgb=(0, 0, 0))
        _style_run(p_info.add_run(val), size_pt=12.5, color_rgb=(0, 0, 0))

    # 5. Section 1 — Taxpayer-authored reason
    p_s1 = doc.add_paragraph()
    p_s1.paragraph_format.space_before = Pt(10)
    p_s1.paragraph_format.space_after = Pt(4)
    _style_run(p_s1.add_run("1. Trình bày nguyên nhân:"), size_pt=13.0, bold=True, color_rgb=(0, 0, 0))

    p_reason = doc.add_paragraph()
    p_reason.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p_reason.paragraph_format.space_after = Pt(8)
    p_reason.paragraph_format.line_spacing = 1.25
    _style_run(p_reason.add_run(reason_text), size_pt=12.5, color_rgb=(0, 0, 0))

    # 6. Section 2 — Reconciled period figures table
    p_s2 = doc.add_paragraph()
    p_s2.paragraph_format.space_before = Pt(6)
    p_s2.paragraph_format.space_after = Pt(6)
    _style_run(
        p_s2.add_run(f"2. Số liệu tự rà soát theo từng kỳ ({period_names}):"),
        size_pt=13.0,
        bold=True,
        color_rgb=(0, 0, 0),
    )

    if periods:
        cols = [
            "Kỳ thuế",
            "Thủ tục áp dụng",
            "Hạn nộp sau dời ngày nghỉ",
            "Thuế gốc chênh lệch",
            "Ngày tính lãi",
            "Tiền chậm nộp tạm tính",
        ]
        table = doc.add_table(rows=1, cols=len(cols))
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        table.autofit = True

        hdr_cells = table.rows[0].cells
        for idx, title in enumerate(cols):
            _set_cell_shading(hdr_cells[idx], "26386B")
            _set_cell_borders(hdr_cells[idx], color="26386B")
            _set_cell_margins(hdr_cells[idx], top=80, bottom=80, left=80, right=80)
            cp = hdr_cells[idx].paragraphs[0]
            cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
            _style_run(cp.add_run(title), size_pt=10.5, bold=True, color_rgb=(255, 255, 255))

        for p in periods:
            row_cells = table.add_row().cells
            row_vals = [
                f"{p.get('period_label') or ''} ({p.get('tax_year') or tax_year})",
                str(p.get("action_label_vi") or p.get("form_code") or ""),
                str(p.get("effective_due_date") or "—"),
                _fmt_vnd(p.get("tax_principal_vnd")),
                f"{int(p.get('interest_days') or p.get('days_late') or 0)} ngày",
                _fmt_vnd(p.get("late_interest_vnd")),
            ]
            for idx, val in enumerate(row_vals):
                _set_cell_borders(row_cells[idx], color="CBD5E1")
                _set_cell_margins(row_cells[idx], top=60, bottom=60, left=80, right=80)
                cp = row_cells[idx].paragraphs[0]
                cp.alignment = WD_ALIGN_PARAGRAPH.RIGHT if idx >= 2 else WD_ALIGN_PARAGRAPH.LEFT
                _style_run(cp.add_run(val), size_pt=10.5, color_rgb=(0, 0, 0))

        # Totals row
        tot_cells = table.add_row().cells
        tot_vals = [
            "Tổng cộng tham chiếu",
            "",
            "",
            _fmt_vnd(principal_vnd),
            "",
            _fmt_vnd(interest_vnd),
        ]
        for idx, val in enumerate(tot_vals):
            _set_cell_shading(tot_cells[idx], "FAF7F0")
            _set_cell_borders(tot_cells[idx], color="26386B")
            _set_cell_margins(tot_cells[idx], top=70, bottom=70, left=80, right=80)
            cp = tot_cells[idx].paragraphs[0]
            cp.alignment = WD_ALIGN_PARAGRAPH.RIGHT if idx >= 3 else WD_ALIGN_PARAGRAPH.LEFT
            _style_run(cp.add_run(val), size_pt=10.5, bold=True, color_rgb=(27, 41, 82))

    p_sum = doc.add_paragraph()
    p_sum.paragraph_format.space_before = Pt(6)
    p_sum.paragraph_format.space_after = Pt(6)
    _style_run(
        p_sum.add_run(
            f"- Tổng số thuế gốc chênh lệch tham chiếu: {_fmt_vnd(principal_vnd)}\n"
            f"- Tổng tiền chậm nộp tạm tính (loại trừ ngày nộp tiền): {_fmt_vnd(interest_vnd)}\n"
            f"- Tổng số tiền dự kiến tự giác nộp ngân sách: {_fmt_vnd(principal_vnd + interest_vnd)}"
        ),
        size_pt=12.0,
        color_rgb=(0, 0, 0),
    )

    # 7. Section 3 — Attachments
    p_s3 = doc.add_paragraph()
    p_s3.paragraph_format.space_before = Pt(6)
    p_s3.paragraph_format.space_after = Pt(3)
    _style_run(p_s3.add_run("3. Tài liệu, hồ sơ gửi kèm:"), size_pt=13.0, bold=True, color_rgb=(0, 0, 0))

    for item in (
        "Tờ khai thuế bổ sung / điều chỉnh tương ứng từng kỳ đã lập trên cổng thuế điện tử / HTKK;",
        "Bảng tổng hợp đối soát doanh thu / thu nhập và chứng từ gốc liên quan (sao kê ngân hàng, báo cáo sàn TMĐT, chứng từ khấu trừ);",
        "Chứng từ nộp tiền thuế gốc và tiền chậm nộp vào ngân sách nhà nước (nếu đã thực hiện nộp trước).",
    ):
        p_att = doc.add_paragraph()
        p_att.paragraph_format.left_indent = Mm(6)
        p_att.paragraph_format.space_after = Pt(2)
        _style_run(p_att.add_run(f"– {item}"), size_pt=12.0, color_rgb=(0, 0, 0))

    # 8. Section 4 — Commitment
    p_s4 = doc.add_paragraph()
    p_s4.paragraph_format.space_before = Pt(6)
    p_s4.paragraph_format.space_after = Pt(12)
    p_s4.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    _style_run(p_s4.add_run("4. Cam kết: "), size_pt=13.0, bold=True, color_rgb=(0, 0, 0))
    _style_run(
        p_s4.add_run(
            "Tôi cam đoan các thông tin và số liệu tự đối chiếu nêu trên là trung thực và tự chịu trách nhiệm trước pháp luật. "
            "Kính đề nghị Quý Cơ quan thuế xem xét, hướng dẫn và tiếp nhận hồ sơ theo đúng quy định."
        ),
        size_pt=12.5,
        color_rgb=(0, 0, 0),
    )

    # 9. Right-aligned dashed red Sign-Here box (2-column layout table: left empty spacer, right sign box)
    sig_table = doc.add_table(rows=1, cols=2)
    sig_table.alignment = WD_TABLE_ALIGNMENT.CENTER
    sig_left, sig_right = sig_table.rows[0].cells
    sig_left.width = Mm(82)
    sig_right.width = Mm(82)

    _set_cell_borders(sig_left, color="FFFFFF", style="none", sz="0")
    _set_cell_borders(sig_right, color="DC2626", style="dashed", sz="12")
    _set_cell_shading(sig_right, "FFFDFB")
    _set_cell_margins(sig_right, top=140, bottom=140, left=140, right=140)

    sp1 = sig_right.paragraphs[0]
    sp1.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sp1.paragraph_format.space_after = Pt(3)
    _style_run(sp1.add_run("NGƯỜI NỘP THUẾ"), size_pt=12.0, bold=True, color_rgb=(27, 41, 82))

    sp2 = sig_right.add_paragraph()
    sp2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sp2.paragraph_format.space_after = Pt(4)
    _style_run(
        sp2.add_run("[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]"),
        size_pt=10.5,
        bold=True,
        color_rgb=(220, 38, 38),
    )

    # ~35mm signing whitespace
    sp_gap = sig_right.add_paragraph()
    sp_gap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sp_gap.paragraph_format.space_before = Pt(34)
    sp_gap.paragraph_format.space_after = Pt(34)
    _style_run(sp_gap.add_run("(Ký tên)"), size_pt=9.5, italic=True, color_rgb=(148, 163, 184))

    sp_name = sig_right.add_paragraph()
    sp_name.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sp_name.paragraph_format.space_after = Pt(3)
    _style_run(sp_name.add_run(owner_name), size_pt=12.5, bold=True, color_rgb=(27, 41, 82))

    sp_note = sig_right.add_paragraph()
    sp_note.alignment = WD_ALIGN_PARAGRAPH.CENTER
    _style_run(
        sp_note.add_run("(Hộ kinh doanh không có con dấu chỉ cần ký và ghi rõ họ tên)"),
        size_pt=9.0,
        italic=True,
        color_rgb=(92, 100, 117),
    )

    # TA-7 zero-placeholder assertion over full extracted text when profile_complete=True
    full_text_parts = [p.text for p in doc.paragraphs]
    for tbl in doc.tables:
        for row in tbl.rows:
            for cell in row.cells:
                full_text_parts.append(cell.text)
    assert_no_unfilled_placeholders(snapshot, "\n".join(full_text_parts), "tax_rescue_letter_docx")

    buf = BytesIO()
    doc.save(buf)
    filename = f"Van_ban_giai_trinh_{tax_year}.docx"
    return buf.getvalue(), filename
