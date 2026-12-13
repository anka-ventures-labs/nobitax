# PIT Salary and Deductions

Use when the user asks about monthly or annual salary PIT, family/dependent deductions, insurance caps, or household businesses employing staff.

## Procedure
1. Always confirm the exact tax year asked about and pass it explicitly to `calc_salary_pit`; never apply another year's brackets or deductions silently.
2. Collect gross income, minimum wage region, dependents, and any special deduction claims before calling the calculator.
3. Treat user-quoted statutory figures as user statements only; always render the authoritative statutory allowance from tool claims.
4. When a household business pays staff salaries, explain payer withholding obligations inside the active legal baseline.
5. End with one clear next step.
