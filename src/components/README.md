# `src/components` — Nobitax UI shell (B1.3)

Production build of the approved mockup suite `docs/design/nobitax-mockups.html`, wired to the Phase 1 APIs under `src/app/api/**`.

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
| `screens/*` | One client screen per route: Entry, Chat, Vault, Upload, Risk, Privacy, AtumLink, PolicyReader. |
| `client/api.ts` | Typed same-origin fetch client for every route used. |
| `copy/ui-copy.ts` | `LOCKED_*` = verbatim copy-pack v0.5 strings that `@/lib/copy/nobi-copy` does not export yet. `DRAFT_UI` = non-legal interface microcopy that is not locked yet. |
| `policies.ts` | The 4 `/chinh-sach/[slug]` pages. Legal wording reuses locked consent strings, and the rest is the mockup's structural placeholder for counsel (labelled on the page). |

## Copy rules

- Legal wording (non-advice, sole user responsibility, non-liability, document processing, retention/erasure) comes only from `@/lib/copy/nobi-copy`.
- When the copy pack locks a `DRAFT_UI` string, move it into `nobi-copy.ts` and import it from there.
- Sunflower `#F6C445` always carries navy-deep `#16224A` text (`.nx-btn-p`), never white.

## Known gaps / ready-to-wire

- No list endpoint exists for vault uploads or chat history yet, so `/tai-lieu` lists only files uploaded in the current session and `/chat` keeps the thread client-side.
- `/rui-ro` renders the honest pre-run state. `RiskScreen` accepts a `run: RiskRunView` prop for the Phase 3 risk API.
- Citation chips are parsed from reply text. `ChatSuccess.citations` (optional) is rendered when the executor starts returning structured citations.
- The `/chinh-sach` body text is a structural placeholder until counsel signs off.
