/**
 * Case Evidence Checklist, Completeness Cells, Zero-Activity Validator & Gap Detector.
 * Enforces F1.5-01..06, F1.5-08, G28, G29:
 * - Missing quarters/years
 * - Unmatched bank inflows (SHOPEE, TIKTOK, second employer without withholding certificate)
 * - Blurry [?] fields blocking calculation & completion
 * - Zero-activity declarations strictly limited to eligible empty source-periods, revalidated & invalidated on conflict
 * - Unclassified inflows above materiality or threshold-crossing block completeness (neither counted nor ignored)
 */

import { quarterOfDate } from '../math/exact.js';
import type { CivilDate, EntityType, Money } from '../types.js';
import type { NormalizedLedgerEntry } from './tabular-parser.js';

export type CellState =
  | 'matched'
  | 'missing_period'
  | 'unmatched_source'
  | 'needs_confirmation'
  | 'zero_declared';

export interface CellStatusCopy {
  readonly full: string;
  readonly atumShort: string; // <= 24 UTF-16 units verbatim from nobi-copy-pack.md v0.5
}

export const CELL_STATUS_COPY: Readonly<Record<CellState, CellStatusCopy>> = {
  matched: {
    full: 'Đã nhận & đối khớp',
    atumShort: 'Đã đối khớp',
  },
  missing_period: {
    full: 'Thiếu kỳ dữ liệu',
    atumShort: 'Thiếu kỳ',
  },
  unmatched_source: {
    full: 'Phát hiện nguồn thu chưa có chứng từ',
    atumShort: 'Thiếu chứng từ nguồn',
  },
  needs_confirmation: {
    full: 'Ảnh hơi mờ — cần bạn xác nhận [?]',
    atumShort: 'Cần xác nhận [?]',
  },
  zero_declared: {
    full: 'Đã xác nhận không phát sinh',
    atumShort: 'Không phát sinh',
  },
};

export interface BlurryFieldItem {
  readonly fieldId: string;
  readonly documentId: string;
  readonly label: string;
  readonly candidateValues: readonly Money[];
  readonly confirmedValue?: Money;
  readonly evidenceRevision: number;
}

export interface ZeroActivityDeclaration {
  readonly cellKey: string;
  readonly source: string;
  readonly period: string;
  readonly declaredAt: CivilDate;
  readonly evidenceRevision: number;
}

export interface CompletenessCell {
  readonly cellKey: string;
  readonly obligation: string;
  readonly source: string;
  readonly period: string;
  readonly state: CellState;
  readonly statusFull: string;
  readonly statusAtum: string;
  readonly zeroEligible: boolean;
  readonly detail: string;
  readonly guideId?: string;
  readonly offerHrTemplate?: boolean;
}

export interface EvidenceBlocker {
  readonly kind:
    | 'unreconciled_totals'
    | 'unclassified_inflow'
    | 'pending_parse'
    | 'rule_under_review'
    | 'sibling_entity'
    | 'blurry_field'
    | 'invalidated_zero_declaration';
  readonly detail: string;
}

export interface EvidenceGapAnalysisInput {
  readonly entityType: EntityType;
  readonly taxYear: number;
  readonly requiredPeriods: readonly string[]; // e.g., ['Q1', 'Q2', 'Q3', 'Q4']
  readonly knownSources: readonly string[]; // e.g., ['bank_statement', 'misa_sales']
  readonly ledgerEntries: readonly NormalizedLedgerEntry[];
  readonly uploadedSourcesByPeriod: Readonly<Record<string, readonly string[]>>; // source -> covered periods
  readonly uploadedCertificatesForPayers?: readonly string[]; // payer keys that have withholding certificates
  readonly blurryFields?: readonly BlurryFieldItem[];
  readonly zeroDeclarations?: readonly ZeroActivityDeclaration[];
  readonly knownRevenueExcludingUnclassified?: Money;
  readonly thresholdForMateriality?: Money; // default 1B
  readonly materialityLimitVnd?: Money; // default 20M
  readonly incompleteSiblingEntities?: readonly string[];
  readonly pendingParseCount?: number;
  readonly rulesUnderReviewCount?: number;
  readonly currentEvidenceRevision?: number;
}

export interface EvidenceGapAnalysisOutput {
  readonly complete: boolean;
  readonly doneCount: number;
  readonly totalCount: number;
  readonly checklistTitle: string;
  readonly cells: readonly CompletenessCell[];
  readonly blockers: readonly EvidenceBlocker[];
  readonly invalidatedZeroDeclarations: readonly ZeroActivityDeclaration[];
  readonly detectedUnmatchedSources: readonly {
    readonly source: string;
    readonly count: number;
    readonly totalAmount: Money;
    readonly offerHrTemplate: boolean;
    readonly guideId?: string;
  }[];
  readonly unclassifiedInflowTotal: Money;
  readonly missingSummaryList: readonly string[];
}

function periodKeyOfDate(date: CivilDate): string {
  return `Q${quarterOfDate(date)}`;
}

/**
 * Validate whether a zero-activity declaration can be accepted right now (F1.5-03).
 * Refuses if the cell is not an eligible empty source-period or if conflicting transactions exist.
 */
export function validateZeroActivityDeclaration(params: {
  readonly cell: CompletenessCell;
  readonly ledgerEntries: readonly NormalizedLedgerEntry[];
  readonly sourceFilter: string;
  readonly period: string;
}): { readonly allowed: boolean; readonly reason?: string } {
  if (!params.cell.zeroEligible) {
    return {
      allowed: false,
      reason:
        'Chỉ được xác nhận không phát sinh cho một kỳ trống thuộc nguồn đã biết; không áp dụng cho chứng từ thiếu, số mờ [?] hoặc nguồn thu chưa giải trình.',
    };
  }

  const conflicting = params.ledgerEntries.filter((e) => {
    const p = periodKeyOfDate(e.date);
    if (p !== params.period) return false;
    if (params.sourceFilter === 'shopee_settlement') {
      return e.sourceKind === 'shopee_settlement' || e.counterpartyClass === 'platform_shopee';
    }
    if (params.sourceFilter === 'tiktok_settlement') {
      return e.sourceKind === 'tiktok_settlement' || e.counterpartyClass === 'platform_tiktok';
    }
    return e.sourceKind === params.sourceFilter;
  });

  if (conflicting.length > 0) {
    return {
      allowed: false,
      reason: `Phát hiện ${conflicting.length} giao dịch phát sinh trong kỳ ${params.period} cho nguồn ${params.sourceFilter}; không thể xác nhận không phát sinh.`,
    };
  }

  return { allowed: true };
}

export function analyzeEvidenceGaps(input: EvidenceGapAnalysisInput): EvidenceGapAnalysisOutput {
  const cells: CompletenessCell[] = [];
  const blockers: EvidenceBlocker[] = [];
  const invalidatedZeroDeclarations: ZeroActivityDeclaration[] = [];
  const detectedUnmatchedSources: {
    source: string;
    count: number;
    totalAmount: Money;
    offerHrTemplate: boolean;
    guideId?: string;
  }[] = [];

  const zeroMap = new Map<string, ZeroActivityDeclaration>();
  for (const zd of input.zeroDeclarations ?? []) {
    zeroMap.set(`${zd.source}:${zd.period}`, zd);
  }

  // Helper: check if any ledger entry contradicts a source-period being empty
  const hasActivityInSourcePeriod = (source: string, period: string): boolean => {
    return input.ledgerEntries.some((e) => {
      if (periodKeyOfDate(e.date) !== period) return false;
      if (source === 'shopee_settlement') {
        return e.sourceKind === 'shopee_settlement' || e.counterpartyClass === 'platform_shopee';
      }
      if (source === 'tiktok_settlement') {
        return e.sourceKind === 'tiktok_settlement' || e.counterpartyClass === 'platform_tiktok';
      }
      return e.sourceKind === source;
    });
  };

  // 1. Evaluate required source × period cells
  for (const source of input.knownSources) {
    const covered = new Set(input.uploadedSourcesByPeriod[source] ?? []);
    for (const period of input.requiredPeriods) {
      const cellKey = `${source}:${period}`;
      const zd = zeroMap.get(cellKey);
      const hasConflict = hasActivityInSourcePeriod(source, period);

      if (covered.has(period)) {
        // F1.5-02: if user had previously declared zero but a later upload has activity -> invalidate!
        if (zd && hasConflict) {
          invalidatedZeroDeclarations.push(zd);
          blockers.push({
            kind: 'invalidated_zero_declaration',
            detail: `Xác nhận không phát sinh cho ${source} kỳ ${period} đã bị hủy vì chứng từ mới có giao dịch phát sinh.`,
          });
        }
        cells.push({
          cellKey,
          obligation: 'source_coverage',
          source,
          period,
          state: 'matched',
          statusFull: CELL_STATUS_COPY.matched.full,
          statusAtum: CELL_STATUS_COPY.matched.atumShort,
          zeroEligible: false,
          detail: `Đã nhận chứng từ ${source} kỳ ${period}.`,
        });
      } else if (zd) {
        if (hasConflict) {
          // F1.5-02: conflicting evidence invalidates declaration -> back to missing_period!
          invalidatedZeroDeclarations.push(zd);
          blockers.push({
            kind: 'invalidated_zero_declaration',
            detail: `Xác nhận không phát sinh cho ${source} kỳ ${period} không còn hiệu lực do phát hiện giao dịch liên quan trong sao kê.`,
          });
          cells.push({
            cellKey,
            obligation: 'source_coverage',
            source,
            period,
            state: 'missing_period',
            statusFull: CELL_STATUS_COPY.missing_period.full,
            statusAtum: CELL_STATUS_COPY.missing_period.atumShort,
            zeroEligible: false,
            detail: `Thiếu chứng từ ${source} kỳ ${period} (xác nhận không phát sinh trước đó đã bị hủy do có giao dịch).`,
          });
        } else {
          cells.push({
            cellKey,
            obligation: 'source_coverage',
            source,
            period,
            state: 'zero_declared',
            statusFull: CELL_STATUS_COPY.zero_declared.full,
            statusAtum: CELL_STATUS_COPY.zero_declared.atumShort,
            zeroEligible: false,
            detail: `Người dùng đã xác nhận không phát sinh giao dịch (${source} kỳ ${period}, ngày ${zd.declaredAt}).`,
          });
        }
      } else {
        // Missing period — zeroEligible ONLY when no conflicting evidence exists in other sources!
        cells.push({
          cellKey,
          obligation: 'source_coverage',
          source,
          period,
          state: 'missing_period',
          statusFull: CELL_STATUS_COPY.missing_period.full,
          statusAtum: CELL_STATUS_COPY.missing_period.atumShort,
          zeroEligible: !hasConflict,
          detail: hasConflict
            ? `Thiếu chứng từ ${source} kỳ ${period} (đã phát hiện giao dịch liên quan trong nguồn khác).`
            : `Thiếu dữ liệu ${source} kỳ ${period}.`,
        });
      }
    }
  }

  // 2. Detect unmatched bank inflows: SHOPEE / TIKTOK payouts without platform reports, and employers without certificates (F1.5-05, G29)
  const bankInflows = input.ledgerEntries.filter(
    (e) => e.sourceKind === 'bank_statement' && e.direction === 'inflow',
  );

  // Check Shopee payouts in bank without shopee_settlement
  const shopeeBank = bankInflows.filter((e) => e.counterpartyClass === 'platform_shopee');
  const hasShopeeDoc = (input.uploadedSourcesByPeriod['shopee_settlement'] ?? []).length > 0;
  if (shopeeBank.length > 0 && !hasShopeeDoc) {
    const total = shopeeBank.reduce((s, e) => s + e.amount, 0);
    detectedUnmatchedSources.push({
      source: 'shopee_settlement',
      count: shopeeBank.length,
      totalAmount: total,
      offerHrTemplate: false,
      guideId: 'shopee',
    });
    cells.push({
      cellKey: `unmatched:shopee_settlement:${input.taxYear}`,
      obligation: 'platform_reconciliation',
      source: 'shopee_settlement',
      period: `${input.taxYear}`,
      state: 'unmatched_source',
      statusFull: CELL_STATUS_COPY.unmatched_source.full,
      statusAtum: CELL_STATUS_COPY.unmatched_source.atumShort,
      zeroEligible: false,
      detail: `Phát hiện ${shopeeBank.length} giao dịch tiền về từ Shopee trên sao kê ngân hàng nhưng chưa có Báo cáo thu nhập & Chứng từ khấu trừ thuế Shopee.`,
      guideId: 'shopee',
    });
  }

  // Check TikTok payouts in bank without tiktok_settlement
  const tiktokBank = bankInflows.filter((e) => e.counterpartyClass === 'platform_tiktok');
  const hasTiktokDoc = (input.uploadedSourcesByPeriod['tiktok_settlement'] ?? []).length > 0;
  if (tiktokBank.length > 0 && !hasTiktokDoc) {
    const total = tiktokBank.reduce((s, e) => s + e.amount, 0);
    detectedUnmatchedSources.push({
      source: 'tiktok_settlement',
      count: tiktokBank.length,
      totalAmount: total,
      offerHrTemplate: false,
      guideId: 'tiktok_shop',
    });
    cells.push({
      cellKey: `unmatched:tiktok_settlement:${input.taxYear}`,
      obligation: 'platform_reconciliation',
      source: 'tiktok_settlement',
      period: `${input.taxYear}`,
      state: 'unmatched_source',
      statusFull: CELL_STATUS_COPY.unmatched_source.full,
      statusAtum: CELL_STATUS_COPY.unmatched_source.atumShort,
      zeroEligible: false,
      detail: `Phát hiện ${tiktokBank.length} giao dịch tiền về từ TikTok Shop trên sao kê nhưng chưa có Báo cáo quyết toán TikTok Shop.`,
      guideId: 'tiktok_shop',
    });
  }

  // Check recurring salary payers without withholding certificates (F1.5-05, G29)
  const certSet = new Set(input.uploadedCertificatesForPayers ?? []);
  const salaryByEmployer = new Map<string, NormalizedLedgerEntry[]>();
  for (const e of bankInflows.filter((x) => x.counterpartyClass === 'salary_employer')) {
    const arr = salaryByEmployer.get(e.counterpartyKey) ?? [];
    arr.push(e);
    salaryByEmployer.set(e.counterpartyKey, arr);
  }
  for (const [payerKey, list] of salaryByEmployer.entries()) {
    if (!certSet.has(payerKey)) {
      const total = list.reduce((s, e) => s + e.amount, 0);
      detectedUnmatchedSources.push({
        source: payerKey,
        count: list.length,
        totalAmount: total,
        offerHrTemplate: true,
        guideId: 'hr',
      });
      cells.push({
        cellKey: `unmatched:cert:${payerKey}:${input.taxYear}`,
        obligation: 'pit_withholding_certificate',
        source: payerKey,
        period: `${input.taxYear}`,
        state: 'unmatched_source',
        statusFull: CELL_STATUS_COPY.unmatched_source.full,
        statusAtum: CELL_STATUS_COPY.unmatched_source.atumShort,
        zeroEligible: false, // F1.5-05: NEVER offer zero-activity for a missing certificate!
        detail: `Phát hiện ${list.length} kỳ lương từ ${payerKey} nhưng chưa có Chứng từ khấu trừ thuế TNCN.`,
        guideId: 'hr',
        offerHrTemplate: true,
      });
    }
  }

  // 3. Blurry [?] OCR fields (G28, F1.5-01)
  for (const bf of input.blurryFields ?? []) {
    if (bf.confirmedValue === undefined) {
      cells.push({
        cellKey: `blurry:${bf.fieldId}`,
        obligation: 'ocr_confirmation',
        source: bf.documentId,
        period: `${input.taxYear}`,
        state: 'needs_confirmation',
        statusFull: CELL_STATUS_COPY.needs_confirmation.full,
        statusAtum: CELL_STATUS_COPY.needs_confirmation.atumShort,
        zeroEligible: false,
        detail: `Trường "${bf.label}" trên ảnh bị mờ ([?]), các giá trị đọc được: ${bf.candidateValues.join(' hoặc ')}. Cần bạn xác nhận trước khi tính thuế.`,
      });
      blockers.push({
        kind: 'blurry_field',
        detail: `Chưa xác nhận trường mờ [?] "${bf.label}" (${bf.fieldId}).`,
      });
    }
  }

  // 4. Unclassified inflows materiality & threshold-crossing blocker (F1.5-04)
  const unclassifiedInflowTotal = bankInflows
    .filter((e) => e.counterpartyClass === 'unclassified')
    .reduce((s, e) => s + e.amount, 0);
  const materialityLimit = input.materialityLimitVnd ?? 20_000_000;
  const threshold = input.thresholdForMateriality ?? 1_000_000_000;
  const knownRev = input.knownRevenueExcludingUnclassified ?? 0;
  const couldCrossThreshold =
    unclassifiedInflowTotal > 0 &&
    knownRev <= threshold &&
    knownRev + unclassifiedInflowTotal > threshold;

  if (unclassifiedInflowTotal > materialityLimit || couldCrossThreshold) {
    blockers.push({
      kind: 'unclassified_inflow',
      detail: couldCrossThreshold
        ? `Phát hiện khoản tiền vào chưa phân loại (${unclassifiedInflowTotal}đ) có thể đẩy tổng doanh thu vượt ngưỡng ${threshold}đ — không tự cộng vào doanh thu và không tự bỏ qua; cần bạn xác nhận bản chất giao dịch.`
        : `Phát hiện khoản tiền vào chưa phân loại (${unclassifiedInflowTotal}đ) vượt mức trọng yếu (${materialityLimit}đ).`,
    });
  }

  // 5. Sibling entity blocker (F1.5-06), pending parse, under-review rules
  for (const sib of input.incompleteSiblingEntities ?? []) {
    blockers.push({
      kind: 'sibling_entity',
      detail: `Hồ sơ kinh doanh khác cùng chủ thể (${sib}) chưa hoàn thiện chứng từ, tạm giữ kết quả phụ thuộc ngưỡng tổng năm.`,
    });
  }
  if ((input.pendingParseCount ?? 0) > 0) {
    blockers.push({
      kind: 'pending_parse',
      detail: `Còn ${input.pendingParseCount} chứng từ đang xử lý đọc dữ liệu.`,
    });
  }
  if ((input.rulesUnderReviewCount ?? 0) > 0) {
    blockers.push({
      kind: 'rule_under_review',
      detail: `Có ${input.rulesUnderReviewCount} quy tắc pháp lý đang được rà soát cập nhật.`,
    });
  }

  const doneCount = cells.filter((c) => c.state === 'matched' || c.state === 'zero_declared').length;
  const totalCount = cells.length;
  const complete = totalCount > 0 && doneCount === totalCount && blockers.length === 0;

  const missingSummaryList = [
    ...cells.filter((c) => c.state !== 'matched' && c.state !== 'zero_declared').map((c) => c.detail),
    ...blockers.map((b) => b.detail),
  ];

  return {
    complete,
    doneCount,
    totalCount,
    checklistTitle: `Hồ sơ của bạn — Đã đủ ${doneCount}/${totalCount} hạng mục`,
    cells,
    blockers,
    invalidatedZeroDeclarations,
    detectedUnmatchedSources,
    unclassifiedInflowTotal,
    missingSummaryList,
  };
}

// ===== Server-Side SKU Eligibility (F1.5-08 & F1.5-09) =====

export type SkuCode = 'risk_audit' | 'filing_pack' | 'tax_rescue';

export interface SkuEligibilityInput {
  readonly sku: SkuCode;
  readonly entityType: EntityType;
  readonly hkdMethod?: 'percentage' | 'profit' | 'exempt' | 'unknown';
  readonly freelancerClassification?: 'salary_type' | 'business_income' | 'unclassified';
  readonly evidenceComplete: boolean;
  readonly hasRuleUnderReview: boolean;
}

export interface SkuEligibilityResult {
  readonly eligible: boolean;
  readonly checkoutAllowed: boolean;
  readonly reasonCode?:
    | 'not_yet_sold'
    | 'entity_type'
    | 'unsupported_method'
    | 'needs_business_entity'
    | 'needs_classification'
    | 'rule_under_review'
    | 'evidence_incomplete';
  readonly detail: string;
}

export function evaluateSkuEligibility(input: SkuEligibilityInput): SkuEligibilityResult {
  if (input.entityType === 'sme') {
    return {
      eligible: false,
      checkoutAllowed: false,
      reasonCode: 'entity_type',
      detail: 'Bản v1 chỉ hỗ trợ tra cứu luật tham khảo cho Doanh nghiệp nhỏ (SME).',
    };
  }
  if (input.hasRuleUnderReview) {
    return {
      eligible: false,
      checkoutAllowed: false,
      reasonCode: 'rule_under_review',
      detail: 'Có quy tắc pháp lý liên quan đang được rà soát cập nhật.',
    };
  }

  if (input.sku === 'tax_rescue') {
    if (!input.evidenceComplete) {
      return {
        eligible: true,
        checkoutAllowed: false,
        reasonCode: 'evidence_incomplete',
        detail:
          'Cần bổ sung đủ chứng từ/sao kê của các kỳ tồn đọng hoặc xác nhận kỳ không phát sinh trước khi lập Hồ sơ Gỡ rối & Giải trình.',
      };
    }
    return {
      eligible: true,
      checkoutAllowed: true,
      detail: 'Đủ điều kiện lập Hồ Sơ Gỡ Rối & Giải Trình Thuế Tồn Đọng.',
    };
  }

  if (input.sku === 'filing_pack') {
    if (input.entityType === 'rental') {
      return {
        eligible: false,
        checkoutAllowed: false,
        reasonCode: 'entity_type',
        detail: 'Bộ Hồ Sơ Khai Thuế cho thuê tài sản chưa hỗ trợ ở bản v1.',
      };
    }
    if (input.entityType === 'hkd') {
      if (input.hkdMethod === 'profit') {
        return {
          eligible: false,
          checkoutAllowed: false,
          reasonCode: 'unsupported_method',
          detail: 'HKD áp dụng phương pháp lợi nhuận cần bộ sổ S2b–S2e, chưa hỗ trợ trong filing_pack v1.',
        };
      }
      if (!input.hkdMethod || input.hkdMethod === 'unknown') {
        return {
          eligible: false,
          checkoutAllowed: false,
          reasonCode: 'needs_classification',
          detail: 'Cần xác định nhóm doanh thu và phương pháp tính thuế HKD trước.',
        };
      }
    }
    if (input.entityType === 'freelancer') {
      if (input.freelancerClassification === 'business_income') {
        return {
          eligible: false,
          checkoutAllowed: false,
          reasonCode: 'needs_business_entity',
          detail: 'Thu nhập thuộc nhóm kinh doanh — vui lòng tạo hồ sơ Hộ kinh doanh (hkd).',
        };
      }
      if (!input.freelancerClassification || input.freelancerClassification === 'unclassified') {
        return {
          eligible: false,
          checkoutAllowed: false,
          reasonCode: 'needs_classification',
          detail: 'Cần phân loại bản chất thu nhập freelancer (lương hay kinh doanh) trước.',
        };
      }
    }
  }

  if (!input.evidenceComplete) {
    return {
      eligible: true,
      checkoutAllowed: false,
      reasonCode: 'evidence_incomplete',
      detail: 'Hồ sơ chưa đủ chứng từ bắt buộc — chỉ mở thanh toán khi hoàn tất checklist (intake first).',
    };
  }

  return {
    eligible: true,
    checkoutAllowed: true,
    detail: 'Đủ điều kiện mở bước thanh toán và khởi tạo gói hồ sơ.',
  };
}
