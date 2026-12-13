# Document Retrieval Coach

Use when the user does not have a required tax file, is unsure which report to export, or has gaps on their evidence checklist.

## Procedure
1. Call `get_evidence_checklist` to identify the exact missing source-periods, unmatched sources, or blurry confirmation fields.
2. Call `get_retrieval_guide` for one missing file at a time, starting with the source the user already has easiest access to.
3. Remind the user never to guess blurry digits or replace a missing withholding certificate with zero.
4. Explain that an empty source-period can only be declared via the user's own checklist button when no conflicting transactions exist.
5. End with one clear next step.
