# `src/components` — Nobitax UI shell (B1.3 → B3.2 + B4.3)

Production build of the approved mockup suite `docs/design/nobitax-mockups.html` (R2), wired to the Phase 1–4 APIs under `src/app/api/**`.

## Layout

| Path | Role |
| --- | --- |
| `AppShell.tsx` | Floating liquid-glass chrome: ☰ drawer, Active Entity Pill, help/policy menu, dark chat toggle, sign-out. Loads session + entities and exposes them through `ShellContext`. Guards: `full` (session + baseline consent + active entity), `session` (privacy rights must stay reachable without consent, I1.4-4), `none` (public). Failed guards redirect to `/`. |
| `EntityPill.tsx` | `Đang xét: {Name} · {Type} · Kỳ {Year} ▾` switcher → `POST /api/entities/[id]/activate`. Bumps `entityEpoch`, and the chat starts a fresh thread. |
| `ChatPlusMenu.tsx` | Composer `+` popover (locked labels). |
| `ConsentGate.tsx` | Hard baseline gate `2026-12-v4`: VI/EN, 2 required boxes, CTA disabled until both are ticked, 2 optional toggles default OFF. |
| `ScopedDocConsent.tsx` | Scoped `sensitive_doc_processing` grant asked before the first upload. |
| `EntityOnboarding.tsx` | 3-step self-only onboarding (also used by "+ Thêm chủ thể thuế"). |
| `ConfirmTwoStep.tsx` | Destructive 2-step confirm (locked consequence copy, then the user types `XÓA`). |
| `EvidenceChecklist.tsx` | Live Case Evidence Checklist & Gap Detector (M13): `Hồ sơ của bạn — Đã đủ {done}/{total} hạng mục`, inline `[?]` blurry-field confirm, two-step `Xác nhận kỳ này không phát sinh giao dịch`, HR template copy, link to `/goi-ho-so`. Revision-fenced: a `409 stale_scope_or_revision` refetches instead of applying a stale click. |
| `MstLookupSheet.tsx` | `+` → `Tra cứu MST công khai` sheet → `POST /api/lookup/business`; renders the locked v0.5 confirmation card incl. `Ngừng hoạt động` / `Bỏ địa chỉ` warnings. Nothing is saved until `Đúng đơn vị này`; `Không phải, để mình nhập MST` opens a manual 10-digit MST field. Saves via `set_classification.declaredFact`. |
| `PayosSheet.tsx` | PayOS VietQR sheet (M18): server-created checkout (422 intake gate respected), QR + amount/note copy, 15:00 countdown, waits for the signed webhook (polls entitlements / paid balance), expired → new QR. Shows `Xác nhận thanh toán thử (Dev)` **only** when the checkout response says `devMockEnabled` → `POST /api/commerce/dev-confirm` → redirects to `/ho-so/[id]`. |
| `screens/*` | One client screen per route: Entry, Chat, Vault, Upload, Risk, OfferCatalog, DeliverableDetail, Privacy, AtumLink, PolicyReader. |
| `client/api.ts` | Typed same-origin fetch client for every route used (server types imported type-only). |
| `copy/ui-copy.ts` | `LOCKED_*` = verbatim copy-pack v0.5 strings that `@/lib/copy/nobi-copy` does not export yet. `DRAFT_UI` = non-legal interface microcopy that is not locked yet. |
| `policies.ts` | The 4 `/chinh-sach/[slug]` pages. Legal wording reuses locked consent strings, and the rest is the mockup's structural placeholder for counsel (labelled on the page). |

## Routes (screens)

| Route | Screen | Live APIs |
| --- | --- | --- |
| `/chat` | `ChatScreen` | `POST /api/chat` (structured `RenderedCitation[]` → Article Drawer), `POST /api/lookup/business`, `POST /api/checklist` (`set_classification`) |
| `/tai-lieu` | `UploadScreen` | `POST /api/vault/uploads` → direct PUT → `POST /api/checklist` (`parse_uploaded_doc`, `confirm_blurry_field`, `mark_zero_activity`), `GET /api/checklist` |
| `/rui-ro` | `RiskScreen` | `GET/POST /api/risk/snapshot` (free 4-rule, never green), `GET /api/risk/audit` (14-category scorecard, legal basis, penalty / 0,03% table, `Phạm vi chưa kiểm tra`) |
| `/goi-ho-so` | `OfferCatalogScreen` | `GET /api/commerce/catalog`, `POST /api/commerce/checkout`, `POST /api/commerce/dev-confirm` (dev mock only), `GET /api/deliverables` (payment wait) |
| `/kho-ho-so` | `VaultScreen` | Tab 1 `GET /api/deliverables`; Tab 2 entities |
| `/ho-so/[id]` | `DeliverableDetailScreen` | `GET /api/deliverables/[id]` (4-stage tracker, frozen scorecard summary), `POST /api/deliverables/[id]/download` behind the Pre-Export Draft Confirmation modal, `POST /api/deliverables` (`resume_held`) |

`/goi-ho-so` is linked from the ☰ drawer, the chat `+` menu and the out-of-messages card **only on non-reader sessions** (`session.commerceFree === false`); commerce-free sessions get the neutral reader card and no prices.

## Copy rules

- Legal wording (non-advice, sole user responsibility, non-liability, document processing, retention/erasure) comes only from `@/lib/copy/nobi-copy`.
- When the copy pack locks a `DRAFT_UI` string, move it into `nobi-copy.ts` and import it from there.
- Sunflower `#F6C445` always carries navy-deep `#16224A` text (`.nx-btn-p`), never white.
- One filled sunflower CTA visible at a time: on `/goi-ho-so` it goes to the first payable anchor, otherwise the first intake-gate upload link; secondary actions use `nx-btn-s` / `nx-btn-o` / `nx-btn-q`.
- Locked v0.5 strings added for B3.2/B4.3: `LOCKED_CHECKLIST`, `LOCKED_MST`, `LOCKED_ANCHOR_CTA`, `LOCKED_PAYOS`, `LOCKED_DELIVERABLE` (copy pack §4–§7). Catalog names/taglines/bullets render from `LOCKED_CATALOG`; prices always come from the server.

## Known gaps / ready-to-wire

- No list endpoint exists for vault uploads or chat history yet, so `/tai-lieu` lists only files uploaded in the current session and `/chat` keeps the thread client-side.
- `parse_uploaded_doc` reads CSV/XML text client-side; PDF/XLSX/photos are tagged with the user-chosen source kind + quarters (no in-browser parsing). Photo OCR runs only through the worker.
- There is no purchase-status endpoint, so the PayOS sheet detects the webhook by polling `GET /api/deliverables` (anchors) or the catalog paid balance (packs) every 4 s.
- The deliverable preview is a safe React rendering of the frozen scorecard; the stored `.html` report is only reachable through the confirmed download (no unconfirmed preview route exists).
- Citation chips are still parsed from reply text too; structured citations add verified/validity metadata in the Article Drawer.
- The `/chinh-sach` body text is a structural placeholder until counsel signs off.
