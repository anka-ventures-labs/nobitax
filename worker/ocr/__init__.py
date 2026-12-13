"""Local OCR extraction and deterministic PII redaction (`nobitax-jobs`)."""

from .redact import (
    detect_ocr_capability,
    has_unmasked_pii,
    mask_pii_text,
    process_document_ocr,
)

__all__ = [
    "detect_ocr_capability",
    "has_unmasked_pii",
    "mask_pii_text",
    "process_document_ocr",
]
