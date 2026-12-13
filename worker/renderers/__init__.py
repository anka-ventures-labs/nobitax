"""Artifact renderers for Nobitax (`nobitax-jobs`)."""

from .hkd_workbook import (
    WorkbookMetadata,
    render_hkd_workbook,
    render_penalty_workbook,
    render_pit_summary_workbook,
)
from .ics_calendar import render_tax_calendar_ics
from .report_html import (
    PdfCapability,
    RenderedReport,
    compute_overall_severity,
    detect_pdf_capability,
    render_filing_pack_html,
    render_html_to_pdf,
    render_risk_audit_html,
)

__all__ = [
    "PdfCapability",
    "RenderedReport",
    "WorkbookMetadata",
    "compute_overall_severity",
    "detect_pdf_capability",
    "render_filing_pack_html",
    "render_hkd_workbook",
    "render_html_to_pdf",
    "render_penalty_workbook",
    "render_pit_summary_workbook",
    "render_risk_audit_html",
    "render_tax_calendar_ics",
]
