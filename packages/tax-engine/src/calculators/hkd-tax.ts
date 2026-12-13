/**
 * Deterministic Household Business (HKD) Tax & Method Comparison Calculator.
 * Covers G08, G09, G10, G12, G13, G14, F1.5-06, F1.5-07, F1.5-08, F1.6-04:
 * - Optimal 1B threshold allocation across lines (`allocateThreshold`, highest PIT rate first)
 * - Person-year aggregation across multiple self-owned shops (refuses if any sibling entity is incomplete)
 * - Both `single` (compute) and `compare` (% revenue vs 15% profit) modes
 * - Break-even profit calculation, 2-year profit-method lock warning, S2b-S2e ledger & `filing_pack` restriction
 * - Decree 398/2026/NĐ-CP Art. 2 resident business PIT relief — PIT ONLY, NEVER applied to VAT!
 * - Platform withholding credit/refund check (never emits refund amount without withholding statement!)
 * - Zero implicit zero expenses, zero clock calls, exact integer VND math.
 */

import {
  assertSafeIntegerVnd,
  divIntVnd,
  endOfMonth,
  mulRationalVnd,
  shiftToNextWorkingDay,
} from '../math/exact.js';
import {
  DEFAULT_RULE_BUNDLE,
  getHolidaySet,
  resolveTaxYearRuleSet,
  type HkdBusinessCategory,
  type HkdRulesPayload,
  type RuleTableBundle,
} from '../rule-tables/index.js';
import type {
  CalcTraceEntry,
  CivilDate,
  EngineResult,
  EngineScope,
  MissingInputItem,
  Money,
  RationalRate,
} from '../types.js';
import { ClaimBuilder } from './claims.js';

export type HkdTaxMethod = 'percentage' | 'profit';
export type HkdCalcMode = 'single' | 'compare';

export interface HkdPersonYearLineInput {
  readonly entityId: string;
  readonly lineId: string;
  readonly category: HkdBusinessCategory;
  readonly annualRevenue: Money;
  readonly annualExpenses?: Money; // NEVER defaults to 0 for profit/compare modes!
  readonly isSelfProducedOnPlatform?: boolean;
  readonly siblingComplete?: boolean; // F1.5-06: if false, blocks threshold-dependent results for all shops
}

export interface HkdPlatformWithholdingInput {
  readonly hasStatement: boolean;
  readonly vatWithheld?: Money;
  readonly pitWithheld?: Money;
}

export interface HkdTaxInput {
  readonly mode: HkdCalcMode;
  readonly taxYear: number;
  readonly period: 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'year';
  readonly method?: HkdTaxMethod; // required for 'single'
  readonly source: 'vault' | 'stated';
  readonly otherBusinessActivityDeclared?: 'none_declared' | 'included'; // required for 'stated'
  readonly resident?: boolean; // required for Decree 398 relief evaluation in 2026
  readonly lines: readonly HkdPersonYearLineInput[];
  readonly platformWithholding?: HkdPlatformWithholdingInput;
}

export interface HkdMethodComputation {
  readonly method: HkdTaxMethod;
  readonly basePit: Money;
  readonly reliefPit: Money;
  readonly reliefApplied: boolean;
  readonly platformPitCredit: Money;
  readonly pitDue: Money;
  readonly pitRefund: Money;
  readonly baseVat: Money;
  readonly reliefVat: 0; // STRUCTURAL INVARIANT: Decree 398 relief NEVER applies to VAT!
  readonly platformVatCredit: Money;
  readonly vatDue: Money;
  readonly vatRefund: Money;
  readonly totalTaxDueAfterRelief: Money;
  readonly profitRateApplied?: RationalRate;
  readonly thresholdAllocations: readonly Money[];
  readonly filingPackEligible: boolean;
  readonly filingPackBlockReason?: string;
}

export interface HkdComparisonSummary {
  readonly percentage: HkdMethodComputation;
  readonly profit: HkdMethodComputation;
  readonly cheaper: 'percentage' | 'profit' | 'equal';
  readonly pitDifference: Money; // abs difference on PIT due after relief
  readonly breakEvenProfit: Money;
  readonly conditions: readonly string[];
}

export interface HkdTaxOutput {
  readonly taxYear: number;
  readonly totalPersonYearRevenue: Money;
  readonly exemptThreshold: Money;
  readonly remainingUnderThreshold: Money;
  readonly isAboveThreshold: boolean;
  readonly mandatoryProfitMethod: boolean;
  readonly methodAllowed: boolean;
  readonly effectiveMethod: HkdTaxMethod;
  readonly computed: HkdMethodComputation;
  readonly compare?: HkdComparisonSummary;
  readonly form: string;
  readonly statutoryDeadline: CivilDate;
  readonly shiftedDeadline: CivilDate;
  readonly refundOpportunityWithoutStatement: boolean;
  readonly guidanceTierNotes: readonly string[];
}

/**
 * Optimal threshold allocation across multiple business lines:
 * Allocates the tax-exempt threshold (1B in 2026) starting from the highest PIT rate line first.
 * Adapted from MIT googlesky/thue-2026 allocateThreshold().
 */
export function allocateThreshold(
  lines: readonly { readonly revenue: Money; readonly rate: RationalRate }[],
  threshold: Money,
): readonly Money[] {
  assertSafeIntegerVnd(threshold, 'threshold');
  const deductions: Money[] = lines.map(() => 0);
  let remaining = threshold;

  // Sort line indices descending by exact rational rate comparison: a.num * b.den vs b.num * a.den
  const order = lines
    .map((_, i) => i)
    .sort((a, b) => {
      const ra = lines[a]!.rate;
      const rb = lines[b]!.rate;
      const diff = BigInt(rb.num) * BigInt(ra.den) - BigInt(ra.num) * BigInt(rb.den);
      if (diff > 0n) return 1;
      if (diff < 0n) return -1;
      return a - b;
    });

  for (const idx of order) {
    const rev = assertSafeIntegerVnd(lines[idx]!.revenue, `line[${idx}].revenue`);
    const alloc = Math.max(0, Math.min(remaining, rev));
    deductions[idx] = alloc;
    remaining -= alloc;
  }

  return deductions;
}

function resolveProfitRate(totalRevenue: Money, rules: HkdRulesPayload): RationalRate {
  for (const bracket of rules.profitBrackets) {
    if (
      totalRevenue > bracket.minRevenue &&
      (bracket.maxRevenue === null || totalRevenue <= bracket.maxRevenue)
    ) {
      return bracket.rate;
    }
  }
  // Fallback to highest bracket if above all finite bounds
  const last = rules.profitBrackets[rules.profitBrackets.length - 1];
  if (!last) {
    throw new Error('No profit brackets configured in HKD rule row');
  }
  return last.rate;
}

export function calcHkdTax(
  input: HkdTaxInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): EngineResult<HkdTaxOutput> {
  const missing: MissingInputItem[] = [];

  if (!input.lines || input.lines.length === 0) {
    missing.push({
      key: 'lines',
      kind: 'parameter',
      detail: 'Danh sách ngành nghề và doanh thu năm của các hộ kinh doanh thuộc cùng cá nhân',
    });
  }

  if (input.source === 'stated' && !input.otherBusinessActivityDeclared) {
    missing.push({
      key: 'other_business_activity',
      kind: 'declared_fact',
      detail: 'Xác nhận bạn có hoạt động kinh doanh / cửa hàng nào khác đứng tên chính bạn trong năm không (ngưỡng 1 tỷ tính tổng toàn cá nhân)',
    });
  }

  // F1.5-06: check incomplete sibling entity
  const incompleteSiblings = (input.lines ?? []).filter((l) => l.siblingComplete === false);
  if (incompleteSiblings.length > 0) {
    for (const sib of incompleteSiblings) {
      missing.push({
        key: `sibling_${sib.entityId}`,
        kind: 'sibling_entity',
        detail: `Hồ sơ kinh doanh khác cùng chủ thể (${sib.entityId}) chưa đủ chứng từ, không thể chốt ngưỡng doanh thu tổng năm.`,
      });
    }
  }

  if (input.mode === 'single' && !input.method) {
    missing.push({
      key: 'method',
      kind: 'parameter',
      detail: 'Phương pháp tính thuế (tỷ lệ % doanh thu hoặc phương pháp thu nhập/lợi nhuận)',
    });
  }

  if (missing.length > 0) {
    return {
      status: incompleteSiblings.length > 0 ? 'insufficient_evidence' : 'needs_input',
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
          detail: `Chưa có bảng quy tắc thuế HKD chính thức cho năm ${input.taxYear} (văn bản sửa đổi chưa ban hành chính thức).`,
        },
      ],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [`Chưa có quy tắc hiệu lực được ký cho kỳ tính thuế năm ${input.taxYear}.`],
    };
  }

  const hkdRow = yearRules.hkdRow;
  const reliefRow = yearRules.hkdReliefRow;
  if (hkdRow.status === 'under_review') {
    return {
      status: 'uncertain',
      missing: [],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [
        {
          ruleId: hkdRow.id,
          domain: hkdRow.domain,
          version: hkdRow.version,
          provision: hkdRow.provision,
          citationId: hkdRow.citationId,
          roundingPolicy: hkdRow.roundingPolicy,
          tier: hkdRow.tier,
          note: 'under_review',
        },
      ],
      warnings: [`Quy tắc ${hkdRow.provision} đang được rà soát.`],
    };
  }

  const rules = hkdRow.payload;
  const totalRevenue = input.lines.reduce(
    (sum, l) => sum + assertSafeIntegerVnd(l.annualRevenue, `line.${l.lineId}.annualRevenue`),
    0,
  );
  const isAboveThreshold = totalRevenue > rules.exemptThreshold;
  const remainingUnderThreshold = Math.max(0, rules.exemptThreshold - totalRevenue);

  const mandatoryProfitMethod =
    rules.supportsProfitMethod &&
    rules.percentageMethodMaxRevenue !== null &&
    totalRevenue > rules.percentageMethodMaxRevenue;

  const needsExpenses =
    isAboveThreshold &&
    (input.mode === 'compare' || input.method === 'profit' || mandatoryProfitMethod);

  if (needsExpenses) {
    for (const line of input.lines) {
      if (line.annualExpenses === undefined) {
        missing.push({
          key: `expenses_${line.lineId}`,
          kind: 'parameter',
          detail: `Thiếu chi phí hợp lệ năm của hoạt động ${line.lineId} (không tự mặc định chi phí bằng 0).`,
        });
      }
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
  }

  // G14: Platform withholding check — if platform withheld tax on <= 1B seller without statement, do NOT invent refund amount!
  const platformWithheldDeclaredWithoutStatement =
    input.platformWithholding !== undefined && !input.platformWithholding.hasStatement;
  const platformPitWithheld =
    input.platformWithholding?.hasStatement ? (input.platformWithholding.pitWithheld ?? 0) : 0;
  const platformVatWithheld =
    input.platformWithholding?.hasStatement ? (input.platformWithholding.vatWithheld ?? 0) : 0;
  assertSafeIntegerVnd(platformPitWithheld, 'platformPitWithheld');
  assertSafeIntegerVnd(platformVatWithheld, 'platformVatWithheld');

  // If Decree 398 relief exists & revenue > threshold & resident is omitted, ask for residence!
  const reliefEligibleConfig =
    reliefRow && reliefRow.status === 'active' && reliefRow.payload.enabled ? reliefRow.payload : null;
  if (isAboveThreshold && reliefEligibleConfig && input.resident === undefined) {
    return {
      status: 'needs_input',
      missing: [
        {
          key: 'resident',
          kind: 'declared_fact',
          detail: 'Xác nhận tình trạng cá nhân cư trú tại Việt Nam để xét miễn/giảm thuế TNCN theo Nghị định 398/2026/NĐ-CP Điều 2.',
        },
      ],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [],
    };
  }

  const guidanceTierNotes: string[] = [];
  for (const line of input.lines) {
    if (line.isSelfProducedOnPlatform && line.category === 'production') {
      guidanceTierNotes.push(
        'Hàng tự sản xuất bán trên sàn TMĐT áp dụng nhóm sản xuất (TNCN 1,5%, GTGT 3%) theo hướng dẫn Công văn 7129/CT-QLNT (cấp hướng dẫn).',
      );
    }
  }

  // Helper to compute either percentage or profit method
  const computeMethod = (method: HkdTaxMethod): HkdMethodComputation => {
    let basePit = 0;
    let baseVat = 0;
    let thresholdAllocations: readonly Money[] = input.lines.map(() => 0);
    let profitRateApplied: RationalRate | undefined;

    if (isAboveThreshold) {
      // VAT is always on full revenue per category (Law 48/2024 Art. 12.2) — NEVER reduced by Decree 398!
      for (const line of input.lines) {
        const vatRate = rules.vatRates[line.category];
        baseVat += mulRationalVnd(line.annualRevenue, vatRate, hkdRow.roundingPolicy);
      }

      if (method === 'percentage') {
        if (input.taxYear < 2026) {
          // 2025: flat khoán on full revenue
          for (const line of input.lines) {
            const pitRate = rules.pitRates[line.category];
            basePit += mulRationalVnd(line.annualRevenue, pitRate, hkdRow.roundingPolicy);
          }
        } else {
          // 2026: optimal threshold allocation across lines
          const lineRates = input.lines.map((l) => ({
            revenue: l.annualRevenue,
            rate: rules.pitRates[l.category],
          }));
          thresholdAllocations = allocateThreshold(lineRates, rules.exemptThreshold);
          for (let i = 0; i < input.lines.length; i += 1) {
            const line = input.lines[i]!;
            const taxableRev = Math.max(0, line.annualRevenue - thresholdAllocations[i]!);
            const pitRate = rules.pitRates[line.category];
            basePit += mulRationalVnd(taxableRev, pitRate, hkdRow.roundingPolicy);
          }
        }
      } else {
        // Profit method: total net profit across all lines * bracket rate (15% / 17% / 20%)
        profitRateApplied = resolveProfitRate(totalRevenue, rules);
        const totalExpenses = input.lines.reduce(
          (sum, l) => sum + assertSafeIntegerVnd(l.annualExpenses ?? 0, `expenses.${l.lineId}`),
          0,
        );
        const netProfit = Math.max(0, totalRevenue - totalExpenses);
        basePit = mulRationalVnd(netProfit, profitRateApplied, hkdRow.roundingPolicy);
      }
    }

    // Decree 398/2026 Art. 2 relief: PIT ONLY, resident === true, totalRevenue <= revenueCeiling, NEVER VAT!
    const canApplyRelief =
      isAboveThreshold &&
      reliefEligibleConfig !== null &&
      input.resident === true &&
      totalRevenue <= reliefEligibleConfig.revenueCeiling;

    const reliefPit = canApplyRelief
      ? mulRationalVnd(basePit, reliefEligibleConfig.reliefRate, reliefRow!.roundingPolicy)
      : 0;
    const pitAfterRelief = Math.max(0, basePit - reliefPit);

    const pitNet = pitAfterRelief - platformPitWithheld;
    const pitDue = Math.max(0, pitNet);
    const pitRefund = Math.max(0, -pitNet);

    const vatNet = baseVat - platformVatWithheld;
    const vatDue = Math.max(0, vatNet);
    const vatRefund = Math.max(0, -vatNet);

    const filingPackEligible = !isAboveThreshold || method === 'percentage';
    const filingPackBlockReason = filingPackEligible ? undefined : 'unsupported_method';

    return {
      method,
      basePit,
      reliefPit,
      reliefApplied: canApplyRelief,
      platformPitCredit: platformPitWithheld,
      pitDue,
      pitRefund,
      baseVat,
      reliefVat: 0,
      platformVatCredit: platformVatWithheld,
      vatDue,
      vatRefund,
      totalTaxDueAfterRelief: pitDue + vatDue,
      profitRateApplied,
      thresholdAllocations,
      filingPackEligible,
      filingPackBlockReason,
    };
  };

  const requestedMethod: HkdTaxMethod = input.method ?? 'percentage';
  const methodAllowed =
    !isAboveThreshold ||
    (requestedMethod === 'percentage' ? !mandatoryProfitMethod : rules.supportsProfitMethod);
  const effectiveMethod: HkdTaxMethod = !isAboveThreshold
    ? 'percentage'
    : mandatoryProfitMethod
      ? 'profit'
      : requestedMethod;

  const computed = computeMethod(effectiveMethod);
  let compare: HkdComparisonSummary | undefined;

  if (input.mode === 'compare' && isAboveThreshold && !mandatoryProfitMethod && rules.supportsProfitMethod) {
    const pctResult = computeMethod('percentage');
    const profitResult = computeMethod('profit');

    // Break-even profit: profit where profitRate * profit = pctResult.basePit
    // => breakEvenProfit = basePit * profitRate.den / profitRate.num
    const pRate = profitResult.profitRateApplied!;
    const breakEvenProfit = divIntVnd(
      pctResult.basePit * pRate.den,
      pRate.num,
      hkdRow.roundingPolicy,
    );

    // Compare assessed PIT burden after relief (before platform credits) so full credits don't mask real tax differences.
    const pctAssessedPit = Math.max(0, pctResult.basePit - pctResult.reliefPit);
    const profitAssessedPit = Math.max(0, profitResult.basePit - profitResult.reliefPit);
    const pitDiff = pctAssessedPit - profitAssessedPit;
    const cheaper: 'percentage' | 'profit' | 'equal' =
      pitDiff > 0 ? 'profit' : pitDiff < 0 ? 'percentage' : 'equal';

    compare = {
      percentage: pctResult,
      profit: profitResult,
      cheaper,
      pitDifference: Math.abs(pitDiff),
      breakEvenProfit,
      conditions: [
        `Nếu chọn phương pháp thu nhập (% lợi nhuận), phải áp dụng ổn định tối thiểu ${rules.profitMethodLockYears} năm liên tục (Luật 109/2025/QH15; NĐ 68/2026/NĐ-CP).`,
        'Phương pháp thu nhập yêu cầu đầy đủ hóa đơn/chứng từ chi phí đầu vào và chế độ sổ sách S2b–S2e (TT 152/2025/TT-BTC).',
        'Gói Bộ Hồ Sơ Khai Thuế (filing_pack) bản v1 chưa hỗ trợ phương pháp lợi nhuận (S2b–S2e).',
      ],
    };
  }

  // Form and deadline
  const form = !isAboveThreshold
    ? rules.exemptNoticeForm
    : effectiveMethod === 'profit'
      ? rules.profitFinalizationForm
      : rules.quarterlyReturnForm;

  const statutoryDeadline: CivilDate = !isAboveThreshold
    ? `${input.taxYear + 1}-01-31`
    : effectiveMethod === 'profit'
      ? `${input.taxYear + 1}-03-31`
      : input.period === 'Q1'
        ? endOfMonth(input.taxYear, 4)
        : input.period === 'Q2'
          ? endOfMonth(input.taxYear, 7)
          : input.period === 'Q3'
            ? endOfMonth(input.taxYear, 10)
            : `${input.taxYear + 1}-01-31`;

  const holidaySet = getHolidaySet(bundle.holidays);
  const { effectiveDate: shiftedDeadline } = shiftToNextWorkingDay(statutoryDeadline, holidaySet);

  const warnings: string[] = [...guidanceTierNotes];
  if (mandatoryProfitMethod && requestedMethod === 'percentage') {
    warnings.push(
      `Tổng doanh thu năm vượt 3 tỷ đồng: bắt buộc áp dụng phương pháp thu nhập (${computed.profitRateApplied ? `${(computed.profitRateApplied.num * 100) / computed.profitRateApplied.den}%` : '17%'}), không được chọn phương pháp tỷ lệ % doanh thu.`,
    );
  }
  if (platformWithheldDeclaredWithoutStatement && !isAboveThreshold) {
    warnings.push(
      'Doanh thu năm ≤ 1 tỷ đồng thuộc diện không phải nộp thuế GTGT/TNCN; bạn có thể làm thủ tục hoàn/bù trừ phần sàn đã khấu trừ sau khi cung cấp Chứng từ khấu trừ thuế sàn (chưa ước tính số tiền hoàn khi chưa có chứng từ).',
    );
  }

  // Emit typed claims
  const builder = new ClaimBuilder(scope);
  const claimPeriod = { taxYear: input.taxYear, part: input.period };
  const group = `hkd_tax_${input.taxYear}_${input.period}`;
  const baseQualifiers = input.source === 'stated' ? (['self_declared'] as const) : (['final'] as const);

  builder.add({
    field: 'hkd.person_year.total_revenue',
    role: input.source === 'stated' ? 'input' : 'result',
    period: claimPeriod,
    value: totalRevenue,
    unit: 'VND',
    qualifiers: baseQualifiers,
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
  });
  builder.add({
    field: 'hkd.rule.exempt_threshold',
    role: 'rule',
    period: claimPeriod,
    value: rules.exemptThreshold,
    unit: 'VND',
    qualifiers: ['final'],
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
  });
  builder.add({
    field: 'hkd.threshold.remaining',
    role: 'result',
    period: claimPeriod,
    value: remainingUnderThreshold,
    unit: 'VND',
    qualifiers: baseQualifiers,
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
    required: !isAboveThreshold,
  });
  builder.add({
    field: 'hkd.pit.base',
    role: 'result',
    period: claimPeriod,
    polarity: computed.basePit > 0 ? 'due' : 'neutral',
    value: computed.basePit,
    unit: 'VND',
    qualifiers: baseQualifiers,
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
  });
  if (computed.reliefApplied && reliefRow) {
    builder.add({
      field: 'hkd.eligibility.resident',
      role: 'input',
      period: claimPeriod,
      value: true,
      unit: 'boolean',
      qualifiers: ['self_declared'],
      legalBasis: reliefRow.provision,
      ruleVersion: reliefRow.version,
      citationId: reliefRow.citationId,
      group,
      required: true,
    });
    builder.add({
      field: 'hkd.pit.relief_nd398',
      role: 'result',
      period: claimPeriod,
      polarity: 'credit',
      value: computed.reliefPit,
      unit: 'VND',
      qualifiers: baseQualifiers,
      legalBasis: reliefRow.provision,
      ruleVersion: reliefRow.version,
      citationId: reliefRow.citationId,
      group,
      required: true,
    });
  }
  builder.add({
    field: 'hkd.pit.withholding',
    role: 'result',
    period: claimPeriod,
    polarity: computed.platformPitCredit > 0 ? 'credit' : 'neutral',
    value: computed.platformPitCredit,
    unit: 'VND',
    qualifiers: baseQualifiers,
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
  });
  builder.add({
    field: 'hkd.pit.due',
    role: 'result',
    period: claimPeriod,
    polarity: computed.pitRefund > 0 ? 'refund' : computed.pitDue > 0 ? 'due' : 'neutral',
    value: computed.pitRefund > 0 ? computed.pitRefund : computed.pitDue,
    unit: 'VND',
    qualifiers: baseQualifiers,
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
  });
  builder.add({
    field: 'hkd.vat.due',
    role: 'result',
    period: claimPeriod,
    polarity: computed.vatRefund > 0 ? 'refund' : computed.vatDue > 0 ? 'due' : 'neutral',
    value: computed.vatRefund > 0 ? computed.vatRefund : computed.vatDue,
    unit: 'VND',
    qualifiers: baseQualifiers,
    legalBasis: 'Luật Thuế GTGT 48/2024/QH15 Điều 12 khoản 2 (không áp dụng miễn/giảm NĐ 398/2026)',
    ruleVersion: hkdRow.version,
    citationId: 'luat-48-2024-qh15:d12:k2',
    group,
  });
  builder.add({
    field: 'hkd.filing.form',
    role: 'rule',
    period: claimPeriod,
    value: form,
    unit: 'form_code',
    qualifiers: ['final'],
    legalBasis: hkdRow.provision,
    ruleVersion: hkdRow.version,
    citationId: hkdRow.citationId,
    group,
  });
  builder.add({
    field: 'hkd.filing.deadline',
    role: 'rule',
    period: claimPeriod,
    value: shiftedDeadline,
    unit: 'date',
    qualifiers: ['final'],
    legalBasis: bundle.holidays.provision,
    ruleVersion: bundle.holidays.version,
    citationId: bundle.holidays.citationId,
    group,
  });

  if (compare) {
    builder.add({
      field: 'hkd.compare.percentage_pit_base',
      role: 'result',
      period: claimPeriod,
      polarity: 'due',
      value: compare.percentage.basePit,
      unit: 'VND',
      qualifiers: baseQualifiers,
      legalBasis: hkdRow.provision,
      ruleVersion: hkdRow.version,
      citationId: hkdRow.citationId,
      group,
    });
    builder.add({
      field: 'hkd.compare.profit_pit_base',
      role: 'result',
      period: claimPeriod,
      polarity: 'due',
      value: compare.profit.basePit,
      unit: 'VND',
      qualifiers: baseQualifiers,
      legalBasis: hkdRow.provision,
      ruleVersion: hkdRow.version,
      citationId: hkdRow.citationId,
      group,
    });
    builder.add({
      field: 'hkd.compare.break_even_profit',
      role: 'result',
      period: claimPeriod,
      value: compare.breakEvenProfit,
      unit: 'VND',
      qualifiers: baseQualifiers,
      legalBasis: hkdRow.provision,
      ruleVersion: hkdRow.version,
      citationId: hkdRow.citationId,
      group,
    });
  }

  const trace: CalcTraceEntry[] = [
    {
      ruleId: hkdRow.id,
      domain: hkdRow.domain,
      version: hkdRow.version,
      provision: hkdRow.provision,
      citationId: hkdRow.citationId,
      roundingPolicy: hkdRow.roundingPolicy,
      tier: hkdRow.tier,
    },
  ];
  if (computed.reliefApplied && reliefRow) {
    trace.push({
      ruleId: reliefRow.id,
      domain: reliefRow.domain,
      version: reliefRow.version,
      provision: reliefRow.provision,
      citationId: reliefRow.citationId,
      roundingPolicy: reliefRow.roundingPolicy,
      tier: reliefRow.tier,
      note: 'PIT_ONLY_NEVER_VAT',
    });
  }

  return {
    status: 'ok',
    data: {
      taxYear: input.taxYear,
      totalPersonYearRevenue: totalRevenue,
      exemptThreshold: rules.exemptThreshold,
      remainingUnderThreshold,
      isAboveThreshold,
      mandatoryProfitMethod,
      methodAllowed,
      effectiveMethod,
      computed,
      compare,
      form,
      statutoryDeadline,
      shiftedDeadline,
      refundOpportunityWithoutStatement: platformWithheldDeclaredWithoutStatement && !isAboveThreshold,
      guidanceTierNotes,
    },
    missing: [],
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    claims: builder.build(),
    trace,
    hypothetical: scope.hypothetical ? true : undefined,
    warnings,
  };
}
