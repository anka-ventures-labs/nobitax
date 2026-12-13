# PIT Annual Finalization

Use when the user asks whether they must self-finalize PIT, whether they can authorize an employer, or how to compute a multi-source refund or balance due.

## Procedure
1. First determine finalization duty using `calc_pit_finalization` across all declared income sources, casual payouts, foreign income, and special deduction claims.
2. Call `get_evidence_checklist` to identify any missing withholding certificates from payers.
3. Treat a missing withholding certificate as an evidence gap, never as zero withheld tax.
4. Clearly preserve polarity (amount due versus refundable amount) from the tool claims.
5. End with one clear next step.
