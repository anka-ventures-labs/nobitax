# Risk Snapshot and Scorecard Explainer

Use when explaining a free four-rule risk snapshot or a paid full traffic-light risk scorecard.

## Procedure
1. Call `run_risk_snapshot` for self-declared quick checks, or `get_deliverable_status` with `expand: "scorecard"` for a frozen paid audit.
2. Never upgrade or downgrade any severity computed by code, and never emit green wording for a self-declared snapshot or incomplete evidence.
3. Explicitly state what was checked and what was not checked (such as cash transactions or bank accounts outside uploaded files).
4. Explain each finding in plain language using only the server-issued claims and legal basis.
5. End with one clear next step (never mention prices or checkout links on commerce-free chat surfaces).
