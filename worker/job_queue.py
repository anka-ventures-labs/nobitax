"""Non-blocking job queue & lift-out Postgres adapter for `nobitax-jobs`.

Design contract (ARCHITECTURE_PLAN §7.3):
- Lift-out boundary: database polling lives solely in this module.
- Heavy jobs (workbook/HTML/PDF rendering, OCR, watchlist checks) execute
  one at a time via a lock to keep RSS low on 3.2 GiB RAM hosts.
- `POST /wake` triggers a non-blocking drain and returns immediately.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

logger = logging.getLogger("nobitax.worker.job_queue")


def detect_postgres_capability() -> bool:
    """Return True if a Postgres driver (`psycopg`) is installed and DATABASE_URL is set."""
    has_driver = importlib.util.find_spec("psycopg") is not None
    return has_driver and bool(os.environ.get("DATABASE_URL"))


@dataclass
class QueuedJob:
    job_id: str
    kind: str
    payload: dict[str, Any]
    status: str = "pending"
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    completed_at: str | None = None


class JobDrainManager:
    """Manages local + optional Postgres (`nobitax_jobs`) pending job drains."""

    def __init__(self, handler: Callable[[str, dict[str, Any]], dict[str, Any]]) -> None:
        self._handler = handler
        self._jobs: list[QueuedJob] = []
        self._drain_lock = asyncio.Lock()
        self._active_task: asyncio.Task[dict[str, int]] | None = None
        self.last_wake_at: str | None = None
        self.total_processed: int = 0
        self.total_failed: int = 0

    def enqueue_local(self, job_id: str, kind: str, payload: dict[str, Any]) -> QueuedJob:
        job = QueuedJob(job_id=job_id, kind=kind, payload=payload)
        self._jobs.append(job)
        return job

    def pending_count(self) -> int:
        return sum(1 for j in self._jobs if j.status == "pending")

    def get_job(self, job_id: str) -> QueuedJob | None:
        for j in self._jobs:
            if j.job_id == job_id:
                return j
        return None

    async def trigger_wake(self) -> dict[str, Any]:
        """Schedule a non-blocking drain if one is not already running."""
        self.last_wake_at = datetime.now(timezone.utc).isoformat()
        already_running = self._active_task is not None and not self._active_task.done()
        if not already_running:
            self._active_task = asyncio.create_task(self.drain_pending())
        return {
            "status": "accepted",
            "queued_drain": not already_running,
            "already_draining": already_running,
            "pending_local_jobs": self.pending_count(),
            "postgres_queue_enabled": detect_postgres_capability(),
            "wake_at": self.last_wake_at,
        }

    async def wait_until_idle(self, timeout: float = 10.0) -> None:
        if self._active_task is not None and not self._active_task.done():
            await asyncio.wait_for(self._active_task, timeout=timeout)

    async def drain_pending(self) -> dict[str, int]:
        """Drain all pending local (and optional Postgres) jobs sequentially."""
        async with self._drain_lock:
            processed = 0
            failed = 0

            # 1. Drain in-memory queue (dev/test & internal handoffs)
            for job in list(self._jobs):
                if job.status != "pending":
                    continue
                job.status = "running"
                try:
                    result = await asyncio.to_thread(self._handler, job.kind, job.payload)
                    job.result = result
                    job.status = "completed"
                    job.completed_at = datetime.now(timezone.utc).isoformat()
                    processed += 1
                    self.total_processed += 1
                except Exception as exc:
                    job.error = str(exc)
                    job.status = "failed"
                    job.completed_at = datetime.now(timezone.utc).isoformat()
                    failed += 1
                    self.total_failed += 1
                    logger.warning("Job failed job_id=%s kind=%s error=%s", job.job_id, job.kind, type(exc).__name__)

            # 2. Optional Postgres `nobitax_jobs.job` queue poll (only if driver + DSN present)
            if detect_postgres_capability():
                pg_processed, pg_failed = await asyncio.to_thread(self._drain_postgres_sync)
                processed += pg_processed
                failed += pg_failed

            return {"processed": processed, "failed": failed}

    def _drain_postgres_sync(self) -> tuple[int, int]:
        """Best-effort poll of `nobitax_jobs.job` table when Postgres is configured."""
        dsn = os.environ.get("DATABASE_URL")
        if not dsn:
            return 0, 0
        try:
            import psycopg  # type: ignore[import-not-found]
        except Exception:
            return 0, 0

        processed = 0
        failed = 0
        try:
            with psycopg.connect(dsn, connect_timeout=3) as conn:
                with conn.cursor() as cur:
                    # Check cleanly whether pg-boss / nobitax_jobs table exists yet
                    cur.execute("SELECT to_regclass('nobitax_jobs.job')")
                    reg = cur.fetchone()
                    if not reg or reg[0] is None:
                        return 0, 0

                    while True:
                        cur.execute(
                            """
                            WITH next_job AS (
                                SELECT id, name, data
                                FROM nobitax_jobs.job
                                WHERE state = 'created'
                                ORDER BY priority DESC, createdon ASC
                                FOR UPDATE SKIP LOCKED
                                LIMIT 1
                            )
                            UPDATE nobitax_jobs.job j
                            SET state = 'active', startedon = now()
                            FROM next_job
                            WHERE j.id = next_job.id
                            RETURNING j.id::text, next_job.name, next_job.data
                            """
                        )
                        row = cur.fetchone()
                        conn.commit()
                        if row is None:
                            break
                        job_id, job_name, job_data = row
                        payload = job_data if isinstance(job_data, dict) else json.loads(job_data or "{}")
                        try:
                            out = self._handler(str(job_name), payload)
                            cur.execute(
                                "UPDATE nobitax_jobs.job SET state = 'completed', completedon = now(), output = %s::jsonb WHERE id::text = %s",
                                (json.dumps(out, ensure_ascii=False), job_id),
                            )
                            conn.commit()
                            processed += 1
                            self.total_processed += 1
                        except Exception as exc:
                            cur.execute(
                                "UPDATE nobitax_jobs.job SET state = 'failed', completedon = now(), output = %s::jsonb WHERE id::text = %s",
                                (json.dumps({"error": str(exc)}, ensure_ascii=False), job_id),
                            )
                            conn.commit()
                            failed += 1
                            self.total_failed += 1
        except Exception as exc:
            logger.warning("Postgres queue poll skipped: %s", type(exc).__name__)
        return processed, failed
