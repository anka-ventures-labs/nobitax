# Nobitax (`notax`) — Programme Backlog & Owner Requests Ledger

**Last updated:** 2026-12-21 13:16 Asia/Ho_Chi_Minh (`2026-12-21T06:16:00Z`)
**Authoritative specs:** `docs/ARCHITECTURE_PLAN.md` (v0.2, Astra R2 `SHIP`), `docs/PRODUCT_AND_TOOLS.md` (v0.2, Astra R2 `SHIP`), `docs/design/nobi-copy-pack.md` (v0.6), `docs/design/nobitax-mockups.html` (Opus R2).
**Dev/Launch environment (zero cloud spend):** Asus Ubuntu box on LAN (`anka-asus-ci` / `192.168.1.21` / Tailscale `http://100.70.91.72:3100`) — **LIVE** (PG17 `:55433` + Next.js `:3100` + Python worker `:3101`, `$0.00` cloud spend); public launch target: `https://nobitax.atumplatform.com` via Cloudflare Tunnel.
**Sweep schedule ID:** `scheduled-task:command:mcp:12a94fe2-159b-4f7f-af1e-447555084590:schedule-task:nobitax-90m-launch-sweep-20261221` (paused — L1–L5 engineering & live Asus verification complete; awaiting owner credentials EXT-1..3 & legal gates AG-1..AG-6)

---

## Open Owner Requests Ledger

Every owner request is recorded the same turn it is made, in the owner's words, with true state (`live` / `built-not-live` / `partly built` / `not started` / `declined`).

| ID | Date | Owner request (verbatim / intent) | True state | Waits on / Evidence |
| --- | --- | --- | --- | --- |
| OR-01 | 2026-12-13 | Rename repo/project to `nobitax` | **partly built** (T3 project title, icon, README, docs renamed; OS folder `/Users/nmmacmini/.t3/projects/notax` kept during active thread so CWD stays valid; GitHub repo not created yet) | Owner go for GitHub repo creation / post-session folder move |
| OR-02 | 2026-12-13 | Full pre-build architecture (Fable), Astra review, full interactive mockups (Opus) with soft Nobita palette, glasses motif, Moon-exact chat/liquid-glass layout, privacy parity, entity vault, evidence-gated rigor, pre-pay intake, MST/web search, non-liability consent | **live** (implemented & live on `http://100.70.91.72:3100`, verified via Playwright real-user walkthrough) | — |
| OR-03 | 2026-12-13 | "ok let's start the build. Follow the playbook, set the 90min advancing sweep too." | **live** (Phases 1–5 built, Sol R1–R3 findings closed, deployed on `anka-asus-ci`, 55/55 Vitest + 35/35 pytest + 14/14 E2E green; 90m sweep ran and paused on completion) | — |
| OR-04 | 2026-12-13 | "Target is an actual run through without me (you or a subagent can drive) as if a real user." | **live** (autonomous Playwright real-user E2E walkthrough passed **14/14 steps**, 0 page errors, 0 server 5xx, 10 full-page screenshots, live Python worker 3-sheet 55-formula `.xlsx` verified) | — |
| OR-05 | 2026-12-13 | "To save cost, see if we can use the asus ubuntu box on local network as dev server instead of vercel and supabase first" | **live** (`anka-asus-ci`: PG17 `:55433` + Next.js `:3100` + Python worker `:3101` + vault `mode 700` live & strict healthcheck green, `$0.00` cloud spend, `moonvn` `:55432` untouched) | — |
| OR-06 | 2026-12-13 | "i think we should take a look at deliverable templates when we have them" | **live** (4 static samples in `docs/samples/` rendered earlier + live worker-generated `risk_audit` & `filing_pack` HTML/XLSX/ICS verified on `http://100.70.91.72:3100`) | Owner feedback on deliverable templates |
| OR-07 | 2026-12-21 | Public launch on Asus box + Cloudflare Tunnel (`nobitax.atumplatform.com`) with Moon-parity Google OAuth + Email/Password signup/signin/reset/verify, consent, real PayOS payments + reconciler, and Asus prod hardening | **live** (PR #1 merged to `main`; `https://nobitax.atumplatform.com` live via Cloudflare Tunnel + explicit Cloudflare Cache Bypass Rule `39ced547418b456d8f8b25d5e13f406b`, standalone verified Google OAuth `nobitax-prod`, live PayOS MBBank webhook confirmed, live Resend email `Nobitax <nobitax@atumplatform.com>`, `dev-login`/`dev-confirm` 403, `127.0.0.1:3100` loopback-only, reboot watchdog + 5 crons + backup verified) | — |
| OR-08 | 2026-12-21 | "go for public launch - account pass and lawyer pass defer to after i get a few beta users" | **live** (PR #2 `605837b` merged & deployed to `https://nobitax.atumplatform.com`; `/chinh-sach/*` live with CÔNG TY TNHH ANKA VENTURES VIETNAM production copy + `2026-12-v5` consent versioning; Cloudflare Cache Bypass Rule live; accountant pass `AG-2`/`AG-4` and lawyer pass `AG-1`/`AG-3` deferred post-beta; `AG-5` `NOBITAX_ENABLE_TAX_RESCUE=0` kept locked off) | — |
| OR-09 | 2026-12-21 | "also i think desktop layout is off - sidebar is collapsed by default for example? Look at how Moon does it, do it exactly like that" | **live** (PR #2 `605837b` merged & deployed live: Moon-parity docked `264px` navy sidebar at `>=1024px`, open by default, aligned top bar/composer/dropdown/toast) | — |
| OR-10 | 2026-12-21 | "i want to wire nobitax into atum the exactly same way we do moon or andy. What do we do on nobitax side" → "go, finish the nobitax side until we're ready and then I'll get on an Atum session and finish the integration on the atum side" | **built-not-live** (Slices A1–A4 assembled on `feat/atum-platform-integration` + Codex Astra 6.3 `VERDICT: SHIP fa71334`, 15/15 test files / 126/126 tests + PG17 `001..012` idempotency verified; all Atum lanes dormant-by-default until Atum-side registration credentials are configured) | PR #3 CI merge + Asus deploy (`012` migration + cron update) + Atum-side registration session |

---

## Remaining Work Backlog (Ordered Vertical Slices)

### Slice 0 — Foundation, Copy v0.5 Lock & Asus Dev Server
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| B0.1 | Commit pre-build blueprint, copy v0.5, navy glasses `assets/icon.svg`, backlog & session log on `main` | Coordinator (Neon) | `done` (`edb2ac1`) | — |
| B0.2 | Register 90-minute advancing sweep via `schedule_task` bound to this thread | Coordinator (Neon) | `done` | — |
| B0.3 | Bootstrap zero-cost dev environment on `anka-asus-ci` (`~/services/nobitax`: Postgres 17 `:55433` + local private vault storage + healthcheck) | Neon (engineering) | `done` (`520e05f`, live on `anka-asus-ci:55433`, `pg_trgm` + `pgcrypto`, ~27 MiB RSS) | — |

### Phase 1 — Scaffold, Auth, Consent, Self-Only Entity Vault, Shared Turn Executor & Privacy Rights (F1.1, F1.2, F1.4)
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| B1.1 | Next.js 15 + TypeScript + Tailwind + `@anka-ventures/expert-*` pinned scaffold, Postgres migrations (accounts, Atum links/epochs, baseline+scoped consent registries `2026-12-v4`, self-only tax entities, turns/claims/replay, privacy rights requests, vault/checklist tables), local dev auth + Moon-exact `/atum/lien-ket` contract | Neon (engineering) | `built-not-live` (`bf86923`, 21/21 tests, 27 routes built) | Sol R1 review (`B1.4`) + Asus deploy (`B5.1`) |
| B1.2 | Shared private-verified turn executor (`openTurn` + completion-only execution + saved-reply replay + 5 starter messages reservation + Atum Bot API adapter + commerce-free guard) + `/api/privacy/*` withdrawal, export & erasure endpoints + contract fixtures `F1.1-01..08`, `F1.2-01..07`, `F1.4-01..03,08,11` | Neon (engineering) | `built-not-live` (`bf86923`, merged with B1.1) | Sol R1 review (`B1.4`) |
| B1.3 | Moon-exact UI/UX shell & Phase 1 screens from approved `nobitax-mockups.html`: liquid-glass floating `☰` drawer & Active Entity Pill, `+` composer popover, `"Bắt đầu bằng"` starter chips, Auth/Atum Link, Hard Consent Gate (VI/EN `2026-12-v4`), 3-step self-only Entity Onboarding, Vault `/kho-ho-so`, `/profile/privacy` & 4 `/chinh-sach/[slug]` pages | Opus (UI/UX) | `built-not-live` (merged `main` `cc2eaa5`, 39 files, typecheck/lint/build/smoke/screenshots green) | Sol review + Phase 3/4 UI wiring (`B3.2`/`B4.3`) |
| B1.4 | Cross-family Sol review (`gpt-6.2-sol`, high) + assembly + CI-parity local check for Phase 1 | Coordinator + Sol | `done` (Sol R1 `HOLD` → R1 fix `cde0744` + R2 hardening `6f16578`, all 9 R1 findings closed) | — |

### Phase 2 — Deterministic Tax & Penalty Engines + Curated Legal Corpus & Verifier (F1.3, F1.6)
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| B2.1 | Graft & audit `googlesky/thue-2026` into pure versioned TS engine (`packages/tax-engine`): 2025 vs 2026 PIT, HKD 1B/3B `% revenue` vs `15% profit` break-even + Decree 398/2026 PIT relief, rental, Decree 125/310/291 penalty bands + `0.03%/day` interest, `.ics` deadline calendar, signed rule manifest (`F1.6-03..06`, `G01..G20` deterministic tests) | Neon (engineering) | `built-not-live` (merged `main`, 30/30 Vitest passing) | Wire into APIs (`B2.3`) + Sol review |
| B2.2 | Curated 2025–2026 legal corpus + `vn-legal-validity` lean Postgres projection + atomic `active_version` pointer + typed Claim IDs + zero-LLM `afterWriter` numeric/date/citation/disclaimer verifier + PII-scrubbed `web_search` / `lookup_public_business_tax_id` host action (`F1.3-01..09`) | Neon (engineering) | `built-not-live` (merged `main`, 11/11 Vitest passing) | Wire into APIs (`B2.3`) + Sol review |
| B2.3 | LC2 writer pipeline (`Jev` + `openai/gpt-6-luna` high/adaptive + `openai/gpt-6.1-terra` candidate + `google/gemini-3.8-flash` localizer + offline deterministic mode) + 16 callable tools + 12 compiled Markdown skills + Risk/Checklist/Commerce/PayOS/Deliverables APIs wired to `@nobitax/tax-engine`, `@nobitax/legal-core`, and `worker/` | Neon (engineering) | `built-not-live` (merged `main` `ced323c`, 35/35 Vitest, 36 routes) | Sol P0/P1 fix pass (`B1.4-fix`) + Sol R2 |
| B2.4 | Cross-family Sol P0/P1 hardening (`B1.4-fix`, vendored `vendor/sdk/*.tgz`, PG-backed commerce/deliverables, fail-closed PayOS & `.xlsx`, Sol R2 closures) | Neon + Sol | `done` (`6f16578`, 55/55 Vitest, 44/44 Next.js pages built) | Verified in Sol R3 (`B4.4`) |

### Phase 3 — Document Intake, Guided Retrieval, Gap Detector & 14-Category Risk Engine (F1.4, F1.5, F1.6)
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| B3.1 | Direct upload vault (scoped `sensitive_doc_processing` consent gate), deterministic parsers (VN e-invoice XML, Shopee/TikTok/MISA/bank CSV/XLSX, local worker OCR with `[?]` flagging & PII masking), Case Evidence Checklist + Gap Detector + 14-category Risk Check Engine (`R01..R14`, 4-rule free snapshot, never-green incomplete rule, person-year aggregation) | Neon (engineering) | `built-not-live` (merged `main` `ced323c`) | Sol R2 |
| B3.2 | UI/UX for Upload Panel (`/tai-lieu` wired live to `/api/checklist`), Guided Retrieval Cards, Case Evidence Checklist (`[?]` inline confirm + zero-activity button), Traffic-Light Risk Scorecard (`/rui-ro` wired live to `/api/risk/snapshot` & `/api/risk/audit`), Public MST Confirmation Card (`/api/lookup/business`), and Offer/PayOS/Deliverables Viewer (`/goi-ho-so`, `/kho-ho-so` & `/ho-so/[id]` + Pre-Export Modal) | Opus (UI/UX) | `built-not-live` (merged `main`, typecheck/lint/build/live-API smoke green) | Sol R2 `SHIP` + Asus live deploy (`B5.1`) |
| B3.3 | Cross-family Sol review + assembly for Phase 3–4 (combined with B4.4 in Sol R3 ceiling verification on `6f16578`) | Coordinator + Sol | `done` (all 7 Sol R3 P1s closed in `786adf3`, verified on live PG17 & Asus deploy) | — |

### Phase 4 — Pre-Pay Intake Gate, Commerce/PayOS (Dev Mock + Real Webhook) & Durable Anchor Deliverables (`risk_audit` + `filing_pack`)
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| B4.1 | `@anka-ventures/expert-commerce` + Moon `pricing-v2` first-time discount ledger (`70k` unlock / `70k→150k` 40-msg / `350k` 30-day pass / `190k` `risk_audit` / `390k` `filing_pack` / `tax_rescue` `sellable=false`), server-side `evidence_incomplete` pre-pay refusal (`F1.5-09`), PayOS webhook + dev test-checkout toggle | Neon (engineering) | `built-not-live` (merged `main` `ced323c`) | Sol R2 |
| B4.2 | `@anka-ventures/expert-workflows` durable `nobitax-jobs` worker (`worker/**` on Asus `:3101`): `risk_audit` PDF/HTML + 30-day plan + `.ics`, `filing_pack` S1a/S2a-HKD `.xlsx` (live formulas) + method comparison + eTax Mobile field guide, local OCR/PII redaction, legal watchlist updater (`F1.5-06..12`) | Neon (engineering) | `built-not-live` (merged `main` `1e7ceb2`, 35/35 pytest + 12/12 real Excel formula recalculation) | Asus deploy (`B5.1`) + Sol review |
| B4.3 | UI/UX for Offer Catalog, Pre-Pay Intake Gate toggle, PayOS VietQR Sheet, Message Packs Store, Deliverable Progress & Viewer Pages, and Pre-Export Draft Confirmation Modal | Opus (UI/UX) | `built-not-live` (merged `main` with B3.2) | Sol R2 `SHIP` + Asus live deploy (`B5.1`) |
| B4.4 | Cross-family Sol R3 final verification (`gpt-6.2-sol`, high, 3-round ceiling) on merged full stack (`6f16578`) | Coordinator + Sol | `done` (`786adf3` closed all 7 Sol R3 P1s; 55/55 Vitest + 35/35 pytest + live Asus PG17/worker verified) | — |

### Phase 5 — Live Asus Dev Deployment & Autonomous Real-User E2E Walkthrough (OR-04, OR-05)
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| B5.1 | Deploy full Nobitax app + Postgres + `nobitax-jobs` worker on `anka-asus-ci` (`http://100.70.91.72:3100`) and verify health + zero cloud spend | Coordinator (Neon) | `done` (`ff59638`, live PG17 `:55433` migrations 001–006 + web `:3100` + worker `:3101` + second-redeploy PID stop/restart verified + `healthcheck.sh --strict` green, `$0.00` spend) | — |
| B5.2 | Autonomous Real-User E2E Walkthrough (Playwright driving the live Asus server as a real HKD + Multi-Income user: signup → `2026-12-v4` consent → 3-step self-only Entity Vault onboarding → starter msgs + law citation + MST lookup → guided upload + 4/4 live checklist → 4-rule snapshot → pre-pay 422 gate → `risk_audit` + `filing_pack` purchase & live Python worker `.xlsx` download + Pre-Export Modal + PKZIP/55-formula inspection → Moon pricing-v2 → 2nd entity isolation → privacy rights & 4 policy pages) | Coordinator + Playwright E2E | `done` (**14/14 steps passed**, 0 page errors, 0 server 5xx, 10 screenshots; caught & fixed 3 real integration bugs: HTTP LAN `Secure` cookie, TS↔Python worker snapshot schema, RFC 5987 Vietnamese filename download 500) | — |

### Phase 6 — Public Launch on Asus + Cloudflare Tunnel (`nobitax.atumplatform.com`, OR-07)
| ID | Outcome | Owner | State | Waits on |
| --- | --- | --- | --- | --- |
| L1 | Self-hosted Public Auth backend (`better-auth` on Asus PG17 `:55433`, migration `009`, Google OAuth PKCE + Email/Password + Reset + Email Verification via Resend + Account Linking + Rate Limits + `accounts` bridge + Atum session coexistence + privacy erasure purge + locked VI/EN auth copy) | Neon (engineering & copy) | `done` (`135b2ea`, Astra `SHIP` `8f715a4`, live on Asus dev) | Public `.env.prod` Google OAuth + Resend keys (`EXT-1..3`) |
| L2 | Real PayOS SDK integration (`@payos/node` + `qrcode`, migration `010`/`011` + `error_logs`, real VietQR + `checkoutUrl` + bank info, code `231` recovery, webhook `GET` liveness + delivery-first incident logging, `POST /api/commerce/claim`, `/api/cron/purchase-reconcile`, `/admin` incident surfacing) | Neon (engineering) | `done` (`5591202`, Astra `SHIP` `8f715a4`, live on Asus dev) | Public `.env.prod` PayOS merchant keys + webhook URL (`EXT-2`) |
| L3 | Asus Production Hardening + Worker `concurrency=1` + Crons + Cloudflare Tunnel (`worker/server.py` single-slot heavy-job lock, `/api/cron/{privacy-retention,atum-outbox,llm-spend-watchdog}`, `infra/asus/deploy-prod.sh`, systemd/cron installer, nightly backup, `cloudflared` ingress & cache docs, `.env.example`) | Neon (engineering) | `done` (`0361726`, Astra `SHIP` `8f715a4`, live on Asus dev) | Public `cloudflared` ingress + `install-systemd-and-crons.sh` (`EXT-3`) |
| L4 | Moon-Parity Public Auth & Live PayOS UI (`/login`, `/reset-password`, `/xac-nhan-email`, upgraded `SignInCard`/`EntryFlow`/`ProfileScreen` Google link & password change, upgraded `PayosSheet` with real QR + bank copy + "Tôi đã chuyển khoản" claim button, using locked Neon copy verbatim) | Opus (UI/UX) | `done` (`bfa4ce3`, Astra `SHIP` `8f715a4`, live on Asus dev) | — |
| L5 | Assembly, full local CI-parity checks, single-pass Codex Astra 6.3 review-and-fix (`SHIP`), Asus deploy & E2E verification | Coordinator + Astra | `done` (`8f715a4`, 90/90 Vitest, 44/44 pytest, 60/60 Next.js build, 17/17 live Asus E2E PASS) | PR merge + owner live cutover (`EXT-1..3`, `AG-1..AG-6`) |

### Parked / Activation-Gated (Explicitly Deferred Post-Beta by Owner on 2026-12-21)
| ID | Gate | Status |
| --- | --- | --- |
| AG-1, AG-3 | Lawyer pass: Law 91/2025 cross-border transfer impact assessment (60 days from first transfer) + VN counsel Art. 40(5) written opinion | `deferred-post-beta` (owner authorized public launch now; schedule after initial beta users arrive) |
| AG-2, AG-4 | Accountant pass: tax-practitioner sign-off on 2025–2026 statutory manifest promotion & sample S1a/S2a-HKD / PIT workbooks | `deferred-post-beta` (owner authorized public launch now; schedule after initial beta users arrive) |
| AG-5 | `tax_rescue` (`NOBITAX_ENABLE_TAX_RESCUE=1`) commercial activation | `parked` (kept safely locked off at `0` in `.env.prod`) |
| AG-6 | Trademark / brand clearance | `deferred-post-beta` |
| EXT-1..3 | Owner credentials for live cutover: Google Cloud OAuth (`nobitax-prod`), PayOS live merchant keys + webhook URL, Resend API key + Cloudflare Tunnel DNS & Cache Rule (`nobitax.atumplatform.com`) | `done` (all live and verified in `anka-asus-ci:~/services/nobitax/.env.prod`) |
