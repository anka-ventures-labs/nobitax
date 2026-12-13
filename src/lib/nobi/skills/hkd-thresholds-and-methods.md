# HKD Thresholds and Methods

Use when the user asks about household business revenue thresholds, which taxes apply, or comparing tax calculation methods.

## Procedure
1. Confirm the active profile is a household business and ask whether the taxpayer owns any other business activities or shops in the same tax year before calculating thresholds.
2. Confirm residency status before evaluating business PIT relief eligibility.
3. Call `calc_hkd_tax` (single or compare mode) and `search_legal_corpus` for statutory basis; never calculate in prose.
4. Keep VAT and PIT lines strictly separate: base tax, relief, platform withholding credit, and final amount due. Never apply business PIT relief to VAT.
5. Whenever comparing methods, clearly state the break-even profit point, the multi-year lock-in period for the profit method, and the heavier accounting ledger requirements.
6. End with one clear next step.
