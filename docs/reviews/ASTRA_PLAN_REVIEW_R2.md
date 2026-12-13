# Nobitax / Nobi · Architecture verification · Round 2

**Verdict — SHIP** · Codex Astra · 13 December 2026

All six [Round 1](ASTRA_PLAN_REVIEW_R1.md) blockers are closed for the synthetic build. No new P0/P1 regression found. The release gates in A §8.1 remain in force.

**Reuse check.** The plan retains the SDK runtime, consent checkpoints and durable workflow (A:95–100), Moon’s starter reservation and link patterns (A:45,117), and the Python validity projection (A:411–414). The host handles scoped access, final rendering and checkout eligibility.

**Evidence.** A = [architecture](../ARCHITECTURE_PLAN.md) v0.2 `6dbaeb4c`, P = [product and tools](../PRODUCT_AND_TOOLS.md) v0.2 `15f096a8`, C = [locked copy](../design/nobi-copy-pack.md) v0.4 `ccc2222c` (SHA-256 prefixes). Both specs pin C’s full hash. I checked the 48 invariant IDs, 54 fixture IDs, 16 tool definitions and all 14 labels locally. The fixtures describe acceptance tests for the build. No runtime tests or legal certification were performed.

## Verification

| R1 | Result | Contract and acceptance evidence |
|---|---|---|
| P1.1 | CLOSED | A §10.1, F1.1-01–08 · P:71–72,128,337,608 · C:107–118,129–133. A match only offers Connect. Explicit choice, claim and acknowledged binding precede access. Epoch checks cover delayed delivery and replay. The self-only picker resets context and rejects stale actions and foreign handles. |
| P1.2 | CLOSED | A §10.2, F1.2-01–07 · P:111,161,217,831 · C:166,326. Drafts and the single repair stay private. All surfaces deliver committed bytes under one deadline. Failed verification releases the reservation and gives no verdict. Only a verified complete green run can use C:17. English stays off pending its fallback. |
| P1.3 | CLOSED | A §10.3, F1.3-01–09 · P:336–379,399–425 · C:164–167. Typed claims bind role, scope, period, polarity, units and provision through localization. Tests cover swapped tax lines, obsolete user figures, partial years, empty matches, exact number formats and pinned-version rollback. |
| P1.4 | CLOSED | A §10.4, F1.4-01–12 · P:75–93,198–209 · C:23–61,65–86. Baseline and document grants are separate. Localized receipts, withdrawal epochs, local OCR, confirmed-only model inputs, endpoint restrictions, accessible rights and reconciled erasure are specified. AG-1 covers real accounts. The responsibility clause appears in checkpoint 2 and checkbox 1, with counsel review at AG-3. |
| P1.5 | CLOSED | A §10.5, F1.5-01–12 · P:148–150,169–179,239–263 · C:168–169,310. Coverage includes discovered payers, material unknowns, revalidated zero declarations and person-year history. F1.5-09 rejects incomplete checkout with `evidence_incomplete`, no purchase row or PayOS link. F1.5-12 preserves entitlement on later drift, grants the bonus once and waits for complete evidence before admission. Uncertain calls require reconciliation. |
| P1.6 | CLOSED | A §10.6, F1.6-01–06 · P:116–117,155–161,287 · C:239–252. R01–R14 match byte-for-byte. The snapshot uses R01/R03/R05/R11 and excludes green. X2 remains disabled. G08/G09 separate PIT relief from VAT. G25 separates 2026 from the pending 2027 rule. Initial import and updates require signed, tested rows. |

The owner’s rollout governs C:278’s stale Phase 2 annotation (P:305,846). Five starter messages are reserved atomically per account. Deterministic snapshots, guides and uploads remain free. Sales begin with eligible audits, then HKD and PIT filing packs after AG-4. `tax_rescue` stays unsellable through Phase 9 clearance. No free rerun.

## P2 follow-ups

- **Notice and deletion copy.** Before the first receipt, align the notice on `2026-12-v4` across A, P and C and regenerate the localized digests and copy hash. No existing receipt needs migration. Resolve C:77’s immediate permanent deletion promise against A:606,625’s asynchronous sweeps and backup expiry before AG-1 (P:848,857).
- **Atum.** P:167–170,838 explicitly exclude both payment-bearing lines at C:168–169 from shared Bot chat and reader pages. Use neutral checklist progress there until approved variants exist. Check history, chips, pushes and direct reader routes as well.
- **Lookup and search.** Keep `lookup_public_business_tax_id` a flagged host action (A:392,884 · P:612,856 · C:170–173). HKD lookup is name-only. Reject 12-digit CCCD/HKD-MST before dispatch and discard owner IDs from results. Confirmation creates a dated declaration only. General `web_search` is outside v0.2. Before enabling it, extend F1.4-05 to assert outgoing queries exclude CCCD, phone, bank details, email, salary and vault context. Block uncertain queries, tag source authority, filter SEO legal blogs and treat results as untrusted discovery leads. Search cannot issue statutory claim IDs or override deterministic calculators.
