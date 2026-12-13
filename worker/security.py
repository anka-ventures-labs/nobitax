"""HMAC-SHA256 request signing and verification for `nobitax-jobs`."""

from __future__ import annotations

import hashlib
import hmac
import os
import time
from dataclasses import dataclass

SIGNATURE_HEADER = "X-Nobitax-Signature"
TIMESTAMP_HEADER = "X-Nobitax-Timestamp"
SECRET_ENV_VAR = "NOBITAX_WORKER_HMAC_SECRET"
MAX_CLOCK_SKEW_SECONDS = 300


@dataclass(frozen=True)
class AuthResult:
    ok: bool
    status_code: int
    code: str
    detail: str


def compute_hmac_signature(body: bytes, secret: str, timestamp: str | None = None) -> str:
    """Compute a hex HMAC-SHA256 signature for a worker request body.

    When `timestamp` is provided, signs `f"{timestamp}.".encode() + body`;
    otherwise signs `body` directly so simple body-HMAC callers work cleanly.
    """
    if not secret:
        raise ValueError("HMAC secret must be non-empty")
    payload = body if timestamp is None else f"{timestamp}.".encode("utf-8") + body
    return hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()


def _normalize_signature(header_value: str) -> str:
    value = header_value.strip()
    if value.lower().startswith("sha256="):
        value = value[7:].strip()
    return value.lower()


def verify_hmac_request(
    body: bytes,
    signature_header: str | None,
    *,
    secret: str | None = None,
    timestamp_header: str | None = None,
    now: float | None = None,
) -> AuthResult:
    """Verify `X-Nobitax-Signature` in constant time (fail-closed)."""
    effective_secret = secret if secret is not None else os.environ.get(SECRET_ENV_VAR, "")
    if not effective_secret:
        return AuthResult(
            ok=False,
            status_code=503,
            code="hmac_secret_not_configured",
            detail=f"{SECRET_ENV_VAR} is not configured; refusing unsigned worker call.",
        )

    if not signature_header or not signature_header.strip():
        return AuthResult(
            ok=False,
            status_code=401,
            code="missing_signature",
            detail=f"Missing required {SIGNATURE_HEADER} header.",
        )

    provided = _normalize_signature(signature_header)
    if len(provided) != 64:
        return AuthResult(
            ok=False,
            status_code=401,
            code="malformed_signature",
            detail="Signature must be a 64-character hex SHA-256 HMAC digest.",
        )

    ts_value: str | None = None
    if timestamp_header is not None and timestamp_header.strip():
        ts_value = timestamp_header.strip()
        try:
            ts_int = int(ts_value)
        except ValueError:
            return AuthResult(
                ok=False,
                status_code=401,
                code="invalid_timestamp",
                detail=f"{TIMESTAMP_HEADER} must be a Unix epoch integer.",
            )
        current = time.time() if now is None else now
        if abs(current - ts_int) > MAX_CLOCK_SKEW_SECONDS:
            return AuthResult(
                ok=False,
                status_code=401,
                code="stale_timestamp",
                detail="Request timestamp is outside the allowed replay window.",
            )

    expected = compute_hmac_signature(body, effective_secret, timestamp=ts_value)
    if not hmac.compare_digest(provided, expected):
        return AuthResult(
            ok=False,
            status_code=401,
            code="invalid_signature",
            detail="HMAC-SHA256 signature verification failed.",
        )

    return AuthResult(ok=True, status_code=200, code="ok", detail="Signature verified.")
