/**
 * Deterministic Multi-Source Annual PIT Finalization Calculator.
 * Covers G04, G05, G06, G07, G23:
 * - Multi-source salary + casual 10% withholding + foreign income
 * - Dependent, medical (23M/yr), education (24M/yr), pension (3M/mo) caps
 * - Authorization eligibility (may_authorize_employer vs must_self_finalize vs not_required)
 * - Refund vs amount due with explicit ClaimPolarity
 * - Official deadline with holiday shift & provisional flag when holiday schedule is not finalized
 */

import {
  assertSafeIntegerVnd,
  divIntVnd,
  endOfMonth,
  shiftToNextWorkingDay,
} from '../math/exact.js';
import {
  DEFAULT_RULE_BUNDLE,
  getHolidaySet,
  resolveTaxYearRuleSet,
  type RuleTableBundle,
} from '../rule-tables/index.js';
import type {
  CivilDate,
  EngineResult,
  EngineScope,
  MissingInputItem,
  Money,
} from '../types.js';
import { ClaimBuilder } from './claims.js';
import { computeProgressivePit } from './salary-pit.js';

export type PitIncomeSourceKind = 'contract_salary' | 'casual' | 'foreign';

export interface PitAnnualSource {
  readonly payerRef: string;
  readonly kind: PitIncomeSourceKind;
  readonly annualIncome: Money;
  readonly annualInsurance: Money;
  readonly taxWithheld: Money;
  readonly months: number;
  readonly hasWithholdingCertificate?: boolean;
}

export interface PitAnnualDependent {
  readonly months: number;
  readonly monthlyIncome?: Money;
  readonly registeredByYearEnd?: boolean;
}

export interface PitAnnualDeductionClaim {
  readonly kind: 'medical' | 'education' | 'pension' | 'charity';
  readonly amount: Money;
  readonly months?: number; // for pension monthly cap
}

export interface AnnualPitFinalizationInput {
  readonly taxYear: number;
  readonly sources: readonly PitAnnualSource[];
  readonly dependents: readonly PitAnnualDependent[];
  readonly deductionClaims?: readonly PitAnnualDeductionClaim[];
}

export type FinalizationDuty =
  | 'must_self_finalize'
  | 'may_authorize_employer'
  | 'not_required';

export interface AnnualPitFinalizationOutput {
  readonly taxYear: number;
  readonly duty: FinalizationDuty;
  readonly dutyReasons: readonly string[];
  readonly totalGrossIncome: Money;
  readonly totalInsurance: Money;
  readonly personalDeductionAnnual: Money;
  readonly dependentDeductionAnnual: Money;
  readonly medicalAllowed: Money;
  readonly educationAllowed: Money;
  readonly pensionAllowed: Money;
  readonly charityAllowed: Money;
  readonly annualTaxableIncome: Money;
  readonly monthlyAvgTaxableIncome: Money;
  readonly annualTaxLiability: Money;
  readonly totalTaxWithheld: Money;
  readonly balanceAmount: Money; // positive magnitude; see balanceDirection
  readonly balanceDirection: 'due' | 'refund' | 'even';
  readonly form: string;
  readonly statutoryDeadline: CivilDate;
  readonly shiftedDeadline: CivilDate;
  readonly deadlineShifted: boolean;
  readonly deadlineProvisionalHolidayWarning: boolean;
  readonly dependentRegistrationDeadline: CivilDate;
  readonly dependentIncomeMonthlyLimit: Money;
}

export function calcAnnualPitFinalization(
  input: AnnualPitFinalizationInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): EngineResult<AnnualPitFinalizationOutput> {
  if (!input.sources || input.sources.length === 0) {
    return {
      status: 'needs_input',
      missing: [
        {
          key: 'sources',
          kind: 'source',
          detail: 'Danh sách các nguồn thu nhập từ tiền lương, tiền công và thu nhập vãng lai trong năm',
        },
      ],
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
          detail: `Chưa có bảng quy tắc quyết toán thuế TNCN cho năm ${input.taxYear}`,
        },
      ],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [],
    };
  }

  const pitRow = yearRules.pitRow;
  const rules = pitRow.payload;
  const warnings: string[] = [];

  // Validate inputs
  const missing: MissingInputItem[] = [];
  for (const s of input.sources) {
    assertSafeIntegerVnd(s.annualIncome, `source.${s.payerRef}.annualIncome`);
    assertSafeIntegerVnd(s.annualInsurance, `source.${s.payerRef}.annualInsurance`);
    assertSafeIntegerVnd(s.taxWithheld, `source.${s.payerRef}.taxWithheld`);
    if (s.hasWithholdingCertificate === false) {
      missing.push({
        key: `certificate_${s.payerRef}`,
        kind: 'document',
        detail: `Thiếu Chứng từ khấu trừ thuế TNCN từ nguồn ${s.payerRef}`,
        guideId: 'hr_certificate',
      });
    }
  }

  if (missing.length > 0) {
    return {
      status: 'insufficient_evidence',
      missing,
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: ['Cần bổ sung đủ chứng từ khấu trừ trước khi chốt số liệu quyết toán.'],
    };
  }

  const contractSources = input.sources.filter((s) => s.kind === 'contract_salary');
  const casualSources = input.sources.filter((s) => s.kind === 'casual');
  const foreignSources = input.sources.filter((s) => s.kind === 'foreign');

  const totalCasualIncome = casualSources.reduce((acc, s) => acc + s.annualIncome, 0);
  const casualMonthlyAvg = divIntVnd(totalCasualIncome, 12, 'ceil_vnd');
  const allCasualWithheld10 = casualSources.every((s) => {
    const expected10 = divIntVnd(s.annualIncome, 10, 'floor_vnd');
    return s.taxWithheld >= expected10;
  });

  // Deductions
  let medicalRequested = 0;
  let educationRequested = 0;
  let pensionAllowed = 0;
  let charityRequested = 0;

  for (const c of input.deductionClaims ?? []) {
    assertSafeIntegerVnd(c.amount, `claim.${c.kind}`);
    if (c.kind === 'medical') medicalRequested += c.amount;
    if (c.kind === 'education') educationRequested += c.amount;
    if (c.kind === 'pension') {
      const m = c.months !== undefined ? Math.min(12, Math.max(1, c.months)) : 12;
      pensionAllowed += Math.min(c.amount, rules.voluntaryPensionMonthlyCap * m);
    }
    if (c.kind === 'charity') charityRequested += c.amount;
  }

  const medicalAllowed = Math.min(medicalRequested, rules.medicalDeductionAnnualCap);
  const educationAllowed = Math.min(educationRequested, rules.educationDeductionAnnualCap);
  pensionAllowed = Math.min(pensionAllowed, rules.voluntaryPensionMonthlyCap * 12);
  const charityAllowed = charityRequested;

  // Dependents validation
  let totalDependentMonths = 0;
  for (const dep of input.dependents) {
    if (dep.monthlyIncome !== undefined && dep.monthlyIncome > rules.dependentIncomeMonthlyLimit) {
      warnings.push(
        `Người phụ thuộc có thu nhập bình quân vượt mức ${rules.dependentIncomeMonthlyLimit}đ/tháng nên không đủ điều kiện giảm trừ.`,
      );
      continue;
    }
    if (dep.registeredByYearEnd === false) {
      warnings.push(
        `Người phụ thuộc cần đăng ký trước ngày 31/12/${input.taxYear} để được tính giảm trừ kỳ ${input.taxYear}.`,
      );
      continue;
    }
    totalDependentMonths += Math.min(12, Math.max(0, dep.months));
  }

  const personalDeductionAnnual = rules.personalDeductionMonthly * 12;
  const dependentDeductionAnnual = rules.dependentDeductionMonthly * totalDependentMonths;

  const claimsMedicalOrEdu = medicalRequested > 0 || educationRequested > 0;
  const dutyReasons: string[] = [];
  let duty: FinalizationDuty = 'may_authorize_employer';

  // Determine authorization eligibility vs self-finalization
  if (foreignSources.length > 0) {
    duty = 'must_self_finalize';
    dutyReasons.push('Có thu nhập từ nước ngoài không qua tổ chức chi trả khấu trừ tại Việt Nam.');
  }
  if (contractSources.length > 1) {
    duty = 'must_self_finalize';
    dutyReasons.push('Có từ 2 nguồn thu nhập theo hợp đồng lao động trở lên trong năm.');
  }
  if (claimsMedicalOrEdu) {
    duty = 'must_self_finalize';
    dutyReasons.push(
      'Yêu cầu giảm trừ chi phí y tế / giáo dục - đào tạo (NĐ 253/2026 Điều 49.2, 51.3) bắt buộc tự quyết toán với hóa đơn mang tên người nộp thuế hoặc người phụ thuộc.',
    );
  }
  if (casualSources.length > 0) {
    if (casualMonthlyAvg > rules.casualNoSettlementMonthlyAvgLimit || !allCasualWithheld10) {
      duty = 'must_self_finalize';
      dutyReasons.push(
        `Thu nhập vãng lai bình quân tháng vượt mức ${rules.casualNoSettlementMonthlyAvgLimit}đ hoặc chưa khấu trừ đủ 10%.`,
      );
    }
  }

  // Include casual sources when self-finalizing OR when casual is the taxpayer's sole income (no contract salary).
  const includeCasualInPool = duty === 'must_self_finalize' || contractSources.length === 0;
  const includedSources = includeCasualInPool
    ? input.sources
    : input.sources.filter((s) => s.kind !== 'casual');

  const totalGrossIncome = includedSources.reduce((acc, s) => acc + s.annualIncome, 0);
  const totalInsurance = includedSources.reduce((acc, s) => acc + s.annualInsurance, 0);
  const totalTaxWithheld = includedSources.reduce((acc, s) => acc + s.taxWithheld, 0);

  const totalAnnualDeductions =
    totalInsurance +
    personalDeductionAnnual +
    dependentDeductionAnnual +
    medicalAllowed +
    educationAllowed +
    pensionAllowed +
    charityAllowed;

  const annualTaxableIncome = Math.max(0, totalGrossIncome - totalAnnualDeductions);
  const monthlyAvgTaxableIncome = divIntVnd(annualTaxableIncome, 12, pitRow.roundingPolicy);
  // Compute directly on annual brackets (monthly bounds * 12) so small taxable amounts never round to zero.
  const annualBrackets = rules.brackets.map((b) => ({
    ...b,
    min: b.min * 12,
    max: b.max === null ? null : b.max * 12,
  }));
  const { totalTax: annualTaxLiability } = computeProgressivePit(
    annualTaxableIncome,
    annualBrackets,
    pitRow.roundingPolicy,
  );

  const diff = annualTaxLiability - totalTaxWithheld;
  const balanceDirection: 'due' | 'refund' | 'even' =
    diff > 0 ? 'due' : diff < 0 ? 'refund' : 'even';
  const balanceAmount = Math.abs(diff);

  if (duty === 'may_authorize_employer' && contractSources.length === 1) {
    dutyReasons.push(
      casualSources.length > 0
        ? `Đủ điều kiện ủy quyền quyết toán cho đơn vị chi trả duy nhất; thu nhập vãng lai bình quân ≤ ${rules.casualNoSettlementMonthlyAvgLimit}đ/tháng đã khấu trừ 10% không cần quyết toán riêng.`
        : 'Đủ điều kiện ủy quyền quyết toán cho đơn vị chi trả duy nhất.',
    );
  } else if (duty === 'may_authorize_employer' && contractSources.length === 0) {
    duty = balanceDirection === 'due' ? 'must_self_finalize' : 'not_required';
    dutyReasons.push(
      duty === 'must_self_finalize'
        ? 'Phát sinh số thuế còn phải nộp thêm nên phải tự quyết toán.'
        : 'Không phát sinh số thuế phải nộp thêm và không yêu cầu hoàn thuế.',
    );
  }

  // Deadlines
  const deadlineYear = input.taxYear + 1;
  const statutoryDeadline =
    duty === 'must_self_finalize'
      ? endOfMonth(deadlineYear, 4) // 30/04 next year
      : endOfMonth(deadlineYear, 3); // 31/03 next year
  const holidaySet = getHolidaySet(bundle.holidays);
  const { effectiveDate: shiftedDeadline, shifted: deadlineShifted } = shiftToNextWorkingDay(
    statutoryDeadline,
    holidaySet,
  );
  const deadlineProvisionalHolidayWarning =
    deadlineYear > bundle.holidays.payload.officialUntilYear;
  if (deadlineProvisionalHolidayWarning && deadlineShifted) {
    warnings.push(
      `Hạn ${statutoryDeadline} trùng ngày nghỉ lễ; ngày làm việc kế tiếp có thể điều chỉnh theo lịch nghỉ chính thức năm ${deadlineYear} khi cơ quan nhà nước công bố.`,
    );
  }

  const dependentRegistrationDeadline: CivilDate = `${input.taxYear}-12-31`;

  // Emit typed claims
  const builder = new ClaimBuilder(scope);
  const period = { taxYear: input.taxYear, part: 'year' };
  const group = `pit_finalization_${input.taxYear}`;
  const qualifiers = input.taxYear < Number(scope.asOfDate.slice(0, 4))
    ? (['final', 'historical_only'] as const)
    : (['final'] as const);

  builder.add({
    field: 'pit.finalization.duty',
    role: 'result',
    period,
    value: duty,
    unit: 'enum',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.finalization.medical_allowed',
    role: 'result',
    period,
    value: medicalAllowed,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
    required: medicalRequested > 0,
  });
  builder.add({
    field: 'pit.finalization.education_allowed',
    role: 'result',
    period,
    value: educationAllowed,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
    required: educationRequested > 0,
  });
  builder.add({
    field: 'pit.finalization.tax_liability',
    role: 'result',
    period,
    polarity: annualTaxLiability > 0 ? 'due' : 'neutral',
    value: annualTaxLiability,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.finalization.tax_withheld',
    role: 'result',
    period,
    polarity: totalTaxWithheld > 0 ? 'credit' : 'neutral',
    value: totalTaxWithheld,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.finalization.balance',
    role: 'result',
    period,
    polarity: balanceDirection === 'even' ? 'neutral' : balanceDirection,
    value: balanceAmount,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.finalization.form',
    role: 'rule',
    period,
    value: rules.finalizationForm,
    unit: 'form_code',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
  });
  builder.add({
    field: 'pit.finalization.statutory_deadline',
    role: 'rule',
    period,
    value: statutoryDeadline,
    unit: 'date',
    qualifiers: deadlineProvisionalHolidayWarning ? ['provisional'] : qualifiers,
    legalBasis: bundle.holidays.provision,
    ruleVersion: bundle.holidays.version,
    citationId: bundle.holidays.citationId,
    group,
  });
  builder.add({
    field: 'pit.rule.dependent_registration_deadline',
    role: 'rule',
    period,
    value: dependentRegistrationDeadline,
    unit: 'date',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
    required: false,
  });
  builder.add({
    field: 'pit.rule.dependent_income_limit',
    role: 'rule',
    period,
    value: rules.dependentIncomeMonthlyLimit,
    unit: 'VND',
    qualifiers,
    legalBasis: pitRow.provision,
    ruleVersion: pitRow.version,
    citationId: pitRow.citationId,
    group,
    required: false,
  });

  return {
    status: 'ok',
    data: {
      taxYear: input.taxYear,
      duty,
      dutyReasons,
      totalGrossIncome,
      totalInsurance,
      personalDeductionAnnual,
      dependentDeductionAnnual,
      medicalAllowed,
      educationAllowed,
      pensionAllowed,
      charityAllowed,
      annualTaxableIncome,
      monthlyAvgTaxableIncome,
      annualTaxLiability,
      totalTaxWithheld,
      balanceAmount,
      balanceDirection,
      form: rules.finalizationForm,
      statutoryDeadline,
      shiftedDeadline,
      deadlineShifted,
      deadlineProvisionalHolidayWarning,
      dependentRegistrationDeadline,
      dependentIncomeMonthlyLimit: rules.dependentIncomeMonthlyLimit,
    },
    missing: [],
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    claims: builder.build(),
    trace: [
      {
        ruleId: pitRow.id,
        domain: pitRow.domain,
        version: pitRow.version,
        provision: pitRow.provision,
        citationId: pitRow.citationId,
        roundingPolicy: pitRow.roundingPolicy,
        tier: pitRow.tier,
      },
    ],
    hypothetical: scope.hypothetical ? true : undefined,
    warnings,
  };
}
