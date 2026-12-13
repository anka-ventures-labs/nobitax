# Third-Party Notices and Attribution

Nobitax (`@nobitax/tax-engine` and `@nobitax/legal-core`) adopts, adapts, or follows contracts from the following open-source projects. All upstream licenses and copyright notices are preserved below.

---

## 1. `googlesky/thue-2026` — MIT License
- **Repository:** https://github.com/googlesky/thue-2026
- **Commit inspected:** `2e67d2ee3437a36860e7e4823ed183b7e5c2deb4` (2026-09-30)
- **Usage in Nobitax:** Clean-room adapted deterministic tax formulas, 2025 vs 2026 Vietnam PIT brackets/deductions/caps, regional minimum wages, BHXH/BHYT/BHTN ceilings, HKD `allocateThreshold()` person-year line allocation, late-payment daily interest math, and 2026–2027 Vietnam public holiday schedules in `packages/tax-engine/` (refactored to remove clock access, floating-point math, implicit zero expenses, and hard-coded constants in favor of signed versioned rule tables and typed `ClaimRecord`s).
- **License:** MIT License

## 2. `hoangtuanvu/vn-legal-validity` — Apache License 2.0 (Code) / CC BY 4.0 (Published Packs)
- **Repository:** https://github.com/hoangtuanvu/vn-legal-validity
- **Commit inspected:** `bf82331b3fd5f854733e09d7d23e5254e14f883c` (v0.4.0, 2026-12-12)
- **Usage in Nobitax:** Document and article-level validity state enums (`in_force`, `ended`, `forthcoming`, `not_issued`, `suspended`, `conflict`, `ambiguous`, `absent`, `not_yet`, `article_amended`, `article_repealed`, `article_unverified`, `phantom_article`), lean validity projection contract, and citation verification safety invariants in `packages/legal-core/src/validity/`.
- **Pack metadata attribution (CC BY 4.0):** ViLeOn and `th1nhng0/vietnamese-legal-documents` (metadata only; no third-party full text redistributed).
- **License:** Apache License 2.0

## 3. `nguyenvansuai/skill-ho-kinh-doanh` — MIT License
- **Repository:** https://github.com/nguyenvansuai/skill-ho-kinh-doanh
- **Commit inspected:** `e11fab9773812dd74bf21e548c621a12eaea31b7` (2026-11-19)
- **Usage in Nobitax:** Household business (HKD) obligation structures, Decree 125/2020 (amended by Decree 310/2025 & Decree 291/2026) penalty band reference structure, `[?]` unreadable-digit refusal principle, and RFC 5545 `.ics` tax calendar layout in `packages/tax-engine/`.
- **License:** MIT License

## 4. `tndvnn/tncn` — MIT License
- **Repository:** https://github.com/tndvnn/tncn
- **Commit inspected:** `e29c606196b3fcb4fb1efdf7fc2af78046bfe579` (2026-10-24)
- **Usage in Nobitax:** Curated 2025–2026 Vietnam PIT/HKD legal corpus watchlist structure, trust-tier separation (Tier 1 official statutes vs Tier 2 guidance), and official-host allowlist / SEO-legal-site blocklist rules in `packages/legal-core/`.
- **License:** MIT License
