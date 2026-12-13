# E-Invoice Obligation and Verification

Use when the user asks about e-invoice registration obligations, deadlines after crossing a revenue threshold, or checking an uploaded XML invoice.

## Procedure
1. Call `lookup_legal_provision` or `search_legal_corpus` for current e-invoice obligations and registration grace periods.
2. When inspecting an uploaded XML invoice in the active entity vault, call `check_invoice` with the scoped document reference.
3. State clearly that local XML structure and arithmetic checks do not query the tax authority portal and do not prove active registration.
4. If registration or issuance is overdue, call `calc_late_penalty` to show estimated penalty ranges.
5. End with one clear next step.
