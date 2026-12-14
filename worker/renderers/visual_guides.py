"""Shared HTML/CSS Visual Walkthrough & Sign-Here Renderer for Nobitax Dossiers.

Renders the exact same `VisualWalkthroughSpec` JSON produced by `src/lib/nobi/visual-guides.ts`
into print-ready phone (`eTax Mobile`) and desktop (`HTKK` / `Cổng dịch vụ công thuế` / `Shopee`)
annotated screen mockups with:
- 2px red highlight boxes (`#DC2626`)
- Numbered circular callout badges (`①②③`)
- Pre-filled user values inside mocked inputs
- Empty OTP fields with explicit safety note
- Illustration caption ("Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức")
- Zero official logos and zero mocked "nộp thành công" receipts (TA-1)
"""

from __future__ import annotations

import html
from typing import Any

from constants import UNFILLED_ADMIN_CELL_MARKER

ILLUSTRATION_CAPTION_VI = "Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức"


def _esc(val: Any) -> str:
    return html.escape("" if val is None else str(val), quote=True)


def visual_guides_css() -> str:
    return """
    .vw-wrap { margin: 18px 0; }
    .vw-header { margin-bottom: 10px; break-inside: avoid; break-after: avoid; page-break-inside: avoid; page-break-after: avoid; }
    .vw-portal { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #26386B; }
    .vw-title { font-size: 16px; font-weight: 700; color: #1B2952; margin: 2px 0 0; }
    .vw-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; margin-top: 10px; }
    .vw-card { background: #FFFFFF; border: 1.5px solid #D5DCE6; border-radius: 16px; overflow: hidden; break-inside: avoid; display: flex; flex-direction: column; }
    .vw-card.phone { border-radius: 22px; border-width: 2px; border-color: #1B2952; }
    .vw-chrome { background: #1B2952; color: #FFFFFF; padding: 8px 12px; font-size: 12px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .vw-step-pill { background: #F6C445; color: #1B2952; border-radius: 999px; padding: 1px 8px; font-size: 11px; font-weight: 800; white-space: nowrap; }
    .vw-body { padding: 12px; background: #F8FAFC; flex: 1; }
    .vw-bc { font-size: 11px; color: #5C6475; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px dashed #D5DCE6; }
    .vw-step-title { font-size: 13.5px; font-weight: 700; color: #1B2952; margin: 0 0 8px; }
    .vw-field { background: #FFFFFF; border: 1px solid #D5DCE6; border-radius: 10px; padding: 7px 10px; margin-bottom: 7px; position: relative; }
    .vw-field.hl { border: 2px solid #DC2626; background: #FEF2F2; box-shadow: 0 0 0 2px rgba(220,38,38,0.08); }
    .vw-field-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .vw-field-lbl { font-size: 11px; color: #475569; font-weight: 600; }
    .vw-field-val { font-size: 13px; font-weight: 700; color: #1B2952; margin-top: 2px; font-variant-numeric: tabular-nums; word-break: break-word; }
    .vw-field-val.empty-otp { color: #94A3B8; font-style: italic; font-weight: 500; border: 1px dashed #CBD5E1; border-radius: 6px; padding: 3px 6px; margin-top: 4px; background: #FFFFFF; }
    .vw-badge { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 999px; background: #DC2626; color: #FFFFFF; font-size: 11px; font-weight: 800; flex-shrink: 0; }
    .vw-btn { border: 2px solid #DC2626; background: #FEF2F2; color: #991B1B; border-radius: 10px; padding: 8px 10px; margin-top: 8px; font-size: 12.5px; font-weight: 700; display: flex; align-items: flex-start; gap: 8px; }
    .vw-btn-note { font-size: 11px; font-weight: 500; color: #475569; margin-top: 4px; }
    .vw-cap { padding: 8px 12px; font-size: 11px; color: #5C6475; background: #FFFDF8; border-top: 1px solid #E2E6EF; }
    .sign-here-box { margin-top: 14px; margin-left: auto; width: 310px; max-width: 100%; border: 2px dashed #DC2626; border-radius: 12px; background: #FFFDFB; padding: 10px 12px; text-align: center; break-inside: avoid; }
    .sign-here-label { display: inline-block; background: #DC2626; color: #FFFFFF; font-size: 11px; font-weight: 800; padding: 3px 9px; border-radius: 999px; letter-spacing: 0.02em; margin-bottom: 6px; }
    .sign-here-space { min-height: 34mm; display: flex; align-items: center; justify-content: center; color: #94A3B8; font-size: 11px; font-style: italic; }
    .sign-here-name { font-size: 14px; font-weight: 700; color: #1B2952; margin-top: 4px; }
    .sign-here-sub { font-size: 11px; color: #5C6475; margin-top: 6px; line-height: 1.4; }
    .agent-blank-box { margin-top: 12px; border: 1px dashed #94A3B8; border-radius: 10px; padding: 10px 12px; background: #F8FAFC; font-size: 12px; color: #475569; break-inside: avoid; }
    .escalation-box { background: #FEF2F2; border: 2px solid #DC2626; border-radius: 14px; padding: 14px 16px; margin: 14px 0; break-inside: avoid; }
    .escalation-box h3 { margin: 0 0 6px; font-size: 14.5px; color: #991B1B; }
    .escalation-box p { margin: 0; font-size: 13px; color: #7F1D1D; }
    """


def render_visual_walkthroughs_html(walkthroughs: Any) -> str:
    """Render one or more `VisualWalkthroughSpec` dicts into static annotated HTML mockups."""
    if not isinstance(walkthroughs, list) or len(walkthroughs) == 0:
        return ""

    blocks: list[str] = []
    for spec in walkthroughs:
        if not isinstance(spec, dict):
            continue
        steps = spec.get("steps")
        if not isinstance(steps, list) or len(steps) == 0:
            continue

        portal = str(spec.get("portalName") or "Cổng thuế điện tử")
        title = str(spec.get("title") or "Hướng dẫn trực quan từng bước")

        cards_html: list[str] = []
        for idx, step in enumerate(steps, start=1):
            if not isinstance(step, dict):
                continue
            frame_cls = "phone" if step.get("screenFrame") == "phone" else "desktop"
            app_bar = str(step.get("appBarTitle") or portal)
            step_num = int(step.get("stepNumber") or idx)
            step_title = str(step.get("title") or f"Bước {step_num}")
            breadcrumb = str(step.get("breadcrumb") or "")
            caption = str(step.get("caption") or ILLUSTRATION_CAPTION_VI)
            if ILLUSTRATION_CAPTION_VI not in caption:
                caption = f"{ILLUSTRATION_CAPTION_VI}. {caption}" if caption else ILLUSTRATION_CAPTION_VI

            fields_html: list[str] = []
            for fld in step.get("fields") or []:
                if not isinstance(fld, dict):
                    continue
                lbl = str(fld.get("label") or "")
                val = str(fld.get("value") or "")
                hl = bool(fld.get("highlight", False))
                callout = fld.get("calloutNumber")
                badge_html = (
                    f'<span class="vw-badge">{int(callout)}</span>'
                    if callout is not None
                    else ""
                )
                is_otp = "otp" in lbl.lower() or "mật khẩu" in lbl.lower()
                if is_otp:
                    val_html = '<div class="vw-field-val empty-otp">(Để trống — bạn tự nhập trên thiết bị của mình)</div>'
                elif val:
                    val_html = f'<div class="vw-field-val">{_esc(val)}</div>'
                else:
                    val_html = ""
                fields_html.append(
                    f'<div class="vw-field{" hl" if hl else ""}">'
                    f'<div class="vw-field-top"><span class="vw-field-lbl">{_esc(lbl)}</span>{badge_html}</div>'
                    f"{val_html}"
                    "</div>"
                )

            btn = step.get("highlightedButton")
            btn_html = ""
            if isinstance(btn, dict) and btn.get("label"):
                b_callout = btn.get("calloutNumber")
                b_badge = (
                    f'<span class="vw-badge">{int(b_callout)}</span>'
                    if b_callout is not None
                    else ""
                )
                b_note = (
                    f'<div class="vw-btn-note">{_esc(btn.get("note"))}</div>'
                    if btn.get("note")
                    else ""
                )
                btn_html = (
                    '<div class="vw-btn">'
                    f"{b_badge}"
                    f'<div><div>{_esc(btn.get("label"))}</div>{b_note}</div>'
                    "</div>"
                )

            bc_html = f'<div class="vw-bc">{_esc(breadcrumb)}</div>' if breadcrumb else ""
            cards_html.append(
                f'<div class="vw-card {frame_cls}">'
                f'<div class="vw-chrome"><span>{_esc(app_bar)}</span><span class="vw-step-pill">Màn hình {step_num}</span></div>'
                f'<div class="vw-body">'
                f"{bc_html}"
                f'<div class="vw-step-title">{_esc(step_title)}</div>'
                f"{''.join(fields_html)}"
                f"{btn_html}"
                "</div>"
                f'<div class="vw-cap">{_esc(caption)}</div>'
                "</div>"
            )

        blocks.append(
            '<section class="section vw-wrap">'
            '<div class="vw-header">'
            f'<div class="vw-portal">{_esc(portal)} · Hướng dẫn trực quan từng màn hình</div>'
            f'<h2 class="vw-title">{_esc(title)}</h2>'
            "</div>"
            f'<div class="vw-grid">{"".join(cards_html)}</div>'
            "</section>"
        )

    return "".join(blocks)


def render_sign_here_box(
    *,
    block_id: str,
    label: str,
    subline: str,
    signer_name: str,
    sign_place: str,
    sign_date: str,
) -> str:
    """Render a print-safe dashed red sign-here box (>= 32mm vertical space, break-inside: avoid)."""
    return (
        f'<div class="sign-here-box" data-sign-block="{_esc(block_id)}">'
        f'<div style="font-size:12px;font-style:italic;color:#475569;margin-bottom:6px;">'
        f"{_esc(sign_place)}, ngày {_esc(sign_date)}"
        "</div>"
        f'<div class="sign-here-label">{_esc(label)}</div>'
        '<div class="sign-here-space">(Khoảng trống tối thiểu 32mm để ký và ghi rõ họ tên)</div>'
        f'<div class="sign-here-name">{_esc(signer_name)}</div>'
        f'<div class="sign-here-sub">{_esc(subline)}</div>'
        "</div>"
    )


def assert_no_unfilled_placeholders(snapshot: dict[str, Any], content: str, artifact_label: str) -> None:
    """Enforce TA-7: when profile_complete is True, zero [CẦN BẠN ĐIỀN] or fake placeholders may survive."""
    if not snapshot.get("profile_complete"):
        return
    if UNFILLED_ADMIN_CELL_MARKER in content:
        raise ValueError(
            f"TA-7 violation: {UNFILLED_ADMIN_CELL_MARKER} found in {artifact_label} despite profile_complete=True"
        )
    if "(Điền MST" in content or "(Điền " in content:
        raise ValueError(
            f"TA-7 violation: fake placeholder string found in {artifact_label} despite profile_complete=True"
        )
