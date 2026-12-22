# Nobitax — Tax-Agency Experience Plan

| | |
|---|---|
| Status | Design spec, ready for Astra review. No application code changed by this document. |
| Date / base | 2026-12-13, `main` @ `fcd24a2` |
| Scope | The three paid SKUs (`risk_audit`, `filing_pack`, `tax_rescue`), in-chat visual walkthroughs, `FilingProfile`, verification |
| Authority | `docs/ARCHITECTURE_PLAN.md` stays the source of truth for invariants. Where this plan needs an amendment there, it says so (§6). |

**Product promise this plan implements.** The user talks to Nobi, answers what Nobi asks, receives a bundle of pre-filled documents, signs where Nobi shows, follows the pictures on eTax Mobile / HTKK, and is done. Nobi is a reference and document-preparation assistant. It is not a *đại lý thuế*, never claims to be one, and never files, signs, submits or pays.

**Legal-fact rule used throughout.** A legal figure, form code, box code, deadline or citation is valid only when it comes from a signed rule row (`packages/tax-engine/src/rule-tables/*`, I1.6-3). Anything in this plan marked **⚠ VERIFY** is my recollection of the official text or of a third-party UI. It is a pointer for the rule reviewer, not a fact to code against.

---

## 0. Ground truth: what the repo does today

### 0.1 Corrections to the brief

| Brief says | Repo reality |
|---|---|
| Use `calculateLatePaymentInterest` + `calculateLateFilingPenalty` | Neither exists. The one calculator is `calcPenaltyAndInterest(input, scope, bundle)` in `packages/tax-engine/src/calculators/penalty-interest.ts`. It returns days late, band, interest, the 90-day cliff flag and claims in one call. |
| `<ExpertVisualWalkthrough />` is in chat | The component is vendored (`expert-react@0.1.3`) and `selectVisualWalkthroughForTurn` exists in `src/lib/nobi/visual-guides.ts`, but **nothing calls it**. `executor.ts` and `ChatScreen.tsx` never reference it; there is no `visual_walkthrough` card kind. |
| "4 HKD sector groups" | The rule row has **six** `HkdBusinessCategory` keys (`rules-2026.ts:136-150`). The return's grid has four rows, so a category → form-row mapping is needed (§2.0 C2). |
| Purchase all three SKUs | `catalog.ts` has `tax_rescue.sellable = true`, but `ARCHITECTURE_PLAN.md §4.5.2` still says "Nobody: `sellable = false`", and `service.ts:117` / `:272` carry stale comments saying it is refused. The plan must be amended before this SKU is treated as shipped (§6 OD-2). |
| Autonomous Playwright E2E | No Playwright dependency or config in `package.json`. Tests are vitest only. §4.3 specifies the harness to add. |
| Zero "Đèn Giao Thông" | Still present in `src/components/copy/ui-copy.ts:181`, `src/lib/deliverables/worker-client.ts:285,289` and `docs/design/nobi-copy-pack.md:283`. |

### 0.2 Gap register (fix list for implementation)

P0 = a paying user gets a wrong number, a wrong form, a failed render, or PII leaves. P1 = promise not met or drift risk.

| ID | Sev | Where | Defect | Fix (section) |
|---|---|---|---|---|
| G-01 | P0 | `workflow.ts:499-508, 601-610`; `visual-guides.ts:30-38` | VAT 3% / PIT 1,5% hardcoded for every HKD. That is the `production` group only. A Shopee reseller (`distribution`: 1% / 0,5%) is overstated 3×. | C1 |
| G-02 | P0 | `workflow.ts:504, 600` | PIT base `revenue − threshold` applied to every year. The engine taxes full revenue before 2026 (`hkd-tax.ts:363-368`). 2025 runs under-compute PIT. | C1 |
| G-03 | P0 | `workflow.ts:603, 687` | Decree 398 relief applied unconditionally: `resident: true` hardcoded, 10 tỷ ceiling unchecked, platform-withheld credits ignored. The engine handles all three. | C1 |
| G-04 | P0 | `workflow.ts:371` | Every ledger entry is labelled "Sản xuất, vận tải, dịch vụ gắn hàng hóa". | C1, C5 |
| G-05 | P0 | `workflow.ts` (no `pit_sources`); `hkd_workbook.py:936-937` | PIT `filing_pack` cannot render: the worker raises on missing `pit_sources`. The memo also computes "VAT" on a salaried person's income (`workflow.ts:499-503`) and the box map is the HKD one. | §2.2 |
| G-06 | P0 | `workflow.ts:509, 627, 529, 649-650, 652-667`; `tax_rescue.py:131` | `days_late = 45`, one synthetic period, penalty range 1–4 triệu (spans two bands; 45 days is band `late_31_60` = 2,5–4 triệu), Excel formula literal `0.0003`. | §2.3 |
| G-07 | P0 | `rule-tables/index.ts:19-27`; `holidays.ts` | No 2024 rule set and no 2024 holidays, while the SKU copy promises 2024–2026. `resolveTaxYearRuleSet(2024)` is `null`. | §2.3, OD-3 |
| G-08 | P0 | `workflow.ts:781-831` vs `advisor-memo.ts:110` | Box codes are hand-typed, unverified and self-contradictory: the mapping treats `[28]` as total revenue and `[29]`/`[31]` as VAT/PIT, the memo treats `[28]`/`[30]` as sector-group rows. | C2 |
| G-09 | P0 | `workflow.ts:748` | Form is always `01/CNKD` for HKD. The engine returns `01/TKN-CNKD` for a household at or below the threshold. | C2 |
| G-10 | P0 | `advisor-memo.ts:246, 260-270` | `delayReason` (500 chars of user free text) is sent to the LLM unscreened; the call bypasses the single egress choke point and endpoint allowlist check (ARCH §5.4 #2–3); the output has no number-binding check; the LLM writes the reason paragraph of a letter the user signs. | C6 |
| G-11 | P1 | `tax_rescue.py:196-199`; `advisor-memo.ts:141` | Cites Law 38/2019 Art. 47/59; the engine's signed row cites Law 108/2025 Art. 16/44/45. Two authorities for one rule. | C1 |
| G-12 | P1 | `workflow.ts:734-747` | Calendar is two templated dates (`{Y+1}-02-01`, `{Y+1}-05-04`). They equal the engine's shifted dates for tax year 2026 only, and it is not a 12-month calendar. | §2.1 |
| G-13 | P1 | `state.ts:36-44, 247-249` | `isFilingProfileComplete` checks only `length ≥ 10`. A failed PG write is swallowed, so the profile silently lives in memory and is lost on restart. | C5 |
| G-14 | P1 | `workflow.ts:356, 680` | Tax base uses person-year revenue while `person_year_other_revenue_vnd` is hardcoded `0`: with a sibling HKD the sheet total and the taxed base disagree. | C1 |
| G-15 | P1 | `tax_rescue.py:271-273` | A paid rescue dossier may still print `[CẦN BẠN ĐIỀN]` with a note. No hard gate. | C5 |
| G-16 | P1 | `visual-guides.ts:25-38` | Card numbers are computed locally (unbound to claims), triggers are regexes over the **model's reply**, and a missing MST renders the fake value "(Điền MST 10 số của bạn)". | §3 |
| G-17 | P1 | see §0.1 | "Đèn Giao Thông" residues. | TA-12 |
| G-18 | P1 | `workflow.ts:725-733` | Every 30-day plan step has `target_date = as_of_date`. | §2.1 |
| G-19 | P1 | `hkd_workbook.py:252-330` | The ledger sheet is a 10-column Nobitax working layout. It has never been checked column-for-column against the TT 152/2025 appendix, yet the title says "Mẫu S1a/S2a-HKD". | §2.2 |
| G-20 | P1 | `advisor-memo.ts:157`; `visual-guides.ts` | Static copy names "Chi cục Thuế" and fixed menu paths. Authority names and portal labels drift. **⚠ VERIFY** current naming. | C3, C5 |
| G-21 | P1 | `workflow.ts:652-667`; `tax_rescue.py:176-182` | Never-filed, filed-but-understated and paid-late are one case. `01/KHBS` is shown even when no original return exists to supplement. | §2.3 |

---

## 1. Tax-agency parity versus legal boundary

What a top agency (MISA ASP, Anpha, Lạc Việt class) hands over, what Nobitax produces, and the line we do not cross.

### 1.1 HKD, tax year 2026

| Agency hand-over | Nobitax produces automatically | Never |
|---|---|---|
| Bookkeeping per TT 152/2025 (S1a or S2a), kept monthly | Live-formula `.xlsx` ledger rebuilt from the user's own reconciled evidence, with quarter and year totals | Sign as bookkeeper or preparer. The "người lập" line is the taxpayer. |
| Return prepared, signed with the agency's certificate, sent through T-VAN | Print-ready form draft with real box codes, a box-by-box entry guide, a 4-screen annotated eTax Mobile walkthrough carrying the user's numbers | Fill the *Nhân viên đại lý thuế / Chứng chỉ hành nghề số* block (rendered blank, annotated "Để trống — bạn tự khai"). Submit, sign or hold any credential. |
| Method advice (percentage vs profit) | Deterministic comparison from the engine plus a Layer 2 narrative bound to those numbers | Present it as official legal advice, or pick the method for the user. |
| Payment slip prepared | Amount per tax type and a "Nộp thuế" walkthrough screen | Initiate, schedule or touch a payment. Supply budget sub-item codes that are not in a signed rule row. |
| Registration changes, bank-account notification | Checklist item with the form name and where to do it | Do it on the user's behalf. |
| Deadline reminders | 12-month `.ics` from the engine calendar | — |
| Archive binder | 5-year archive checklist listing each vault document and its hash | Claim that keeping the binder protects against a penalty. |

### 1.2 Salaried / freelancer PIT (`02/QTT-TNCN`)

| Agency hand-over | Nobitax produces automatically | Never |
|---|---|---|
| Collect withholding certificates from each payer | Ready-to-send request letter to HR and platform, listing exactly which payer and period is missing | Contact the employer or platform. |
| Multi-source income summary | Live-formula PIT summary `.xlsx` | Count a source whose certificate is missing (the cell stays held, I1.5-1). |
| `02/QTT-TNCN` with dependents schedule, refund request | Form draft with box codes, dependents schedule draft, refund bank block, annotated eTax Mobile walkthrough | Log in with VNeID, ask for an OTP or password, or press *Nộp*. |
| "You will get X back" | Balance as due or refund, as an estimate with its legal basis | Promise a refund amount or timing. |

### 1.3 Overdue and correction (`01/KHBS`)

| Agency hand-over | Nobitax produces automatically | Never |
|---|---|---|
| Multi-year review | Per-period reconciliation workbook, each year under its own rule set | Blend years or apply a law to a period it does not govern (I1.6-5). |
| Supplementary returns per period, explanation schedule | Filing order oldest to newest, the right action per period (late original return vs supplement), HTKK → thuedientu walkthrough | Generate a file for upload (§2.2 item 3), submit it, or sign it. |
| Late-payment interest and penalty estimate | Day-by-day interest from real statutory dates; the penalty **band** for individuals from the signed row | Guarantee no penalty, quote one penalty figure as the outcome, or say the authority "will accept". |
| Explanation letter on the agency's letterhead, agency attends meetings | Pre-filled *Công văn giải trình* in the taxpayer's own name with a sign-here box, plus a Q&A preparation sheet | Represent the user, write on any letterhead but the user's, or invent the reason for the delay. |

**Escalation rule (code, not model).** The rescue dossier prints a fixed "nên làm việc với Đại lý thuế / kế toán hành nghề" box when any of these holds: more than 90 days late with tax due (`pastNinetyDayCliff`), `inspectionStatus ≠ none`, a period under the pre-2026 presumptive (*khoán*) regime, or a period with no signed rule row. Thresholds live in the rule row.

**Where we can be better than an agency.** Recompute in seconds when evidence changes; every number traceable to a rule version and an evidence hash; a workbook whose interest updates when the user changes the planned payment date; pictures of the exact screens; 190–590k instead of millions.

---

## 2. Deliverable specification

### 2.0 Shared contracts (build these once; all three SKUs depend on them)

**C1. The engine is the only calculator.** `workflow.ts` stops doing arithmetic. `prepare` builds and freezes:

```ts
interface PreparedComputation {
  hkd?: HkdTaxOutput;                       // calcHkdTax(...)
  hkdLines?: HkdPersonYearLineInput[];      // one per (entity, category), siblings included
  pit?: AnnualPitFinalizationOutput;        // calcAnnualPitFinalization(...)
  rescue?: RescuePeriodResult[];            // §2.3
  calendar: TaxCalendarEvent[];             // generateTaxCalendarIcs(...)
  claims: Claim[];                          // union of engine claims
  trace: RuleTraceItem[];                   // provision, version, citationId per rule row used
}
```

- An engine result whose `status` is not `ok` holds the run (`needs_input`, `needs_classification`, `rule_unavailable`). Nothing is approximated.
- The worker snapshot carries each rate as `{num, den}` with `provision` and `ruleVersion`. Renderer defaults such as `thresholds.get("exemption_vnd", 1_000_000_000)` and `daily_interest_rate 0.0003` (`hkd_workbook.py:872`) become required fields.
- `Can_Cu_Phap_Ly`, `Thong_Tin_Phap_Ly` and every legal-basis column render from `trace`, never from typed strings (fixes G-11).
- Guard: `scripts/check-no-tax-literals.mjs` fails CI if `src/lib/deliverables/**`, `src/lib/nobi/visual-guides.ts` or `worker/renderers/**` contain a rate, threshold or day-count literal (`0.03`, `0.015`, `0.0003`, `* 0.7`, `1_000_000_000`, `100_000_000`, `= 45`).

**C2. `FormTemplate` rule rows.** New `packages/tax-engine/src/rule-tables/form-templates.ts`, one `RuleRow` per `(formCode, appliesFrom..appliesTo)`:

```ts
interface FormTemplatePayload {
  formCode: "01/CNKD" | "01/TKN-CNKD" | "02/QTT-TNCN" | "01/KHBS" | "01-1/KHBS";
  boxes: { code: string; labelVi: string; kind: "admin" | "amount" | "count" | "date" | "choice";
           source: string /* "profile.taxCode" | "claim:hkd.vat_due" | ... */;
           gridRow?: string; gridCol?: "a" | "b" | "c" | "d" }[];
  categoryToGridRow?: Record<HkdBusinessCategory, string>;   // six categories → the form's rows
  signBlocks: { id: string; role: "taxpayer" | "agent_left_blank"; copyKey: string }[];
  officialSourceSha256: string;   // hash of the official template file
}
```

- The form for a run is chosen by the engine (`HkdTaxOutput.form`, `AnnualPitFinalizationOutput.form`) and the **period's** tax year. A 2025 period and a 2026 period may use different form versions.
- No active row for a form means no box codes are printed for it: the guide falls back to field names only and the product page must not say "đúng mẫu".
- Reviewer baseline, **⚠ VERIFY** against the official file: under the TT 40/2021 layout as I recall it, `[04]` is the taxpayer name, `[07]` the tax code, and `[28]`–`[31]` are **rows** (distribution; services; production/transport; other) with columns (a) VAT revenue, (b) VAT, (c) PIT revenue, (d) PIT, and `[32]` the total. If that is right, every row of today's mapping (G-08) is wrong. `02/QTT-TNCN` has its own numbering and contains no VAT box.

**C3. `ScreenSpec` and one walkthrough builder.** Navigation labels of eTax Mobile, HTKK, thuedientu, Shopee and TikTok are third-party facts that drift. Each guide in `src/lib/nobi/screen-specs/*.ts` records `portal`, `appVersionObserved`, `verifiedOn`, `verifiedBy` and `status`. `buildWalkthrough(guideId, bindings)` is a pure function returning a `VisualWalkthroughSpec`; the chat card and the dossier render **the same JSON** (the worker gets it as `snapshot.visual_walkthroughs[]` and renders static HTML: phone or desktop frame, red 2px rectangles, numbered badges, value inside the mocked input).

Mock rules (all enforced by TA-1): drawn with HTML/CSS, never a screenshot; no official logo or emblem; caption from the copy pack, "Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức"; OTP and password inputs always empty with "Bạn tự nhập trên điện thoại của mình — Nobi không bao giờ hỏi mã này"; never a mocked "nộp thành công" receipt.

**C4. Sign-here block.** Worker helper `_render_sign_here_box(block)`: dashed red box, minimum 32 mm high, `break-inside: avoid`, `data-sign-block="<id>"`. Label strings are locked in the copy pack (SHA stamp updated, `COPY_PACK_VERSION` bumped):

- Forms: **`[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]`**, sub-line "Nộp điện tử trên eTax Mobile: không cần ký tay. Ô này dùng khi nộp bản giấy hoặc lưu hồ sơ."
- Letter: **`[KÝ TÊN / ĐÓNG DẤU TẠI ĐÂY — NỘP TẠI BỘ PHẬN MỘT CỬA HOẶC ĐÍNH KÈM THUEDIENTU]`**, sub-line "Hộ kinh doanh không có con dấu: chỉ cần ký và ghi rõ họ tên."

Signer name, place and date are printed from `FilingProfile`. Trap: a paper return handed in at the counter is normally the HTKK print-out (with its barcode), not a third-party rendition. **⚠ VERIFY.** So the form draft is positioned as the checked copy to enter from and keep; the letter is the document meant to be signed and handed in.

**C5. `FilingProfile` v2 and the zero-placeholder gate.** Stored in the existing `tax_entities.filing_profile_json`. A failed write is an error to the user, not a silent memory fallback (G-13).

| Field | `hkd` | `salaried` / `freelancer` | Validation |
|---|---|---|---|
| `taxpayerName` | required | required | NFC, 2–120 chars |
| `taxIdKind` + `taxCode` | required | required | `mst10`: `^\d{10}$` plus mod-11 check digit (weights 31 29 23 19 17 13 7 5 3; soft warning until fixtures confirm); `mst13`: `^\d{10}-?\d{3}$`, normalized with the hyphen; `personal_id12`: `^\d{12}$` |
| `taxAuthority` | required | required | ≤ 160 chars; pre-filled from the public MST lookup, never from a static list |
| `addressLine`, `ward`, `province` | required (business address) | required (residence) | non-empty |
| `businessName` | required | — | ≤ 120 |
| `sectorLines[]` `{category, description, sources[]}` | required, ≥ 1 | — | `category` ∈ the six `HkdBusinessCategory` keys; every vault source maps to exactly one line, else `needs_classification` |
| `resident` | required | required | explicit boolean (the engine refuses relief evaluation without it) |
| `bankAccounts[]` `{bankName, accountNumber, holderName}` | required, ≥ 1 when the entity has a business account | — | account 6–20 digits |
| `refundBank` | — | required only when `pit.balanceDirection = "refund"` | holder should equal `taxpayerName` (soft warning) |
| `filingPeriod` | required (`year` or `Q1..Q4`) | fixed `year` | must have complete cells |
| `signPlace`, `signDate` | required | required | civil date, not in the past |
| `phone`, `email`, `businessRegNo` | optional | optional | printed as an empty box when absent, never as a marker |
| `tax_rescue` only: `overduePeriods[]`, `delayReasonCode`, `delayReasonText`, `inspectionStatus` | required | required | §2.3 |

- **⚠ VERIFY, likely trap:** since mid-2025 an individual's or household's tax identifier is, as I understand it, the 12-digit personal identification number. If so, "10 or 13 digits" rejects real users, and a `personal_id12` value must be handled as CCCD-grade data everywhere (masked outside the form and the documents, never in logs, never in `turns`).
- Gate `evaluateFilingProfileGate(entity, sku) → { complete, missing[] }` runs at the same three points as §4.5.2: offer (button disabled, reason `filing_profile_incomplete`), checkout creation (`422`), run admission and `prepare` (hold). `risk_audit` does not require the profile.
- Worker assertion: when `snapshot.profile_complete` is true, any occurrence of `[CẦN BẠN ĐIỀN]` in any HTML text or `.xlsx` cell string fails the render. The marker survives only on `risk_audit` for absent admin fields.

**C6. Layer 2 boundary.** The memo input becomes a closed type with no free text:

```ts
interface AdvisorMemoFacts {
  sku; entityType; taxYear; hkdMethod; categories: HkdBusinessCategory[];
  amounts: Record<string, number>;        // from engine claims only
  dayCounts: Record<string, number>; rates: Record<string, {num, den}>;
  riskCodes: { id: "R01".."R14"; severity }[];   // summaries are code-authored, keyed by id
  softwareStack: string[];                // allowlisted vocabulary only
  delayReasonCode?: "missed_platform_revenue" | "misread_deadline" | "illness" | "bookkeeping_error" | "other";
}
```

1. No name, MST, address, phone, email, account number, filename, payer name or user free text. `delayReasonText` never leaves the server.
2. The call goes through the shared OpenRouter client and `scrubEgressPii`; the serving endpoint is checked against the allowlist; if any identifier pattern survives, the call is refused and the deterministic memo is used.
3. Output verifier: every numeral in every returned string (VND amount, percent, day count, year, article number) must be in the set derivable from `AdvisorMemoFacts`, parsed with the canonical rules of ARCH §6.3. One unbound numeral, a forbidden-guarantee match, or "đèn giao thông" → deterministic fallback.
4. The reason paragraph of the *Công văn* is **never** model-written. It is the user's own `delayReasonText`, shown back for confirmation, or a fixed template selected by `delayReasonCode`. `explanationReasonParagraph` is removed from the LLM schema.

### 2.1 SKU 1 — `risk_audit` (190.000đ, +20 tin)

| # | Artifact (`kind`) | Content |
|---|---|---|
| 1 | `risk_audit_html` (+ `risk_audit_pdf`) | Sections in order: scope and evidence line; overall banner; **14-row scorecard R01–R14**; Layer 2 memo; debt-check walkthrough; request templates; 30-day plan; archive checklist; disclaimer |
| 2 | `tax_calendar_ics` | 12 months from `generateTaxCalendarIcs` |
| 3 | `penalty_workbook_xlsx` | Only when R03 or R04 is flagged **and** real dates exist (same per-period schema as §2.3) |

- **Scorecard.** Labels byte-identical to `RISK_CATEGORIES`; severity from `runRiskAudit` only; a category with missing evidence renders `insufficient_evidence`, never green; each row shows evidence used, legal basis from the rule row, next step.
- **Layer 2 "Góc nhìn cán bộ thuế".** Three priorities and three recommendations bound to R-codes and engine amounts (C6).
- **Debt-check walkthrough, eTax Mobile "Tra cứu nghĩa vụ thuế", 3 phone screens:** ① home, *Tra cứu* highlighted; ② *Tra cứu nghĩa vụ thuế*, authority selector and *Tra cứu* button highlighted; ③ result list with three highlighted rows (còn phải nộp, nộp thừa, tiền chậm nộp) and what each means. **The mock shows no amounts**: we do not know the user's debt, so those rows read "Số của bạn hiện ở đây". Goal: the user confirms hidden debt in about 30 seconds.
- **Pre-filled request templates** (copy button and print view each; only the ones the gaps call for):
  - *HR:* "Đề nghị cấp chứng từ khấu trừ thuế TNCN năm {Y} và xác nhận số liệu đã kê trên 05/QTT-TNCN". Honest scope: `05/QTT-TNCN` is the employer's return; the employee can only ask for the certificate and for a correction. Rendered when R12 is not green, one per payer missing a certificate.
  - *Shopee / TikTok Shop:* support-message text asking for the withholding certificate for the named periods, plus the export walkthrough. Rendered when R10 is flagged.
  - *Bank:* which account and which quarters are missing, taken from the completeness cells, and how to export a statement.
  - Payer and shop names are rendered by code from the vault and never reach a model.
- **30-day plan.** Each step gets a real target date (as-of date + 7 / 14 / 21 / 30, pulled earlier when an engine due date falls before it) and a done criterion (fixes G-18).
- **Archive checklist.** One row per vault document (type, period, upload date, short SHA-256) plus what to keep outside the vault (payment receipts, acceptance notices). The retention period and its citation come from a signed rule row. **⚠ VERIFY** "5 năm" against the accounting law's 5-year / 10-year split before it is printed as a rule.

### 2.2 SKU 2 — `filing_pack` (390.000đ, +30 tin)

Precondition: evidence complete (§4.5.1) **and** `FilingProfile` complete (C5). Supported: HKD at or below the threshold (S1a + `01/TKN-CNKD`), HKD percentage method (S2a + `01/CNKD`), salaried, and freelancers classified as salary-type. Profit-method households stay blocked (`unsupported_method`).

**Artifact 1 — live-formula workbook.**

*HKD* (`hkd_workbook_xlsx`):

| Sheet | Purpose |
|---|---|
| `S1a_HKD` or `S2a_HKD` | The ledger in the official column order. Rendered from a signed `LedgerTemplate` row (columns + source hash). Until that row is active the sheet is titled "Bảng kê doanh thu (định dạng Nobitax)" and no copy says "đúng mẫu" (G-19). |
| `Chi_Tiet_Doi_Soat` | Today's 10-column working ledger, with the **real** category per entry |
| `Tinh_Thue` | One row per sector line; all formulas |
| `So_Sanh_Phuong_Phap` | Existing comparison, fed by `calcHkdTax(mode: "compare")` |
| `To_Khai_Doi_Chieu` | Mirror of the form's boxes, each a formula into `Tinh_Thue` |
| `Thong_Tin_Phap_Ly` | From `trace` |

Verification matrix for `Tinh_Thue` (each cell must recompute to the engine field, to the đồng):

| Column | Formula | Engine field | Rule source |
|---|---|---|---|
| Revenue per line | `SUMIF` over `Chi_Tiet_Doi_Soat` by category | `hkdLines[i].annualRevenue` | evidence |
| VAT per line | `ROUND(rev × VAT_RATE_<cat>, 0)` | sums to `computed.baseVat` | `hkdRow.vatRates[cat]` |
| Threshold allocated | cascade `MAX(0, MIN(remaining, rev))`, lines ordered by PIT rate descending at render | `thresholdAllocations[i]` (2026+); `0` before 2026 | `hkdRow.exemptThreshold` |
| PIT per line | `ROUND((rev − allocated) × PIT_RATE_<cat>, 0)` | sums to `basePit` | `hkdRow.pitRates[cat]` |
| PIT relief | `IF(AND(RESIDENT, total ≤ RELIEF_CEILING), ROUND(basePit × RELIEF_RATE, 0), 0)` | `reliefPit` | `hkdReliefRow` (Decree 398/2026 Art. 2) |
| VAT relief | constant `0`, locked cell, comment "NĐ 398/2026 chỉ giảm thuế TNCN" | `reliefVat` (structurally 0) | same row, `neverApplyToVat` |
| Platform credit | from evidence | `platformVatCredit`, `platformPitCredit` | — |
| Due / refund | `MAX(0, base − relief − credit)` / `MAX(0, −(…))` | `vatDue`, `pitDue`, `vatRefund`, `pitRefund` | — |

Rates and thresholds are named cells (`VAT_RATE_distribution`, `PIT_RATE_services`, `RELIEF_RATE`, `EXEMPT_THRESHOLD`, …) written from the snapshot rationals, each with its provision beside it. Rounding order must match the engine (per line, then sum). The workbook sets full recalculation on load.

*PIT* (`pit_workbook_xlsx`): `Tong_Hop_TNCN` (one row per payer from `pit_sources`, which `prepare` must now build), `Giam_Tru` (personal, dependents × months, insurance, and the 2026 medical / education / pension caps from `pitRow`), `Bieu_Thue` (the bracket table of that tax year: 7 brackets for 2025, 5 for 2026), `Quyet_Toan` (taxable income, liability, withheld, balance), `To_Khai_Doi_Chieu`, `Thong_Tin_Phap_Ly`. No VAT anywhere.

**Artifact 2 — print-ready form draft** (`form_draft_html` + `form_draft_pdf`). One page set per form, boxes in the official order with `data-box="[nn]"` attributes, values from claims and the profile, the agent block left blank and annotated, the C4 sign block at the taxpayer's signature position. HKD: `01/TKN-CNKD` or `01/CNKD` for the chosen `filingPeriod`. PIT: `02/QTT-TNCN` with the dependents schedule.

**Artifact 3 — structured payload, and why not XML.** v1 ships `filing_payload_json` (schema `nobitax.filing.v1`: form code and version, period, `[box] → value`, rule versions, evidence hash) and the same as CSV. **v1 does not generate HTKK or eTax XML.** Reasons:

1. The XSD is bound to the HTKK release, which changes several times a year. A file built for last month's version is rejected, or accepted with a mis-mapped tag, in which case the user has filed a wrong return with our file.
2. There is no published third-party contract for these schemas; they ship inside the application. We cannot sign a rule row for them (I1.6-3).
3. An upload-ready return file moves us from "document preparation" toward doing the filing. Manual entry keeps the taxpayer as the one who declares.
4. For HKD and individuals the canonical path is the eTax Mobile form, which pre-fills what the authority already knows. Copying 6–12 numbers with a picture beside each is faster than installing HTKK.

XML can be revisited behind a flag only with a round-trip fixture (import into the pinned HTKK version, compare the rendered form) and automatic disable on version change (§6 OD-4).

**Artifact 4 — 4-screen annotated eTax Mobile walkthrough** inside the HTML/PDF and reusable as a chat card.

| Screen | HKD (`etax_01_cnkd`) | PIT (`etax_02_qtt`) |
|---|---|---|
| ① | Home → *Khai thuế* → *Hộ, cá nhân kinh doanh* (red box, badge ①) | Home → *Hỗ trợ quyết toán thuế TNCN* |
| ② | Choose the form the engine selected, period `{filingPeriod}`, *Tờ khai chính thức* | *Tạo tờ khai gợi ý*: compare the authority's pre-filled totals with ours, shown side by side |
| ③ | The grid: one mocked row per sector line with **the user's exact** revenue, VAT and PIT, each red-boxed with a badge and a *Chép* button; total row | Deductions and dependents with the user's figures; refund bank block when a refund is due |
| ④ | Bank accounts, *Hoàn thành kê khai*, empty OTP box, then *Nộp thuế* showing the amounts | Attach certificates, *Nộp tờ khai*, empty OTP box |

**Artifact 5 — Layer 2 brief and self-reconciliation record.** `advisor_memo` section "Tối ưu phương pháp & lưu ý trước khi nộp" (C6). *Biên bản tự đối chiếu*: table of ledger total vs bank inflows vs platform reports vs e-invoices per quarter with each variance classified, the list of zero-activity declarations relied on, the evidence snapshot hash, and a C4 sign block for the taxpayer's own file. *Danh mục lưu trữ* as in §2.1. Plus `tax_calendar_ics`.

### 2.3 SKU 3 — `tax_rescue` (590.000đ, +50 tin)

**Per-period input schema** (collected in chat or on `/goi-ho-so`, §3.4; replaces the single synthetic period):

```ts
type OverdueKind =
  | "never_filed"         // no return exists → file the ORIGINAL return late; 01/KHBS does not apply
  | "filed_understated"   // return filed, revenue or tax short → 01/KHBS + 01-1/KHBS
  | "filed_paid_late";    // return correct, money late → interest only

interface OverduePeriodInput {
  periodKey: string;                       // "2024", "2025-Q3", "2026-Q1"
  taxYear: 2024 | 2025 | 2026;
  obligation: "hkd_return" | "pit_finalization";
  regime: "ke_khai" | "khoan" | "exempt_notice" | "pit_self_finalization";
  kind: OverdueKind;
  originalFiledDate?: CivilDate;           // required unless never_filed
  declaredRevenueVnd?: number;             // required when filed_understated
  taxAlreadyPaidVnd?: { vat: number; pit: number; paidDate?: CivilDate };
  plannedFilingDate: CivilDate;            // default: admission civil date (Asia/Ho_Chi_Minh), user-editable
  plannedPaymentDate: CivilDate;           // default: plannedFilingDate
  hasMitigatingCircumstances?: boolean;
  inspectionStatus: "none" | "notice_received" | "decision_announced";
}
```

The user is **never** asked for a due date, a day count or a form code. Those are derived.

**Calendar math, per period:**

1. `statutoryDue = resolveStatutoryDueDate(obligation, periodKey, regime, bundle)`. Extract this from `tax-calendar.ts` (today the dates are inline at lines 96–156) so the calendar and the rescue use one table.
2. Correct revenue and tax for the period come from `calcHkdTax` / `calcAnnualPitFinalization` on vault evidence, under `bundle.byYear[taxYear]`. `principalVat`, `principalPit` = correct − already paid; a negative value is an overpayment note, not negative interest.
3. One engine call per period:

```ts
calcPenaltyAndInterest({
  obligation, taxYear,
  dueDate: statutoryDue,                                   // engine applies shiftToNextWorkingDay
  filedDate: kind === "never_filed" ? plannedFilingDate : originalFiledDate,
  paidDate: plannedPaymentDate,
  taxAmount: principalVat + principalPit,
  hasMitigatingCircumstances,
  selfCorrectedBeforeInspection: kind === "filed_understated" && inspectionStatus === "none",
}, scope, bundle)
```

4. Output per period: `effectiveDueDate`, `daysLate` (filing), `interestDays` (payment), `bandId` + individual range (50% of the organization amount, from `PENALTY_RULES_2026_ROW`), `latePaymentInterest`, `pastNinetyDayCliff`, engine notes. `explicitDaysLate` is never used by this SKU.

Engine facts and gaps the implementer must respect:

- `calcPenaltyAndInterest` returns only `daysLate`, the filing delay. When `paidDate` differs from `filedDate` the interest day count is computed internally and not returned. Add `interestDays` to `PenaltyAndInterestOutput` so workbook column L can be checked against it. (An on-time return with late payment has `daysLate = 0` and a non-zero interest count.)
- `selfCorrectedBeforeInspection` removes the late-filing band. That is right only for `filed_understated`. Never set it for `never_filed`.
- A filed-but-understated period with `inspectionStatus ≠ none` shows the misdeclaration estimate `principal × misdeclarationRate` from the row, labelled as an estimate, and triggers the escalation box.
- **⚠ VERIFY day-count convention.** `daysBetween(effectiveDue, paidDate)` counts the payment day. My reading of the interest provision is "from the day after the due date to the day before payment", which is one day fewer. Pin this against the signed provision and add a golden fixture before the number is sold.
- The penalties row applies from `2025-01-01`. A violation dated before that has no row: hold with `rule_unavailable`, do not reuse the 2026 row silently.
- 2024 needs its own signed `RULESET_2024` and 2024 holidays (G-07). Until then a 2024 period holds, and the product copy must say 2025–2026.
- `regime = "khoan"` (pre-2026 presumptive tax) is not corrected through a quarterly `01/KHBS`. v1 marks such a period `needs_professional`, explains why, and excludes it from totals.

**Artifact 1 — `tax_rescue_workbook_xlsx`** (three sheets, names fixed):

`Tong_Hop_Nhieu_Nam`, one row per period:

| Col | Content | Type |
|---|---|---|
| A–C | Kỳ, năm, chế độ / mẫu tờ khai | value |
| D | Ngưỡng áp dụng (100 triệu for 2024–2025, 1 tỷ for 2026, from each year's row) | value |
| E, F | Doanh thu đã khai; doanh thu đối chiếu đúng | value |
| G, H | Thuế GTGT chênh lệch; thuế TNCN chênh lệch | value from engine |
| I, J | Hạn theo luật; hạn sau khi dời ngày nghỉ | Excel dates |
| K | Ngày dự kiến nộp tiền | Excel date, **editable** |
| L | Số ngày chậm nộp | formula `=MAX(0, K−J)` (or `−1` per the verified convention) |
| M | Tiền chậm nộp | `=ROUND((G+H)*LATE_RATE*L, 0)` |
| N, O, P | Khung phạt min, max; mã khung + điều khoản | value from engine band |
| Q | Tổng thuế + chậm nộp | `=G+H+M` |

`LATE_RATE` is a named cell on `Can_Cu_Phap_Ly`, written as `num/den` from `lateInterestDailyRate`. A totals row sums E–H, M, Q. Because K is editable, the user can see what paying a week later costs; an agency's PDF cannot do that.

`Trinh_Tu_01_KHBS`: one row per period, oldest first: action by kind ("Nộp tờ khai lần đầu (quá hạn)" vs "Khai bổ sung 01/KHBS + 01-1/KHBS" vs "Chỉ nộp tiền"), form from `FormTemplate`, system, the numbers to enter as formulas into sheet 1, a done checkbox.

`Can_Cu_Phap_Ly`: from `trace`: provision, rule version, effective interval, citation id, as-of date.

**Artifact 2 — 4-screen annotated walkthrough** (`htkk_khbs_thuedientu`), with the oldest period's numbers:

| Screen | Frame | Highlighted |
|---|---|---|
| ① | HTKK desktop | Form and period selector, **Khai bổ sung** (red box, badge ①) |
| ② | HTKK desktop | Corrected boxes with the user's numbers; **Kết xuất XML** |
| ③ | thuedientu desktop | **Nộp tờ khai XML** (①) then **Nộp phụ lục rời** for the signed letter PDF (②) |
| ④ | eTax Mobile phone | **Nộp thuế**: principal and interest "tạm tính đến {plannedPaymentDate}; số chính xác theo eTax" |

Trap: HTKK is a Windows program and many household owners have only a phone. **⚠ VERIFY** whether eTax Mobile now offers supplementary filing for this form; if it does, the phone path replaces ①–③ and no XML is involved at all. Never-filed periods get the §2.2 filing walkthrough instead of this one.

**Artifact 3 — `tax_rescue_dossier_html` / `_pdf`.** Sections: exposure summary (principal, interest to the planned date, penalty **range** with "mức thực tế do cơ quan thuế quyết định"); Layer 2 strategy; per-period table; walkthrough; escalation box when triggered; letter; Q&A sheet.

*Công văn giải trình*, fully pre-filled: national header; `{signPlace}, ngày {signDate}`; "Kính gửi: {taxAuthority}"; taxpayer, MST, address, phone; subject line naming the periods; (1) reason, user-authored per C6; (2) table per period: form, declared, corrected, VAT and PIT difference, interest to the planned payment date; (3) remedy and dates; (4) attached documents, listed; (5) commitment; C4 letter sign block. The letter contains no penalty estimate and asks for leniency only when the user declared mitigating circumstances.

*Chuẩn bị trả lời khi cán bộ thuế liên hệ*: a deterministic base set (why late, where the corrected figure comes from, which inflows are not revenue, has the difference been paid) plus conditional questions by `kind` and flagged R-codes. Each answer names the page or sheet to show. Layer 2 may rephrase guidance only under the number-binding verifier.

---

## 3. In-chat walkthrough and action architecture

### 3.1 Card kinds (stored in `turns.canonical_cards_json`)

| `kind` | Renderer | Payload |
|---|---|---|
| `visual_walkthrough` | `<ExpertVisualWalkthrough spec onCopy />` | `{ v: 1, guideId, screenSpecVersion, spec, bindings[] }` |
| `inline_actions` (exists) | `<ExpertInlineActions />` | `{ actions[] }` |
| `filing_profile_request` | host: compact `FilingProfileForm` inside the bubble | `{ v: 1, sku, missing: FieldKey[] }` |
| `overdue_periods_request` | host: period picker, yes/no chips, date inputs | `{ v: 1, asked: QuestionKey[] }` |

### 3.2 Trigger rules

Triggers are evaluated by code after the reply is verified and before commit. They read tool usage, tool results and the **sanitized user text**. They never read the model's reply (fixes G-16). No new model tool is added: the 16-tool inventory is frozen for prompt-cache stability (`tools.ts:33-36`), and existing tools already carry the signal.

| Priority | Condition | Guide | Numbers shown |
|---|---|---|---|
| 1 | `get_deliverable_status` returned a `ready` `filing_pack` or `tax_rescue` run | that run's walkthrough | from the run's frozen payload (`runId` + artifact hash) |
| 2 | `calc_late_penalty` returned `ok` | `htkk_khbs_thuedientu` | that call's claims |
| 3 | `calc_hkd_tax` returned `ok` and intent is `how_to_file` | `etax_01_cnkd` | that call's claims |
| 4 | `calc_pit_finalization` returned `ok` and intent is `how_to_file` | `etax_02_qtt` | that call's claims |
| 5 | `get_retrieval_guide` for a Shopee or TikTok source | `shopee_tiktok_export` | none |
| 6 | `run_risk_snapshot` flagged R03 or R04, or intent is `debt_check` | `etax_debt_check` | none |
| 7 | closed intent table over the user's text (versioned, diacritic-folded) | matching guide | none |

Rules: at most one walkthrough per turn; none on a fallback turn; none if the guide's `ScreenSpec` is not active.

**Zero unbound numbers.** Each numeric field has a binding `{ kind: "claim", claimId } | { kind: "run", runId, boxCode }`. The builder formats the value from the bound record. A field with no binding is rendered as label only with `copyable: false`. `visual-guides.ts` contains no arithmetic.

**Zero PII in `turns`.** Admin fields (MST, name, account) are stored as `{ valueRef: "profile.taxCode" }`, never as values. They are resolved inside the scope key when the card is served. No placeholder such as "(Điền MST…)" is ever rendered: an unresolved ref omits the field. Cards never enter model context; history sent to the model is message text only.

**Commerce-free surfaces (`atum_bot`, any `commerceFree` session).** No `offer` chip, no link to a `commerceOnly` route, no price string, no `filing_profile_request` card (identifiers are entered on first-party web only), and walkthroughs are delivered without profile values.

**Chips.** `upload` and `lookup` stay as today. `navigate` gains "Điền thông tin tờ khai" → `/goi-ho-so?product={sku}#ho-so-hanh-chinh` for users who dismiss the inline form. The SDK chip kinds (`upload | navigate | offer | lookup | consent`) are sufficient.

### 3.3 Persistence, hydration, replay

1. Cards are written in the same commit as the canonical text (`executor.ts:1107-1136`), so no card exists before `persist` (I1.2-1).
2. `executeTurn` returns `visualWalkthrough` and `formCards` beside `inlineActions`. The replay branch (`executor.ts:635-667`) returns them from the saved cards.
3. `GET /api/chat` returns the same fields per assistant message. It must read cards through the repository, not through a raw PG query that exists only when `resolvePgExecutor()` is set (`route.ts:61-88`); otherwise the memory repo hydrates nothing.
4. Parity: the POST response, the GET hydration and a replay of the same turn are deep-equal after ref resolution. Figures bound to claims are frozen. Profile refs resolve to the current profile.
5. Bound: one walkthrough per turn, payload ≤ 8 KB. `onCopy` shows a toast; telemetry records `guideId` and `stepId`, never the value.

### 3.4 Asking for what is missing, without friction

**Filing profile.**

- The turn context gets `missingProfileFields` as a list of labels (no values). Nobi may say in one sentence what is missing and why.
- The same turn carries a `filing_profile_request` card: only the missing fields, the *Tra cứu MST* button, and Save. The form posts to the existing profile endpoint (`/api/checklist`), so identifiers never pass through chat text or a model.
- After Save the card collapses to "Đã lưu ✓" and the next chip appears ("Tạo bộ hồ sơ"). An `ExpertNudgeBar` `readiness_gap` chip shows "Còn {n} thông tin để điền sẵn tờ khai" until the gate passes.
- Guard: a reply that asks the user to type an MST, CCCD, account number, OTP or password into chat is a gate violation (extends ARCH §5.4 #11).
- If the user types an identifier anyway, it is masked before persistence and egress as today, it is **not** saved to the profile, and the card appears with "Nobi không lưu số bạn vừa gõ trong chat — bạn nhập vào ô bảo mật này nhé".

**Overdue periods.** These are not identifiers, so the dialogue can be conversational, but capture is structured. Nobi asks one thing at a time, and each question arrives with an `overdue_periods_request` card: which periods (chips generated from the calendar), was a return filed (yes / no / not sure), was tax paid and when (date input), has the tax office contacted you (three options). Answers are validated server-side and stored as `OverduePeriodInput`. The app action `record_declared_fact(return_filed)` replaces `propose_declared_fact` and writes to the same store after the user confirms. "Not sure" produces the debt-check walkthrough. Due dates are never asked.

**`/goi-ho-so`.** The same two components, with the gate status ("Đã đủ 9/9 — tờ khai sẽ được điền sẵn 100%"), a preview of which boxes will be filled, and for rescue the count of periods ready. The purchase button is enabled only when the evidence gate and the profile gate both pass.

---

## 4. Verification

### 4.1 Invariants

| ID | Invariant |
|---|---|
| **TA-1** | **Boundary.** No surface or artifact says or implies Nobitax is a licensed tax agent, or that it files, signs, submits or pays. The agent block on every form draft is blank. Nobi never requests an eTax / VNeID / bank password or OTP. Every mocked screen carries the illustration caption, no official emblem, empty OTP fields, and never a mocked success receipt. |
| **TA-2** | **No guarantee.** No "không bị phạt" guarantee anywhere. A penalty is always a range from the signed row with "do cơ quan thuế quyết định". Interest is always "tạm tính đến {date}". |
| **TA-3** | **One calculator, zero tax literals.** Every amount, rate, threshold, due date and day count in a deliverable or card comes from `@nobitax/tax-engine` output for that run or turn. No rate, threshold or day-count literal in `src/lib/deliverables/**`, `visual-guides.ts` or `worker/renderers/**`. In particular no `45`, `0.03`, `0.015`, `0.0003`, `0.7`. |
| **TA-4** | **Sector correctness.** HKD tax uses the per-line category rates of that tax year's rule row. An entry or source without a category holds the run; it is never defaulted. |
| **TA-5** | **Decree 398 is PIT-only.** `reliefVat` is 0 in engine output, workbook, form, payload and cards. Relief applies only when `resident === true`, revenue ≤ the row's ceiling and the period is inside the row's applicability. VAT is identical with and without relief. |
| **TA-6** | **Real calendar math.** Each overdue period has a statutory due date from the rule calendar, a holiday-shifted effective date, and explicit filing and payment dates. The band equals the engine's. A period with no rule set, no penalty row or an unsupported regime is held or marked `needs_professional`, never estimated. `never_filed` is never routed to `01/KHBS`. |
| **TA-7** | **Zero placeholders.** With a complete `FilingProfile`, no artifact byte and no card contains `[CẦN BẠN ĐIỀN]`, "(Điền …)", `undefined`, `null`, `NaN` or an empty required box. With an incomplete profile there is no checkout and no admission for `filing_pack` or `tax_rescue`. |
| **TA-8** | **Layer 2 is PII-free and number-bound.** The outbound request bytes contain no name, MST, personal id, address, phone, email, account number, filename, payer name or user free text. Every numeral in the returned memo is in the input fact set, else the deterministic memo is used. No model-written sentence appears in the reason paragraph of the letter. |
| **TA-9** | **Form integrity.** Form code comes from the engine for the regime and period. Box codes and labels come only from an active `FormTemplate` row for that form version. Box values equal the corresponding claims. A PIT form contains no VAT. |
| **TA-10** | **Card discipline.** Walkthrough triggers are deterministic and never read model text. One per turn. Every number is bound to a claim or a frozen run. No identifier is persisted in `turns`. POST, GET and replay are equal. |
| **TA-11** | **Commerce-free.** On Atum, Bot or any commerce-free session: zero offer chips, zero prices, zero links to `commerceOnly` routes, zero profile values in cards; a checkout request answers `403`. |
| **TA-12** | **Copy and evidence discipline.** Sign labels, the mock caption and disclaimers live in the copy pack under the SHA-256 stamp (`npm run check:copy-hash`). The string "Đèn Giao Thông" appears nowhere in `src`, `worker`, `public/samples`, the copy pack or any artifact. The scorecard is never green on incomplete evidence. Every artifact prints `as_of_date`, `version_set` and `evidence_snapshot_hash`. |

### 4.2 Acceptance fixtures (vitest + pytest, no paid inference)

Expected amounts below are what `calcHkdTax` must return under `rules-2026.ts` / `rules-2025.ts` before any platform credit.

| Fixture | Scenario → expected |
|---|---|
| F-TA-01 | HKD `distribution`, 2026, revenue 1,8 tỷ, resident → VAT 18.000.000; PIT base 4.000.000; relief 1.200.000; PIT 2.800.000; form `01/CNKD`; S2a. (Today's code prints 54.000.000 and 8.400.000.) |
| F-TA-02 | HKD `services`, 2026, 1,2 tỷ, resident → VAT 60.000.000; PIT 4.000.000 − 1.200.000 = 2.800.000 |
| F-TA-03 | HKD `distribution` 900 triệu + `services` 600 triệu, 2026 → threshold allocated to services first (600) then distribution (400); PIT base 2.500.000; VAT 39.000.000 |
| F-TA-04 | HKD 700 triệu, 2026 → no tax; form `01/TKN-CNKD`; S1a; no `01/CNKD` string in the pack |
| F-TA-05 | F-TA-01 with `resident = false`, and with revenue above the ceiling → relief 0; VAT unchanged in both |
| F-TA-06 | HKD `distribution`, **2025**, 300 triệu → PIT 1.500.000 on full revenue; VAT 3.000.000; no relief row cited |
| F-TA-07 | Entity with one unmapped source → run held `needs_classification`; no artifact |
| F-TA-08 | Salaried, two payers, refund → `pit_workbook_xlsx` renders; form `02/QTT-TNCN`; the substring "GTGT" is absent from workbook and form; refund bank required |
| F-TA-09 | Rescue period `2025-Q3`, `never_filed`, tax due, planned dates 2026-12-15 → due 2025-10-31 (Friday, no shift); 410 days by `daysBetween` (409 if the exclusive convention is confirmed); band `late_over_90_with_tax` 7,5–12,5 triệu; cliff flag; escalation box; action "Nộp tờ khai lần đầu", not `01/KHBS` |
| F-TA-10 | Rescue period `2026-Q1`, `filed_understated` (original filed on time), `inspectionStatus = none`, payment 2026-12-15 → statutory 2026-04-30 shifts to **2026-05-04**; `daysLate` 0; `interestDays` 225 (224 if exclusive); band `null`; interest only; action `01/KHBS` |
| F-TA-11 | Rescue with a 2024 period and no `RULESET_2024` → that period `rule_unavailable`; totals exclude it; copy lint fails if the SKU copy still says 2024 |
| F-TA-12 | Workbook recomputed by a formula engine after changing K (payment date) by +7 days → M increases by exactly `ROUND((G+H) × LATE_RATE × 7)`; all `Tinh_Thue` cells equal engine fields to the đồng |
| F-TA-13 | Complete profile → byte scan of every artifact and card finds none of the TA-7 strings. Incomplete profile → offer without button, checkout `422 filing_profile_incomplete`, no purchase row |
| F-TA-14 | Profile save with PG failing → API error to the client; no "saved" toast; no memory-only profile |
| F-TA-15 | Synthetic MST, name, address and account planted in the profile, and an MST typed inside `delayReasonText` → absent from the recorded outbound LLM bytes |
| F-TA-16 | LLM stub returns a memo with one invented amount, then one with a guarantee phrase → both runs use `deterministic_fallback` |
| F-TA-17 | `tax_rescue` letter → reason paragraph equals the user's confirmed text or the coded template; `explanationReasonParagraph` is not in the LLM schema |
| F-TA-18 | No active `FormTemplate` for a form → no `[nn]` code printed; guide uses field names; with an active row, each `data-box` value equals its claim |
| F-TA-19 | Model reply mentions "HTKK" while no trigger condition holds → no walkthrough card. `calc_hkd_tax` ok + `how_to_file` → one card; every amount equals a claim of that turn |
| F-TA-20 | Card persisted → `canonical_cards_json` contains no digit run matching the profile's MST or account; POST, GET and replay deep-equal; works with the memory repo |
| F-TA-21 | The F-TA-19 turn on `atum_bot` → card has no profile values; zero offer chips; no `/goi-ho-so` or `/nap-tin-nhan` href |
| F-TA-22 | Repo and artifact scan → zero "Đèn Giao Thông"; `check:copy-hash` passes with the new locked strings; literal lint (C1) passes |
| F-TA-23 | Every mock in every artifact → caption present, OTP inputs empty, no success receipt, agent block blank |

### 4.3 Autonomous Playwright E2E

**Harness to add:** `@playwright/test` dev dependency, `playwright.config.ts`, `tests/e2e/tax-agency.spec.ts`, script `test:e2e`. Runs against `next start`, the local worker on `:3101`, the PayOS test webhook, and a local stub at `OPENROUTER_BASE_URL` that records request bodies and returns scripted replies (the memo call is server-side, so browser interception cannot see it). Seeds: persona A (HKD `distribution`, 1,8 tỷ, Shopee + bank fixtures), persona B (salaried, two payers), persona C (HKD with two overdue periods). Every stage saves a full-page screenshot; the run fails on any page error or 5xx.

| Stage | Action | Assertions |
|---|---|---|
| E1 | Open `/?landing=1` | Logo 02 (Sun-Halo) mark visible; the "không phải Đại lý thuế" disclaimer present; zero "Đèn Giao Thông" |
| E2 | Sign in, consent, create persona A | Entity pill shows the entity; `/chat` loads empty |
| E3 | Ask a threshold question | Reply shows the "Căn cứ pháp lý" strip with ≥ 1 verified citation; no unverified citation chip |
| E4 | Ask how to export the Shopee report | Inline chip `upload:shopee_settlement`; `shopee_tiktok_export` card with desktop frames and no amounts; tap chip → upload sheet → upload fixture → confirmation in chat |
| E5 | Upload the remaining fixtures | Readiness ring reaches required/required |
| E6 | Ask for the tax and how to file on eTax Mobile | One `[role=region]` walkthrough; 4 phone frames; badges ①②③; amounts 18.000.000đ and 2.800.000đ; *Chép* puts the exact digits on the clipboard; reload → identical card; DB check: no MST in `canonical_cards_json` |
| E7 | Ask Nobi to prepare the filing pack before the profile exists | `filing_profile_request` card; reply does not ask to type an MST; typing an MST in chat → stored masked, secure-form hint shown |
| E8 | Open `/goi-ho-so?product=filing_pack` | Buy button disabled with the profile reason; invalid MST rejected; fill `FilingProfileForm` (sector `distribution`, resident, bank) → "Đã điền sẵn 100%"; button enabled |
| E9 | Buy `risk_audit` (190.000đ) | +20 messages once; stages 1/4 → 4/4; download refused `422` without the draft checkbox; HTML has 14 rows R01–R14 with exact labels, debt-check walkthrough with zero amounts, request templates pre-filled, dated 30-day plan; `.ics` events equal the engine calendar for 12 months |
| E10 | Buy `filing_pack` (390.000đ) | +30 once. `.xlsx` parsed: expected sheet names; named cell `VAT_RATE_distribution = 0.01`; no formula contains `0.03` or `0.015`; recomputed totals 18.000.000 and 2.800.000 (minus fixture platform credit). HTML: `data-box` values, `[data-sign-block]` with the locked label, 4 phone frames with red rectangles and the user's numbers, zero TA-7 strings. Payload JSON validates. No `.xml` artifact |
| E11 | Switch to persona B, buy `filing_pack` | `02/QTT-TNCN`; no "GTGT"; refund bank block; `Bieu_Thue` has 5 brackets for 2026 |
| E12 | Switch to persona C; give two overdue periods through the chat card; buy `tax_rescue` (590.000đ) | +50 once. `.xlsx`: sheets `Tong_Hop_Nhieu_Nam`, `Trinh_Tu_01_KHBS`, `Can_Cu_Phap_Ly`; column L cells are formulas giving 410 and 225 interest days (per the verified convention); no cell equals a constant 45; band 7,5–12,5 triệu on the first period, none on the second. HTML: letter fully pre-filled, locked letter sign label, Q&A sheet ≥ 4 items, walkthrough highlighting *Khai bổ sung*, *Kết xuất XML*, *Nộp tờ khai XML*, *Nộp phụ lục rời*, *Nộp thuế* |
| E13 | Inspect the stub's recorded requests; rerun one purchase with the stub returning an invented number | No profile value or free text in any request body; artifact shows the deterministic memo |
| E14 | Repeat E6 in a commerce-free session; POST a checkout directly | Zero offer chips, prices or commerce links; card without profile values; `403` |
| E15 | Open `/admin` as admin, then as a normal user | Revenue equals the sum of the purchases made in this run; one LLM cost row per `deliverable_memo_*` call; margin shown; non-admin refused |
| E16 | Scan all downloads and visited pages | Zero forbidden-guarantee phrases, zero "Đèn Giao Thông", every mock captioned, every artifact stamped with as-of date, version set and evidence hash |

---

## 5. Build order (working path first)

| Slice | Outcome | Closes |
|---|---|---|
| S0 | Stop sending `delayReason` to the LLM; route the memo call through the egress screen and endpoint check; remove the model-written letter paragraph. PII leaves today, so this is first. | G-10 |
| S1 | `prepare` calls the engine; snapshot carries engine output and rule rationals; renderers lose their defaults; literal lint; fixtures F-TA-01..08. One HKD `filing_pack` proven end to end with right numbers. | G-01..05, G-09, G-11, G-12, G-14 |
| S2 | `FilingProfile` v2, three-point gate, worker no-placeholder assertion, loud save failure. | G-13, G-15 |
| S3 | `OverduePeriodInput`, `resolveStatutoryDueDate`, per-period engine calls, rescue workbook and letter; 2024 decision applied. | G-06, G-07, G-21 |
| S4 | `FormTemplate` and `ScreenSpec` rows signed by the reviewer; form draft, sign blocks, walkthrough rendered in dossiers; ledger template. | G-08, G-19, G-20 |
| S5 | Card kinds, deterministic triggers, persistence, hydration, in-chat profile and period capture. | G-16 |
| S6 | Copy pack update and re-stamp, residue cleanup, Playwright suite, then one Astra review of the assembled change. | G-17, G-18 |

---

## 6. Decisions and verifications needed

**Owner decisions**

| ID | Decision | Recommendation |
|---|---|---|
| OD-1 | The locked draft watermark also covers pages the user signs and hands in (the letter). | Keep the watermark on the dossier; on signable pages replace it with a small footer "Soạn bằng công cụ Nobitax — người nộp thuế tự kiểm tra và chịu trách nhiệm nội dung". Status quo (watermark everywhere) until decided. |
| OD-2 | `tax_rescue` is sellable in code but forbidden in the architecture plan. | Amend ARCH §4.5.2 with an eligibility row (HKD and PIT; *khoán* periods excluded; inspection already announced → escalation only) and fix the stale comments. |
| OD-3 | 2024 coverage. | Sign `RULESET_2024` and 2024 holidays, or change the SKU copy to 2025–2026 now. |
| OD-4 | HTKK / eTax XML. | Not in v1 (§2.2 item 3). |
| OD-5 | Refund rule for a paid run held on `filing_profile_incomplete`. | Cannot occur if the checkout gate holds; keep AG-3 as the fallback. |

**Reviewer verifications (each becomes a signed row or a recorded `verifiedOn`)**

1. Box codes and layout of every form version used: `01/CNKD`, `01/TKN-CNKD`, `02/QTT-TNCN`, `01/KHBS`, `01-1/KHBS`, per tax year.
2. S1a-HKD and S2a-HKD column lists from the TT 152/2025 appendix.
3. Interest day-count convention (inclusive or exclusive of the payment day) under the provision the penalties row cites.
4. Whether individuals and households now use a 12-digit personal id as the tax identifier, and the MST check-digit rule.
5. Current name of the managing tax authority level, so no static copy says "Chi cục Thuế" if that is obsolete.
6. Retention period and citation for household records.
7. Menu labels and paths in eTax Mobile, HTKK and thuedientu; whether eTax Mobile supports supplementary filing for HKD; whether a paper return must be the HTKK print-out.
8. Which penalty row governs a violation dated before 2025-01-01.
