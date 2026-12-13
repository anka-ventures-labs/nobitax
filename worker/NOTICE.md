# Third-Party Notices & Attributions (`worker/` — `nobitax-jobs`)

This service adopts and adapts patterns from the following open-source projects and libraries, strictly preserving their licenses and attribution notices.

## Adapted Open-Source Tax & Legal Projects

1. **`nguyenvansuai/skill-ho-kinh-doanh`** — MIT License
   - Upstream repository: https://github.com/nguyenvansuai/skill-ho-kinh-doanh
   - Adapted elements:
     - Vietnamese household business revenue ledger structure for `S1a-HKD` and `S2a-HKD` under Circular `152/2025/TT-BTC` (inspired by `skills/ghi-so-hkd/scripts/tao_so_doanh_thu.py`).
     - Deterministic `.ics` tax deadline calendar layout (inspired by `skills/lich-thue-hkd/scripts/tao_lich_thue.py`).
     - The `[?]` unreadable-digit confirmation principle (`shared/nguyen-tac-chung.md`) — unreadable digits are never guessed.
   - Nobitax changes: pure engine-fed serializers (zero tax arithmetic invented inside serializers; live Excel formulas verified against engine totals; frozen deterministic UIDs/timestamps; Nobitax draft watermark and admin-only `[CẦN BẠN ĐIỀN]` cell policy).

2. **`tndvnn/tncn`** — MIT License
   - Upstream repository: https://github.com/tndvnn/tncn
   - Adapted elements:
     - Official Vietnamese government portal allowlist (`vbpl.vn`, `chinhphu.vn`, `mof.gov.vn`, `gdt.gov.vn`) and SEO legal blog blacklist (`thuvienphapluat.vn`, `luatvietnam.vn`, etc.) for automated legal update monitoring (inspired by `agent/quet_luat_moi.py` and `references/quy-trinh-tu-cap-nhat-luat.md`).
   - Nobitax changes: strict host/subdomain enforcement (rejecting spoofed hosts and redirects to non-official domains), dry-run/fixture-testable architecture, and signed-manifest L1 review staging (never auto-promoting rule changes).

## Runtime & Test Dependencies

- **`openpyxl`** — MIT License (Excel `.xlsx` workbook generation with live formulas)
- **`starlette`** — BSD-3-Clause License (lightweight ASGI web framework)
- **`uvicorn`** — BSD-3-Clause License (ASGI server)
- **`pytest`** — MIT License (automated test suite)
- **`httpx`** — BSD-3-Clause License (ASGI test client)
- Optional local capabilities (detected dynamically if installed on the host, not required for startup):
  - **`weasyprint`** (BSD-3-Clause) or headless Chromium for HTML-to-PDF conversion
  - **`tesseract` / `pytesseract`** (Apache-2.0) for local OCR on scanned images
  - **`psycopg`** (LGPL-3.0) for PostgreSQL `nobitax_jobs` queue polling
