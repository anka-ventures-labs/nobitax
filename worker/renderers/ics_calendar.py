"""Deterministic RFC 5545 `.ics` tax deadline calendar renderer.

Adapted from MIT `nguyenvansuai/skill-ho-kinh-doanh` (`tao_lich_thue.py`).
Uses frozen deterministic UIDs and DTSTAMP from the snapshot so identical
inputs always produce byte-identical `.ics` artifacts.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from constants import format_draft_watermark


def _escape_ics_text(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
        .replace(",", "\\,")
        .replace(";", "\\;")
    )


def _fold_ics_line(line: str) -> str:
    """Fold RFC 5545 content lines to <= 75 octets."""
    encoded = line.encode("utf-8")
    if len(encoded) <= 75:
        return line
    parts: list[str] = []
    cur = bytearray()
    limit = 75
    for ch in line:
        ch_bytes = ch.encode("utf-8")
        if len(cur) + len(ch_bytes) > limit:
            parts.append(cur.decode("utf-8"))
            cur = bytearray(b" ")
            cur.extend(ch_bytes)
            limit = 75
        else:
            cur.extend(ch_bytes)
    if cur:
        parts.append(cur.decode("utf-8"))
    return "\r\n".join(parts)


def _parse_iso_date(value: str) -> date:
    cleaned = value.strip()
    return date.fromisoformat(cleaned)


def _sanitize_uid_part(value: str) -> str:
    cleaned = "".join(ch.lower() if ch.isalnum() else "-" for ch in value.strip())
    while "--" in cleaned:
        cleaned = cleaned.replace("--", "-")
    return cleaned.strip("-")[:48] or "entity"


def render_tax_calendar_ics(snapshot: dict[str, Any]) -> tuple[str, str]:
    """Render an RFC 5545 `.ics` calendar string and deterministic filename.

    Returns `(ics_content, filename)`.
    """
    as_of_date = str(snapshot.get("as_of_date") or "").strip()
    if not as_of_date:
        raise ValueError("as_of_date is required to render tax calendar")
    as_of_dt = _parse_iso_date(as_of_date)
    dtstamp = f"{as_of_dt.strftime('%Y%m%d')}T000000Z"

    tax_year = int(snapshot.get("tax_year") or as_of_dt.year)
    entity = snapshot.get("entity") or {}
    entity_name = str(entity.get("name") or "Ho_So").strip()
    entity_slug = _sanitize_uid_part(entity_name)
    watermark = format_draft_watermark(as_of_date)

    items = snapshot.get("calendar_items") or []
    lines: list[str] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Nobitax//Tax Calendar 2026//VI",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_escape_ics_text(f'Lịch thuế Nobitax — {entity_name} ({tax_year})')}",
        "X-WR-TIMEZONE:Asia/Ho_Chi_Minh",
        f"X-WR-CALDESC:{_escape_ics_text(watermark)}",
    ]

    for idx, item in enumerate(items, start=1):
        due_raw = str(item.get("due_date") or "").strip()
        if not due_raw:
            continue
        due_dt = _parse_iso_date(due_raw)
        next_day = due_dt + timedelta(days=1)

        obligation = str(item.get("obligation") or f"Nghĩa vụ thuế #{idx}").strip()
        period = str(item.get("period") or "").strip()
        form_code = str(item.get("form") or "").strip()
        shifted_from = str(item.get("shifted_from") or "").strip()
        legal_basis = str(item.get("legal_basis") or "").strip()
        event_key = _sanitize_uid_part(str(item.get("id") or f"{idx}-{period}-{obligation}"))

        summary = f"[Thuế] {obligation}" + (f" ({period})" if period else "")
        desc_parts = [
            f"Chủ thể thuế: {entity_name}",
            f"Kỳ: {period}" if period else "",
            f"Mẫu tờ khai: {form_code}" if form_code else "",
            f"Điều chỉnh ngày nghỉ/lễ từ: {shifted_from}" if shifted_from else "",
            f"Căn cứ pháp lý: {legal_basis}" if legal_basis else "",
            watermark,
        ]
        description = "\n".join(p for p in desc_parts if p)

        lines.extend(
            [
                "BEGIN:VEVENT",
                f"UID:nobitax-{entity_slug}-{tax_year}-{event_key}@nobitax.vn",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART;VALUE=DATE:{due_dt.strftime('%Y%m%d')}",
                f"DTEND;VALUE=DATE:{next_day.strftime('%Y%m%d')}",
                f"SUMMARY:{_escape_ics_text(summary)}",
                f"DESCRIPTION:{_escape_ics_text(description)}",
                "STATUS:CONFIRMED",
                "TRANSP:TRANSPARENT",
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                "TRIGGER:-P7D",
                f"DESCRIPTION:{_escape_ics_text(f'Còn 7 ngày tới hạn: {obligation}')}",
                "END:VALARM",
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                "TRIGGER:-P1D",
                f"DESCRIPTION:{_escape_ics_text(f'Ngày mai hết hạn: {obligation}')}",
                "END:VALARM",
                "END:VEVENT",
            ]
        )

    lines.append("END:VCALENDAR")
    folded = "\r\n".join(_fold_ics_line(ln) for ln in lines) + "\r\n"
    filename = f"Lich_thue_{entity_slug}_{tax_year}.ics"
    return folded, filename
