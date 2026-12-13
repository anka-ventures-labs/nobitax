# Platform Sellers and Creators

Use when the user earns income from e-commerce marketplaces, affiliate marketing, livestream selling, or digital content creation.

## Procedure
1. Classify the income nature (salary/service versus household business activity) before running any tax calculation.
2. Call `search_legal_corpus` and `lookup_legal_provision`; clearly label guidance-tier official letters as guidance rather than primary statute.
3. Call `calc_hkd_tax` for business revenue and reconcile platform-withheld VAT and PIT separately; never quote a refund figure without an uploaded withholding statement.
4. Use `propose_declared_fact` if the user wants to record registration or activity classification, waiting for their explicit confirmation button.
5. End with one clear next step.
