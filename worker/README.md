# `nobitax-jobs` — Nobitax Python Worker (`worker/`)

Lightweight, low-RAM Python 3.11+ / 3.14 worker service for Nobitax artifact rendering, local OCR/PII redaction, and official-portal legal watchlist checks. Designed to run cleanly on `anka-asus-ci` (`127.0.0.1:${WORKER_PORT:-3101}`) via `infra/asus/deploy-dev.sh` and standalone locally.

## Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | Public (loopback) | Returns `{ status: "ok", worker: "nobitax-jobs", python, capabilities }` |
| `POST /wake` | HMAC-SHA256 (`X-Nobitax-Signature`) | Triggers non-blocking drain of pending local / Postgres `nobitax_jobs` work (`202 Accepted`) |
| `POST /internal/render` | HMAC-SHA256 (`X-Nobitax-Signature`) | Renders frozen `risk_audit` (HTML/PDF + `.ics` + optional penalty `.xlsx`) or `filing_pack` (S1a/S2a-HKD or PIT `.xlsx` + HTML/PDF guide) |
| `POST /internal/ocr-redact` | HMAC-SHA256 (`X-Nobitax-Signature`) | Local OCR extraction & deterministic Vietnamese PII masking; fails closed with `refused_unredactable` |
| `POST /internal/watchlist/check` | HMAC-SHA256 (`X-Nobitax-Signature`) | Official-portal legal watchlist checker (`vbpl.vn`, `chinhphu.vn`, `mof.gov.vn`, `gdt.gov.vn` only; stages changes for L1 review, never auto-promotes) |

## Environment Variables

- `WORKER_HOST` (default: `127.0.0.1`)
- `WORKER_PORT` (default: `3101`)
- `NOBITAX_WORKER_HMAC_SECRET` (required for all signed `POST` routes; fail-closed if unset)
- `DATABASE_URL` (optional; enables Postgres `nobitax_jobs.job` polling when `psycopg` is installed)

## Local Run & Tests

```bash
cd worker
uv sync
uvicorn main:app --host 127.0.0.1 --port 3101
# Run test suite:
pytest -v
```
