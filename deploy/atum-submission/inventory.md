# Nobitax — Atum Pages and Actions Inventory

This inventory covers every destination declared in `surface.json`, `launch.json`,
`panel.json` and `manage.json`, and the Nobitax destinations deliberately held
back from Atum. All paths are relative to `https://nobitax.atumplatform.com`.
Every Atum panel launch (`GET /atum/launch/panel`) mints a `commerceFree: true`
session (`surface: "atum_panel"`) with `SameSite=None; Secure; HttpOnly` on HTTPS
and hides all web purchase and credit top-up surfaces.

## Declared routes

| Route ID | Source file | Label | Icon | Path | Required account state | Side effects | Commerce exposure | Atum placement | Verification step |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `chat` | `src/app/chat/page.tsx` | Trò chuyện / Chat | `chat-circle` | `/chat` | Linked session | Executes private-verified tax Q&A turns with statute citations and strict entity isolation (`commerceFree: true`) | None (commerce chrome hidden on `atum_panel` / `atum_reader` sessions) | `panel_menu` | Unauthenticated visit refuses access; a verified launch renders embedded Nobi chat without top-up or package purchase CTAs. |
| `vault` | `src/app/kho-ho-so/page.tsx` | Kho hồ sơ / Document Vault | `folder-open` | `/kho-ho-so` | Linked session | Reads the linked account's tax entities, saved reports, and already-unlocked filing packages | None (read-only access to owned reports and entities; zero purchase CTAs) | `panel_menu`, `composer_actions`, `panel.json` default page, starter chip `starter_vault` | Unauthenticated visit refuses access; a verified launch displays only the linked account's tax entities and saved deliverables. |
| `risk` | `src/app/rui-ro/page.tsx` | Kiểm tra rủi ro / Risk Check | `shield-check` | `/rui-ro` | Linked session | Runs the free 4-point compliance risk snapshot (`R01`, `R03`, `R05`, `R11`) and displays existing risk audits | None (free snapshot and previously saved audits only; zero checkout links) | `panel_menu`, `composer_actions`, starter chip `starter_risk_check` | Unauthenticated visit refuses access; a verified launch runs the free snapshot with statutory citations and no upsell checkout. |
| `account` | `src/app/profile/page.tsx` | Tài khoản / Account | `user-circle` | `/profile` | Linked session | Displays linked Nobitax account status and Atum link connection; lets the user disconnect Atum on explicit action | None (no PayOS checkout, top-up, or plan upgrade UI) | `panel_menu` (`manage.account_route_id`) | Unauthenticated visit refuses access; a verified launch shows account and Atum link status and supports explicit disconnect. |
| `settings` | `src/app/profile/privacy/page.tsx` | Quyền riêng tư / Privacy & Data | `gear` | `/profile/privacy` | Linked session | Displays consent versions, toggles optional memory/deadline alerts, adjusts raw file retention, purges raw files, exports `.json`, or requests erasure | None | `panel_menu` (`manage.settings_route_id`) | Unauthenticated visit refuses access; a verified launch allows consent toggles, raw-file purge, data export, and erasure requests. |

## Held back and omitted destinations

| Destination | Reason held back |
| --- | --- |
| `/nap-tin-nhan` (PayOS VietQR message top-up) | Commerce surface. Excluded from Atum and from the iOS-reviewed projection; message packs are bought only on Nobitax's own web checkout. |
| `/goi-ho-so` (Paid filing package checkout) | Commerce surface. Excluded from Atum and hidden automatically on `commerceFree: true` panel/reader sessions. |
| `/chinh-sach/chinh-sach-ve-gia` (Pricing policy) | Describes paid packages and VietQR checkout only; linked from Nobitax web checkout, never from an Atum surface. |
| `/admin` (Nobitax Console) | Internal operator analytics, P&L, and ops console with no end-user workflow in Atum. |
| `/login`, `/reset-password`, `/xac-nhan-email` | Nobitax web credential flows. Atum users link through `/atum/lien-ket` or `/api/atum-bot/link` instead of embedding standalone login screens. |
| `/api/atum/*`, `/api/atum-bot/*`, `/api/cron/*` | Private server-to-server transport, webhook, lifecycle, and cron endpoints, never user-facing panel routes. |
