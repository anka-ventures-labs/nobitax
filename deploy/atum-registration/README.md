# Nobitax Atum Surface Registration & Cutover Guide

`surface.json` declares Nobitax's Atum side-panel menu, composer actions,
non-commerce iOS reader routes, and starter chips for Atum operator review.
Atum owns the immutable app registration version and approval digest; Nobitax's
Look Pack (`docs/atum-look-pack/nobitax.submission.json`) follows Atum's
independent look-pack publication flow.

## Surface Routes

| Placement | Desktop / Web destination | Negotiated iOS non-commerce destination |
| --- | --- | --- |
| Chat (panel menu) | `chat` · `/chat` | `chat-reader` · `/chat?embedded=1&commerceFree=1` |
| Kho hồ sơ (panel menu + composer) | `vault` · `/kho-ho-so` | `vault-reader` · `/kho-ho-so?embedded=1&commerceFree=1` |
| Rủi ro (panel menu + composer) | `risk` · `/rui-ro` | `risk-reader` · `/rui-ro?embedded=1&commerceFree=1` |

Starter chips (`starter_vault` → `Kho hồ sơ`, `starter_risk` → `Kiểm tra nhanh`)
navigate directly to their non-commerce reader routes without sending a model
turn. Dismissible chat chips require an active private bot binding and use the
authenticated `chip_dismiss` webhook event.

## Paired Deployment Manifests

All Atum integration lanes ship **dormant by default** (`enabled: false`):

- `deploy/atum-registration/surface.json` — Surface menu, composer actions, and iOS reader route IDs.
- `deploy/atum-turn-provider.json` — Specialist turn provider (`@atum/protocol@0.7.18`, `atum.turn-memory/1`, `atum.turn-advisory/1`, `atum.turn-room/1`, `atum.turn-room/2`).
- `deploy/atum-account-claims.json` — Account Claims (`atum.claims/2`) & Ed25519 lifecycle (`atum.app-lifecycle/2`, `/api/atum/link-events`, return URI `https://nobitax.atumplatform.com/atum/lien-ket/hoan-tat`).
- `deploy/atum-app-launch.json` — App Launch v1 (`/atum/launch`) & Panel Launch v2 (`/atum/launch/panel`) redemption and revocation ledger.

## Cutover Sequence (Atum Session)

1. **Apply DB Migration 012** (`database/migrations/012_atum_platform_integration.sql`)
   on production PostgreSQL and verify `atum_bot_queue`, `atum_bot_welcome_throttle`,
   `atum_bot_login_nonces`, `atum_identity_links`, `atum_lifecycle_events`,
   `atum_launch_redemptions`, and `atum_group_reply_cache`.
   Every later release also needs all pending migrations before its app build: `014` and `015`
   add columns that the bot queue and declared facts write to.
2. **Provision Independent Secrets on Nobitax Runtime** (never copy into git or logs):
   - `ATUM_BOT_TOKEN`, `ATUM_BOT_ID`, `ATUM_BOT_REGISTRATION_ID`
   - `ATUM_WEBHOOK_SECRET` (independent `setWebhook.secret_token`)
   - `ATUM_LOGIN_LINK_SECRET` (>= 32-byte random HMAC secret)
   - `ATUM_PLATFORM_ISSUER=https://api.atumplatform.com` (must match Atum production `ATUM_APP_LAUNCH_ISSUER_ORIGIN`)
   - `ATUM_BOT_API_BASE_URL=https://api.atumplatform.com`
   - `ATUM_BOT_FILE_BASE_URL=https://api.atumplatform.com`
   - `NOBITAX_APP_URL=https://nobitax.atumplatform.com`
   - Set `ATUM_PLATFORM_APP_ID` and `ATUM_APP_VERSION_ID` to the registered UUIDs. Keep `ATUM_APP_ID=nobitax` for existing standalone consent receipts.
   - Configure `ATUM_LIFECYCLE_AUDIENCE` and `ATUM_LAUNCH_AUDIENCE` with the registered HTTPS origin. Use separate key rings.
   - Provision the independent `NOBITAX_ATUM_CONSENT_SECRET` (32+ random characters) and the claim, lifecycle and launch credentials in `deploy/atum-*.json`. Enable each lane only via the corresponding manifest flag.
3. **Register Nobitax App Version on Atum:**
   - Apply `surface.json` with `web_origin: "https://nobitax.atumplatform.com"`.
   - Register claim return URI `https://nobitax.atumplatform.com/atum/lien-ket/hoan-tat`,
     lifecycle endpoint `/api/atum/link-events`, launch path `/atum/launch`,
     and signed panel launch path `/atum/launch/panel` with `session_routes` matching `surface.json`.
   - Record the approved `ATUM_APP_VERSION_ID` and manifest digest.
4. **Enable Bot API Webhook & Cron Worker:**
   - Set `NOBITAX_ATUM_BOT_ENABLED=true` on Nobitax.
   - Verify `getMe` matches `ATUM_BOT_ID`.
   - Call `setWebhook` pointing to `https://nobitax.atumplatform.com/api/atum-bot/webhook`
     with `secret_token=$ATUM_WEBHOOK_SECRET` and `allowed_updates: ["message", "chip_dismiss"]`.
   - Enable the periodic cron calling `POST /api/cron/atum-bot-worker` with `Authorization: Bearer $CRON_SECRET`
     to recover interrupted sends and prune 30-day completed rows.
5. **Canary Verification (Desktop + iOS):**
   - Unlinked DM → receives throttled welcome with `Đăng nhập Nobitax` URL button (never pasted raw URL) → completes `/api/atum-bot/link` via `/login` → confirms the DM identity by same-origin POST → redirects to `/chat?atumLinked=1`.
   - Linked DM (text + photo <= 4 MB JPG/PNG/WebP) → commerce-free private-verified turn → chunked reply with deterministic `X-Atum-Idempotency-Key`.
   - Panel & iOS reader navigation (`chat-reader`, `vault-reader`, `risk-reader`) with zero commerce chrome.
   - Submit and publish `docs/atum-look-pack/nobitax.submission.json` via Atum's look-pack flow.
6. **Rollback:**
   - Set `NOBITAX_ATUM_BOT_ENABLED=false` (webhook immediately fails closed `404` without DB writes) and coordinate Atum version rollback to the previously recorded digest while draining pending queue rows.
