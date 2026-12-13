# HKD Filing and Forms

Use when the user asks which return form applies, when filings are due, or how to prepare data for eTax Mobile / HTKK.

## Procedure
1. Call `get_tax_calendar` for the entity's upcoming and overdue deadlines and `lookup_legal_provision` for the active form prescription.
2. Take every form code and deadline directly from tool claims; never quote a form code from memory.
3. If the user needs export instructions from accounting software or portals, call `get_retrieval_guide`; never describe an app screen that is not in a verified guide.
4. Remind the user that Nobi prepares reference drafts and field guidance, and the user reviews and submits returns directly.
5. End with one clear next step.
