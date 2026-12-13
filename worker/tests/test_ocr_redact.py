"""Tests for local OCR extraction, deterministic PII masking & unredactable refusal (F1.4-04..06, G28)."""

from __future__ import annotations

import json

from constants import BLURRY_FIELD_MARKER, REFUSED_UNREDACTABLE_PHOTO_MESSAGE
from ocr.redact import has_unmasked_pii, mask_pii_text, process_document_ocr

# Minimal valid PNG magic header (cannot be read by OCR when blocks absent)
MINIMAL_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def test_deterministic_pii_masking_covers_all_vn_identifiers_and_preserves_vnd() -> None:
    sample = (
        "Họ tên: Nguyễn Văn A\n"
        "CCCD: 079095012345\n"
        "CMND cũ: 024567891\n"
        "CCCD rời: 001 092 004 567\n"
        "Điện thoại: 0912.345.678 và +84 987-654-321\n"
        "Số TK: 19034567890123\n"
        "Thẻ: 4532-1234-5678-9012\n"
        "Email: owner.shop@example.vn\n"
        "Tổng doanh thu: 150.000.000đ\n"
        "Doanh thu: 125000000 VND\n"
    )
    res = mask_pii_text(sample)
    masked = res["masked_text"]

    # Every synthetic identifier MUST be gone (F1.4-05)
    for secret in (
        "079095012345",
        "024567891",
        "001 092 004 567",
        "0912.345.678",
        "+84 987-654-321",
        "19034567890123",
        "4532-1234-5678-9012",
        "owner.shop@example.vn",
    ):
        assert secret not in masked

    assert "[REDACTED_CCCD]" in masked
    assert "[REDACTED_CMND]" in masked
    assert "[REDACTED_PHONE]" in masked
    assert "[REDACTED_BANK_ACCOUNT]" in masked
    assert "[REDACTED_CARD]" in masked
    assert "[REDACTED_EMAIL]" in masked

    # Formatted & labeled VND amounts MUST be preserved
    assert "150.000.000đ" in masked
    assert "125000000 VND" in masked
    assert res["leaked_patterns_remaining"] == 0
    assert has_unmasked_pii(masked) == []


def test_f1_4_04_consent_withdrawn_refuses_extraction() -> None:
    res = process_document_ocr(
        raw_text="Tổng tiền: 12.000.000đ\nCCCD: 079095012345",
        consent_granted=False,
    )
    assert res["status"] == "refused_consent_withdrawn"
    assert res["allowlisted_fields"] == []
    assert res["masked_text"] is None
    assert "079095012345" not in json.dumps(res)


def test_f1_4_06_unredactable_corrupt_low_conf_and_garbled_id_refused_cleanly() -> None:
    # 1. Corrupt bytes
    r_corrupt = process_document_ocr(image_bytes=b"not-an-image-at-all")
    assert r_corrupt["status"] == "refused_unredactable"
    assert r_corrupt["message"] == REFUSED_UNREDACTABLE_PHOTO_MESSAGE
    assert r_corrupt["allowlisted_fields"] == []
    assert r_corrupt["masked_text"] is None

    # 2. Low OCR confidence (< 0.60)
    r_blur = process_document_ocr(
        image_bytes=MINIMAL_PNG_BYTES,
        ocr_blocks=[
            {"text": "CCCD: 079095012345", "confidence": 0.41},
            {"text": "Tổng tiền: 1.250.000đ", "confidence": 0.45},
        ],
    )
    assert r_blur["status"] == "refused_unredactable"
    assert r_blur["reason"] == "low_ocr_confidence"
    assert r_blur["masked_text"] is None
    assert "079095012345" not in json.dumps(r_blur)

    # 3. Garbled / unseparable identifier region
    r_garbled = process_document_ocr(
        ocr_blocks=[
            {"text": "CCCD: 079O95?12345", "confidence": 0.90},
            {"text": "Tổng tiền: 5.000.000đ", "confidence": 0.92},
        ]
    )
    assert r_garbled["status"] == "refused_unredactable"
    assert r_garbled["reason"] == "unseparable_identifier_region"
    assert r_garbled["allowlisted_fields"] == []

    # 4. Explicitly unseparable layout
    r_layout = process_document_ocr(
        raw_text="Tổng tiền: 5.000.000đ",
        layout_separable=False,
    )
    assert r_layout["status"] == "refused_unredactable"


def test_g28_blurry_or_disagreeing_amount_marked_question_bracket_never_guessed() -> None:
    res = process_document_ocr(
        ocr_blocks=[
            {"text": "Ngày: 20/11/2026", "confidence": 0.96},
            {"text": "Mẫu 01/CNKD · Quý 4/2026", "confidence": 0.95},
            {
                "text": "Tổng tiền: 1.250.000đ",
                "alt_text": "Tổng tiền: 7.250.000đ",
                "confidence": 0.78,
            },
        ]
    )
    assert res["status"] == "ok"
    assert res["needs_confirmation"] is True
    amount_fields = [f for f in res["allowlisted_fields"] if f["field"] == "amount"]
    assert len(amount_fields) == 1
    af = amount_fields[0]
    assert af["display_value"] == BLURRY_FIELD_MARKER
    assert af["value"] is None  # Never guessed!
    assert af["candidates"] == ["1.250.000", "7.250.000"]
    assert af["needs_confirmation"] is True
