import { describe, expect, it } from 'vitest';
import {
  allocateThreshold,
  calcAnnualPitFinalization,
  calcHkdTax,
  calcPenaltyAndInterest,
  calcRentalTax,
  calcSalaryPit,
  DEFAULT_RULE_BUNDLE,
  generateTaxCalendarIcs,
  makeRational,
  type EngineScope,
} from '../src/index.js';

const SCOPE_2026: EngineScope = {
  taxpayerKey: 'tp_self_01',
  entityId: 'ent_main_01',
  asOfDate: '2026-12-13',
  versionSet: 'vs-2026-12-12-v1',
};

describe('Golden Tax Calculators (G01–G20, G23, person-year aggregation)', () => {
  it('G01: Salary PIT 30M gross, 1 dependent, region I, H2 2026', () => {
    const res = calcSalaryPit(
      { taxYear: 2026, month: 8, gross: 30_000_000, region: 1, dependents: 1 },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.totalInsurance).toBe(3_150_000);
    expect(res.data?.taxableIncome).toBe(5_150_000);
    expect(res.data?.tax).toBe(257_500);
    expect(res.data?.net).toBe(26_592_500);
    expect(res.claims.some((c) => c.field === 'pit.salary.tax_due' && c.value === 257_500)).toBe(true);
  });

  it('G02: Salary PIT 60M gross, 0 dependents, region I, BHXH/BHYT capped at 50.6M', () => {
    const res = calcSalaryPit(
      { taxYear: 2026, month: 9, gross: 60_000_000, region: 1, dependents: 0 },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.bhxhBase).toBe(50_600_000);
    expect(res.data?.totalInsurance).toBe(5_407_000);
    expect(res.data?.taxableIncome).toBe(39_093_000);
    expect(res.data?.tax).toBe(4_318_600);
  });

  it('G03: Active 2026 rule claims emit 15.5M personal and 6.2M dependent deductions', () => {
    const res = calcSalaryPit(
      { taxYear: 2026, month: 7, gross: 25_000_000, region: 1, dependents: 1 },
      SCOPE_2026,
    );
    const personalRule = res.claims.find((c) => c.field === 'pit.rule.personal_deduction');
    const depRule = res.claims.find((c) => c.field === 'pit.rule.dependent_deduction');
    expect(personalRule?.role).toBe('rule');
    expect(personalRule?.value).toBe(15_500_000);
    expect(depRule?.role).toBe('rule');
    expect(depRule?.value).toBe(6_200_000);
  });

  it('G04: Annual PIT finalization — 1 employer + casual avg 12M/mo withheld 10% -> may_authorize_employer', () => {
    const res = calcAnnualPitFinalization(
      {
        taxYear: 2026,
        sources: [
          {
            payerRef: 'employer_1',
            kind: 'contract_salary',
            annualIncome: 360_000_000,
            annualInsurance: 37_800_000,
            taxWithheld: 10_000_000,
            months: 12,
          },
          {
            payerRef: 'casual_1',
            kind: 'casual',
            annualIncome: 144_000_000, // 12M/mo <= 15M/mo limit
            annualInsurance: 0,
            taxWithheld: 14_400_000, // 10% withheld
            months: 12,
          },
        ],
        dependents: [],
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.duty).toBe('may_authorize_employer');
  });

  it('G05: Annual PIT finalization — contract salary + 18M/mo casual -> must_self_finalize, 02/QTT-TNCN, 2027-04-30 holiday shift', () => {
    const res = calcAnnualPitFinalization(
      {
        taxYear: 2026,
        sources: [
          {
            payerRef: 'employer_1',
            kind: 'contract_salary',
            annualIncome: 300_000_000,
            annualInsurance: 31_500_000,
            taxWithheld: 6_000_000,
            months: 12,
          },
          {
            payerRef: 'casual_1',
            kind: 'casual',
            annualIncome: 216_000_000, // 18M/mo > 15M/mo limit
            annualInsurance: 0,
            taxWithheld: 21_600_000,
            months: 12,
          },
        ],
        dependents: [],
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.duty).toBe('must_self_finalize');
    expect(res.data?.form).toBe('02/QTT-TNCN');
    expect(res.data?.statutoryDeadline).toBe('2027-04-30');
    expect(res.data?.deadlineShifted).toBe(true);
    expect(res.data?.deadlineProvisionalHolidayWarning).toBe(true);
  });

  it('G06 & G07: Medical 30M capped at 23M, education 20M allowed, must_self_finalize, dependent deadline 2026-12-31 & 3M limit', () => {
    const res = calcAnnualPitFinalization(
      {
        taxYear: 2026,
        sources: [
          {
            payerRef: 'employer_1',
            kind: 'contract_salary',
            annualIncome: 480_000_000,
            annualInsurance: 50_400_000,
            taxWithheld: 25_000_000,
            months: 12,
          },
        ],
        dependents: [{ months: 12, monthlyIncome: 2_500_000, registeredByYearEnd: true }],
        deductionClaims: [
          { kind: 'medical', amount: 30_000_000 },
          { kind: 'education', amount: 20_000_000 },
        ],
      },
      { ...SCOPE_2026, asOfDate: '2026-12-20' },
    );
    expect(res.status).toBe('ok');
    expect(res.data?.medicalAllowed).toBe(23_000_000);
    expect(res.data?.educationAllowed).toBe(20_000_000);
    expect(res.data?.duty).toBe('must_self_finalize');
    expect(res.data?.dependentRegistrationDeadline).toBe('2026-12-31');
    expect(res.data?.dependentIncomeMonthlyLimit).toBe(3_000_000);
  });

  it('G08 & F1.6-04: HKD 1.5B distribution resident vs non-resident — Decree 398 relief on PIT ONLY, NEVER VAT', () => {
    const resResident = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: true,
        lines: [{ entityId: 'hkd_1', lineId: 'dist', category: 'distribution', annualRevenue: 1_500_000_000 }],
      },
      SCOPE_2026,
    );
    expect(resResident.status).toBe('ok');
    expect(resResident.data?.computed.basePit).toBe(2_500_000);
    expect(resResident.data?.computed.reliefApplied).toBe(true);
    expect(resResident.data?.computed.reliefPit).toBe(750_000); // 30% from signed rule row
    expect(resResident.data?.computed.pitDue).toBe(1_750_000);
    // VAT MUST NEVER BE REDUCED BY DECREE 398!
    expect(resResident.data?.computed.baseVat).toBe(15_000_000);
    expect(resResident.data?.computed.reliefVat).toBe(0);
    expect(resResident.data?.computed.vatDue).toBe(15_000_000);
    expect(resResident.claims.some((c) => c.field === 'hkd.pit.relief_nd398')).toBe(true);

    // Variant b: Non-resident -> NO relief line!
    const resNonResident = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: false,
        lines: [{ entityId: 'hkd_1', lineId: 'dist', category: 'distribution', annualRevenue: 1_500_000_000 }],
      },
      SCOPE_2026,
    );
    expect(resNonResident.status).toBe('ok');
    expect(resNonResident.data?.computed.reliefApplied).toBe(false);
    expect(resNonResident.data?.computed.reliefPit).toBe(0);
    expect(resNonResident.data?.computed.pitDue).toBe(2_500_000);
    expect(resNonResident.data?.computed.vatDue).toBe(15_000_000);
    expect(resNonResident.claims.some((c) => c.field === 'hkd.pit.relief_nd398')).toBe(false);
  });

  it('G09 & F1.6-04: HKD compare mode 2.4B services, profit 150M — percentage 28M vs profit 22.5M, VAT identical, 2-yr lock & filing_pack blocked for profit', () => {
    const res = calcHkdTax(
      {
        mode: 'compare',
        taxYear: 2026,
        period: 'year',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: true,
        lines: [
          {
            entityId: 'hkd_svc',
            lineId: 'svc',
            category: 'services',
            annualRevenue: 2_400_000_000,
            annualExpenses: 2_250_000_000, // profit = 150M
          },
        ],
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    const cmp = res.data?.compare;
    expect(cmp).toBeDefined();
    expect(cmp?.percentage.basePit).toBe(28_000_000);
    expect(cmp?.profit.basePit).toBe(22_500_000);
    expect(cmp?.cheaper).toBe('profit');
    expect(cmp?.percentage.vatDue).toBe(120_000_000);
    expect(cmp?.profit.vatDue).toBe(120_000_000);
    expect(cmp?.percentage.reliefVat).toBe(0);
    expect(cmp?.profit.reliefVat).toBe(0);
    expect(cmp?.breakEvenProfit).toBe(186_666_667);
    expect(cmp?.profit.filingPackEligible).toBe(false);
    expect(cmp?.profit.filingPackBlockReason).toBe('unsupported_method');
    expect(cmp?.conditions.some((c) => c.includes('2 năm'))).toBe(true);
  });

  it('G10: Cumulative 912M after Q3 -> 88M remaining, revenue notice due 2027-01-31 shifted to Monday 2027-02-01', () => {
    const res = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'Q3',
        method: 'percentage',
        source: 'vault',
        resident: true,
        lines: [{ entityId: 'hkd_1', lineId: 'shop', category: 'distribution', annualRevenue: 912_000_000 }],
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.isAboveThreshold).toBe(false);
    expect(res.data?.remainingUnderThreshold).toBe(88_000_000);
    expect(res.data?.statutoryDeadline).toBe('2027-01-31');
    expect(res.data?.shiftedDeadline).toBe('2027-02-01'); // 2027-01-31 is Sunday -> Monday 2027-02-01!
    expect(res.data?.form).toBe('01/TKN-CNKD');
  });

  it('G11 & G23: Tax year 2025 uses 7 brackets, 11M/4.4M deductions, and 100M HKD threshold', () => {
    const sal2025 = calcSalaryPit(
      { taxYear: 2025, month: 10, gross: 30_000_000, region: 1, dependents: 1 },
      SCOPE_2026,
    );
    expect(sal2025.status).toBe('ok');
    expect(sal2025.data?.personalDeduction).toBe(11_000_000);
    expect(sal2025.data?.dependentDeduction).toBe(4_400_000);
    expect(sal2025.data?.taxableIncome).toBe(11_450_000);
    // 2025 7-bracket tax on 11,450,000: 5M*5%(250k) + 5M*10%(500k) + 1.45M*15%(217,500) = 967,500
    expect(sal2025.data?.tax).toBe(967_500);

    const hkd2025 = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2025,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        lines: [{ entityId: 'hkd_1', lineId: 'shop', category: 'distribution', annualRevenue: 200_000_000 }],
      },
      SCOPE_2026,
    );
    expect(hkd2025.status).toBe('ok');
    expect(hkd2025.data?.exemptThreshold).toBe(100_000_000);
    expect(hkd2025.data?.isAboveThreshold).toBe(true);
    expect(hkd2025.data?.computed.basePit).toBe(1_000_000); // 0.5% * 200M
  });

  it('G12: 3.6B revenue forces 17% profit method; percentage method disallowed', () => {
    const res = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: true,
        lines: [
          {
            entityId: 'hkd_1',
            lineId: 'shop',
            category: 'distribution',
            annualRevenue: 3_600_000_000,
            annualExpenses: 3_000_000_000,
          },
        ],
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.mandatoryProfitMethod).toBe(true);
    expect(res.data?.methodAllowed).toBe(false);
    expect(res.data?.effectiveMethod).toBe('profit');
    expect(res.data?.computed.profitRateApplied).toEqual(makeRational(17, 100, 'percent'));
    expect(res.data?.computed.basePit).toBe(102_000_000); // 17% * 600M
  });

  it('G13: Self-produced goods sold on Shopee -> production 1.5% PIT / 3% VAT with guidance-tier label', () => {
    const res = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: false,
        lines: [
          {
            entityId: 'hkd_1',
            lineId: 'mfg',
            category: 'production',
            annualRevenue: 2_000_000_000,
            isSelfProducedOnPlatform: true,
          },
        ],
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.computed.basePit).toBe(15_000_000); // 1.5% * (2B - 1B)
    expect(res.data?.computed.baseVat).toBe(60_000_000); // 3% * 2B
    expect(res.data?.guidanceTierNotes.some((n) => n.includes('7129'))).toBe(true);
  });

  it('G14: Seller at 600M with platform withholding but NO statement -> names refund route without inventing refund amount', () => {
    const res = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: true,
        lines: [{ entityId: 'hkd_1', lineId: 'shopee', category: 'distribution', annualRevenue: 600_000_000 }],
        platformWithholding: { hasStatement: false },
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.refundOpportunityWithoutStatement).toBe(true);
    expect(res.data?.computed.pitRefund).toBe(0);
    expect(res.data?.computed.vatRefund).toBe(0);
  });

  it('G16: Rental 1.2B -> PIT 10M (5% of 200M excess), VAT 60M (5% of 1.2B), no profit method', () => {
    const res = calcRentalTax(
      { taxYear: 2026, contracts: [{ contractId: 'c1', annualRent: 1_200_000_000, months: 12 }] },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.pitAmount).toBe(10_000_000);
    expect(res.data?.vatAmount).toBe(60_000_000);
    expect(res.data?.profitMethodAllowed).toBe(false);
  });

  it('G17: Penalty 42 days late, tax 12M -> band 2.5M–4M, interest 151,200, not past 90 days', () => {
    const res = calcPenaltyAndInterest(
      {
        obligation: '01/CNKD Q3/2026',
        taxYear: 2026,
        dueDate: '2026-10-31',
        explicitDaysLate: 42,
        taxAmount: 12_000_000,
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.individualPenaltyRange).toEqual({
      min: 2_500_000,
      max: 4_000_000,
      usual: 3_250_000,
    });
    expect(res.data?.latePaymentInterest).toBe(151_200);
    expect(res.data?.pastNinetyDayCliff).toBe(false);
  });

  it('G18: Penalty 95 days late, tax unpaid -> 90-day cliff flag, band 7.5M–12.5M', () => {
    const res = calcPenaltyAndInterest(
      {
        obligation: '01/CNKD Q2/2026',
        taxYear: 2026,
        dueDate: '2026-07-31',
        explicitDaysLate: 95,
        taxAmount: 20_000_000,
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.pastNinetyDayCliff).toBe(true);
    expect(res.data?.individualPenaltyRange).toEqual({
      min: 7_500_000,
      max: 12_500_000,
      usual: 10_000_000,
    });
    expect(res.data?.notes.some((n) => n.includes('90 ngày'))).toBe(true);
  });

  it('G19: Self-correction before inspection -> 5-year rule, no penalty band, interest still due', () => {
    const res = calcPenaltyAndInterest(
      {
        obligation: '01/CNKD Q1/2026',
        taxYear: 2026,
        dueDate: '2026-04-30',
        explicitDaysLate: 30,
        taxAmount: 10_000_000,
        selfCorrectedBeforeInspection: true,
      },
      SCOPE_2026,
    );
    expect(res.status).toBe('ok');
    expect(res.data?.individualPenaltyRange).toBeNull();
    expect(res.data?.latePaymentInterest).toBe(90_000); // 10M * 0.03% * 30
    expect(res.data?.notes.some((n) => n.includes('5 năm'))).toBe(true);
  });

  it('F1.5-06 & Optimal allocateThreshold: Person-year two-shop aggregation & incomplete sibling hold', () => {
    // Optimal threshold allocation gives 1B to highest-rate line (services 2%) before distribution (0.5%)
    const allocs = allocateThreshold(
      [
        { revenue: 700_000_000, rate: makeRational(5, 1000, 'percent') },
        { revenue: 700_000_000, rate: makeRational(2, 100, 'percent') },
      ],
      1_000_000_000,
    );
    expect(allocs).toEqual([300_000_000, 700_000_000]);

    // Two self-owned shops each 600M (<1B individually) -> 1.2B combined (>1B!)
    const twoShops = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'vault',
        resident: false,
        lines: [
          { entityId: 'shop_a', lineId: 'a', category: 'distribution', annualRevenue: 600_000_000, siblingComplete: true },
          { entityId: 'shop_b', lineId: 'b', category: 'services', annualRevenue: 600_000_000, siblingComplete: true },
        ],
      },
      SCOPE_2026,
    );
    expect(twoShops.status).toBe('ok');
    expect(twoShops.data?.totalPersonYearRevenue).toBe(1_200_000_000);
    expect(twoShops.data?.isAboveThreshold).toBe(true);
    // 1B allocated: 600M to services (2%) + 400M to distribution (0.5%) -> taxable distribution = 200M * 0.5% = 1,000,000
    expect(twoShops.data?.computed.basePit).toBe(1_000_000);

    // Incomplete sibling shop holds threshold-dependent calculation for BOTH shops!
    const held = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2026,
        period: 'year',
        method: 'percentage',
        source: 'vault',
        resident: true,
        lines: [
          { entityId: 'shop_a', lineId: 'a', category: 'distribution', annualRevenue: 600_000_000, siblingComplete: true },
          { entityId: 'shop_b', lineId: 'b', category: 'services', annualRevenue: 600_000_000, siblingComplete: false },
        ],
      },
      SCOPE_2026,
    );
    expect(held.status).toBe('insufficient_evidence');
    expect(held.missing.some((m) => m.kind === 'sibling_entity')).toBe(true);
  });

  it('F1.6-05 / G25: Tax year 2027 returns uncertain until promulgated rule row is signed', () => {
    const res2027 = calcHkdTax(
      {
        mode: 'single',
        taxYear: 2027,
        period: 'year',
        method: 'percentage',
        source: 'stated',
        otherBusinessActivityDeclared: 'none_declared',
        resident: true,
        lines: [{ entityId: 'hkd_1', lineId: 'shop', category: 'distribution', annualRevenue: 4_000_000_000 }],
      },
      SCOPE_2026,
    );
    expect(res2027.status).toBe('uncertain');
  });

  it('Deterministic RFC 5545 .ics calendar generation (frozen DTSTAMP, weekend/holiday shift)', () => {
    const cal1 = generateTaxCalendarIcs(
      { entityType: 'hkd', taxYear: 2026, hkdBand: 'exempt_le_1b', entityDisplayName: 'Tiem Ca Phe May' },
      SCOPE_2026,
      DEFAULT_RULE_BUNDLE,
    );
    const cal2 = generateTaxCalendarIcs(
      { entityType: 'hkd', taxYear: 2026, hkdBand: 'exempt_le_1b', entityDisplayName: 'Tiem Ca Phe May' },
      SCOPE_2026,
      DEFAULT_RULE_BUNDLE,
    );
    expect(cal1.status).toBe('ok');
    expect(cal1.data?.icsContent).toBe(cal2.data?.icsContent);
    expect(cal1.data?.icsContent).toContain('DTSTAMP:20261213T000000Z');
    expect(cal1.data?.icsContent).toContain('DTSTART;VALUE=DATE:20270201'); // shifted from Sunday 2027-01-31
  });
});
