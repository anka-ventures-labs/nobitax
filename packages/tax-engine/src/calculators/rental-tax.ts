/**
 * Deterministic Rental Income Tax Calculator (G16).
 * 2026: 1B VND exempt threshold, 5% VAT on total rent + 5% PIT on excess over 1B, profit method NOT available.
 */

import { assertSafeIntegerVnd, mulRationalVnd, shiftToNextWorkingDay } from '../math/exact.js';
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

export interface RentalContractInput {
  readonly contractId: string;
  readonly annualRent: Money;
  readonly months: number;
}

export interface RentalTaxInput {
  readonly taxYear: number;
  readonly contracts: readonly RentalContractInput[];
}

export interface RentalTaxOutput {
  readonly taxYear: number;
  readonly totalAnnualRent: Money;
  readonly exemptThreshold: Money;
  readonly isAboveThreshold: boolean;
  readonly vatTaxableBase: Money;
  readonly pitTaxableBase: Money;
  readonly vatAmount: Money;
  readonly pitAmount: Money;
  readonly totalTax: Money;
  readonly profitMethodAllowed: false;
  readonly form: string;
  readonly statutoryDeadline: CivilDate;
  readonly shiftedDeadline: CivilDate;
}

export function calcRentalTax(
  input: RentalTaxInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): EngineResult<RentalTaxOutput> {
  if (!input.contracts || input.contracts.length === 0) {
    const missing: MissingInputItem[] = [
      {
        key: 'contracts',
        kind: 'parameter',
        detail: 'Danh sách hợp đồng cho thuê tài sản và doanh thu cho thuê trong năm',
      },
    ];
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
      missing: [],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [`Chưa có bảng quy tắc thuế cho thuê tài sản cho năm ${input.taxYear}.`],
    };
  }

  const rentalRow = yearRules.rentalRow;
  const rules = rentalRow.payload;

  const totalAnnualRent = input.contracts.reduce(
    (sum, c) => sum + assertSafeIntegerVnd(c.annualRent, `contract.${c.contractId}.annualRent`),
    0,
  );
  const isAboveThreshold = totalAnnualRent > rules.exemptThreshold;

  const vatTaxableBase = isAboveThreshold ? totalAnnualRent : 0;
  const pitTaxableBase = isAboveThreshold
    ? rules.pitExcessOnlyOverThreshold
      ? Math.max(0, totalAnnualRent - rules.exemptThreshold)
      : totalAnnualRent
    : 0;

  const vatAmount = mulRationalVnd(vatTaxableBase, rules.vatRate, rentalRow.roundingPolicy);
  const pitAmount = mulRationalVnd(pitTaxableBase, rules.pitRate, rentalRow.roundingPolicy);
  const totalTax = vatAmount + pitAmount;

  const statutoryDeadline: CivilDate = `${input.taxYear + 1}-01-31`;
  const { effectiveDate: shiftedDeadline } = shiftToNextWorkingDay(
    statutoryDeadline,
    getHolidaySet(bundle.holidays),
  );

  const builder = new ClaimBuilder(scope);
  const period = { taxYear: input.taxYear, part: 'year' };
  const group = `rental_tax_${input.taxYear}`;

  builder.add({
    field: 'rental.total_rent',
    role: 'input',
    period,
    value: totalAnnualRent,
    unit: 'VND',
    qualifiers: ['self_declared'],
    legalBasis: rentalRow.provision,
    ruleVersion: rentalRow.version,
    citationId: rentalRow.citationId,
    group,
  });
  builder.add({
    field: 'rental.rule.exempt_threshold',
    role: 'rule',
    period,
    value: rules.exemptThreshold,
    unit: 'VND',
    qualifiers: ['final'],
    legalBasis: rentalRow.provision,
    ruleVersion: rentalRow.version,
    citationId: rentalRow.citationId,
    group,
  });
  builder.add({
    field: 'rental.vat.due',
    role: 'result',
    period,
    polarity: vatAmount > 0 ? 'due' : 'neutral',
    value: vatAmount,
    unit: 'VND',
    qualifiers: ['final'],
    legalBasis: rentalRow.provision,
    ruleVersion: rentalRow.version,
    citationId: rentalRow.citationId,
    group,
  });
  builder.add({
    field: 'rental.pit.due',
    role: 'result',
    period,
    polarity: pitAmount > 0 ? 'due' : 'neutral',
    value: pitAmount,
    unit: 'VND',
    qualifiers: ['final'],
    legalBasis: rentalRow.provision,
    ruleVersion: rentalRow.version,
    citationId: rentalRow.citationId,
    group,
  });
  builder.add({
    field: 'rental.total_tax.due',
    role: 'result',
    period,
    polarity: totalTax > 0 ? 'due' : 'neutral',
    value: totalTax,
    unit: 'VND',
    qualifiers: ['final'],
    legalBasis: rentalRow.provision,
    ruleVersion: rentalRow.version,
    citationId: rentalRow.citationId,
    group,
  });
  builder.add({
    field: 'rental.filing.form',
    role: 'rule',
    period,
    value: rules.returnForm,
    unit: 'form_code',
    qualifiers: ['final'],
    legalBasis: rentalRow.provision,
    ruleVersion: rentalRow.version,
    citationId: rentalRow.citationId,
    group,
  });

  return {
    status: 'ok',
    data: {
      taxYear: input.taxYear,
      totalAnnualRent,
      exemptThreshold: rules.exemptThreshold,
      isAboveThreshold,
      vatTaxableBase,
      pitTaxableBase,
      vatAmount,
      pitAmount,
      totalTax,
      profitMethodAllowed: false,
      form: rules.returnForm,
      statutoryDeadline,
      shiftedDeadline,
    },
    missing: [],
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    claims: builder.build(),
    trace: [
      {
        ruleId: rentalRow.id,
        domain: rentalRow.domain,
        version: rentalRow.version,
        provision: rentalRow.provision,
        citationId: rentalRow.citationId,
        roundingPolicy: rentalRow.roundingPolicy,
        tier: rentalRow.tier,
      },
    ],
    hypothetical: scope.hypothetical ? true : undefined,
    warnings: ['Cho thuê tài sản không áp dụng phương pháp tính thuế theo lợi nhuận.'],
  };
}
