"""HTTP + Queue Server for `nobitax-jobs` Python Worker.

Endpoints:
- `GET /health` -> 200 OK `{ status: "ok", worker: "nobitax-jobs", python, capabilities }`
- `POST /wake` -> HMAC-SHA256 verified (`X-Nobitax-Signature`), triggers non-blocking job drain
- `POST /internal/render` -> HMAC-SHA256 verified, renders frozen `risk_audit` or `filing_pack` artifacts
- `POST /internal/ocr-redact` -> HMAC-SHA256 verified, local OCR & deterministic PII masking
- `POST /internal/watchlist/check` -> HMAC-SHA256 verified, official-portal legal watchlist checker
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import platform
from typing import Any, Callable, TypeVar

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from constants import WORKER_NAME
from legal.watchlist import DEFAULT_WATCHLIST, WatchlistChecker, WatchlistEntry
from ocr.redact import detect_ocr_capability, process_document_ocr
from job_queue import JobDrainManager, detect_postgres_capability
from renderers.docx_letter import (
    DOCX_CONTENT_TYPE,
    detect_docx_capability,
    render_tax_rescue_letter_docx,
)
from renderers.hkd_workbook import (
    render_hkd_workbook,
    render_penalty_workbook,
    render_pit_summary_workbook,
)
from renderers.ics_calendar import render_tax_calendar_ics
from renderers.report_html import (
    detect_pdf_capability,
    render_filing_pack_html,
    render_risk_audit_html,
)
from renderers.tax_rescue import (
    render_tax_rescue_html,
    render_tax_rescue_workbook,
)
from security import SIGNATURE_HEADER, TIMESTAMP_HEADER, verify_hmac_request


def get_worker_capabilities() -> dict[str, Any]:
    pdf_cap = detect_pdf_capability()
    ocr_cap = detect_ocr_capability()
    return {
        "xlsx": True,
        "docx": detect_docx_capability(),
        "html": True,
        "ics": True,
        "pdf": pdf_cap.available,
        "pdf_backend": pdf_cap.backend,
        "ocr_local": ocr_cap.tesseract_available,
        "ocr_vietnamese": ocr_cap.vietnamese_traineddata,
        "pii_redaction": True,
        "legal_watchlist": True,
        "postgres_queue": detect_postgres_capability(),
    }


def _artifact_descriptor(
    *,
    kind: str,
    filename: str,
    content_type: str,
    raw_bytes: bytes,
    text_encoding: bool = False,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "filename": filename,
        "content_type": content_type,
        "sha256": hashlib.sha256(raw_bytes).hexdigest(),
        "size_bytes": len(raw_bytes),
        "encoding": "utf-8" if text_encoding else "base64",
        "content": raw_bytes.decode("utf-8") if text_encoding else base64.b64encode(raw_bytes).decode("ascii"),
    }


def execute_render_job(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute a frozen `risk_audit` or `filing_pack` render synchronously."""
    kind = str(payload.get("kind") or "").strip().lower()
    snapshot = payload.get("snapshot")
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot object is required")
    try_pdf = bool(payload.get("try_pdf", False))

    if kind == "risk_audit":
        ics_content, ics_filename = render_tax_calendar_ics(snapshot)
        snapshot_with_ics = {**snapshot, "ics_filename": ics_filename}
        report = render_risk_audit_html(snapshot_with_ics, try_pdf=try_pdf)

        artifacts: list[dict[str, Any]] = [
            _artifact_descriptor(
                kind="risk_audit_html",
                filename=report.filename,
                content_type="text/html; charset=utf-8",
                raw_bytes=report.html_content.encode("utf-8"),
                text_encoding=True,
            ),
            _artifact_descriptor(
                kind="tax_calendar_ics",
                filename=ics_filename,
                content_type="text/calendar; charset=utf-8",
                raw_bytes=ics_content.encode("utf-8"),
                text_encoding=True,
            ),
        ]
        if report.pdf_bytes and report.pdf_filename:
            artifacts.append(
                _artifact_descriptor(
                    kind="risk_audit_pdf",
                    filename=report.pdf_filename,
                    content_type="application/pdf",
                    raw_bytes=report.pdf_bytes,
                    text_encoding=False,
                )
            )

        penalty_out = render_penalty_workbook(snapshot)
        if penalty_out is not None:
            p_bytes, p_meta = penalty_out
            artifacts.append(
                _artifact_descriptor(
                    kind="penalty_workbook_xlsx",
                    filename=p_meta.filename,
                    content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    raw_bytes=p_bytes,
                    text_encoding=False,
                )
            )

        return {
            "status": "ok",
            "kind": "risk_audit",
            "overall_severity": report.overall_severity,
            "watermark": report.watermark,
            "pdf_available": report.pdf_available,
            "pdf_backend": report.pdf_backend,
            "artifacts": artifacts,
        }

    if kind == "filing_pack":
        variant = str(snapshot.get("variant") or "hkd").strip().lower()
        artifacts = []
        formula_cells: dict[str, Any] = {}

        if variant == "hkd":
            wb_bytes, wb_meta = render_hkd_workbook(snapshot)
            formula_cells = wb_meta.formula_cells
            artifacts.append(
                _artifact_descriptor(
                    kind="hkd_workbook_xlsx",
                    filename=wb_meta.filename,
                    content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    raw_bytes=wb_bytes,
                    text_encoding=False,
                )
            )
        elif variant == "pit":
            wb_bytes, wb_meta = render_pit_summary_workbook(snapshot)
            formula_cells = wb_meta.formula_cells
            artifacts.append(
                _artifact_descriptor(
                    kind="pit_workbook_xlsx",
                    filename=wb_meta.filename,
                    content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    raw_bytes=wb_bytes,
                    text_encoding=False,
                )
            )
        else:
            raise ValueError(f"Unsupported filing_pack variant: {variant!r}")

        guide = render_filing_pack_html(snapshot, try_pdf=try_pdf)
        artifacts.append(
            _artifact_descriptor(
                kind="filing_guide_html",
                filename=guide.filename,
                content_type="text/html; charset=utf-8",
                raw_bytes=guide.html_content.encode("utf-8"),
                text_encoding=True,
            )
        )
        if guide.pdf_bytes and guide.pdf_filename:
            artifacts.append(
                _artifact_descriptor(
                    kind="filing_guide_pdf",
                    filename=guide.pdf_filename,
                    content_type="application/pdf",
                    raw_bytes=guide.pdf_bytes,
                    text_encoding=False,
                )
            )

        return {
            "status": "ok",
            "kind": "filing_pack",
            "variant": variant,
            "watermark": guide.watermark,
            "pdf_available": guide.pdf_available,
            "pdf_backend": guide.pdf_backend,
            "formula_cells": formula_cells,
            "artifacts": artifacts,
        }

    if kind == "tax_rescue":
        ics_content, ics_filename = render_tax_calendar_ics(snapshot)
        wb_bytes, wb_meta = render_tax_rescue_workbook(snapshot)
        dossier = render_tax_rescue_html({**snapshot, "ics_filename": ics_filename}, try_pdf=try_pdf)
        artifacts = [
            _artifact_descriptor(
                kind="tax_rescue_dossier_html",
                filename=dossier.filename,
                content_type="text/html; charset=utf-8",
                raw_bytes=dossier.html_content.encode("utf-8"),
                text_encoding=True,
            ),
            _artifact_descriptor(
                kind="tax_rescue_workbook_xlsx",
                filename=wb_meta.filename,
                content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                raw_bytes=wb_bytes,
                text_encoding=False,
            ),
            _artifact_descriptor(
                kind="tax_calendar_ics",
                filename=ics_filename,
                content_type="text/calendar; charset=utf-8",
                raw_bytes=ics_content.encode("utf-8"),
                text_encoding=True,
            ),
        ]
        if dossier.pdf_bytes and dossier.pdf_filename:
            artifacts.append(
                _artifact_descriptor(
                    kind="tax_rescue_dossier_pdf",
                    filename=dossier.pdf_filename,
                    content_type="application/pdf",
                    raw_bytes=dossier.pdf_bytes,
                    text_encoding=False,
                )
            )
        if detect_docx_capability():
            docx_bytes, docx_filename = render_tax_rescue_letter_docx(snapshot)
            artifacts.append(
                _artifact_descriptor(
                    kind="tax_rescue_letter_docx",
                    filename=docx_filename,
                    content_type=DOCX_CONTENT_TYPE,
                    raw_bytes=docx_bytes,
                    text_encoding=False,
                )
            )
        return {
            "status": "ok",
            "kind": "tax_rescue",
            "watermark": dossier.watermark,
            "pdf_available": dossier.pdf_available,
            "pdf_backend": dossier.pdf_backend,
            "formula_cells": wb_meta.formula_cells,
            "artifacts": artifacts,
        }

    raise ValueError(f"Unsupported render kind: {kind!r} (expected 'risk_audit', 'filing_pack', or 'tax_rescue')")


def execute_ocr_redact_job(payload: dict[str, Any]) -> dict[str, Any]:
    image_bytes: bytes | None = None
    if payload.get("image_base64") is not None:
        try:
            image_bytes = base64.b64decode(str(payload["image_base64"]), validate=True)
        except Exception:
            return process_document_ocr(
                image_bytes=b"invalid",
                consent_granted=bool(payload.get("consent_granted", True)),
            )

    return process_document_ocr(
        image_bytes=image_bytes,
        ocr_blocks=payload.get("ocr_blocks"),
        raw_text=payload.get("raw_text"),
        consent_granted=bool(payload.get("consent_granted", True)),
        layout_separable=bool(payload.get("layout_separable", True)),
    )


def execute_watchlist_job(payload: dict[str, Any]) -> dict[str, Any]:
    raw_entries = payload.get("entries")
    if raw_entries is not None:
        entries = [
            WatchlistEntry(
                act_id=str(e["act_id"]),
                doc_number=str(e["doc_number"]),
                title=str(e.get("title") or e["doc_number"]),
                url=str(e["url"]),
                tier=int(e.get("tier", 1)),
                expected_status=str(e.get("expected_status", "in_force")),
                last_sha256=e.get("last_sha256"),
            )
            for e in raw_entries
        ]
    else:
        entries = list(DEFAULT_WATCHLIST)

    checker = WatchlistChecker(entries)
    return checker.check(
        dry_run=bool(payload.get("dry_run", True)),
        fixtures=payload.get("fixtures"),
        checked_at=payload.get("checked_at"),
    )


def dispatch_worker_job(kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    if kind in ("render", "risk_audit", "filing_pack"):
        if kind in ("risk_audit", "filing_pack") and "kind" not in payload:
            payload = {**payload, "kind": kind}
        return execute_render_job(payload)
    if kind in ("ocr_redact", "parse_document"):
        return execute_ocr_redact_job(payload)
    if kind in ("legal_watchlist", "watchlist_check"):
        return execute_watchlist_job(payload)
    raise ValueError(f"Unknown job kind: {kind!r}")


T = TypeVar("T")

WORKER_BUSY_DETAIL = "Worker is busy processing another heavy job; retry shortly."


class WorkerBusyError(Exception):
    """Raised when a heavy job cannot acquire a worker slot before timeout."""


def _parse_positive_int(raw: str | None, default: int) -> int:
    try:
        parsed = int(str(raw).strip()) if raw is not None else default
        return parsed if parsed >= 1 else default
    except (TypeError, ValueError):
        return default


def _parse_positive_float(raw: str | None, default: float) -> float:
    try:
        parsed = float(str(raw).strip()) if raw is not None else default
        return parsed if parsed > 0 else default
    except (TypeError, ValueError):
        return default


class HeavyJobGate:
    """Async semaphore + threadpool executor that serializes heavy CPU/Chromium/OCR jobs.

    Keeps the asyncio event loop responsive so `GET /health` never blocks while a
    heavy job runs in the threadpool, and protects low-RAM (3.2 GiB) hosts from
    concurrent Chromium/Tesseract memory spikes.
    """

    def __init__(
        self,
        *,
        concurrency_limit: int = 1,
        queue_timeout_seconds: float = 45.0,
    ) -> None:
        self.concurrency_limit = max(1, int(concurrency_limit))
        self.queue_timeout_seconds = max(0.001, float(queue_timeout_seconds))
        self._semaphore = asyncio.Semaphore(self.concurrency_limit)
        self.active_heavy_jobs = 0

    async def run(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
        try:
            await asyncio.wait_for(
                self._semaphore.acquire(),
                timeout=self.queue_timeout_seconds,
            )
        except (asyncio.TimeoutError, TimeoutError) as exc:
            raise WorkerBusyError(WORKER_BUSY_DETAIL) from exc

        self.active_heavy_jobs += 1

        # A cancelled request cannot stop a running OS thread. The job owns
        # the slot until it actually finishes, even if its caller goes away.
        async def execute() -> T:
            try:
                return await run_in_threadpool(fn, *args, **kwargs)
            finally:
                self.active_heavy_jobs -= 1
                self._semaphore.release()

        job = asyncio.create_task(execute())
        try:
            return await asyncio.shield(job)
        except asyncio.CancelledError:
            job.add_done_callback(lambda done: None if done.cancelled() else done.exception())
            raise


def _worker_busy_response() -> JSONResponse:
    return JSONResponse(
        {
            "status": "error",
            "code": "worker_busy",
            "detail": WORKER_BUSY_DETAIL,
        },
        status_code=503,
        headers={"Retry-After": "5"},
    )


def create_app(
    *,
    hmac_secret: str | None = None,
    max_concurrency: int | None = None,
    queue_timeout_seconds: float | None = None,
) -> Starlette:
    """Create the Starlette ASGI app for `nobitax-jobs`."""
    queue_manager = JobDrainManager(dispatch_worker_job)
    resolved_concurrency = (
        max(1, int(max_concurrency))
        if max_concurrency is not None
        else _parse_positive_int(os.environ.get("WORKER_MAX_CONCURRENCY"), 1)
    )
    resolved_timeout = (
        max(0.001, float(queue_timeout_seconds))
        if queue_timeout_seconds is not None
        else _parse_positive_float(os.environ.get("WORKER_QUEUE_TIMEOUT_SECONDS"), 45.0)
    )
    heavy_gate = HeavyJobGate(
        concurrency_limit=resolved_concurrency,
        queue_timeout_seconds=resolved_timeout,
    )

    def _auth_check(request: Request, body: bytes) -> JSONResponse | None:
        auth = verify_hmac_request(
            body,
            request.headers.get(SIGNATURE_HEADER),
            secret=hmac_secret,
            timestamp_header=request.headers.get(TIMESTAMP_HEADER),
        )
        if not auth.ok:
            return JSONResponse(
                {"status": "error", "code": auth.code, "detail": auth.detail},
                status_code=auth.status_code,
            )
        return None

    async def health(request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "status": "ok",
                "worker": WORKER_NAME,
                "python": platform.python_version(),
                "concurrency_limit": heavy_gate.concurrency_limit,
                "active_heavy_jobs": heavy_gate.active_heavy_jobs,
                "capabilities": get_worker_capabilities(),
            }
        )

    async def wake(request: Request) -> JSONResponse:
        body = await request.body()
        err = _auth_check(request, body)
        if err is not None:
            return err
        ack = await queue_manager.trigger_wake()
        return JSONResponse(ack, status_code=202)

    async def internal_render(request: Request) -> JSONResponse:
        body = await request.body()
        err = _auth_check(request, body)
        if err is not None:
            return err
        try:
            payload = json.loads(body.decode("utf-8")) if body else {}
        except json.JSONDecodeError:
            return JSONResponse(
                {"status": "error", "code": "invalid_json", "detail": "Request body must be valid JSON."},
                status_code=400,
            )
        try:
            result = await heavy_gate.run(execute_render_job, payload)
            return JSONResponse(result, status_code=200)
        except WorkerBusyError:
            return _worker_busy_response()
        except ValueError as exc:
            msg = str(exc)
            code = "unsupported_method" if "unsupported_method" in msg else "invalid_snapshot"
            return JSONResponse({"status": "error", "code": code, "detail": msg}, status_code=422)

    async def internal_ocr_redact(request: Request) -> JSONResponse:
        body = await request.body()
        err = _auth_check(request, body)
        if err is not None:
            return err
        try:
            payload = json.loads(body.decode("utf-8")) if body else {}
        except json.JSONDecodeError:
            return JSONResponse(
                {"status": "error", "code": "invalid_json", "detail": "Request body must be valid JSON."},
                status_code=400,
            )
        try:
            result = await heavy_gate.run(execute_ocr_redact_job, payload)
            return JSONResponse(result, status_code=200)
        except WorkerBusyError:
            return _worker_busy_response()

    async def internal_watchlist_check(request: Request) -> JSONResponse:
        body = await request.body()
        err = _auth_check(request, body)
        if err is not None:
            return err
        try:
            payload = json.loads(body.decode("utf-8")) if body else {}
        except json.JSONDecodeError:
            return JSONResponse(
                {"status": "error", "code": "invalid_json", "detail": "Request body must be valid JSON."},
                status_code=400,
            )
        try:
            result = await heavy_gate.run(execute_watchlist_job, payload)
            return JSONResponse(result, status_code=200)
        except WorkerBusyError:
            return _worker_busy_response()

    app = Starlette(
        debug=False,
        routes=[
            Route("/health", health, methods=["GET"]),
            Route("/wake", wake, methods=["POST"]),
            Route("/internal/render", internal_render, methods=["POST"]),
            Route("/internal/ocr-redact", internal_ocr_redact, methods=["POST"]),
            Route("/internal/watchlist/check", internal_watchlist_check, methods=["POST"]),
        ],
    )
    app.state.queue_manager = queue_manager
    app.state.heavy_gate = heavy_gate
    return app


app = create_app()


def run_server() -> None:
    host = os.environ.get("WORKER_HOST", "127.0.0.1")
    port = int(os.environ.get("WORKER_PORT", "3101"))
    import uvicorn

    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    run_server()
