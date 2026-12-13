/**
 * Deterministic Monthly/Annual Salary PIT Calculator (2025 7-bracket & 2026 Law 109/2025 5-bracket).
 * Exact integer VND, zero clock calls, explicit asOfDate & taxYear.
 * Adapted from MIT googlesky/thue-2026 taxCalculator.ts.
 */

import {
  assertSafeIntegerVnd,
  compareCivilDates,
  formatCivilDate,
  mulRationalVnd,
} from '../math/exact.js';
import {
  DEFAULT_RULE_BUNDLE,
  resolveTaxYearRuleSet,
  type PitBracket,
  type RegionCode,
  type RuleTableBundle,
} from '../rule-tables/index.js';
import type {
  CalcTraceEntry,
  CivilDate,
  EngineResult,
  EngineScope,
  MissingInputItem,
  Money,
} from '../types.js';
import { ClaimBuilder } from './claims.js';

export interface SalaryPitInput {
  readonly taxYear: number;
  readonly month?: number; // 1..12; when omitted, uses asOfDate month for H1/H2 base salary selection
  readonly gross: Money;
  readonly region: RegionCode;
  readonly dependents: number;
  readonly insuranceBase?: Money;
  readonly voluntaryPensionMonthly?: Money;
  readonly charityDonation?: Money;
}

export interface SalaryBracketBreakdown {
  readonly bracketIndex: number;
  readonly min: Money;
  readonly max: Money | null;
  readonly ratePercent: number;
  readonly taxableSlice: Money;
  readonly taxAmount: Money;
}

export interface SalaryPitOutput {
  readonly taxYear: number;
  readonly month: number;
  readonly gross: Money;
  readonly bhxhBase: Money;
  readonly bhtnBase: Money;
  readonly bhxh: Money;
  readonly bhyt: Money;
  readonly bhtn: Money;
  readonly totalInsurance: Money;
  readonly personalDeduction: Money;
  readonly dependentDeduction: Money;
  readonly voluntaryPensionAllowed: Money;
  readonly charityDonation: Money;
  readonly totalDeductions: Money;
  readonly taxableIncome: Money;
  readonly bracketBreakdown: readonly SalaryBracketBreakdown[];
  readonly tax: Money;
  readonly net: Money;
}

export function computeProgressivePit(
  taxableIncome: Money,
  brackets: readonly PitBracket[],
  roundingPolicy: 'half_up_vnd' | 'floor_vnd' | 'ceil_vnd' | 'exact_vnd',
): { readonly totalTax: Money; readonly breakdown: readonly SalaryBracketBreakdown[] } {
  assertSafeIntegerVnd(taxableIncome, 'taxableIncome');
  if (taxableIncome <= 0) {
    return { totalTax: 0, breakdown: [] };
  }

  let totalTax = 0;
  const breakdown: SalaryBracketBreakdown[] = [];

  for (let i = 0; i < brackets.length; i += 1) {
    const b = brackets[i]!;
    if (taxableIncome <= b.min) {
      break;
    }
    const upper = b.max === null ? taxableIncome : Math.min(taxableIncome, b.max);
    const slice = upper - b.min;
    if (slice <= 0) {
      continue;
    }
    const taxAmount = mulRationalVnd(slice, b.rate, roundingPolicy);
    totalTax += taxAmount;
    breakdown.push({
      bracketIndex: i + 1,
      min: b.min,
      max: b.max,
      ratePercent: (b.rate.num * 100) / b.rate.den,
      taxableSlice: slice,
      taxAmount,
    });
  }

  return { totalTax, breakdown };
}

export function calcSalaryPit(
  input: SalaryPitInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): EngineResult<SalaryPitOutput> {
  const missing: MissingInputItem[] = [];
  if (input.gross === undefined || !Number.isSafeInteger(input.gross) || input.gross < 0) {
    missing.push({ key: 'gross', kind: 'parameter', detail: 'Lương gross hàng tháng (VND nguyên)' });
  }
  if (![1, 2, 3, 4].includes(input.region)) {
    missing.push({ key: 'region', kind: 'parameter', detail: 'Vùng lương tối thiểu (1, 2, 3 hoặc 4)' });
  }
  if (input.dependents === undefined || !Number.isSafeInteger(input.dependents) || input.dependents < 0) {
    missing.push({ key: 'dependents', kind: 'parameter', detail: 'Số người phụ thuộc hợp lệ' });
  }

  if (missing.length > 0) {
    return {
      status: 'needs_input',
      missing,
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [],
    };
  }

  const yearRules = resolveTaxYearRuleSet(input.taxYear, bundle);
  if (!yearRules) {
    return {
      status: 'uncertain',
      missing: [
        {
          key: `ruleset_${input.taxYear}`,
          kind: 'parameter',
          detail: `Chưa có bảng quy tắc thuế TNCN chính thức cho năm ${input.taxYear}`,
        },
      ],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [`Chưa có bảng quy tắc được ký cho năm thuế ${input.taxYear}.`],
    };
  }

  const pitRow = yearRules.pitRow;
  if (pitRow.status === 'under_review') {
    return {
      status: 'uncertain',
      missing: [],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [
        {
          ruleId: pitRow.id,
          domain: pitRow.domain,
          version: pitRow.version,
          provision: pitRow.provision,
          citationId: pitRow.citationId,
          roundingPolicy: pitRow.roundingPolicy,
          tier: pitRow.tier,
          note: 'under_review',
        },
      ],
      warnings: [`Quy tắc ${pitRow.provision} đang được rà soát cập nhật.`],
    };
  }

  const rules = pitRow.payload;
  const month = input.month ?? Number(scope.asOfDate.slice(5, 7));
  const evalDate: CivilDate = formatCivilDate({ year: input.taxYear, month, day: 1 });
  const baseSalary =
    compareCivilDates(evalDate, rules.baseSalaryH2EffectiveDate) >= 0
      ? rules.baseSalaryH2
      : rules.baseSalaryH1;

  const bhxhCap = baseSalary * rules.insuranceCapMultiplier;
  const bhtnCap = rules.regionalMinWages[input.region] * rules.insuranceCapMultiplier;
  const rawInsuranceBase = input.insuranceBase ?? input.gross;
  assertSafeIntegerVnd(rawInsuranceBase, 'insuranceBase');

  const bhxhBase = Math.min(rawInsuranceBase, bhxhCap);
  const bhtnBase = Math.min(rawInsuranceBase, bhtnCap);

  const bhxh = mulRationalVnd(bhxhBase, rules.insuranceRates.bhxh, pitRow.roundingPolicy);
  const bhyt = mulRationalVnd(bhxhBase, rules.insuranceRates.bhyt, pitRow.roundingPolicy);
  const bhtn = mulRationalVnd(bhtnBase, rules.insuranceRates.bhtn, pitRow.roundingPolicy);
  const totalInsurance = bhxh + bhyt + bhtn;

  const personalDeduction = rules.personalDeductionMonthly;
  const dependentDeduction = rules.dependentDeductionMonthly * input.dependents;
  const requestedPension = input.voluntaryPensionMonthly ?? 0;
  assertSafeIntegerVnd(requestedPension, 'voluntaryPensionMonthly');
  const voluntaryPensionAllowed = Math.min(requestedPension, rules.voluntaryPensionMonthlyCap);

  const charityDonation = input.charityDonation ?? 0;
  assertSafeIntegerVnd(charityDonation, 'charityDonation');

  const totalDeductions =
    totalInsurance + personalDeduction + dependentDeduction + voluntaryPensionAllowed + charityDonation;
  const taxableIncome = Math.max(0, input.gross - totalDeductions);

  const { totalTax, breakdown } = computeProgressivePit(
    taxableIncome,
    rules.brackets,
    pitRow.roundingPolicy,
  );
  const net = input.gross - totalInsurance - totalTax;

  const period = { taxYear: input.taxYear, part: `M${String(month).padStart(2, '0')}` };
  const builder = new ClaimBuilder(scope);
  const group = `salary_pit_${input.taxYear}_${month}`;
  const qualifiers = input.taxYear < Number(scope.asOfDate.slice(0, 4))
    ? (['final', 'historical_only'] as const)
    : (['final'] as const);

  builder.add({
    field: 'pit.salary.gross',
    role: 'input',
    period,
    value: input.gross,
    unit: 'VND',
    qualifiers: ['self_declared'],
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.rule.personal_deduction',
    role: 'rule',
    period,
    value: personalDeduction,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.rule.dependent_deduction',
    role: 'rule',
    period,
    value: rules.dependentDeductionMonthly,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.salary.insurance_total',
    role: 'result',
    period,
    value: totalInsurance,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.salary.bhxh_cap',
    role: 'rule',
    period,
    value: bhxhCap,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
    required: false,
  });
  builder.add({
    field: 'pit.salary.taxable_income',
    role: 'result',
    period,
    value: taxableIncome,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.salary.tax_due',
    role: 'result',
    period,
    polarity: totalTax > 0 ? 'due' : 'neutral',
    value: totalTax,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.salary.net',
    role: 'result',
    period,
    value: net,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });

  const trace: CalcTraceEntry[] = [
    {
      ruleId: pitRow.id,
      domain: pitRow.domain,
      version: pitRow.version,
      provision: pitRow.provision,
      citationId: pitRow.citationId,
      roundingPolicy: pitRow.roundingPolicy,
      tier: pitRow.tier,
    },
  ];

  return {
    status: 'ok',
    data: {
      taxYear: input.taxYear,
      month,
      gross: input.gross,
      bhxhBase,
      bhtnBase,
      bhxh,
      bhyt,
      bhtn,
      totalInsurance,
      personalDeduction,
      dependentDeduction,
      voluntaryPensionAllowed,
      charityDonation,
      totalDeductions,
      taxableIncome,
      bracketBreakdown: breakdown,
      tax: totalTax,
      net,
    },
    missing: [],
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    claims: builder.build(),
    trace,
    hypothetical: scope.hypothetical ? true : undefined,
    warnings: [],
  };
}
