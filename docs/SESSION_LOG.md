# Nobitax — Running Session Log

## 2026-12-13 · Kickoff & Pre-Build Clearance (Asia/Ho_Chi_Minh, UTC+07:00)

- **14:43–15:12 ICT:** Researched `anka-ventures-labs/expert-app-sdk`, `moon-ai-vn/moon2-app`, 2025–2026 Vietnam HKD/PIT legislation, and MIT/Apache-2.0 open-source building blocks (`vn-legal-validity`, `googlesky/thue-2026`, `nguyenvansuai/skill-ho-kinh-doanh`, `tndvnn/tncn`, `gidocs-claude`, `pyhtkk`).
- **15:14–16:45 ICT:**
  - Neon authored locked copy pack `docs/design/nobi-copy-pack.md` (v0.1 → v0.4).
  - Claude Fable 5.2 authored `docs/ARCHITECTURE_PLAN.md` and `docs/PRODUCT_AND_TOOLS.md` (v0.1 → v0.2: 48 invariants, 54 fixtures, 16 tools, 12 skills).
  - Codex Astra (`gpt-6.3-astra`) reviewed R1 (`HOLD`, 6 P1s) and R2 (**`SHIP`**, all 6 P1s closed).
  - Claude Opus 5.5 built interactive mockup suite `docs/design/nobitax-mockups.html` (R1 → R2: Moon-exact liquid-glass burger drawer, `+` composer menu, pre-pay intake gate, public MST lookup, v0.4 non-liability consent; 0 JS errors, 0 WCAG AA failures across 6 variants).
  - Renamed T3 Code project to `nobitax` (yellow `glasses` icon) and updated `README.md`.
- **17:37 ICT — Build Start & Asus Ubuntu Dev Server Discovery:**
  - Owner gave go to start build, set 90-minute advancing sweep, target autonomous real-user E2E walkthrough, and use local Asus Ubuntu box (`anka-asus-ci`, `192.168.1.21` / Tailscale `100.70.91.72`) as $0 dev server instead of Vercel/Supabase first.
  - Quota telemetry (17:37 ICT / 10:37 UTC, source `~/.t3/caches/*.json`):
    - `antigravity` Gemini: 5h `4.7%` used (resets 22:17 ICT), Weekly `22.6%` used (resets Dec 19) → ample headroom for Neon engineering builds.
    - `claudeAgent`: Weekly `65%` used (resets Dec 19) → solid headroom for Opus UI/UX builds.
    - `codex`: Weekly `69%` used (resets Dec 19; 1 banked reset — never redeem) → solid headroom for Sol cross-family reviews.
    - Local Mac `/` free disk: `8.4 GiB` (tight — keep worktrees lean and run heavy DB/worker/builds on `anka-asus-ci` with `299 GiB` free!).
  - Upgraded `docs/design/nobi-copy-pack.md` → **v0.5** (`2026-12-v4`, locked Opus R2 strings, ≤40u Atum field aliases, commerce-free checklist copy) and replaced `assets/icon.svg` with the navy round-glasses emblem.
  - Created `docs/BACKLOG.md` and `docs/SESSION_LOG.md`.
- **19:10 ICT — Final Pre-Deploy Sol R2 Hardening Closure (`t3/close-sol-r2-hardening`):**
  - Added idempotent PG17 migration `database/migrations/006_sol_r2_hardening.sql` (monotonic `payos_order_code_seq`, PG-backed commerce/entitlements/webhooks/deliverable workflow tables, scoped `UNIQUE(account_id, surface, request_key)` on `turns` / `starter_message_reservations` / `paid_message_reservations`, `adult_consent_epoch`, and `outbox_deliveries` `'sending'` state).
  - Backed `src/lib/commerce/{store,ledger,service}.ts` and `src/lib/deliverables/{store,workflow}.ts` on PostgreSQL 17 (sharing `withAccountLock` `AsyncLocalStorage<PoolClient>` transactions for atomic paid debits), failed closed on unset `PAYOS_CHECKSUM_KEY` (`503 payos_unconfigured`) and `.xlsx` rendering without Python worker, aligned `NOBITAX_WORKER_URL`/`WORKER_URL` + `NOBITAX_WORKER_HMAC_SECRET`, and closed all remaining R1/R2 P0/P1/P2 contract edges with 55/55 green Vitest tests (`tests/sol-r2-hardening.test.ts`).
