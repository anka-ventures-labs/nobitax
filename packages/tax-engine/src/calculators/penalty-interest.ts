/**
 * Deterministic Late-Filing Penalty Band & Late-Payment Interest Calculator (G17, G18, G19).
 * - Decree 125/2020 Art. 13 (amended by Decree 310/2025 & Decree 291/2026): individual = 50% of org
 * - Law 108/2025 Art. 16: 0.03%/day exact integer VND interest
 * - 90-day cliff flag (Law 108/2025 Art. 45.4.l: pay in full before inspection avoids evasion penalty)
 * - Zero clock calls!
 */

import {
  assertSafeIntegerVnd,
  compareCivilDates,
  daysBetween,
  isValidCivilDate,
  mulRationalVnd,
  shiftToNextWorkingDay,
} from '../math/exact.js';
import {
  DEFAULT_RULE_BUNDLE,
  getHolidaySet,
  type LateFilingPenaltyBand,
  type RuleTableBundle,
} from '../rule-tables/index.js';
import type {
  CivilDate,
  EngineResult,
  EngineScope,
  MissingInputItem,
  Money,
  MoneyRange,
} from '../types.js';
import { ClaimBuilder } from './claims.js';

export interface PenaltyAndInterestInput {
  readonly obligation: string;
  readonly taxYear: number;
  readonly dueDate: CivilDate;
  readonly filedDate?: CivilDate; // if omitted, computes up to scope.asOfDate
  readonly explicitDaysLate?: number; // optional direct days-late input when known exactly
  readonly taxAmount?: Money;
  readonly paidDate?: CivilDate;
  readonly hasMitigatingCircumstances?: boolean;
  readonly selfCorrectedBeforeInspection?: boolean;
  /** True when no original return was ever filed; self-correction never suppresses independent late-filing bands. */
  readonly isNeverFiled?: boolean;
}

export interface PenaltyAndInterestOutput {
  readonly obligation: string;
  readonly effectiveDueDate: CivilDate;
  readonly daysLate: number;
  /** Exclusive payment-day interest count (RV-3: day after effectiveDueDate through day before paidDate). */
  readonly interestDays: number;
  readonly pastNinetyDayCliff: boolean;
  readonly isWarningOnly: boolean;
  readonly bandId: string | null;
  readonly individualPenaltyRange: MoneyRange | null;
  readonly latePaymentInterest: Money;
  readonly dailyInterestRate: { readonly num: number; readonly den: number; readonly basis: 'per_day' };
  readonly totalEstimatedMin: Money;
  readonly totalEstimatedMax: Money;
  readonly notes: readonly string[];
}

function selectPenaltyBand(
  daysLate: number,
  hasTaxDue: boolean,
  hasMitigating: boolean,
  bands: readonly LateFilingPenaltyBand[],
): LateFilingPenaltyBand | null {
  if (daysLate <= 0) return null;
  if (daysLate <= 5 && hasMitigating) {
    return bands.find((b) => b.id === 'late_1_5_mitigating_warning') ?? null;
  }
  if (daysLate <= 30) {
    return bands.find((b) => b.id === 'late_1_30') ?? null;
  }
  if (daysLate <= 60) {
    return bands.find((b) => b.id === 'late_31_60') ?? null;
  }
  if (daysLate <= 90) {
    return bands.find((b) => b.id === 'late_61_90_or_over_90_zero_tax') ?? null;
  }
  if (!hasTaxDue) {
    return bands.find((b) => b.id === 'late_over_90_zero_tax') ?? null;
  }
  return bands.find((b) => b.id === 'late_over_90_with_tax') ?? null;
}

export function calcPenaltyAndInterest(
  input: PenaltyAndInterestInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): EngineResult<PenaltyAndInterestOutput> {
  const missing: MissingInputItem[] = [];
  if (!input.dueDate || !isValidCivilDate(input.dueDate)) {
    missing.push({ key: 'dueDate', kind: 'parameter', detail: 'Hạn nộp hồ sơ / tiền thuế theo quy định (YYYY-MM-DD)' });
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

  const penaltyRow = bundle.penalties;
  const rules = penaltyRow.payload;
  const holidaySet = getHolidaySet(bundle.holidays);
  const { effectiveDate: effectiveDueDate } = shiftToNextWorkingDay(input.dueDate, holidaySet);

  // RV-8: Enforce penalty row applicability interval (no silent reuse for pre-2025 conduct)
  if (
    compareCivilDates(effectiveDueDate, penaltyRow.appliesFrom) < 0 ||
    input.taxYear < 2025
  ) {
    return {
      status: 'uncertain',
      missing: [
        {
          key: `penalty_ruleset_${input.taxYear}`,
          kind: 'parameter',
          detail: `Chưa có bảng khung phạt đã ký cho nghĩa vụ có hạn nộp ${effectiveDueDate} (trước ${penaltyRow.appliesFrom}).`,
        },
      ],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: [`Bản v1 chỉ hỗ trợ tính phạt/tiền chậm nộp cho các kỳ từ năm 2025 trở đi.`],
    };
  }

  let daysLate: number;
  if (input.explicitDaysLate !== undefined) {
    if (!Number.isSafeInteger(input.explicitDaysLate) || input.explicitDaysLate < 0) {
      throw new RangeError(`Invalid explicitDaysLate: ${input.explicitDaysLate}`);
    }
    daysLate = input.explicitDaysLate;
  } else {
    const compareDate = input.filedDate ?? scope.asOfDate;
    daysLate = Math.max(0, daysBetween(effectiveDueDate, compareDate));
  }

  const taxAmount = input.taxAmount ?? 0;
  assertSafeIntegerVnd(taxAmount, 'taxAmount');
  const hasTaxDue = taxAmount > 0;
  const pastNinetyDayCliff = daysLate > rules.evasionCliffDays;

  // RV-3: Law 108/2025 Art. 16(2) & Decree 252/2026 Art. 26(1)(a) / Law 38/2019 Art. 59(2)(b):
  // Ordinary late-payment interest counts from the day AFTER effectiveDueDate through the day BEFORE paidDate
  // => MAX(0, daysBetween(effectiveDueDate, paidDate) - 1) for a dated payment.
  const interestDays =
    input.explicitDaysLate !== undefined
      ? daysLate
      : input.paidDate
        ? Math.max(0, daysBetween(effectiveDueDate, input.paidDate) - 1)
        : daysLate;
  const latePaymentInterest =
    hasTaxDue && interestDays > 0
      ? mulRationalVnd(
          taxAmount,
          {
            num: rules.lateInterestDailyRate.num * interestDays,
            den: rules.lateInterestDailyRate.den,
          },
          penaltyRow.roundingPolicy,
        )
      : 0;

  // Self-correction only waives supplementary misdeclaration/late-filing band when an original return existed.
  const effectiveSelfCorrected =
    Boolean(input.selfCorrectedBeforeInspection) && input.isNeverFiled !== true;

  const band = effectiveSelfCorrected
    ? null
    : selectPenaltyBand(
        daysLate,
        hasTaxDue,
        input.hasMitigatingCircumstances ?? false,
        rules.bands,
      );

  const individualPenaltyRange: MoneyRange | null = band
    ? {
        min: band.individualMinVnd,
        max: band.individualMaxVnd,
        usual: band.individualUsualVnd,
      }
    : null;

  const notes: string[] = [];
  if (effectiveSelfCorrected) {
    notes.push(
      `Khai bổ sung trong vòng ${rules.supplementaryReturnYears} năm và nộp đủ tiền thuế + tiền chậm nộp trước khi cơ quan thuế công bố quyết định thanh tra/kiểm tra sẽ không bị phạt khai sai 20%, nhưng vẫn phải nộp tiền chậm nộp 0,03%/ngày (Luật 108/2025 Điều 12.5.a, Điều 44.2.a).`,
    );
  }
  if (pastNinetyDayCliff && hasTaxDue) {
    notes.push(
      'Cảnh báo mốc quá 90 ngày có phát sinh số thuế phải nộp: cần nộp đủ tiền thuế và tiền chậm nộp trước khi cơ quan thuế công bố quyết định kiểm tra/lập biên bản để áp dụng khung phạt thủ tục (7,5–12,5 triệu đối với cá nhân/HKD) thay vì hành vi trốn thuế 1–3 lần (Luật 108/2025 Điều 45 khoản 4 điểm l). Khuyến nghị trao đổi trực tiếp với kế toán hoặc Đại lý thuế.',
    );
  }
  if (band && !band.isWarningOnly) {
    notes.push(
      'Mức phạt hiển thị là khung ước tính cho hộ kinh doanh/cá nhân (= 50% mức tổ chức theo NĐ 125/2020 Điều 13); mức thực tế phụ thuộc tình tiết tăng nặng/giảm nhẹ do cơ quan thuế quyết định.',
    );
  }

  const builder = new ClaimBuilder(scope);
  const period = { taxYear: input.taxYear };
  const group = `penalty_${input.obligation}_${input.taxYear}`;

  builder.add({
    field: 'penalty.days_late',
    role: 'result',
    period,
    value: daysLate,
    unit: 'days',
    qualifiers: ['final'],
    legalBasis: penaltyRow.provision,
    ruleVersion: penaltyRow.version,
    citationId: penaltyRow.citationId,
    group,
  });
  builder.add({
    field: 'penalty.interest_days',
    role: 'result',
    period,
    value: interestDays,
    unit: 'days',
    qualifiers: ['final'],
    legalBasis: 'Luật Quản lý thuế 108/2025/QH15 Điều 16 khoản 2; Nghị định 252/2026/NĐ-CP Điều 26 khoản 1 điểm a',
    ruleVersion: penaltyRow.version,
    citationId: 'luat-108-2025-qh15:d16:k2',
    group,
  });
  builder.add({
    field: 'penalty.daily_interest_rate',
    role: 'rule',
    period,
    value: rules.lateInterestDailyRate,
    unit: 'per_day',
    qualifiers: ['final'],
    legalBasis: 'Luật Quản lý thuế 108/2025/QH15 Điều 16 khoản 2 điểm a',
    ruleVersion: penaltyRow.version,
    citationId: 'luat-108-2025-qh15:d16:k2',
    group,
  });
  builder.add({
    field: 'penalty.late_payment_interest',
    role: 'result',
    period,
    polarity: latePaymentInterest > 0 ? 'due' : 'neutral',
    value: latePaymentInterest,
    unit: 'VND',
    qualifiers: ['estimate'],
    legalBasis: 'Luật Quản lý thuế 108/2025/QH15 Điều 16',
    ruleVersion: penaltyRow.version,
    citationId: 'luat-108-2025-qh15:d16',
    group,
  });
  if (individualPenaltyRange) {
    builder.add({
      field: 'penalty.late_filing_band',
      role: 'result',
      period,
      polarity: 'due',
      operator: 'range',
      value: individualPenaltyRange,
      unit: 'VND',
      qualifiers: ['estimate'],
      legalBasis: band!.provision,
      ruleVersion: penaltyRow.version,
      citationId: penaltyRow.citationId,
      group,
    });
  }

  return {
    status: 'ok',
    data: {
      obligation: input.obligation,
      effectiveDueDate,
      daysLate,
      interestDays,
      pastNinetyDayCliff,
      isWarningOnly: band?.isWarningOnly ?? false,
      bandId: band?.id ?? null,
      individualPenaltyRange,
      latePaymentInterest,
      dailyInterestRate: {
        num: rules.lateInterestDailyRate.num,
        den: rules.lateInterestDailyRate.den,
        basis: 'per_day',
      },
      totalEstimatedMin: (individualPenaltyRange?.min ?? 0) + latePaymentInterest,
      totalEstimatedMax: (individualPenaltyRange?.max ?? 0) + latePaymentInterest,
      notes,
    },
    missing: [],
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    claims: builder.build(),
    trace: [
      {
        ruleId: penaltyRow.id,
        domain: penaltyRow.domain,
        version: penaltyRow.version,
        provision: penaltyRow.provision,
        citationId: penaltyRow.citationId,
        roundingPolicy: penaltyRow.roundingPolicy,
        tier: penaltyRow.tier,
      },
    ],
    hypothetical: scope.hypothetical ? true : undefined,
    warnings: [],
  };
}
