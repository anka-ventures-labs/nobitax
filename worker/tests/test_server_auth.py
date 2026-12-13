"""Tests for HTTP endpoints, HMAC-SHA256 authentication, and non-blocking wake drain."""

from __future__ import annotations

import asyncio
import json
import time

from starlette.testclient import TestClient

from security import SIGNATURE_HEADER, TIMESTAMP_HEADER, compute_hmac_signature
from server import create_app

TEST_SECRET = "nobitax-test-hmac-secret-2026"


def _signed_headers(body: bytes, secret: str = TEST_SECRET, *, prefix: str = "", timestamp: str | None = None) -> dict[str, str]:
    sig = compute_hmac_signature(body, secret, timestamp=timestamp)
    headers = {
        "Content-Type": "application/json",
        SIGNATURE_HEADER: f"{prefix}{sig}",
    }
    if timestamp is not None:
        headers[TIMESTAMP_HEADER] = timestamp
    return headers


def test_health_endpoint_ok() -> None:
    app = create_app(hmac_secret=TEST_SECRET)
    client = TestClient(app)
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["worker"] == "nobitax-jobs"
    assert "python" in data
    caps = data["capabilities"]
    assert caps["xlsx"] is True
    assert caps["html"] is True
    assert caps["ics"] is True
    assert caps["pii_redaction"] is True
    assert caps["legal_watchlist"] is True


def test_hmac_auth_rejects_missing_invalid_malformed_and_stale() -> None:
    app = create_app(hmac_secret=TEST_SECRET)
    client = TestClient(app)

    # Missing signature
    r1 = client.post("/wake", content=b"")
    assert r1.status_code == 401
    assert r1.json()["code"] == "missing_signature"

    # Malformed signature (not 64 hex)
    r2 = client.post("/wake", content=b"", headers={SIGNATURE_HEADER: "not-hex"})
    assert r2.status_code == 401
    assert r2.json()["code"] == "malformed_signature"

    # Invalid signature (wrong secret)
    bad_headers = _signed_headers(b"", secret="wrong-secret")
    r3 = client.post("/wake", content=b"", headers=bad_headers)
    assert r3.status_code == 401
    assert r3.json()["code"] == "invalid_signature"

    # Stale timestamp (>300s old)
    stale_ts = str(int(time.time()) - 900)
    stale_headers = _signed_headers(b"", secret=TEST_SECRET, timestamp=stale_ts)
    r4 = client.post("/wake", content=b"", headers=stale_headers)
    assert r4.status_code == 401
    assert r4.json()["code"] == "stale_timestamp"


def test_hmac_auth_fails_closed_when_secret_unset() -> None:
    app = create_app(hmac_secret="")
    client = TestClient(app)
    resp = client.post("/wake", content=b"", headers={SIGNATURE_HEADER: "a" * 64})
    assert resp.status_code == 503
    assert resp.json()["code"] == "hmac_secret_not_configured"


def test_wake_accepts_valid_hmac_and_drains_local_queue() -> None:
    app = create_app(hmac_secret=TEST_SECRET)
    qm = app.state.queue_manager
    qm.enqueue_local(
        "job-wl-1",
        "legal_watchlist",
        {"dry_run": True},
    )
    assert qm.pending_count() == 1

    with TestClient(app) as client:
        # Test sha256= prefix + fresh timestamp
        ts = str(int(time.time()))
        headers = _signed_headers(b"", prefix="sha256=", timestamp=ts)
        resp = client.post("/wake", content=b"", headers=headers)
        assert resp.status_code == 202
        data = resp.json()
        assert data["status"] == "accepted"

    # Drain finishes cleanly
    if qm.get_job("job-wl-1").status != "completed":
        asyncio.run(qm.drain_pending())
    job = qm.get_job("job-wl-1")
    assert job is not None
    assert job.status == "completed"
    assert job.result is not None
    assert job.result["auto_promoted_count"] == 0


def test_internal_render_risk_audit_and_filing_pack_endpoints() -> None:
    app = create_app(hmac_secret=TEST_SECRET)
    client = TestClient(app)

    # 1. risk_audit render
    risk_payload = {
        "kind": "risk_audit",
        "try_pdf": False,
        "snapshot": {
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "version_set": "vs-2026-12-13",
            "evidence_snapshot_hash": "abc1234567890def",
            "entity": {"name": "HKD Tiệm Cà Phê Mây", "type": "hkd"},
            "findings": [
                {
                    "id": "R01",
                    "severity": "yellow",
                    "summary": "Doanh thu lũy kế 912 triệu, tiệm cận ngưỡng 1 tỷ.",
                    "evidence_used": "Sổ doanh thu Q1-Q3 + sao kê TCB",
                    "legal_basis": "Luật 109/2025/QH15 Điều 7 khoản 1",
                    "effective_dates": "Từ 2026-01-01",
                    "next_step": "Theo dõi doanh thu Q4 và chuẩn bị đăng ký HĐĐT.",
                }
            ],
            "calendar_items": [
                {
                    "id": "rev-notice-2026",
                    "obligation": "Thông báo doanh thu năm 2026",
                    "period": "Năm 2026",
                    "due_date": "2027-02-01",
                    "shifted_from": "2027-01-31",
                    "form": "01/CNKD",
                    "legal_basis": "NĐ 68/2026/NĐ-CP",
                }
            ],
        },
    }
    raw_risk = json.dumps(risk_payload).encode("utf-8")
    r_risk = client.post("/internal/render", content=raw_risk, headers=_signed_headers(raw_risk))
    assert r_risk.status_code == 200
    d_risk = r_risk.json()
    assert d_risk["status"] == "ok"
    assert d_risk["overall_severity"] == "yellow"
    kinds = [a["kind"] for a in d_risk["artifacts"]]
    assert "risk_audit_html" in kinds
    assert "tax_calendar_ics" in kinds
    assert "penalty_workbook_xlsx" not in kinds  # Omitted when no penalties

    # 2. filing_pack unsupported profit method returns 422
    bad_fp = {
        "kind": "filing_pack",
        "snapshot": {
            "variant": "hkd",
            "as_of_date": "2026-12-13",
            "tax_year": 2026,
            "method": "profit",
            "ledger_type": "S2b",
            "entity": {"name": "HKD Lợi Nhuận"},
            "entries": [],
            "comparison": {
                "vat_rate": 0.01,
                "pit_rate": 0.005,
                "profit_tax_rate": 0.15,
                "deductible_expenses_vnd": 1_000_000_000,
                "resident": True,
            },
        },
    }
    raw_bad = json.dumps(bad_fp).encode("utf-8")
    r_bad = client.post("/internal/render", content=raw_bad, headers=_signed_headers(raw_bad))
    assert r_bad.status_code == 422
    assert r_bad.json()["code"] == "unsupported_method"


def test_internal_ocr_redact_and_watchlist_endpoints() -> None:
    app = create_app(hmac_secret=TEST_SECRET)
    client = TestClient(app)

    ocr_body = json.dumps(
        {
            "raw_text": "CCCD: 079095012345\nSTK: 19034567890123\nSĐT: 0912345678\nTổng tiền: 15.500.000đ\nNgày: 15/11/2026",
            "consent_granted": True,
        }
    ).encode("utf-8")
    r_ocr = client.post("/internal/ocr-redact", content=ocr_body, headers=_signed_headers(ocr_body))
    assert r_ocr.status_code == 200
    d_ocr = r_ocr.json()
    assert d_ocr["status"] == "ok"
    assert "079095012345" not in r_ocr.text
    assert "19034567890123" not in r_ocr.text
    assert "0912345678" not in r_ocr.text

    wl_body = json.dumps({"dry_run": True}).encode("utf-8")
    r_wl = client.post("/internal/watchlist/check", content=wl_body, headers=_signed_headers(wl_body))
    assert r_wl.status_code == 200
    d_wl = r_wl.json()
    assert d_wl["mode"] == "dry_run"
    assert d_wl["rejected_count"] == 0
    assert d_wl["auto_promoted_count"] == 0
