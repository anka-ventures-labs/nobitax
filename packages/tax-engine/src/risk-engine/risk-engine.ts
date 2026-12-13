/**
 * 14-Category Traffic-Light Risk Check Engine (R01–R14):
 * - Free 4-rule snapshot (`runRiskSnapshot`: R01, R03, R05, R11 on self-declared answers — NEVER returns green!)
 * - Full 14-rule audit (`runRiskAudit`: evaluates completeness cells first; green ONLY when 100% required
 *   evidence coverage is verified, all applicable rules active, and legal data is fresh).
 * - Internal X1 (household paying staff) reported inside R14.
 * - Internal X3 downgrades any rule under review or stale legal data to `insufficient_evidence`.
 * - Internal X2 (exit-ban) is disabled and NEVER evaluated or emitted.
 */

import {
  addDays,
  compareCivilDates,
  daysBetween,
  endOfQuarter,
  quarterOfDate,
} from '../math/exact.js';
import {
  DEFAULT_RULE_BUNDLE,
  resolveTaxYearRuleSet,
  type RuleTableBundle,
} from '../rule-tables/index.js';
import { ClaimBuilder } from '../calculators/claims.js';
import { calcPenaltyAndInterest } from '../calculators/penalty-interest.js';
import type {
  CivilDate,
  ClaimRecord,
  EngineScope,
  EntityType,
  Money,
} from '../types.js';
import {
  RISK_CATALOG,
  RISK_CATALOG_BY_ID,
  RISK_CATALOG_VERSION,
  RISK_LOCKED_COPY,
  RISK_STATUS_BADGES,
  renderGreenSubcopy,
  renderRefusalToGuess,
  type RiskCategoryId,
  type RiskSeverity,
  type SnapshotSeverity,
} from './catalog.js';

export interface RiskFinding {
  readonly id: RiskCategoryId;
  readonly label: string;
  readonly atumAlias: string;
  readonly severity: RiskSeverity;
  readonly badgeFull: string;
  readonly badgeAtum: string;
  readonly summary: string;
  readonly legalBasis: string;
  readonly guidanceTier: boolean;
  readonly claimIds: readonly string[];
  readonly nextStep: string;
  readonly missingEvidence?: readonly string[];
}

export interface SnapshotFinding extends Omit<RiskFinding, 'severity'> {
  readonly id: 'R01' | 'R03' | 'R05' | 'R11';
  readonly severity: SnapshotSeverity; // STRUCTURAL GUARANTEE: 'green' cannot be in SnapshotFinding
}

export interface RiskSnapshotInput {
  readonly entityType: EntityType;
  readonly taxYear: number;
  readonly answers: {
    readonly businessRevenueYtdAllActivities?: Money;
    readonly crossedThresholdOn?: CivilDate;
    readonly einvoiceRegistered?: boolean;
    readonly lastReturnDueDate?: CivilDate;
    readonly lastReturnFiledDate?: CivilDate;
    readonly lastReturnTaxDue?: Money;
    readonly incomeSourcesCount?: number;
    readonly casualMonthlyAvg?: Money;
    readonly claimsMedicalOrEducation?: boolean;
  };
}

export interface RiskSnapshotOutput {
  readonly catalogVersion: string;
  readonly basis: 'self_declared';
  readonly disclaimer: string;
  readonly asOfDate: CivilDate;
  readonly versionSet: string;
  readonly overall: SnapshotSeverity; // NEVER 'green'!
  readonly overallBadgeFull: string;
  readonly overallBadgeAtum: string;
  readonly findings: readonly SnapshotFinding[];
  readonly notChecked: readonly RiskCategoryId[];
  readonly refusalMessage?: string;
  readonly claims: readonly ClaimRecord[];
}

const SNAPSHOT_RULES: readonly ('R01' | 'R03' | 'R05' | 'R11')[] = ['R01', 'R03', 'R05', 'R11'];

function worstSeverity(severities: readonly RiskSeverity[]): RiskSeverity {
  const applicable = severities.filter((s) => s !== 'not_applicable');
  if (applicable.length === 0) return 'not_applicable';
  if (applicable.includes('red')) return 'red';
  if (applicable.includes('yellow')) return 'yellow';
  if (applicable.includes('insufficient_evidence')) return 'insufficient_evidence';
  return 'green';
}

function worstSnapshotSeverity(severities: readonly SnapshotSeverity[]): SnapshotSeverity {
  const applicable = severities.filter((s) => s !== 'not_applicable');
  if (applicable.length === 0) return 'not_applicable';
  if (applicable.includes('red')) return 'red';
  if (applicable.includes('yellow')) return 'yellow';
  return 'insufficient_evidence';
}

/**
 * Free 4-rule snapshot (R01, R03, R05, R11) on self-declared answers.
 * CAN NEVER RETURN GREEN!
 */
export function runRiskSnapshot(
  input: RiskSnapshotInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): RiskSnapshotOutput {
  const builder = new ClaimBuilder(scope);
  const notChecked = RISK_CATALOG.filter((c) => !c.inFreeSnapshot).map((c) => c.id);

  if (input.entityType === 'sme') {
    const findings: SnapshotFinding[] = SNAPSHOT_RULES.map((id) => {
      const meta = RISK_CATALOG_BY_ID[id];
      return {
        id,
        label: meta.label,
        atumAlias: meta.atumAlias,
        severity: 'not_applicable',
        badgeFull: RISK_STATUS_BADGES.not_applicable.fullBanner,
        badgeAtum: RISK_STATUS_BADGES.not_applicable.atumShortBadge,
        summary: 'Đèn giao thông rủi ro bản v1 chưa áp dụng cho Doanh nghiệp nhỏ (SME).',
        legalBasis: meta.defaultLegalBasis,
        guidanceTier: false,
        claimIds: [],
        nextStep: 'Bạn có thể dùng Nobi để tra cứu văn bản pháp luật thuế tham khảo.',
      };
    });
    return {
      catalogVersion: RISK_CATALOG_VERSION,
      basis: 'self_declared',
      disclaimer: RISK_LOCKED_COPY.snapshotDisclaimer,
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      overall: 'not_applicable',
      overallBadgeFull: RISK_STATUS_BADGES.not_applicable.fullBanner,
      overallBadgeAtum: RISK_STATUS_BADGES.not_applicable.atumShortBadge,
      findings,
      notChecked,
      claims: [],
    };
  }

  const yearRules = resolveTaxYearRuleSet(input.taxYear, bundle);
  const threshold = yearRules?.hkdRow.payload.exemptThreshold ?? 1_000_000_000;
  const casualLimit = yearRules?.pitRow.payload.casualNoSettlementMonthlyAvgLimit ?? 15_000_000;
  const einvoiceGrace = yearRules?.hkdRow.payload.einvoiceGraceDaysAfterPeriodEnd ?? 30;

  const findings: SnapshotFinding[] = [];
  const missingLabels: string[] = [];

  for (const id of SNAPSHOT_RULES) {
    const meta = RISK_CATALOG_BY_ID[id];
    const applies = meta.appliesTo.includes(input.entityType);
    if (!applies) {
      findings.push({
        id,
        label: meta.label,
        atumAlias: meta.atumAlias,
        severity: 'not_applicable',
        badgeFull: RISK_STATUS_BADGES.not_applicable.fullBanner,
        badgeAtum: RISK_STATUS_BADGES.not_applicable.atumShortBadge,
        summary: 'Không áp dụng cho loại hình chủ thể thuế này.',
        legalBasis: meta.defaultLegalBasis,
        guidanceTier: false,
        claimIds: [],
        nextStep: 'Không cần thao tác cho hạng mục này.',
      });
      continue;
    }

    if (id === 'R01') {
      const rev = input.answers.businessRevenueYtdAllActivities;
      if (rev === undefined) {
        missingLabels.push('Tổng doanh thu lũy kế năm của tất cả hoạt động kinh doanh');
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: 'insufficient_evidence',
          badgeFull: RISK_STATUS_BADGES.insufficient_evidence.fullBanner,
          badgeAtum: RISK_STATUS_BADGES.insufficient_evidence.atumShortBadge,
          summary: 'Chưa có tổng doanh thu lũy kế năm để đối chiếu ngưỡng 1 tỷ đồng.',
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [],
          nextStep: 'Cung cấp tổng doanh thu lũy kế các cửa hàng/kênh bán của bạn.',
          missingEvidence: ['Tổng doanh thu lũy kế năm'],
        });
      } else {
        const cRev = builder.add({
          field: 'risk.r01.revenue_ytd',
          role: 'input',
          period: { taxYear: input.taxYear },
          value: rev,
          unit: 'VND',
          qualifiers: ['self_declared'],
          legalBasis: meta.defaultLegalBasis,
          ruleVersion: RISK_CATALOG_VERSION,
        });
        const crossed = rev > threshold;
        const nearThreshold = rev >= Math.floor((threshold * 80) / 100);
        // Never green in snapshot: even below 800M, self-declared snapshot stays insufficient_evidence without vault verification
        let sev: SnapshotSeverity = 'insufficient_evidence';
        let summary =
          'Doanh thu tự khai hiện dưới 80% ngưỡng 1 tỷ đồng, nhưng chưa đối chiếu sao kê/sổ sách gốc nên chưa thể kết luận không có rủi ro.';
        let nextStep = 'Tải sao kê ngân hàng / báo cáo sàn để đối chiếu đủ 4 quý.';
        if (crossed && input.answers.einvoiceRegistered === false) {
          sev = 'red';
          summary =
            'Doanh thu đã vượt ngưỡng 1 tỷ đồng nhưng chưa đăng ký hóa đơn điện tử / nghĩa vụ khai quý tương ứng.';
          nextStep = 'Kiểm tra ngay mốc vượt ngưỡng, hạn đăng ký HĐĐT và lập tờ khai quý.';
        } else if (crossed || nearThreshold) {
          sev = 'yellow';
          summary = crossed
            ? 'Doanh thu tự khai đã vượt ngưỡng 1 tỷ đồng — phát sinh nghĩa vụ kê khai thuế GTGT/TNCN và hóa đơn điện tử.'
            : 'Doanh thu tự khai đã đạt từ 80% ngưỡng 1 tỷ đồng — cần theo dõi sát mốc vượt ngưỡng trong quý tới.';
          nextStep = 'Đối chiếu đầy đủ sổ sách & sao kê để chuẩn bị chuyển nhóm nghĩa vụ.';
        }
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: sev,
          badgeFull: RISK_STATUS_BADGES[sev].fullBanner,
          badgeAtum: RISK_STATUS_BADGES[sev].atumShortBadge,
          summary,
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [cRev.claimId],
          nextStep,
        });
      }
    } else if (id === 'R03') {
      const due = input.answers.lastReturnDueDate;
      if (!due) {
        missingLabels.push('Hạn nộp tờ khai gần nhất & ngày đã nộp');
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: 'insufficient_evidence',
          badgeFull: RISK_STATUS_BADGES.insufficient_evidence.fullBanner,
          badgeAtum: RISK_STATUS_BADGES.insufficient_evidence.atumShortBadge,
          summary: 'Chưa có thông tin kỳ khai thuế gần nhất và ngày nộp tờ khai.',
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [],
          nextStep: 'Kiểm tra lịch sử tờ khai trên eTax Mobile hoặc cung cấp ngày đã nộp.',
          missingEvidence: ['Ngày nộp tờ khai gần nhất'],
        });
      } else {
        const pen = calcPenaltyAndInterest(
          {
            obligation: 'snapshot_r03',
            taxYear: input.taxYear,
            dueDate: due,
            filedDate: input.answers.lastReturnFiledDate,
            taxAmount: input.answers.lastReturnTaxDue ?? 0,
          },
          scope,
          bundle,
        );
        const daysLate = pen.data?.daysLate ?? 0;
        const daysUntil = daysBetween(scope.asOfDate, due);
        let sev: SnapshotSeverity = 'insufficient_evidence';
        let summary =
          'Chưa phát hiện trễ hạn từ thông tin tự khai, nhưng cần đối chiếu biên nhận tờ khai trên eTax Mobile.';
        let nextStep = 'Tải biên nhận tờ khai để xác thực đầy đủ.';
        if (daysLate > 0) {
          sev = 'red';
          summary = `Tờ khai trễ hạn ${daysLate} ngày so với hạn nộp theo quy định.`;
          nextStep = 'Nộp tờ khai và tiền thuế + tiền chậm nộp càng sớm càng tốt trước khi bị kiểm tra.';
        } else if (daysUntil >= 0 && daysUntil <= 30 && !input.answers.lastReturnFiledDate) {
          sev = 'yellow';
          summary = `Còn ${daysUntil} ngày đến hạn nộp tờ khai (${due}).`;
          nextStep = 'Chuẩn bị số liệu và nộp tờ khai trước hạn.';
        }
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: sev,
          badgeFull: RISK_STATUS_BADGES[sev].fullBanner,
          badgeAtum: RISK_STATUS_BADGES[sev].atumShortBadge,
          summary,
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: pen.claims.map((c) => c.claimId),
          nextStep,
        });
      }
    } else if (id === 'R05') {
      const crossedOn = input.answers.crossedThresholdOn;
      const rev = input.answers.businessRevenueYtdAllActivities;
      if (rev === undefined && !crossedOn) {
        missingLabels.push('Trạng thái vượt ngưỡng 1 tỷ và tình trạng đăng ký hóa đơn điện tử');
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: 'insufficient_evidence',
          badgeFull: RISK_STATUS_BADGES.insufficient_evidence.fullBanner,
          badgeAtum: RISK_STATUS_BADGES.insufficient_evidence.atumShortBadge,
          summary: 'Chưa đủ thông tin thời điểm vượt ngưỡng 1 tỷ và trạng thái đăng ký hóa đơn điện tử.',
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [],
          nextStep: 'Xác nhận thời điểm vượt ngưỡng doanh thu 1 tỷ và tình trạng HĐĐT.',
          missingEvidence: ['Trạng thái hóa đơn điện tử'],
        });
      } else if (crossedOn) {
        const q = quarterOfDate(crossedOn);
        const periodEnd = endOfQuarter(Number(crossedOn.slice(0, 4)), q);
        const einvoiceDeadline = addDays(periodEnd, einvoiceGrace);
        const overdue = compareCivilDates(scope.asOfDate, einvoiceDeadline) > 0;
        const cDead = builder.add({
          field: 'risk.r05.einvoice_deadline',
          role: 'rule',
          period: { taxYear: input.taxYear },
          value: einvoiceDeadline,
          unit: 'date',
          qualifiers: ['final'],
          legalBasis: meta.defaultLegalBasis,
          ruleVersion: RISK_CATALOG_VERSION,
        });
        let sev: SnapshotSeverity = 'insufficient_evidence';
        let summary = 'Cần đối chiếu hồ sơ đăng ký và mẫu XML hóa đơn điện tử thực tế.';
        let nextStep = 'Tải 1 file hóa đơn XML mẫu để Nobi kiểm tra định dạng.';
        if (input.answers.einvoiceRegistered === false && overdue) {
          sev = 'red';
          summary = `Đã quá hạn đăng ký hóa đơn điện tử (${einvoiceDeadline}, sau 30 ngày kể từ kết thúc Quý ${q}) nhưng chưa đăng ký.`;
          nextStep = 'Thực hiện đăng ký sử dụng hóa đơn điện tử ngay để hạn chế rủi ro xử phạt.';
        } else if (input.answers.einvoiceRegistered === false) {
          sev = 'yellow';
          summary = `Cần hoàn tất đăng ký hóa đơn điện tử chậm nhất ngày ${einvoiceDeadline}.`;
          nextStep = 'Đăng ký hóa đơn điện tử trước hạn 30 ngày sau kết thúc kỳ vượt ngưỡng.';
        }
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: sev,
          badgeFull: RISK_STATUS_BADGES[sev].fullBanner,
          badgeAtum: RISK_STATUS_BADGES[sev].atumShortBadge,
          summary,
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [cDead.claimId],
          nextStep,
        });
      } else {
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: 'insufficient_evidence',
          badgeFull: RISK_STATUS_BADGES.insufficient_evidence.fullBanner,
          badgeAtum: RISK_STATUS_BADGES.insufficient_evidence.atumShortBadge,
          summary: 'Chưa đủ chứng từ doanh thu xác nhận có vượt ngưỡng bắt buộc dùng hóa đơn điện tử hay không.',
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [],
          nextStep: 'Tải sổ doanh thu và sao kê để xác nhận chính xác.',
        });
      }
    } else if (id === 'R11') {
      const sourcesCount = input.answers.incomeSourcesCount;
      if (sourcesCount === undefined) {
        missingLabels.push('Số nguồn thu nhập lương/vãng lai trong năm');
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: 'insufficient_evidence',
          badgeFull: RISK_STATUS_BADGES.insufficient_evidence.fullBanner,
          badgeAtum: RISK_STATUS_BADGES.insufficient_evidence.atumShortBadge,
          summary: 'Chưa rõ số lượng đơn vị chi trả thu nhập trong năm để xác định nghĩa vụ tự quyết toán TNCN.',
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [],
          nextStep: 'Cho biết bạn có bao nhiêu công ty trả lương hoặc nguồn thu vãng lai trong năm.',
          missingEvidence: ['Số nguồn thu nhập TNCN'],
        });
      } else {
        const mustSelf =
          sourcesCount >= 2 ||
          (input.answers.casualMonthlyAvg !== undefined && input.answers.casualMonthlyAvg > casualLimit) ||
          input.answers.claimsMedicalOrEducation === true;
        const sev: SnapshotSeverity = mustSelf ? 'yellow' : 'insufficient_evidence';
        const summary = mustSelf
          ? 'Theo thông tin tự khai, bạn thuộc diện phải tự quyết toán thuế TNCN (Mẫu 02/QTT-TNCN) — cần chuẩn bị đủ chứng từ khấu trừ từ từng nguồn.'
          : 'Thông tin tự khai có thể đủ điều kiện ủy quyền quyết toán, nhưng cần kiểm tra chứng từ khấu trừ và sao kê ngân hàng để loại trừ nguồn thu bỏ sót.';
        findings.push({
          id,
          label: meta.label,
          atumAlias: meta.atumAlias,
          severity: sev,
          badgeFull: RISK_STATUS_BADGES[sev].fullBanner,
          badgeAtum: RISK_STATUS_BADGES[sev].atumShortBadge,
          summary,
          legalBasis: meta.defaultLegalBasis,
          guidanceTier: false,
          claimIds: [],
          nextStep: mustSelf
            ? 'Thu thập Chứng từ khấu trừ thuế TNCN từ tất cả đơn vị chi trả.'
            : 'Tải sao kê lương để kiểm tra toàn bộ nguồn thu trong năm.',
        });
      }
    }
  }

  const overall = worstSnapshotSeverity(findings.map((f) => f.severity));

  return {
    catalogVersion: RISK_CATALOG_VERSION,
    basis: 'self_declared',
    disclaimer: RISK_LOCKED_COPY.snapshotDisclaimer,
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    overall,
    overallBadgeFull: RISK_STATUS_BADGES[overall].fullBanner,
    overallBadgeAtum: RISK_STATUS_BADGES[overall].atumShortBadge,
    findings,
    notChecked,
    refusalMessage: missingLabels.length > 0 ? renderRefusalToGuess(missingLabels) : undefined,
    claims: builder.build(),
  };
}

// ===== Full 14-Rule Risk Audit (Completeness-Cell Gated) =====

export interface CompletenessSummaryForAudit {
  readonly complete: boolean;
  readonly missingItems: readonly string[];
  readonly missingByRule?: Readonly<Partial<Record<RiskCategoryId, readonly string[]>>>;
  readonly unresolvedBlurryFieldsCount: number;
  readonly unclassifiedInflowBlocksThreshold: boolean;
  readonly incompleteSiblingEntities: readonly string[];
}

export interface RiskAuditInput {
  readonly entityType: EntityType;
  readonly taxYear: number;
  readonly completeness: CompletenessSummaryForAudit;
  readonly legalDataStale: boolean;
  readonly legalDataLastUpdated: CivilDate;
  readonly rulesUnderReview?: readonly RiskCategoryId[]; // X3 meta-rule trigger
  readonly facts: {
    // HKD facts
    readonly personYearRevenue?: Money;
    readonly businessRegistered?: boolean;
    readonly hasBusinessInflows?: boolean;
    readonly returnDueDate?: CivilDate;
    readonly returnFiledDate?: CivilDate;
    readonly taxAmountDue?: Money;
    readonly taxPaidDate?: CivilDate;
    readonly crossedThresholdOn?: CivilDate;
    readonly einvoiceRegistered?: boolean;
    readonly booksRevenue?: Money;
    readonly bankBusinessInflows?: Money;
    readonly platformRevenue?: Money;
    readonly bankAccountsNotified01BkStk?: boolean;
    readonly hasBusinessBankAccount?: boolean;
    readonly ledgersPresent?: readonly string[]; // e.g., ['S1a'] or ['S2a'] or ['S2b','S2c','S2d','S2e']
    readonly chosenMethod?: 'percentage' | 'profit';
    readonly isSelfProducedOnPlatform?: boolean;
    readonly currentRateClass?: 'distribution' | 'production' | 'services' | 'digital_content' | 'other';
    readonly platformWithheldTax?: Money;
    readonly hasPlatformWithholdingStatement?: boolean;
    readonly paysStaffEmployees?: boolean; // X1 internal rule -> reported inside R14!
    readonly staffWithholdingFiled?: boolean;
    // PIT / Rental facts
    readonly salarySourcesCount?: number;
    readonly casualMonthlyAvg?: Money;
    readonly hasForeignSalary?: boolean;
    readonly missingWithholdingCertificateCount?: number;
    readonly dependentsCount?: number;
    readonly dependentsRegisteredByYearEnd?: boolean;
    readonly dependentExceedsIncomeLimit?: boolean;
    readonly claimsMedicalOrEducation?: boolean;
    readonly hasMedicalEduInvoicesInName?: boolean;
    readonly rentalAnnualRevenue?: Money;
    readonly unclassifiedIncomeSources?: readonly string[];
    readonly affiliateUnregistered?: boolean;
  };
}

export interface RiskAuditOutput {
  readonly catalogVersion: string;
  readonly asOfDate: CivilDate;
  readonly versionSet: string;
  readonly overall: RiskSeverity;
  readonly overallBadgeFull: string;
  readonly overallBadgeAtum: string;
  readonly greenSubcopy?: string; // Rendered ONLY when overall === 'green'
  readonly staleLegalBanner?: string;
  readonly refusalMessage?: string;
  readonly categories: readonly RiskFinding[]; // ALWAYS exactly 14 categories (R01-R14)
  readonly claims: readonly ClaimRecord[];
}

export function runRiskAudit(
  input: RiskAuditInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): RiskAuditOutput {
  const builder = new ClaimBuilder(scope);
  const underReviewSet = new Set<RiskCategoryId>(input.rulesUnderReview ?? []);
  const yearRules = resolveTaxYearRuleSet(input.taxYear, bundle);
  const hkdThreshold = yearRules?.hkdRow.payload.exemptThreshold ?? 1_000_000_000;
  const hkdProfitMandatoryThreshold =
    yearRules?.hkdRow.payload.percentageMethodMaxRevenue ?? 3_000_000_000;
  const einvoiceGrace = yearRules?.hkdRow.payload.einvoiceGraceDaysAfterPeriodEnd ?? 30;
  const casualLimit = yearRules?.pitRow.payload.casualNoSettlementMonthlyAvgLimit ?? 15_000_000;

  const staleLegalBanner = input.legalDataStale
    ? RISK_LOCKED_COPY.staleLegalDataBannerTemplate.replace('{date}', input.legalDataLastUpdated)
    : undefined;

  const categories: RiskFinding[] = RISK_CATALOG.map((meta): RiskFinding => {
    const id = meta.id;

    // SME has no risk scorecard in v1
    if (input.entityType === 'sme' || !meta.appliesTo.includes(input.entityType)) {
      return {
        id,
        label: meta.label,
        atumAlias: meta.atumAlias,
        severity: 'not_applicable',
        badgeFull: RISK_STATUS_BADGES.not_applicable.fullBanner,
        badgeAtum: RISK_STATUS_BADGES.not_applicable.atumShortBadge,
        summary: 'Không áp dụng cho hồ sơ chủ thể thuế này.',
        legalBasis: meta.defaultLegalBasis,
        guidanceTier: false,
        claimIds: [],
        nextStep: 'Không cần thao tác cho hạng mục này.',
      };
    }

    // X3 meta-rule: any rule under review is downgraded to insufficient_evidence
    if (underReviewSet.has(id)) {
      return {
        id,
        label: meta.label,
        atumAlias: meta.atumAlias,
        severity: 'insufficient_evidence',
        badgeFull: RISK_STATUS_BADGES.insufficient_evidence.fullBanner,
        badgeAtum: RISK_STATUS_BADGES.insufficient_evidence.atumShortBadge,
        summary: 'Quy định pháp lý cho hạng mục này đang được đội ngũ rà soát cập nhật vào bảng quy tắc (Chưa xác nhận).',
        legalBasis: meta.defaultLegalBasis,
        guidanceTier: false,
        claimIds: [],
        nextStep: 'Chờ hoàn tất rà soát quy định mới trước khi chốt hạng mục này.',
      };
    }

    const ruleMissing = input.completeness.missingByRule?.[id] ?? [];
    const globalIncomplete =
      !input.completeness.complete ||
      input.completeness.unresolvedBlurryFieldsCount > 0 ||
      input.completeness.incompleteSiblingEntities.length > 0;

    // Evaluate domain rule logic
    let severity: RiskSeverity = 'green';
    let summary = 'Đã đối chiếu hồ sơ và chưa ghi nhận sai sót trong phạm vi kiểm tra.';
    let nextStep = 'Tiếp tục lưu trữ đầy đủ chứng từ theo quy định 5 năm.';
    let guidanceTier = false;
    const claimIds: string[] = [];

    const f = input.facts;

    switch (id) {
      case 'R01': {
        if (
          f.personYearRevenue === undefined ||
          input.completeness.unclassifiedInflowBlocksThreshold ||
          input.completeness.incompleteSiblingEntities.length > 0
        ) {
          severity = 'insufficient_evidence';
          summary = 'Chưa đủ chứng từ toàn bộ cửa hàng/kênh bán để chốt tổng doanh thu năm so với ngưỡng 1 tỷ đồng.';
          nextStep = 'Bổ sung đủ chứng từ cho mọi hoạt động kinh doanh đứng tên bạn.';
        } else {
          const c = builder.add({
            field: 'audit.r01.person_year_revenue',
            role: 'result',
            period: { taxYear: input.taxYear },
            value: f.personYearRevenue,
            unit: 'VND',
            qualifiers: ['final'],
            legalBasis: meta.defaultLegalBasis,
            ruleVersion: RISK_CATALOG_VERSION,
          });
          claimIds.push(c.claimId);
          if (f.personYearRevenue > hkdThreshold && f.einvoiceRegistered === false) {
            severity = 'red';
            summary = 'Tổng doanh thu năm vượt ngưỡng 1 tỷ đồng nhưng chưa đáp ứng nghĩa vụ hóa đơn điện tử/kê khai tương ứng.';
            nextStep = 'Đăng ký hóa đơn điện tử và lập tờ khai quý ngay.';
          } else if (f.personYearRevenue > hkdThreshold) {
            severity = 'green';
            summary = 'Tổng doanh thu năm vượt 1 tỷ đồng và đã ghi nhận đầy đủ nghĩa vụ kê khai theo ngưỡng.';
            nextStep = 'Duy trì đối soát doanh thu định kỳ theo quý.';
          } else if (f.personYearRevenue >= Math.floor((hkdThreshold * 80) / 100)) {
            severity = 'yellow';
            summary = 'Doanh thu lũy kế đã đạt từ 80% ngưỡng 1 tỷ đồng — có nguy cơ vượt ngưỡng trong phần còn lại của năm.';
            nextStep = 'Theo dõi doanh thu sát sao để chuẩn bị đăng ký HĐĐT trong 30 ngày sau kỳ vượt ngưỡng.';
          } else {
            severity = 'green';
            summary = 'Tổng doanh thu năm dưới ngưỡng 1 tỷ đồng (không phải nộp GTGT/TNCN, lưu ý thông báo doanh thu Mẫu 01/TKN-CNKD hạn 31/01 năm sau).';
            nextStep = 'Ghi sổ S1a-HKD và nộp thông báo doanh thu năm đúng hạn.';
          }
        }
        break;
      }

      case 'R02': {
        if (f.affiliateUnregistered) {
          severity = 'yellow';
          guidanceTier = true;
          summary = 'Phát hiện thu nhập tiếp thị liên kết (affiliate) chưa đăng ký kinh doanh/đăng ký thuế (hạn 10 ngày làm việc theo NĐ 252/2026 Đ.6.3.a; hướng dẫn CV 7403/CT-TMĐT).';
          nextStep = 'Thực hiện đăng ký thuế cho hoạt động kinh doanh trong vòng 10 ngày làm việc.';
        } else if (f.hasBusinessInflows && f.businessRegistered === false) {
          severity = 'red';
          summary = 'Phát hiện dòng tiền kinh doanh nhưng chưa đăng ký thuế cho hoạt động kinh doanh (quá hạn 10 ngày làm việc).';
          nextStep = 'Thực hiện thủ tục đăng ký hộ kinh doanh và đăng ký thuế ngay.';
        } else if (f.businessRegistered === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Chưa xác nhận tình trạng đăng ký kinh doanh / mã số thuế hộ kinh doanh.';
          nextStep = 'Xác nhận tình trạng đăng ký kinh doanh trên hồ sơ.';
        } else {
          severity = 'green';
          summary = 'Đã xác nhận đăng ký thuế cho hoạt động kinh doanh.';
        }
        break;
      }

      case 'R03': {
        if (!f.returnDueDate) {
          severity = 'insufficient_evidence';
          summary = 'Chưa có thông tin hạn nộp và ngày nộp tờ khai thuế của kỳ này.';
          nextStep = 'Cung cấp biên nhận nộp tờ khai từ eTax Mobile.';
        } else {
          const pen = calcPenaltyAndInterest(
            {
              obligation: 'audit_r03',
              taxYear: input.taxYear,
              dueDate: f.returnDueDate,
              filedDate: f.returnFiledDate,
              taxAmount: f.taxAmountDue ?? 0,
            },
            scope,
            bundle,
          );
          claimIds.push(...pen.claims.map((c) => c.claimId));
          const daysLate = pen.data?.daysLate ?? 0;
          const daysUntil = daysBetween(scope.asOfDate, f.returnDueDate);
          if (daysLate > 0) {
            severity = 'red';
            summary = pen.data?.pastNinetyDayCliff
              ? `Trễ hạn nộp tờ khai ${daysLate} ngày (vượt mốc 90 ngày). Cần nộp đủ thuế + tiền chậm nộp trước khi có quyết định kiểm tra.`
              : `Trễ hạn nộp tờ khai ${daysLate} ngày — phát sinh nguy cơ phạt hành chính khung cá nhân/HKD.`;
            nextStep = 'Nộp tờ khai và nghĩa vụ thuế phát sinh ngay để chặn tăng bậc phạt.';
          } else if (!f.returnFiledDate && daysUntil >= 0 && daysUntil <= 30) {
            severity = 'yellow';
            summary = `Còn ${daysUntil} ngày đến hạn nộp tờ khai (${f.returnDueDate}).`;
            nextStep = 'Hoàn tất và nộp tờ khai trước hạn.';
          } else {
            severity = 'green';
            summary = 'Tờ khai đã được nộp đúng hạn hoặc còn ngoài ngưỡng cảnh báo 30 ngày.';
          }
        }
        break;
      }

      case 'R04': {
        if (f.taxAmountDue === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Chưa có đủ dữ liệu số thuế phải nộp và ngày nộp tiền để tính tiền chậm nộp 0,03%/ngày.';
          nextStep = 'Đối chiếu chứng từ nộp thuế trên eTax Mobile.';
        } else if (f.taxAmountDue > 0 && f.returnDueDate) {
          const pen = calcPenaltyAndInterest(
            {
              obligation: 'audit_r04',
              taxYear: input.taxYear,
              dueDate: f.returnDueDate,
              paidDate: f.taxPaidDate,
              taxAmount: f.taxAmountDue,
            },
            scope,
            bundle,
          );
          claimIds.push(...pen.claims.map((c) => c.claimId));
          const interest = pen.data?.latePaymentInterest ?? 0;
          if (interest > 0) {
            severity = 'red';
            summary = `Phát sinh tiền chậm nộp ước tính ${interest}đ (0,03%/ngày theo Luật 108/2025 Điều 16).`;
            nextStep = 'Nộp đủ số thuế gốc và tiền chậm nộp để dừng phát sinh lãi ngày.';
          } else {
            severity = 'green';
            summary = 'Chưa ghi nhận khoản tiền chậm nộp thuế.';
          }
        } else {
          severity = 'green';
          summary = 'Không phát sinh tiền chậm nộp thuế trong phạm vi chứng từ đã kiểm tra.';
        }
        break;
      }

      case 'R05': {
        if (f.personYearRevenue === undefined && !f.crossedThresholdOn) {
          severity = 'insufficient_evidence';
          summary = 'Chưa đủ dữ liệu doanh thu để xác định nghĩa vụ hóa đơn điện tử.';
          nextStep = 'Hoàn tất tổng hợp doanh thu năm.';
        } else if (f.crossedThresholdOn) {
          const q = quarterOfDate(f.crossedThresholdOn);
          const periodEnd = endOfQuarter(Number(f.crossedThresholdOn.slice(0, 4)), q);
          const deadline = addDays(periodEnd, einvoiceGrace);
          const c = builder.add({
            field: 'audit.r05.einvoice_deadline',
            role: 'rule',
            period: { taxYear: input.taxYear },
            value: deadline,
            unit: 'date',
            qualifiers: ['final'],
            legalBasis: meta.defaultLegalBasis,
            ruleVersion: RISK_CATALOG_VERSION,
          });
          claimIds.push(c.claimId);
          if (f.einvoiceRegistered === false && compareCivilDates(scope.asOfDate, deadline) > 0) {
            severity = 'red';
            summary = `Đã vượt mốc 1 tỷ ngày ${f.crossedThresholdOn}; hạn đăng ký HĐĐT là ${deadline} (đã quá hạn) nhưng chưa đăng ký.`;
            nextStep = 'Đăng ký hóa đơn điện tử ngay lập tức.';
          } else if (f.einvoiceRegistered === false) {
            severity = 'yellow';
            summary = `Hạn đăng ký hóa đơn điện tử là ${deadline} (30 ngày sau kết thúc Quý ${q}).`;
            nextStep = 'Hoàn tất đăng ký hóa đơn điện tử trước hạn.';
          } else if (f.einvoiceRegistered === true) {
            severity = 'green';
            summary = 'Đã đăng ký hóa đơn điện tử đúng quy định.';
          } else {
            severity = 'insufficient_evidence';
            summary = 'Chưa xác nhận trạng thái đăng ký hóa đơn điện tử sau khi vượt ngưỡng 1 tỷ.';
            nextStep = 'Xác nhận trạng thái đăng ký HĐĐT và tải mẫu XML.';
          }
        } else if ((f.personYearRevenue ?? 0) <= hkdThreshold) {
          severity = 'green';
          summary = 'Doanh thu năm chưa vượt ngưỡng 1 tỷ đồng bắt buộc sử dụng hóa đơn điện tử.';
        } else {
          severity = f.einvoiceRegistered ? 'green' : 'red';
          summary = f.einvoiceRegistered
            ? 'Đã đăng ký hóa đơn điện tử theo quy định.'
            : 'Doanh thu vượt ngưỡng 1 tỷ đồng nhưng chưa đăng ký hóa đơn điện tử.';
        }
        break;
      }

      case 'R06': {
        if (f.booksRevenue === undefined || f.bankBusinessInflows === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Thiếu sổ doanh thu hoặc sao kê ngân hàng để đối soát chênh lệch dòng tiền.';
          nextStep = 'Tải đủ sao kê ngân hàng và sổ doanh thu / báo cáo sàn.';
        } else {
          const base = Math.max(f.booksRevenue, f.bankBusinessInflows, f.platformRevenue ?? 0, 1);
          const diffBank = Math.abs(f.bankBusinessInflows - f.booksRevenue);
          const diffPlat = f.platformRevenue !== undefined ? Math.abs(f.platformRevenue - f.booksRevenue) : 0;
          const maxDiff = Math.max(diffBank, diffPlat);
          const pctX100 = Math.floor((maxDiff * 100) / base);
          const yellowLimit = Math.max(Math.floor((base * 5) / 100), 20_000_000);
          const wouldCrossThreshold =
            f.booksRevenue <= hkdThreshold &&
            Math.max(f.bankBusinessInflows, f.platformRevenue ?? 0) > hkdThreshold;

          if (pctX100 > 20 || wouldCrossThreshold) {
            severity = 'red';
            summary = wouldCrossThreshold
              ? 'Chênh lệch giữa sao kê/sàn và sổ sách có thể đẩy doanh thu vượt ngưỡng 1 tỷ đồng.'
              : `Chênh lệch đối soát vượt 20% (${maxDiff}đ) chưa được giải trình phân loại.`;
            nextStep = 'Rà soát từng khoản chuyển khoản và loại trừ giao dịch nội bộ / vay mượn hợp lệ.';
          } else if (maxDiff > yellowLimit) {
            severity = 'yellow';
            summary = `Chênh lệch đối soát (${maxDiff}đ) vượt mức trọng yếu (max 5% hoặc 20 triệu).`;
            nextStep = 'Kiểm tra và đối chiếu lại các giao dịch lệch giữa sổ sách và sao kê.';
          } else {
            severity = 'green';
            summary = 'Dòng tiền ngân hàng, báo cáo sàn và sổ sách khớp trong ngưỡng dung sai.';
          }
        }
        break;
      }

      case 'R07': {
        if (!f.hasBusinessBankAccount) {
          severity = 'green';
          summary = 'Chưa phát hiện tài khoản ngân hàng/ví điện tử kinh doanh chưa thông báo.';
        } else if (f.bankAccountsNotified01BkStk === false) {
          severity = 'yellow';
          summary = 'Phát hiện tài khoản ngân hàng kinh doanh nhưng chưa xác nhận đã thông báo theo mẫu 01/BK-STK.';
          nextStep = 'Nộp thông báo tài khoản ngân hàng kinh doanh theo NĐ 68/2026 Điều 13.4.';
        } else if (f.bankAccountsNotified01BkStk === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Chưa xác nhận đã thông báo tài khoản ngân hàng kinh doanh (mẫu 01/BK-STK) hay chưa.';
          nextStep = 'Xác nhận tình trạng thông báo tài khoản ngân hàng trên hồ sơ.';
        } else {
          severity = 'green';
          summary = 'Đã xác nhận thông báo tài khoản ngân hàng kinh doanh.';
        }
        break;
      }

      case 'R08': {
        if (f.personYearRevenue === undefined || !f.ledgersPresent) {
          severity = 'insufficient_evidence';
          summary = 'Chưa đủ dữ liệu doanh thu hoặc danh sách sổ kế toán hiện có (TT 152/2025/TT-BTC).';
          nextStep = 'Cập nhật sổ doanh thu S1a/S2a hoặc bộ sổ S2b–S2e tương ứng.';
        } else {
          const needProfitLedgers =
            f.personYearRevenue > hkdProfitMandatoryThreshold || f.chosenMethod === 'profit';
          const requiredLedgers =
            f.personYearRevenue <= hkdThreshold
              ? ['S1a']
              : needProfitLedgers
                ? ['S2b', 'S2c', 'S2d', 'S2e']
                : ['S2a'];
          const missingLedgers = requiredLedgers.filter((l) => !f.ledgersPresent!.includes(l));
          if (missingLedgers.length > 0) {
            severity = 'yellow';
            summary = `Thiếu sổ sách kế toán bắt buộc theo TT 152/2025/TT-BTC: ${missingLedgers.join(', ')}.`;
            nextStep = `Lập và lưu giữ đầy đủ ${missingLedgers.join(', ')} (lưu trữ tối thiểu 5 năm).`;
          } else {
            severity = 'green';
            summary = `Đủ chế độ sổ sách theo nhóm doanh thu (${requiredLedgers.join(', ')}).`;
          }
        }
        break;
      }

      case 'R09': {
        if (f.personYearRevenue === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Chưa có tổng doanh thu năm để kiểm tra phương pháp tính thuế và nhóm ngành.';
          nextStep = 'Bổ sung tổng doanh thu năm của tất cả cửa hàng.';
        } else if (
          f.personYearRevenue > hkdProfitMandatoryThreshold &&
          f.chosenMethod === 'percentage'
        ) {
          severity = 'red';
          summary = 'Doanh thu vượt 3 tỷ đồng bắt buộc áp dụng phương pháp thu nhập (17%), không được dùng phương pháp tỷ lệ % doanh thu.';
          nextStep = 'Chuyển sang phương pháp thu nhập và chuẩn bị bộ sổ S2b–S2e cùng chứng từ chi phí.';
        } else if (f.isSelfProducedOnPlatform && f.currentRateClass === 'distribution') {
          severity = 'yellow';
          guidanceTier = true;
          summary = 'Hàng tự sản xuất bán trên sàn TMĐT nên rà soát nhóm sản xuất (1,5% TNCN / 3% GTGT) thay vì phân phối (0,5% / 1%) theo hướng dẫn CV 7129/CT-QLNT (cấp hướng dẫn).';
          nextStep = 'Đối chiếu lại nhóm ngành áp thuế với cơ quan thuế quản lý.';
        } else {
          severity = 'green';
          summary = 'Phương pháp tính thuế và nhóm ngành suất thuế phù hợp với nhóm doanh thu.';
        }
        break;
      }

      case 'R10': {
        if (f.platformWithheldTax !== undefined && f.platformWithheldTax > 0) {
          if (!f.hasPlatformWithholdingStatement) {
            severity = 'insufficient_evidence';
            summary = 'Có thuế sàn TMĐT khấu trừ nhưng thiếu Chứng từ khấu trừ thuế sàn để đối chiếu bù trừ/hoàn thuế.';
            nextStep = 'Tải Chứng từ khấu trừ thuế sàn từ Kênh Người Bán Shopee/TikTok Shop.';
          } else if ((f.personYearRevenue ?? 0) <= hkdThreshold) {
            severity = 'yellow';
            summary = 'Doanh thu năm ≤ 1 tỷ đồng nhưng đã bị sàn khấu trừ thuế — có quyền đề nghị hoàn hoặc bù trừ thuế (thông tin tham khảo, cần hồ sơ hợp lệ).';
            nextStep = 'Chuẩn bị hồ sơ đề nghị hoàn/bù trừ thuế cùng chứng từ khấu trừ từ sàn.';
          } else {
            severity = 'green';
            summary = 'Đã có chứng từ khấu trừ thuế sàn để đối chiếu trừ vào nghĩa vụ thuế.';
          }
        } else {
          severity = 'green';
          summary = 'Không phát sinh sai lệch thuế sàn TMĐT khấu trừ trong hồ sơ.';
        }
        break;
      }

      case 'R11': {
        if (f.salarySourcesCount === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Chưa có đủ thông tin số nguồn thu nhập tiền lương, tiền công trong năm.';
          nextStep = 'Khai báo đủ số công ty chi trả lương và nguồn thu vãng lai.';
        } else {
          const mustSelf =
            f.salarySourcesCount >= 2 ||
            (f.casualMonthlyAvg !== undefined && f.casualMonthlyAvg > casualLimit) ||
            f.claimsMedicalOrEducation === true ||
            f.hasForeignSalary === true;
          if (mustSelf) {
            severity = 'yellow';
            summary = 'Thuộc diện bắt buộc tự quyết toán thuế TNCN (Mẫu 02/QTT-TNCN).';
            nextStep = 'Thu thập đủ Chứng từ khấu trừ thuế TNCN và nộp quyết toán trước hạn cuối tháng 4 năm sau.';
          } else {
            severity = 'green';
            summary = 'Đủ điều kiện ủy quyền quyết toán cho đơn vị chi trả duy nhất (nếu không phát sinh nguồn thu khác).';
          }
        }
        break;
      }

      case 'R12': {
        if (f.missingWithholdingCertificateCount === undefined) {
          severity = 'insufficient_evidence';
          summary = 'Chưa đối chiếu đầy đủ Chứng từ khấu trừ thuế TNCN cho từng nguồn thu nhập.';
          nextStep = 'Tải Chứng từ khấu trừ từ từng đơn vị chi trả (có thể dùng mẫu tin nhắn gửi HR).';
        } else if (f.missingWithholdingCertificateCount > 0) {
          severity = 'red';
          summary = `Thiếu ${f.missingWithholdingCertificateCount} Chứng từ khấu trừ thuế TNCN từ đơn vị chi trả.`;
          nextStep = 'Liên hệ phòng Nhân sự / đơn vị chi trả xin cấp Chứng từ khấu trừ thuế TNCN điện tử.';
        } else {
          severity = 'green';
          summary = 'Đã đầy đủ Chứng từ khấu trừ thuế TNCN cho các nguồn thu đã kiểm tra.';
        }
        break;
      }

      case 'R13': {
        if ((f.dependentsCount ?? 0) > 0 && f.dependentsRegisteredByYearEnd === false) {
          severity = 'red';
          summary = `Người phụ thuộc chưa được đăng ký trước hạn 31/12/${input.taxYear} nên không được tính giảm trừ cho năm ${input.taxYear}.`;
          nextStep = 'Rà soát lại hồ sơ đăng ký người phụ thuộc và loại trừ nếu quá hạn.';
        } else if (f.dependentExceedsIncomeLimit) {
          severity = 'red';
          summary = 'Người phụ thuộc có thu nhập bình quân vượt ngưỡng 3 triệu đồng/tháng (TT 87/2026/TT-BTC).';
          nextStep = 'Không kê khai giảm trừ đối với người phụ thuộc vượt mức thu nhập quy định.';
        } else if (f.claimsMedicalOrEducation && f.hasMedicalEduInvoicesInName === false) {
          severity = 'yellow';
          summary = 'Khoản giảm trừ y tế/giáo dục yêu cầu hóa đơn hợp lệ mang tên người nộp thuế hoặc người phụ thuộc và phải tự quyết toán.';
          nextStep = 'Bổ sung hóa đơn hợp lệ mang đúng tên trước khi kê khai giảm trừ.';
        } else {
          severity = 'green';
          summary = 'Hồ sơ người phụ thuộc và các khoản giảm trừ hợp lệ trong phạm vi đã kiểm tra.';
        }
        break;
      }

      case 'R14': {
        // Internal X1 (household paying staff) is reported inside R14!
        if (f.paysStaffEmployees && f.staffWithholdingFiled === false) {
          severity = 'red';
          summary = 'Hộ kinh doanh có trả lương nhân viên nhưng chưa thực hiện khấu trừ và kê khai thay với tư cách tổ chức chi trả thu nhập.';
          nextStep = 'Thực hiện khấu trừ thuế TNCN (nếu đến ngưỡng) và kê khai tờ khai khấu trừ cho nhân viên.';
        } else if (f.unclassifiedIncomeSources && f.unclassifiedIncomeSources.length > 0) {
          severity = 'yellow';
          summary = `Phát hiện nguồn thu chưa phân loại/chưa kê khai: ${f.unclassifiedIncomeSources.join(', ')}.`;
          nextStep = 'Phân loại rõ bản chất từng nguồn thu (lương, kinh doanh, cho thuê hay thu nhập khác).';
        } else if ((f.rentalAnnualRevenue ?? 0) > hkdThreshold && input.entityType === 'rental') {
          severity = 'yellow';
          summary = 'Doanh thu cho thuê tài sản vượt ngưỡng 1 tỷ đồng — phát sinh nghĩa vụ khai nộp 5% GTGT và 5% TNCN trên phần vượt ngưỡng.';
          nextStep = 'Lập tờ khai 01/TTS đúng hạn 31/01 năm sau (hoặc 2 lần/năm).';
        } else if (f.hasForeignSalary) {
          severity = 'yellow';
          summary = 'Thu nhập lương trả trực tiếp từ nước ngoài phải khai thuế TNCN trực tiếp theo quý và tự quyết toán năm.';
          nextStep = 'Khai tờ khai quý và theo dõi hạn nộp cuối tháng đầu quý sau.';
        } else {
          severity = 'green';
          summary = 'Các nguồn thu nhập trong hồ sơ đã được phân loại đầy đủ.';
        }
        break;
      }
    }

    // Guidance-tier rules can be 'yellow' at most (never 'red')
    if (guidanceTier && severity === 'red') {
      severity = 'yellow';
    }

    // STRICT GREEN GATE: green is allowed ONLY when completeness is 100% verified AND legal data is fresh!
    if (severity === 'green' && (ruleMissing.length > 0 || globalIncomplete || input.legalDataStale)) {
      severity = 'insufficient_evidence';
      summary = input.legalDataStale
        ? 'Cơ sở dữ liệu hiệu lực văn bản cần cập nhật mới nhất nên tạm chưa cấp trạng thái không ghi nhận rủi ro.'
        : 'Hồ sơ còn thiếu chứng từ hoặc mục chưa xác nhận nên chưa thể kết luận không ghi nhận rủi ro.';
      nextStep = 'Bổ sung đủ chứng từ còn thiếu hoặc chờ dữ liệu pháp lý cập nhật.';
    }

    return {
      id,
      label: meta.label,
      atumAlias: meta.atumAlias,
      severity,
      badgeFull: RISK_STATUS_BADGES[severity].fullBanner,
      badgeAtum: RISK_STATUS_BADGES[severity].atumShortBadge,
      summary,
      legalBasis: meta.defaultLegalBasis,
      guidanceTier,
      claimIds,
      nextStep,
      missingEvidence: ruleMissing.length > 0 ? ruleMissing : undefined,
    };
  });

  const overall = worstSeverity(categories.map((c) => c.severity));
  const greenSubcopy = overall === 'green' ? renderGreenSubcopy(scope.asOfDate) : undefined;
  const refusalMessage =
    overall === 'insufficient_evidence' && input.completeness.missingItems.length > 0
      ? renderRefusalToGuess(input.completeness.missingItems)
      : undefined;

  return {
    catalogVersion: RISK_CATALOG_VERSION,
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    overall,
    overallBadgeFull: RISK_STATUS_BADGES[overall].fullBanner,
    overallBadgeAtum: RISK_STATUS_BADGES[overall].atumShortBadge,
    greenSubcopy,
    staleLegalBanner,
    refusalMessage,
    categories,
    claims: builder.build(),
  };
}
