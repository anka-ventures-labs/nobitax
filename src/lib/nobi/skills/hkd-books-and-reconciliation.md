# HKD Books and Reconciliation

Use when the user asks about required HKD ledgers or reconciling bank statements, marketplace settlements, and sales books.

## Procedure
1. Call `get_evidence_checklist` to inspect missing periods, unmatched sources, and blurry confirmation fields.
2. Call `get_reconciliation` when books, bank statements, and platform reports are present for the target period.
3. Explain the three mismatch groups clearly: unbooked bank inflows, booked sales missing from bank, and platform settlement differences.
4. Never count unclassified bank deposits as revenue and never silently exclude them; ask the user to classify them so threshold checks stay accurate.
5. End with one clear next step.
