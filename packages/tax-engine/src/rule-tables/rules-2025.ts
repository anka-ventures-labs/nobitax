/**
 * Versioned 2025 Vietnam Tax Rule Table (7 PIT brackets, 11M/4.4M deductions, 100M HKD threshold).
 * Adapted from MIT googlesky/thue-2026 with strict manifest metadata and zero clock usage.
 */

import { makeRational } from '../math/exact.js';
import type { CivilDate, Money, RationalRate, RuleRow } from '../types.js';

export type RegionCode = 1 | 2 | 3 | 4;

export type HkdBusinessCategory =
  | 'distribution'
  | 'services'
  | 'rental_agency'
  | 'production'
  | 'digital_content'
  | 'other';

export interface PitBracket {
  readonly min: Money;
  readonly max: Money | null; // null = unbounded
  readonly rate: RationalRate;
}

export interface PitRulesPayload {
  readonly taxYear: number;
  readonly brackets: readonly PitBracket[];
  readonly personalDeductionMonthly: Money;
  readonly dependentDeductionMonthly: Money;
  readonly medicalDeductionAnnualCap: Money;
  readonly educationDeductionAnnualCap: Money;
  readonly voluntaryPensionMonthlyCap: Money;
  readonly dependentIncomeMonthlyLimit: Money;
  readonly casualWithholdingRate: RationalRate;
  readonly casualWithholdingThreshold: Money;
  readonly casualWithholdingThresholdBeforeH2?: Money;
  readonly casualWithholdingEffectiveH2Date?: CivilDate;
  readonly casualNoSettlementMonthlyAvgLimit: Money;
  readonly insuranceRates: {
    readonly bhxh: RationalRate;
    readonly bhyt: RationalRate;
    readonly bhtn: RationalRate;
  };
  readonly baseSalaryH1: Money;
  readonly baseSalaryH2: Money;
  readonly baseSalaryH2EffectiveDate: CivilDate;
  readonly insuranceCapMultiplier: number; // 20x
  readonly regionalMinWages: Record<RegionCode, Money>;
  readonly finalizationForm: string;
}

export interface HkdProfitBracket {
  readonly minRevenue: Money;
  readonly maxRevenue: Money | null;
  readonly rate: RationalRate;
}

export interface HkdReliefPayload {
  readonly enabled: boolean;
  readonly appliesToTax: 'PIT_ONLY';
  readonly neverApplyToVat: true;
  readonly requiresResident: true;
  readonly revenueCeiling: Money;
  readonly reliefRate: RationalRate;
  readonly provision: string;
  readonly citationId: string;
}

export interface HkdRulesPayload {
  readonly taxYear: number;
  readonly exemptThreshold: Money;
  readonly percentageMethodMaxRevenue: Money | null; // null for 2025 (no 2026 profit-method split)
  readonly supportsProfitMethod: boolean;
  readonly profitMethodLockYears: number;
  readonly pitRates: Record<HkdBusinessCategory, RationalRate>;
  readonly vatRates: Record<HkdBusinessCategory, RationalRate>;
  readonly profitBrackets: readonly HkdProfitBracket[];
  readonly einvoiceGraceDaysAfterPeriodEnd: number;
  readonly exemptNoticeForm: string;
  readonly quarterlyReturnForm: string;
  readonly profitFinalizationForm: string;
  readonly relief: HkdReliefPayload | null;
}

export interface RentalRulesPayload {
  readonly taxYear: number;
  readonly exemptThreshold: Money;
  readonly vatRate: RationalRate;
  readonly pitRate: RationalRate;
  readonly pitExcessOnlyOverThreshold: boolean;
  readonly profitMethodAllowed: false;
  readonly returnForm: string;
}

export interface TaxYearRuleSet {
  readonly taxYear: number;
  readonly versionSet: string;
  readonly pitRow: RuleRow<PitRulesPayload>;
  readonly hkdRow: RuleRow<HkdRulesPayload>;
  readonly hkdReliefRow?: RuleRow<HkdReliefPayload>;
  readonly rentalRow: RuleRow<RentalRulesPayload>;
}

export const PIT_RULES_2025_ROW: RuleRow<PitRulesPayload> = {
  id: 'vn_pit_2025',
  domain: 'pit.salary_and_finalization',
  version: '2025-12-v1',
  appliesFrom: '2025-01-01',
  appliesTo: '2025-12-31',
  effectiveFrom: '2020-07-01',
  effectiveTo: '2025-12-31',
  status: 'active',
  sourceHash: 'sha256:luat-tncn-04-2007-nq-954-2020-tt-111-2013',
  provision:
    'Luật Thuế TNCN 04/2007/QH12 (sửa đổi); Nghị quyết 954/2020/UBTVQH14 Điều 1; Thông tư 111/2013/TT-BTC Điều 25; Nghị định 74/2024/NĐ-CP',
  citationId: 'tt-111-2013-tt-btc:d25',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    taxYear: 2025,
    brackets: [
      { min: 0, max: 5_000_000, rate: makeRational(5, 100, 'percent') },
      { min: 5_000_000, max: 10_000_000, rate: makeRational(10, 100, 'percent') },
      { min: 10_000_000, max: 18_000_000, rate: makeRational(15, 100, 'percent') },
      { min: 18_000_000, max: 32_000_000, rate: makeRational(20, 100, 'percent') },
      { min: 32_000_000, max: 52_000_000, rate: makeRational(25, 100, 'percent') },
      { min: 52_000_000, max: 80_000_000, rate: makeRational(30, 100, 'percent') },
      { min: 80_000_000, max: null, rate: makeRational(35, 100, 'percent') },
    ],
    personalDeductionMonthly: 11_000_000,
    dependentDeductionMonthly: 4_400_000,
    medicalDeductionAnnualCap: 0,
    educationDeductionAnnualCap: 0,
    voluntaryPensionMonthlyCap: 1_000_000,
    dependentIncomeMonthlyLimit: 1_000_000,
    casualWithholdingRate: makeRational(10, 100, 'percent'),
    casualWithholdingThreshold: 2_000_000,
    casualNoSettlementMonthlyAvgLimit: 10_000_000,
    insuranceRates: {
      bhxh: makeRational(8, 100, 'percent'),
      bhyt: makeRational(15, 1000, 'percent'),
      bhtn: makeRational(1, 100, 'percent'),
    },
    baseSalaryH1: 2_340_000,
    baseSalaryH2: 2_340_000,
    baseSalaryH2EffectiveDate: '2025-07-01',
    insuranceCapMultiplier: 20,
    regionalMinWages: {
      1: 4_960_000,
      2: 4_410_000,
      3: 3_860_000,
      4: 3_450_000,
    },
    finalizationForm: '02/QTT-TNCN',
  },
};

export const HKD_RULES_2025_ROW: RuleRow<HkdRulesPayload> = {
  id: 'vn_hkd_2025',
  domain: 'hkd.tax_rates_and_thresholds',
  version: '2025-12-v1',
  appliesFrom: '2025-01-01',
  appliesTo: '2025-12-31',
  effectiveFrom: '2021-08-01',
  effectiveTo: '2025-12-31',
  status: 'active',
  sourceHash: 'sha256:tt-40-2021-tt-btc-hkd-2025',
  provision: 'Thông tư 40/2021/TT-BTC Điều 4, Phụ lục I',
  citationId: 'tt-40-2021-tt-btc:d4',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    taxYear: 2025,
    exemptThreshold: 100_000_000,
    percentageMethodMaxRevenue: null,
    supportsProfitMethod: false,
    profitMethodLockYears: 0,
    pitRates: {
      distribution: makeRational(5, 1000, 'percent'),
      services: makeRational(2, 100, 'percent'),
      rental_agency: makeRational(5, 100, 'percent'),
      production: makeRational(15, 1000, 'percent'),
      digital_content: makeRational(2, 100, 'percent'),
      other: makeRational(1, 100, 'percent'),
    },
    vatRates: {
      distribution: makeRational(1, 100, 'percent'),
      services: makeRational(5, 100, 'percent'),
      rental_agency: makeRational(5, 100, 'percent'),
      production: makeRational(3, 100, 'percent'),
      digital_content: makeRational(5, 100, 'percent'),
      other: makeRational(2, 100, 'percent'),
    },
    profitBrackets: [],
    einvoiceGraceDaysAfterPeriodEnd: 30,
    exemptNoticeForm: '01/CNKD',
    quarterlyReturnForm: '01/CNKD',
    profitFinalizationForm: '01/CNKD',
    relief: null,
  },
};

export const RENTAL_RULES_2025_ROW: RuleRow<RentalRulesPayload> = {
  id: 'vn_rental_2025',
  domain: 'rental.tax_rates',
  version: '2025-12-v1',
  appliesFrom: '2025-01-01',
  appliesTo: '2025-12-31',
  effectiveFrom: '2021-08-01',
  effectiveTo: '2025-12-31',
  status: 'active',
  sourceHash: 'sha256:tt-40-2021-tt-btc-rental-2025',
  provision: 'Thông tư 40/2021/TT-BTC Điều 9',
  citationId: 'tt-40-2021-tt-btc:d9',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    taxYear: 2025,
    exemptThreshold: 100_000_000,
    vatRate: makeRational(5, 100, 'percent'),
    pitRate: makeRational(5, 100, 'percent'),
    pitExcessOnlyOverThreshold: false,
    profitMethodAllowed: false,
    returnForm: '01/TTS',
  },
};

export const RULESET_2025: TaxYearRuleSet = {
  taxYear: 2025,
  versionSet: 'vs-2026-12-12-v1',
  pitRow: PIT_RULES_2025_ROW,
  hkdRow: HKD_RULES_2025_ROW,
  rentalRow: RENTAL_RULES_2025_ROW,
};
