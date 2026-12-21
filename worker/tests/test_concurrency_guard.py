"""Tests for worker heavy-job concurrency guard (Asus 3.2 GiB RAM protection).

Verifies:
(a) GET /health responds immediately while a slow heavy job holds the semaphore
    and reports `concurrency_limit` + `active_heavy_jobs`.
(b) Two concurrent renders serialize strictly (`max_simultaneous == 1`).
(c) Acquiring the semaphore past `WORKER_QUEUE_TIMEOUT_SECONDS` returns
    503 `{ status: "error", code: "worker_busy", detail: ... }` with `Retry-After: 5`.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any

import httpx
import pytest

import server
from security import SIGNATURE_HEADER, compute_hmac_signature

TEST_SECRET = "nobitax-concurrency-guard-test-secret"


def _signed_headers(body: bytes, secret: str = TEST_SECRET) -> dict[str, str]:
    sig = compute_hmac_signature(body, secret)
    return {
        "Content-Type": "application/json",
        SIGNATURE_HEADER: sig,
    }


def test_health_responds_immediately_during_slow_heavy_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = threading.Event()
    release = threading.Event()

    def slow_render(payload: dict[str, Any]) -> dict[str, Any]:
        started.set()
        # Simulate blocking Chromium/PDF render in threadpool
        release.wait(timeout=5.0)
        return {"status": "ok", "kind": payload.get("kind", "risk_audit"), "artifacts": []}

    monkeypatch.setattr(server, "execute_render_job", slow_render)
    app = server.create_app(
        hmac_secret=TEST_SECRET,
        max_concurrency=1,
        queue_timeout_seconds=5.0,
    )

    async def scenario() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://worker.test") as client:
            body = json.dumps({"kind": "risk_audit", "snapshot": {}}).encode("utf-8")
            render_task = asyncio.create_task(
                client.post("/internal/render", content=body, headers=_signed_headers(body))
            )

            # Wait until slow_render is actively executing in the worker threadpool
            deadline = time.monotonic() + 2.0
            while not started.is_set() and time.monotonic() < deadline:
                await asyncio.sleep(0.01)
            assert started.is_set(), "slow_render never started"

            t0 = time.monotonic()
            health_resp = await client.get("/health")
            elapsed = time.monotonic() - t0

            assert health_resp.status_code == 200
            assert elapsed < 0.5, f"/health blocked while heavy job was running ({elapsed:.3f}s)"
            health_data = health_resp.json()
            assert health_data["status"] == "ok"
            assert health_data["concurrency_limit"] == 1
            assert health_data["active_heavy_jobs"] == 1

            release.set()
            render_resp = await render_task
            assert render_resp.status_code == 200
            assert render_resp.json()["status"] == "ok"

            after_health = (await client.get("/health")).json()
            assert after_health["active_heavy_jobs"] == 0

    asyncio.run(scenario())


def test_concurrent_renders_serialize_strictly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lock = threading.Lock()
    current_simultaneous = 0
    max_simultaneous = 0
    order: list[str] = []

    def tracked_render(payload: dict[str, Any]) -> dict[str, Any]:
        nonlocal current_simultaneous, max_simultaneous
        tag = str(payload.get("snapshot", {}).get("tag", "unknown"))
        with lock:
            current_simultaneous += 1
            if current_simultaneous > max_simultaneous:
                max_simultaneous = current_simultaneous
            order.append(f"start:{tag}")
        try:
            time.sleep(0.15)
            return {"status": "ok", "tag": tag, "artifacts": []}
        finally:
            with lock:
                order.append(f"end:{tag}")
                current_simultaneous -= 1

    monkeypatch.setattr(server, "execute_render_job", tracked_render)
    app = server.create_app(
        hmac_secret=TEST_SECRET,
        max_concurrency=1,
        queue_timeout_seconds=5.0,
    )

    async def scenario() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://worker.test") as client:
            b1 = json.dumps({"kind": "risk_audit", "snapshot": {"tag": "job-1"}}).encode("utf-8")
            b2 = json.dumps({"kind": "risk_audit", "snapshot": {"tag": "job-2"}}).encode("utf-8")
            r1, r2 = await asyncio.gather(
                client.post("/internal/render", content=b1, headers=_signed_headers(b1)),
                client.post("/internal/render", content=b2, headers=_signed_headers(b2)),
            )
            assert r1.status_code == 200
            assert r2.status_code == 200
            assert {r1.json()["tag"], r2.json()["tag"]} == {"job-1", "job-2"}

    asyncio.run(scenario())
    assert max_simultaneous == 1, f"Expected strict serialization (max=1), got {max_simultaneous}"
    # Verify non-overlapping start/end pairs
    assert order[0].startswith("start:")
    assert order[1].startswith("end:")
    assert order[2].startswith("start:")
    assert order[3].startswith("end:")


def test_heavy_job_queue_timeout_returns_503_worker_busy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = threading.Event()
    release = threading.Event()

    def blocking_render(payload: dict[str, Any]) -> dict[str, Any]:
        started.set()
        release.wait(timeout=5.0)
        return {"status": "ok", "artifacts": []}

    monkeypatch.setattr(server, "execute_render_job", blocking_render)
    app = server.create_app(
        hmac_secret=TEST_SECRET,
        max_concurrency=1,
        queue_timeout_seconds=0.1,
    )

    async def scenario() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://worker.test") as client:
            render_body = json.dumps({"kind": "risk_audit", "snapshot": {}}).encode("utf-8")
            first_task = asyncio.create_task(
                client.post("/internal/render", content=render_body, headers=_signed_headers(render_body))
            )

            deadline = time.monotonic() + 2.0
            while not started.is_set() and time.monotonic() < deadline:
                await asyncio.sleep(0.01)
            assert started.is_set()

            # Second render, OCR, and watchlist requests all share the single heavy-job gate and time out cleanly.
            ocr_body = json.dumps({"raw_text": "hello", "consent_granted": True}).encode("utf-8")
            wl_body = json.dumps({"dry_run": True}).encode("utf-8")

            r_render_busy, r_ocr_busy, r_wl_busy = await asyncio.gather(
                client.post("/internal/render", content=render_body, headers=_signed_headers(render_body)),
                client.post("/internal/ocr-redact", content=ocr_body, headers=_signed_headers(ocr_body)),
                client.post("/internal/watchlist/check", content=wl_body, headers=_signed_headers(wl_body)),
            )

            for resp in (r_render_busy, r_ocr_busy, r_wl_busy):
                assert resp.status_code == 503
                assert resp.headers.get("retry-after") == "5"
                data = resp.json()
                assert data["status"] == "error"
                assert data["code"] == "worker_busy"
                assert "busy" in data["detail"].lower()

            release.set()
            first_resp = await first_task
            assert first_resp.status_code == 200

            # Gate recovers cleanly after the slow job finishes
            health_after = (await client.get("/health")).json()
            assert health_after["active_heavy_jobs"] == 0

    asyncio.run(scenario())


def test_cancelled_request_keeps_slot_until_thread_finishes() -> None:
    started = threading.Event()
    release = threading.Event()

    def blocking_job() -> None:
        started.set()
        release.wait(timeout=5)

    async def scenario() -> None:
        gate = server.HeavyJobGate(queue_timeout_seconds=0.05)
        task = asyncio.create_task(gate.run(blocking_job))
        try:
            assert await asyncio.to_thread(started.wait, 2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert gate.active_heavy_jobs == 1
            with pytest.raises(server.WorkerBusyError):
                await gate.run(lambda: None)
        finally:
            release.set()
        assert await gate.run(lambda: "done") == "done"
        assert gate.active_heavy_jobs == 0

    asyncio.run(scenario())
