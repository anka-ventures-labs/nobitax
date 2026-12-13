/**
 * Versioned 2026 Vietnam Tax Rule Table:
 * - Law 109/2025/QH15 (5 brackets: 5/10/20/30/35%, 15.5M/6.2M deductions, medical 23M/yr, education 24M/yr, pension 3M/mo)
 * - Decree 253/2026/NĐ-CP (10% casual withholding >= 5M from 2026-07-01, avg <= 15M/mo no-settlement, dependent income <= 3M)
 * - Decree 141/2026 amending Decree 68/2026 & Law 09/2026/QH16 (HKD 1B VND tax-exempt threshold, >3B profit method 17%)
 * - Decree 398/2026/NĐ-CP Art. 2 (2026-27 resident business PIT relief — PIT ONLY, NEVER applied to VAT!)
 * - Rental 1B threshold: 5% VAT on total + 5% PIT on excess over 1B, no profit method.
 */

import { makeRational } from '../math/exact.js';
import type { RuleRow } from '../types.js';
import type {
  HkdReliefPayload,
  HkdRulesPayload,
  PitRulesPayload,
  RentalRulesPayload,
  TaxYearRuleSet,
} from './rules-2025.js';

export const PIT_RULES_2026_ROW: RuleRow<PitRulesPayload> = {
  id: 'vn_pit_2026',
  domain: 'pit.salary_and_finalization',
  version: '2026-12-v1',
  appliesFrom: '2026-01-01',
  appliesTo: '2026-12-31',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'active',
  sourceHash: 'sha256:luat-109-2025-qh15-nd-253-2026-nd-161-2026-nd-293-2025',
  provision:
    'Luật Thuế TNCN 109/2025/QH15 Điều 9, Điều 10; Nghị định 253/2026/NĐ-CP Điều 46–51; Nghị định 161/2026/NĐ-CP; Nghị định 293/2025/NĐ-CP; Thông tư 87/2026/TT-BTC',
  citationId: 'luat-109-2025-qh15:d10',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    taxYear: 2026,
    brackets: [
      { min: 0, max: 10_000_000, rate: makeRational(5, 100, 'percent') },
      { min: 10_000_000, max: 30_000_000, rate: makeRational(10, 100, 'percent') },
      { min: 30_000_000, max: 60_000_000, rate: makeRational(20, 100, 'percent') },
      { min: 60_000_000, max: 100_000_000, rate: makeRational(30, 100, 'percent') },
      { min: 100_000_000, max: null, rate: makeRational(35, 100, 'percent') },
    ],
    personalDeductionMonthly: 15_500_000,
    dependentDeductionMonthly: 6_200_000,
    medicalDeductionAnnualCap: 23_000_000,
    educationDeductionAnnualCap: 24_000_000,
    voluntaryPensionMonthlyCap: 3_000_000,
    dependentIncomeMonthlyLimit: 3_000_000,
    casualWithholdingRate: makeRational(10, 100, 'percent'),
    casualWithholdingThreshold: 5_000_000,
    casualWithholdingThresholdBeforeH2: 2_000_000,
    casualWithholdingEffectiveH2Date: '2026-07-01',
    casualNoSettlementMonthlyAvgLimit: 15_000_000,
    insuranceRates: {
      bhxh: makeRational(8, 100, 'percent'),
      bhyt: makeRational(15, 1000, 'percent'),
      bhtn: makeRational(1, 100, 'percent'),
    },
    baseSalaryH1: 2_340_000,
    baseSalaryH2: 2_530_000,
    baseSalaryH2EffectiveDate: '2026-07-01',
    insuranceCapMultiplier: 20,
    regionalMinWages: {
      1: 5_310_000,
      2: 4_730_000,
      3: 4_140_000,
      4: 3_700_000,
    },
    finalizationForm: '02/QTT-TNCN',
  },
};

export const HKD_RELIEF_398_2026_ROW: RuleRow<HkdReliefPayload> = {
  id: 'vn_hkd_relief_nd398_2026',
  domain: 'hkd.pit_relief_2026_2027',
  version: '2026-12-v1',
  appliesFrom: '2026-01-01',
  appliesTo: '2027-12-31',
  effectiveFrom: '2026-10-29',
  effectiveTo: '2027-12-31',
  status: 'active',
  sourceHash: 'sha256:nd-398-2026-nd-cp-d2-pit-relief-2026-2027',
  provision: 'Nghị định 398/2026/NĐ-CP Điều 2 (miễn, giảm thuế TNCN đối với cá nhân kinh doanh cư trú kỳ 2026–2027; không áp dụng cho thuế GTGT)',
  citationId: 'nd-398-2026-nd-cp:d2',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    enabled: true,
    appliesToTax: 'PIT_ONLY',
    neverApplyToVat: true,
    requiresResident: true,
    revenueCeiling: 10_000_000_000, // 10 tỷ VND ceiling per signed rule row
    reliefRate: makeRational(30, 100, 'percent'), // Parameterized on signed rule row, never hardcoded in calculator
    provision: 'Nghị định 398/2026/NĐ-CP Điều 2',
    citationId: 'nd-398-2026-nd-cp:d2',
  },
};

export const HKD_RULES_2026_ROW: RuleRow<HkdRulesPayload> = {
  id: 'vn_hkd_2026',
  domain: 'hkd.tax_rates_and_thresholds',
  version: '2026-12-v1',
  appliesFrom: '2026-01-01',
  appliesTo: '2026-12-31',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'active',
  sourceHash: 'sha256:luat-109-2025-luat-09-2026-nd-68-2026-nd-141-2026',
  provision:
    'Luật Thuế TNCN 109/2025/QH15 Điều 7; Luật 09/2026/QH16 Điều 1; Nghị định 68/2026/NĐ-CP Điều 4, Điều 8 (sửa đổi bởi Nghị định 141/2026/NĐ-CP Điều 1); Luật Thuế GTGT 48/2024/QH15 Điều 12 khoản 2',
  citationId: 'nd-68-2026-nd-cp:d4',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    taxYear: 2026,
    exemptThreshold: 1_000_000_000,
    percentageMethodMaxRevenue: 3_000_000_000,
    supportsProfitMethod: true,
    profitMethodLockYears: 2,
    pitRates: {
      distribution: makeRational(5, 1000, 'percent'),
      services: makeRational(2, 100, 'percent'),
      rental_agency: makeRational(5, 100, 'percent'),
      production: makeRational(15, 1000, 'percent'),
      digital_content: makeRational(5, 100, 'percent'),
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
    profitBrackets: [
      { minRevenue: 1_000_000_000, maxRevenue: 3_000_000_000, rate: makeRational(15, 100, 'percent') },
      { minRevenue: 3_000_000_000, maxRevenue: 50_000_000_000, rate: makeRational(17, 100, 'percent') },
      { minRevenue: 50_000_000_000, maxRevenue: null, rate: makeRational(20, 100, 'percent') },
    ],
    einvoiceGraceDaysAfterPeriodEnd: 30,
    exemptNoticeForm: '01/TKN-CNKD',
    quarterlyReturnForm: '01/CNKD',
    profitFinalizationForm: '02/CNKD-TNCN-QTT',
    relief: HKD_RELIEF_398_2026_ROW.payload,
  },
};

export const RENTAL_RULES_2026_ROW: RuleRow<RentalRulesPayload> = {
  id: 'vn_rental_2026',
  domain: 'rental.tax_rates',
  version: '2026-12-v1',
  appliesFrom: '2026-01-01',
  appliesTo: '2026-12-31',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'active',
  sourceHash: 'sha256:luat-109-2025-d7k4-nd-68-2026-nd-141-2026-rental',
  provision:
    'Luật Thuế TNCN 109/2025/QH15 Điều 7 khoản 4; Nghị định 68/2026/NĐ-CP (sửa đổi bởi Nghị định 141/2026/NĐ-CP); Luật Thuế GTGT 48/2024/QH15 Điều 12 khoản 2',
  citationId: 'luat-109-2025-qh15:d7:k4',
  tier: 1,
  roundingPolicy: 'half_up_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  aggregation: 'person_year',
  dataAsOf: '2026-12-12',
  payload: {
    taxYear: 2026,
    exemptThreshold: 1_000_000_000,
    vatRate: makeRational(5, 100, 'percent'),
    pitRate: makeRational(5, 100, 'percent'),
    pitExcessOnlyOverThreshold: true,
    profitMethodAllowed: false,
    returnForm: '01/TTS',
  },
};

export const RULESET_2026: TaxYearRuleSet = {
  taxYear: 2026,
  versionSet: 'vs-2026-12-12-v1',
  pitRow: PIT_RULES_2026_ROW,
  hkdRow: HKD_RULES_2026_ROW,
  hkdReliefRow: HKD_RELIEF_398_2026_ROW,
  rentalRow: RENTAL_RULES_2026_ROW,
};
