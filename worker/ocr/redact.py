"""Local OCR & Deterministic PII Masker for Nobitax (`nobitax-jobs`).

Security & privacy contract (ARCHITECTURE_PLAN §4.3, §5.4, F1.4-04..F1.4-06):
- 100% local inside the worker; zero external network or vision-model calls.
- Deterministically masks:
  - 12-digit CCCD / new CMND
  - 9-digit old CMND
  - Vietnamese phone numbers (+84 / 84 / 0 prefixes)
  - Bank account numbers & 16-digit payment card numbers
  - Email addresses
- Marks low-confidence or two-pass-disagreeing numeric candidates as `[?]`
  with `needs_confirmation=True` — never silently guesses a figure.
- Refuses unreadable, corrupt, low-confidence, or unseparable-identifier images
  cleanly with `{ status: "refused_unredactable" }` and ZERO leaked raw text or
  pixel data.
- Refuses processing immediately if scoped document consent is withdrawn
  (`consent_granted=False`, F1.4-04).
"""

from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from constants import BLURRY_FIELD_MARKER, REFUSED_UNREDACTABLE_PHOTO_MESSAGE

MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB
MIN_READABLE_CONFIDENCE = 0.60
BLURRY_CONFIDENCE_THRESHOLD = 0.85

# Magic byte prefixes for allowed image formats
IMAGE_MAGIC_PREFIXES: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"BM", "image/bmp"),
    (b"II*\x00", "image/tiff"),
    (b"MM\x00*", "image/tiff"),
)

# Deterministic PII regexes (ordered from most specific to most general)
EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")

CARD_16_RE = re.compile(r"(?<!\d)(?:\d{4}[-\s]){3}\d{4}(?!\d)|(?<!\d)\d{16}(?!\d)")

LABELED_BANK_RE = re.compile(
    r"(?i)(\b(?:số\s*tài\s*khoản|so\s*tai\s*khoan|tài\s*khoản|tai\s*khoan|"
    r"số\s*tk|so\s*tk|stk|tk\s*ngân\s*hàng|tk\s*ngan\s*hang|account\s*(?:no|number|#)?|"
    r"acct\s*(?:no|#)?|iban)\s*[:.#\-]?\s*)([A-Z0-9][A-Z0-9\-\s]{6,22}\d)"
)

LABELED_CCCD_12_RE = re.compile(
    r"(?i)(\b(?:cccd|căn\s*cước\s*công\s*dân|can\s*cuoc|số\s*định\s*danh|so\s*dinh\s*danh|"
    r"mst\s*cá\s*nhân|id\s*(?:no|number)?)\s*[:.#\-]?\s*)(\d{3}[\s\-]?\d{3}[\s\-]?\d{3}[\s\-]?\d{3})(?!\d)"
)

LABELED_CMND_9_RE = re.compile(
    r"(?i)(\b(?:cmnd|chứng\s*minh\s*nhân\s*dân|chung\s*minh|số\s*cmnd|so\s*cmnd|"
    r"cccd/cmnd|cmnd/cccd|id\s*(?:no|number)?)\s*[:.#\-]?\s*)(\d{3}[\s\-]?\d{3}[\s\-]?\d{3})(?!\d)"
)

VN_PHONE_RE = re.compile(
    r"(?<!\d)(?:\+?84[\s.\-]?|0)(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-9]|2[0-9])(?:[\s.\-]?\d){7,8}(?!\d)"
)

# Unlabeled 12-digit CCCD (contiguous or space/dash grouped, not currency)
UNLABELED_CCCD_12_RE = re.compile(
    r"(?<!\d)(?<!\.)(?:\d{12}|\d{3}[\s\-]\d{3}[\s\-]\d{3}[\s\-]\d{3})(?!\d)(?!\s*(?:đ|₫|vnd|đồng)\b)",
    re.IGNORECASE,
)

# Unlabeled 9-digit old CMND (contiguous only, not dot/comma money, not followed by currency)
UNLABELED_CMND_9_RE = re.compile(
    r"(?<!\d)(?<!\.)(?<!,)\d{9}(?!\d)(?!\.)(?!,)(?!\s*(?:đ|₫|vnd|đồng)\b)",
    re.IGNORECASE,
)

# Garbled/unseparable identifier cues (OCR confusion near ID/account labels)
GARBLED_ID_CUE_RE = re.compile(
    r"(?i)\b(?:cccd|cmnd|stk|số\s*tk|tài\s*khoản|account)\s*[:.#\-]?\s*[0-9A-Za-z?*_]{5,}(?:\?|[OolI|]{2,})[0-9A-Za-z?*_]*"
)

# Allowlisted structured patterns (amounts, dates, form codes, periods)
AMOUNT_RE = re.compile(
    r"(?i)(?:tổng(?:\s+cộng|\s+tiền|\s+doanh\s+thu)?|thành\s+tiền|doanh\s+thu|thuế\s+(?:gtgt|tncn|đã\s+khấu\s+trừ)|số\s+tiền|total|amount)"
    r"\s*[:\-]?\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,})(?:\s*(?:đ|₫|vnd|đồng))?"
)
DATE_RE = re.compile(r"\b(\d{2}/\d{2}/\d{4}|\d{4}-\d{2}-\d{2})\b")
FORM_CODE_RE = re.compile(r"\b(0[12]/(?:CNKD|QTT-TNCN|KK-TNCN|BK-STK)|S[12][a-e]-HKD)\b", re.IGNORECASE)
PERIOD_RE = re.compile(r"(?i)\b(quý\s*[1-4]/\d{4}|q[1-4][/\-]\d{4}|năm\s*20\d{2}|tháng\s*\d{1,2}/20\d{2})\b")

# Context words immediately preceding a 9-digit number that indicate money rather than CMND
AMOUNT_PREFIX_HINTS = (
    "tổng",
    "doanh thu",
    "số tiền",
    "thành tiền",
    "thuế",
    "vnd",
    "đồng",
    "amount",
    "total",
)


@dataclass(frozen=True)
class OcrCapability:
    tesseract_available: bool
    tesseract_path: str | None
    vietnamese_traineddata: bool


def detect_ocr_capability() -> OcrCapability:
    """Detect whether local `tesseract` binary (and `vie` language pack) is installed."""
    t_path = shutil.which("tesseract")
    if not t_path:
        return OcrCapability(tesseract_available=False, tesseract_path=None, vietnamese_traineddata=False)
    has_vie = False
    try:
        proc = subprocess.run([t_path, "--list-langs"], capture_output=True, text=True, timeout=5, check=False)
        if proc.returncode == 0 and "vie" in proc.stdout.splitlines():
            has_vie = True
    except Exception:
        has_vie = False
    return OcrCapability(tesseract_available=True, tesseract_path=t_path, vietnamese_traineddata=has_vie)


def mask_pii_text(text: str) -> dict[str, Any]:
    """Deterministically mask Vietnamese CCCD, CMND, phone, bank account, card & email."""
    if not isinstance(text, str):
        raise ValueError("text must be a string")

    redaction_counts: dict[str, int] = {}
    masked = text

    def _record(kind: str, count: int) -> None:
        if count > 0:
            redaction_counts[kind] = redaction_counts.get(kind, 0) + count

    # 1. Emails
    masked, n = EMAIL_RE.subn("[REDACTED_EMAIL]", masked)
    _record("email", n)

    # 2. 16-digit payment cards
    masked, n = CARD_16_RE.subn("[REDACTED_CARD]", masked)
    _record("card_number", n)

    # 3. Labeled bank account numbers (8-22 alphanum/digit sequences after STK/TK/Account)
    def _bank_repl(match: re.Match[str]) -> str:
        prefix, acct = match.group(1), match.group(2)
        digits = re.sub(r"\D", "", acct)
        if 8 <= len(digits) <= 20:
            _record("bank_account", 1)
            return f"{prefix}[REDACTED_BANK_ACCOUNT]"
        return match.group(0)

    masked = LABELED_BANK_RE.sub(_bank_repl, masked)

    # 4. Labeled 12-digit CCCD
    def _cccd_labeled_repl(match: re.Match[str]) -> str:
        _record("cccd_12", 1)
        return f"{match.group(1)}[REDACTED_CCCD]"

    masked = LABELED_CCCD_12_RE.sub(_cccd_labeled_repl, masked)

    # 5. Labeled 9-digit CMND
    def _cmnd_labeled_repl(match: re.Match[str]) -> str:
        _record("cmnd_9", 1)
        return f"{match.group(1)}[REDACTED_CMND]"

    masked = LABELED_CMND_9_RE.sub(_cmnd_labeled_repl, masked)

    # 6. Vietnamese phone numbers
    masked, n = VN_PHONE_RE.subn("[REDACTED_PHONE]", masked)
    _record("vn_phone", n)

    # 7. Unlabeled 12-digit CCCD
    masked, n = UNLABELED_CCCD_12_RE.subn("[REDACTED_CCCD]", masked)
    _record("cccd_12", n)

    # 8. Unlabeled 9-digit old CMND (only when not preceded by an explicit money/tax label)
    def _cmnd_unlabeled_repl(match: re.Match[str]) -> str:
        start = match.start()
        lookback = masked[max(0, start - 28) : start].lower()
        if any(hint in lookback for hint in AMOUNT_PREFIX_HINTS):
            return match.group(0)
        _record("cmnd_9", 1)
        return "[REDACTED_CMND]"

    masked = UNLABELED_CMND_9_RE.sub(_cmnd_unlabeled_repl, masked)

    leaked = has_unmasked_pii(masked)
    return {
        "masked_text": masked,
        "redactions": [
            {"kind": k, "count": v}
            for k, v in sorted(redaction_counts.items())
        ],
        "total_redactions": sum(redaction_counts.values()),
        "leaked_patterns_remaining": len(leaked),
    }


def has_unmasked_pii(text: str) -> list[str]:
    """Self-verification scan confirming whether any raw PII pattern remains."""
    hits: list[str] = []
    if EMAIL_RE.search(text):
        hits.append("email")
    if CARD_16_RE.search(text):
        hits.append("card_number")
    if LABELED_CCCD_12_RE.search(text) or UNLABELED_CCCD_12_RE.search(text):
        hits.append("cccd_12")
    if LABELED_CMND_9_RE.search(text):
        hits.append("cmnd_9")
    if VN_PHONE_RE.search(text):
        hits.append("vn_phone")
    for m in LABELED_BANK_RE.finditer(text):
        if len(re.sub(r"\D", "", m.group(2))) >= 8:
            hits.append("bank_account")
            break
    return hits


def _sniff_image_mime(image_bytes: bytes) -> str | None:
    if len(image_bytes) < 12:
        return None
    for prefix, mime in IMAGE_MAGIC_PREFIXES:
        if image_bytes.startswith(prefix):
            return mime
    if image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP":
        return "image/webp"
    return None


def _run_local_tesseract(image_bytes: bytes, mime: str) -> list[dict[str, Any]]:
    cap = detect_ocr_capability()
    if not cap.tesseract_available or not cap.tesseract_path:
        return []

    ext = ".png" if mime == "image/png" else ".jpg"
    lang = "vie+eng" if cap.vietnamese_traineddata else "eng"
    with tempfile.TemporaryDirectory(prefix="nobitax-ocr-") as tmpdir:
        img_path = Path(tmpdir) / f"input{ext}"
        img_path.write_bytes(image_bytes)
        proc = subprocess.run(
            [cap.tesseract_path, str(img_path), "stdout", "-l", lang, "--psm", "6", "tsv"],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        if proc.returncode != 0:
            return []

    lines_by_key: dict[tuple[str, str, str], list[tuple[str, float]]] = {}
    for row in proc.stdout.splitlines()[1:]:
        cols = row.split("\t")
        if len(cols) < 12:
            continue
        text = cols[11].strip()
        if not text:
            continue
        try:
            conf = float(cols[10]) / 100.0
        except ValueError:
            conf = 0.0
        if conf < 0:
            continue
        key = (cols[2], cols[3], cols[4])  # block, par, line
        lines_by_key.setdefault(key, []).append((text, conf))

    blocks: list[dict[str, Any]] = []
    for words in lines_by_key.values():
        line_text = " ".join(w for w, _ in words)
        mean_conf = sum(c for _, c in words) / len(words)
        blocks.append({"text": line_text, "confidence": round(mean_conf, 4)})
    return blocks


def _extract_allowlisted_fields(
    masked_blocks: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], bool]:
    """Extract ONLY allowlisted tax fields; flag blurry/disagreeing values with `[?]`."""
    extracted: list[dict[str, Any]] = []
    needs_confirmation = False

    for blk in masked_blocks:
        text = str(blk.get("text") or "")
        conf = float(blk.get("confidence", 1.0))
        alt_text = blk.get("alt_text")
        has_disagreement = alt_text is not None and str(alt_text).strip() != text.strip()
        is_blurry = conf < BLURRY_CONFIDENCE_THRESHOLD or has_disagreement

        for m in FORM_CODE_RE.finditer(text):
            extracted.append(
                {
                    "field": "form_code",
                    "value": m.group(1).upper(),
                    "display_value": m.group(1).upper(),
                    "confidence": round(conf, 4),
                    "needs_confirmation": is_blurry,
                }
            )

        for m in PERIOD_RE.finditer(text):
            extracted.append(
                {
                    "field": "period",
                    "value": m.group(1),
                    "display_value": m.group(1),
                    "confidence": round(conf, 4),
                    "needs_confirmation": is_blurry,
                }
            )

        for m in DATE_RE.finditer(text):
            extracted.append(
                {
                    "field": "date",
                    "value": m.group(1),
                    "display_value": m.group(1),
                    "confidence": round(conf, 4),
                    "needs_confirmation": is_blurry,
                }
            )

        for m in AMOUNT_RE.finditer(text):
            raw_num = m.group(1)
            candidates = [raw_num]
            if has_disagreement:
                alt_match = AMOUNT_RE.search(str(alt_text))
                if alt_match and alt_match.group(1) != raw_num:
                    candidates.append(alt_match.group(1))
            if is_blurry:
                needs_confirmation = True
                extracted.append(
                    {
                        "field": "amount",
                        "value": None,
                        "display_value": BLURRY_FIELD_MARKER,
                        "candidates": candidates,
                        "confidence": round(conf, 4),
                        "needs_confirmation": True,
                    }
                )
            else:
                extracted.append(
                    {
                        "field": "amount",
                        "value": int(re.sub(r"[.,]", "", raw_num)),
                        "display_value": raw_num,
                        "confidence": round(conf, 4),
                        "needs_confirmation": True,  # All OCR fields wait for user confirmation (§4.3)
                    }
                )
                needs_confirmation = True

    return extracted, needs_confirmation


def _refused_payload(reason: str, *, confidence: float = 0.0) -> dict[str, Any]:
    return {
        "status": "refused_unredactable",
        "reason": reason,
        "message": REFUSED_UNREDACTABLE_PHOTO_MESSAGE,
        "confidence": round(confidence, 4),
        "needs_confirmation": False,
        "allowlisted_fields": [],
        "masked_text": None,
        "redactions": [],
    }


def process_document_ocr(
    *,
    image_bytes: bytes | None = None,
    ocr_blocks: list[dict[str, Any]] | None = None,
    raw_text: str | None = None,
    consent_granted: bool = True,
    layout_separable: bool = True,
) -> dict[str, Any]:
    """Run local OCR extraction & deterministic PII masking with fail-closed refusal."""
    # F1.4-04: Scoped `sensitive_doc_processing` grant must be active
    if not consent_granted:
        return {
            "status": "refused_consent_withdrawn",
            "reason": "sensitive_doc_processing_not_granted",
            "message": "Quyền xử lý chứng từ đã bị thu hồi hoặc chưa được cấp; không thực hiện trích xuất.",
            "confidence": 0.0,
            "needs_confirmation": False,
            "allowlisted_fields": [],
            "masked_text": None,
            "redactions": [],
        }

    if not layout_separable:
        return _refused_payload("unseparable_identifier_layout", confidence=0.0)

    source_sha256: str | None = None
    blocks: list[dict[str, Any]] = []

    if image_bytes is not None:
        if len(image_bytes) == 0:
            return _refused_payload("empty_image")
        if len(image_bytes) > MAX_UPLOAD_BYTES:
            return {
                "status": "refused_too_large",
                "reason": "file_exceeds_25mb",
                "message": "File này lớn hơn 25 MB. Bạn thử tách sao kê theo từng quý (Q1–Q4) rồi tải lên nhé.",
                "confidence": 0.0,
                "needs_confirmation": False,
                "allowlisted_fields": [],
                "masked_text": None,
                "redactions": [],
            }
        mime = _sniff_image_mime(image_bytes)
        if mime is None:
            return _refused_payload("corrupt_or_unsupported_image")
        source_sha256 = hashlib.sha256(image_bytes).hexdigest()
        blocks = list(ocr_blocks) if ocr_blocks is not None else _run_local_tesseract(image_bytes, mime)
        if not blocks:
            return _refused_payload("unreadable_image_or_ocr_unavailable")
    elif ocr_blocks is not None:
        blocks = list(ocr_blocks)
        if not blocks:
            return _refused_payload("empty_ocr_blocks")
    elif raw_text is not None:
        if not raw_text.strip():
            return _refused_payload("empty_text")
        blocks = [{"text": line, "confidence": 0.99} for line in raw_text.splitlines() if line.strip()]
    else:
        return _refused_payload("no_input_provided")

    # Compute mean OCR confidence
    confidences = [float(b.get("confidence", 0.0)) for b in blocks]
    mean_conf = sum(confidences) / len(confidences) if confidences else 0.0
    if mean_conf < MIN_READABLE_CONFIDENCE:
        return _refused_payload("low_ocr_confidence", confidence=mean_conf)

    # Check for garbled / unseparable identifier regions before masking (F1.4-06)
    for b in blocks:
        b_text = str(b.get("text") or "")
        b_conf = float(b.get("confidence", 1.0))
        if GARBLED_ID_CUE_RE.search(b_text):
            return _refused_payload("unseparable_identifier_region", confidence=mean_conf)
        if b_conf < MIN_READABLE_CONFIDENCE and re.search(r"(?i)\b(?:cccd|cmnd|stk|tài\s*khoản|số\s*tk)\b", b_text):
            return _refused_payload("low_confidence_identifier_region", confidence=mean_conf)

    # Mask every block deterministically
    masked_blocks: list[dict[str, Any]] = []
    combined_redactions: dict[str, int] = {}
    for b in blocks:
        res = mask_pii_text(str(b.get("text") or ""))
        if res["leaked_patterns_remaining"] > 0:
            return _refused_payload("residual_pii_detected_after_masking", confidence=mean_conf)
        for item in res["redactions"]:
            combined_redactions[item["kind"]] = combined_redactions.get(item["kind"], 0) + item["count"]

        alt_masked = None
        if b.get("alt_text") is not None:
            alt_res = mask_pii_text(str(b["alt_text"]))
            if alt_res["leaked_patterns_remaining"] > 0:
                return _refused_payload("residual_pii_in_alt_pass", confidence=mean_conf)
            alt_masked = alt_res["masked_text"]

        masked_blocks.append(
            {
                "text": res["masked_text"],
                "confidence": float(b.get("confidence", 1.0)),
                "alt_text": alt_masked,
            }
        )

    masked_full_text = "\n".join(b["text"] for b in masked_blocks)
    if has_unmasked_pii(masked_full_text):
        return _refused_payload("residual_pii_cross_line", confidence=mean_conf)

    allowlisted_fields, needs_confirmation = _extract_allowlisted_fields(masked_blocks)
    return {
        "status": "ok",
        "confidence": round(mean_conf, 4),
        "needs_confirmation": needs_confirmation,
        "allowlisted_fields": allowlisted_fields,
        "masked_text": masked_full_text,
        "redactions": [{"kind": k, "count": v} for k, v in sorted(combined_redactions.items())],
        "source_sha256": source_sha256,
    }
