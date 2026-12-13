/**
 * Versioned administrative penalty bands (Decree 125/2020 amended by Decree 310/2025 & Decree 291/2026)
 * and late-payment interest (Law 108/2025 Art. 16: 0.03%/day).
 * Individual / HKD penalty = 50% of organization amount.
 */

import { makeRational } from '../math/exact.js';
import type { Money, RationalRate, RuleRow } from '../types.js';

export interface LateFilingPenaltyBand {
  readonly id: string;
  readonly minDays: number;
  readonly maxDays: number | null; // null = unbounded (>90)
  readonly requiresMitigating?: boolean;
  readonly zeroTaxOnly?: boolean;
  readonly requiresTaxPaidBeforeInspection?: boolean;
  readonly isWarningOnly?: boolean;
  readonly orgMinVnd: Money;
  readonly orgMaxVnd: Money;
  readonly individualMinVnd: Money;
  readonly individualMaxVnd: Money;
  readonly individualUsualVnd: Money;
  readonly provision: string;
}

export interface PenaltyRulesPayload {
  readonly individualRatio: RationalRate; // 1/2 of organization
  readonly lateInterestDailyRate: RationalRate; // 3/10000 = 0.03%/day
  readonly evasionCliffDays: number; // 90 days
  readonly supplementaryReturnYears: number; // 5 years
  readonly misdeclarationRate: RationalRate; // 20%
  readonly bands: readonly LateFilingPenaltyBand[];
}

export const PENALTY_RULES_2026_ROW: RuleRow<PenaltyRulesPayload> = {
  id: 'vn_penalty_rules_2026',
  domain: 'tax_penalty.late_filing_and_interest',
  version: '2026-12-v1',
  appliesFrom: '2025-01-01',
  appliesTo: null,
  effectiveFrom: '2026-07-01',
  effectiveTo: null,
  status: 'active',
  sourceHash: 'sha256:nd125-2020-nd310-2025-nd291-2026-luat108-2025',
  provision:
    'Nghị định 125/2020/NĐ-CP Điều 13 (sửa đổi bởi Nghị định 310/2025/NĐ-CP, Nghị định 291/2026/NĐ-CP); Luật Quản lý thuế 108/2025/QH15 Điều 16, Điều 44, Điều 45',
  citationId: 'nd-125-2020-nd-cp:d13',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  dataAsOf: '2026-12-12',
  payload: {
    individualRatio: makeRational(1, 2, 'multiplier'),
    lateInterestDailyRate: makeRational(3, 10_000, 'per_day'),
    evasionCliffDays: 90,
    supplementaryReturnYears: 5,
    misdeclarationRate: makeRational(20, 100, 'percent'),
    bands: [
      {
        id: 'late_1_5_mitigating_warning',
        minDays: 1,
        maxDays: 5,
        requiresMitigating: true,
        isWarningOnly: true,
        orgMinVnd: 0,
        orgMaxVnd: 0,
        individualMinVnd: 0,
        individualMaxVnd: 0,
        individualUsualVnd: 0,
        provision: 'Nghị định 125/2020/NĐ-CP Điều 13 khoản 1',
      },
      {
        id: 'late_1_30',
        minDays: 1,
        maxDays: 30,
        orgMinVnd: 2_000_000,
        orgMaxVnd: 5_000_000,
        individualMinVnd: 1_000_000,
        individualMaxVnd: 2_500_000,
        individualUsualVnd: 1_750_000,
        provision: 'Nghị định 125/2020/NĐ-CP Điều 13 khoản 2',
      },
      {
        id: 'late_31_60',
        minDays: 31,
        maxDays: 60,
        orgMinVnd: 5_000_000,
        orgMaxVnd: 8_000_000,
        individualMinVnd: 2_500_000,
        individualMaxVnd: 4_000_000,
        individualUsualVnd: 3_250_000,
        provision: 'Nghị định 125/2020/NĐ-CP Điều 13 khoản 3',
      },
      {
        id: 'late_61_90_or_over_90_zero_tax',
        minDays: 61,
        maxDays: 90,
        orgMinVnd: 8_000_000,
        orgMaxVnd: 15_000_000,
        individualMinVnd: 4_000_000,
        individualMaxVnd: 7_500_000,
        individualUsualVnd: 5_750_000,
        provision: 'Nghị định 125/2020/NĐ-CP Điều 13 khoản 4',
      },
      {
        id: 'late_over_90_zero_tax',
        minDays: 91,
        maxDays: null,
        zeroTaxOnly: true,
        orgMinVnd: 8_000_000,
        orgMaxVnd: 15_000_000,
        individualMinVnd: 4_000_000,
        individualMaxVnd: 7_500_000,
        individualUsualVnd: 5_750_000,
        provision: 'Nghị định 125/2020/NĐ-CP Điều 13 khoản 4; Luật 108/2025/QH15 Điều 45 khoản 4 điểm l',
      },
      {
        id: 'late_over_90_with_tax',
        minDays: 91,
        maxDays: null,
        requiresTaxPaidBeforeInspection: true,
        orgMinVnd: 15_000_000,
        orgMaxVnd: 25_000_000,
        individualMinVnd: 7_500_000,
        individualMaxVnd: 12_500_000,
        individualUsualVnd: 10_000_000,
        provision: 'Nghị định 125/2020/NĐ-CP Điều 13 khoản 5; Luật 108/2025/QH15 Điều 45 khoản 4 điểm l',
      },
    ],
  },
};
