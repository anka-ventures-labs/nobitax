import {
  addDays,
  calcAnnualPitFinalization,
  calcHkdTax,
  calcPenaltyAndInterest,
  compareCivilDates,
  DEFAULT_RULE_BUNDLE,
  generateTaxCalendarIcs,
  resolveStatutoryDueDate,
  resolveTaxYearRuleSet,
  type AnnualPitFinalizationOutput,
  type CalcTraceEntry,
  type CivilDate,
  type HkdBusinessCategory,
  type HkdPersonYearLineInput,
  type HkdTaxOutput,
  type PitAnnualSource,
  type TaxCalendarEvent,
} from "@nobitax/tax-engine";
import {
  HKD_CATEGORY_LABELS_VI,
  type EvaluatedEntityEvidence,
  type FilingProfile,
  type OverduePeriodInput,
} from "@/lib/nobi/state";
import {
  buildVisualWalkthrough,
  type VisualGuideId,
} from "@/lib/nobi/visual-guides";
import type { RescueActionKind } from "./advisor-memo";

export interface ComputedRescuePeriod {
  readonly periodKey: string;
  readonly taxYear: number;
  readonly obligation: "hkd_return" | "pit_finalization";
  readonly regime: OverduePeriodInput["regime"];
  readonly kind: OverduePeriodInput["kind"];
  readonly actionKind: RescueActionKind;
  readonly actionLabelVi: string;
  readonly formCode: string;
  readonly thresholdVnd: number;
  readonly declaredRevenueVnd: number;
  readonly reconciledRevenueVnd: number;
  readonly vatDiffVnd: number;
  readonly pitDiffVnd: number;
  readonly principalTaxVnd: number;
  readonly statutoryDueDate: CivilDate;
  readonly effectiveDueDate: CivilDate;
  readonly plannedFilingDate: CivilDate;
  readonly plannedPaymentDate: CivilDate;
  readonly filingDaysLate: number;
  readonly interestDays: number;
  readonly lateInterestVnd: number;
  readonly penaltyBandId: string | null;
  readonly penaltyMinVnd: number;
  readonly penaltyMaxVnd: number;
  readonly penaltyProvision: string;
  readonly pastNinetyDayCliff: boolean;
  readonly escalationRequired: boolean;
  readonly excludedFromTotals: boolean;
  readonly notes: readonly string[];
}

export interface ComputedPitSourceRow {
  readonly payerRef: string;
  readonly payerLabel: string;
  readonly kind: "contract_salary" | "casual" | "foreign";
  readonly months: number;
  readonly incomeVnd: number;
  readonly insuranceVnd: number;
  readonly taxWithheldVnd: number;
  readonly certificateReceived: boolean;
}

export interface PreparedEngineComputation {
  readonly variant: "hkd" | "pit";
  readonly hkd?: HkdTaxOutput;
  readonly hkdCategory?: HkdBusinessCategory;
  readonly hkdCategoryLabelVi?: string;
  readonly hkdRates?: {
    readonly vatRate: { readonly num: number; readonly den: number };
    readonly pitRate: { readonly num: number; readonly den: number };
    readonly profitTaxRate: { readonly num: number; readonly den: number };
    readonly reliefRate: { readonly num: number; readonly den: number };
    readonly reliefCeilingVnd: number;
    readonly exemptThresholdVnd: number;
    readonly profitMandatoryVnd: number;
  };
  readonly pit?: AnnualPitFinalizationOutput;
  readonly pitSources: readonly ComputedPitSourceRow[];
  readonly pitBrackets: readonly {
    readonly minAnnualVnd: number;
    readonly maxAnnualVnd: number | null;
    readonly rateNum: number;
    readonly rateDen: number;
  }[];
  readonly rescuePeriods: readonly ComputedRescuePeriod[];
  readonly dailyInterestRate: { readonly num: number; readonly den: number };
  readonly totalRevenueVnd: number;
  readonly deductibleExpensesVnd: number;
  readonly vatPayableVnd: number;
  readonly pitPayableVnd: number;
  readonly pitReliefVnd: number;
  readonly pitBalanceDirection?: "due" | "refund" | "even";
  readonly totalLateInterestVnd: number;
  readonly totalPenaltyMinVnd: number;
  readonly totalPenaltyMaxVnd: number;
  readonly maxFilingDaysLate: number;
  readonly maxInterestDays: number;
  readonly escalationRequired: boolean;
  readonly formCode: string;
  readonly ledgerType: "S1a" | "S2a" | "PIT";
  readonly workerMethod: "exempt" | "percentage" | "profit" | "pit";
  readonly resident: boolean;
  readonly calendarEvents: readonly TaxCalendarEvent[];
  readonly calendarIcs: string;
  readonly trace: readonly CalcTraceEntry[];
  readonly holdReason?: string;
}

function fmtVnd(n: number): string {
  return `${Math.round(n).toLocaleString("vi-VN")}đ`;
}

function resolveRescueAction(
  p: OverduePeriodInput,
  formCode: string,
): { actionKind: RescueActionKind; actionLabelVi: string } {
  if (p.regime === "khoan") {
    return {
      actionKind: "needs_professional",
      actionLabelVi:
        "Kỳ thuế khoán trước 2026 — cần làm việc trực tiếp với Đại lý thuế / cơ quan thuế quản lý trực tiếp",
    };
  }
  if (p.kind === "never_filed") {
    return {
      actionKind: "never_filed_original",
      actionLabelVi: `Nộp tờ khai lần đầu quá hạn (${formCode}) — không dùng 01/KHBS`,
    };
  }
  if (p.kind === "filed_paid_late") {
    return {
      actionKind: "payment_only",
      actionLabelVi: "Tờ khai đã nộp đúng — chỉ nộp tiền thuế còn thiếu và tiền chậm nộp",
    };
  }
  if (p.obligation === "hkd_return" && p.taxYear >= 2026) {
    return {
      actionKind: "hkd_corrected_return",
      actionLabelVi:
        `Nộp tờ khai điều chỉnh HKD theo kỳ (${formCode}) theo thủ tục 1.008327 mục (i.2) — không tự mặc định 01/KHBS chung`,
    };
  }
  return {
    actionKind: "general_khbs",
    actionLabelVi: `Khai bổ sung (01/KHBS + phụ lục 01-1/KHBS + tờ khai điều chỉnh ${formCode})`,
  };
}

/**
 * Single authoritative Layer 1 calculation coordinator for all 3 SKUs.
 * Calls ONLY `@nobitax/tax-engine` calculators — ZERO hardcoded rates, thresholds, or day counts!
 */
export function computePreparedDeliverable(input: {
  readonly evaluated: EvaluatedEntityEvidence;
  readonly filingProfile: FilingProfile | null;
  readonly sku: "risk_audit" | "filing_pack" | "tax_rescue";
  readonly asOfDate: CivilDate;
  readonly versionSetId: string;
}): PreparedEngineComputation {
  const { evaluated, filingProfile, sku, asOfDate, versionSetId } = input;
  const entity = evaluated.entity;
  const intake = evaluated.state;
  const scope = {
    taxpayerKey: entity.taxpayerKey,
    entityId: entity.id,
    asOfDate,
    versionSet: versionSetId,
  };

  const yearRules = resolveTaxYearRuleSet(entity.taxYear, DEFAULT_RULE_BUNDLE);
  const penaltyRow = DEFAULT_RULE_BUNDLE.penalties;
  const dailyRate = {
    num: penaltyRow.payload.lateInterestDailyRate.num,
    den: penaltyRow.payload.lateInterestDailyRate.den,
  };

  const deductibleExpensesVnd = Math.round(
    intake.ledgerEntries
      .filter((e) => e.direction === "outflow")
      .reduce((acc, e) => acc + Math.max(0, Math.round(e.amount)), 0),
  );

  const isPit = entity.entityType === "salaried" || entity.entityType === "freelancer";

  if (!yearRules) {
    return {
      variant: isPit ? "pit" : "hkd",
      pitSources: [],
      pitBrackets: [],
      rescuePeriods: [],
      dailyInterestRate: dailyRate,
      totalRevenueVnd: 0,
      deductibleExpensesVnd,
      vatPayableVnd: 0,
      pitPayableVnd: 0,
      pitReliefVnd: 0,
      totalLateInterestVnd: 0,
      totalPenaltyMinVnd: 0,
      totalPenaltyMaxVnd: 0,
      maxFilingDaysLate: 0,
      maxInterestDays: 0,
      escalationRequired: false,
      formCode: isPit ? "02/QTT-TNCN" : "01/CNKD",
      ledgerType: isPit ? "PIT" : "S2a",
      workerMethod: isPit ? "pit" : "percentage",
      resident: filingProfile?.resident ?? true,
      calendarEvents: [],
      calendarIcs: "",
      trace: [],
      holdReason: `rule_unavailable_${entity.taxYear}`,
    };
  }

  const traceMap = new Map<string, CalcTraceEntry>();
  const addTrace = (entries: readonly CalcTraceEntry[]) => {
    for (const t of entries) {
      traceMap.set(`${t.ruleId}:${t.version}`, t);
    }
  };

  // =========================================================================
  // PIT Path (`salaried` | `freelancer`)
  // =========================================================================
  if (isPit) {
    const grouped = new Map<
      string,
      { income: number; withheld: number; months: Set<string> }
    >();
    for (const entry of intake.ledgerEntries) {
      if (entry.direction !== "inflow") continue;
      const key = entry.counterpartyKey?.trim() || "Don_vi_chi_tra_1";
      const cur = grouped.get(key) ?? { income: 0, withheld: 0, months: new Set<string>() };
      cur.income += Math.max(0, Math.round(entry.amount));
      cur.withheld += Math.max(0, Math.round(entry.taxWithheldPit ?? 0));
      cur.months.add(entry.date.slice(0, 7));
      grouped.set(key, cur);
    }

    const pitSources: ComputedPitSourceRow[] = [];
    let payerIdx = 1;
    for (const [payerKey, agg] of grouped.entries()) {
      const certReceived =
        intake.uploadedCertificatesForPayers.length === 0 ||
        intake.uploadedCertificatesForPayers.includes(payerKey) ||
        sku === "risk_audit";
      pitSources.push({
        payerRef: `payer_${payerIdx}`,
        payerLabel: `Đơn vị chi trả #${payerIdx}`,
        kind: entity.entityType === "freelancer" ? "casual" : "contract_salary",
        months: Math.max(1, Math.min(12, agg.months.size || 12)),
        incomeVnd: agg.income,
        insuranceVnd: 0,
        taxWithheldVnd: agg.withheld,
        certificateReceived: certReceived,
      });
      payerIdx += 1;
    }

    if (pitSources.length === 0) {
      pitSources.push({
        payerRef: "payer_1",
        payerLabel: "Đơn vị chi trả #1",
        kind: entity.entityType === "freelancer" ? "casual" : "contract_salary",
        months: 12,
        incomeVnd: 0,
        insuranceVnd: 0,
        taxWithheldVnd: 0,
        certificateReceived: true,
      });
    }

    const engineSources: PitAnnualSource[] = pitSources.map((s) => ({
      payerRef: s.payerRef,
      kind: s.kind,
      annualIncome: s.incomeVnd,
      annualInsurance: s.insuranceVnd,
      taxWithheld: s.taxWithheldVnd,
      months: s.months,
      hasWithholdingCertificate: s.certificateReceived,
    }));

    const pitRes = calcAnnualPitFinalization(
      {
        taxYear: entity.taxYear,
        sources: engineSources,
        dependents: [],
      },
      scope,
      DEFAULT_RULE_BUNDLE,
    );
    addTrace(pitRes.trace);

    const pitData = pitRes.data;
    const calRes = generateTaxCalendarIcs(
      {
        entityType: entity.entityType,
        taxYear: entity.taxYear,
      },
      scope,
      DEFAULT_RULE_BUNDLE,
    );
    addTrace(calRes.trace);

    const pitBrackets = yearRules.pitRow.payload.brackets.map((b) => ({
      minAnnualVnd: b.min * 12,
      maxAnnualVnd: b.max === null ? null : b.max * 12,
      rateNum: b.rate.num,
      rateDen: b.rate.den,
    }));

    const rescuePeriods: ComputedRescuePeriod[] = [];
    if (sku === "tax_rescue" && filingProfile?.overduePeriods) {
      for (const p of filingProfile.overduePeriods) {
        const computed = computeSingleRescuePeriod({
          period: p,
          entityReconciledRevenue: pitData?.totalGrossIncome ?? 0,
          entityVatDue: 0,
          entityPitDue: pitData?.balanceDirection === "due" ? pitData.balanceAmount : 0,
          defaultFormCode: pitData?.form ?? yearRules.pitRow.payload.finalizationForm,
          scope,
          addTrace,
        });
        if (computed) rescuePeriods.push(computed);
      }
    }

    const activeRescue = rescuePeriods.filter((r) => !r.excludedFromTotals);

    return {
      variant: "pit",
      pit: pitData,
      pitSources,
      pitBrackets,
      rescuePeriods,
      dailyInterestRate: dailyRate,
      totalRevenueVnd: pitData?.totalGrossIncome ?? 0,
      deductibleExpensesVnd: 0,
      vatPayableVnd: 0,
      pitPayableVnd: pitData?.balanceAmount ?? 0,
      pitReliefVnd: 0,
      pitBalanceDirection: pitData?.balanceDirection ?? "even",
      totalLateInterestVnd: activeRescue.reduce((a, r) => a + r.lateInterestVnd, 0),
      totalPenaltyMinVnd: activeRescue.reduce((a, r) => a + r.penaltyMinVnd, 0),
      totalPenaltyMaxVnd: activeRescue.reduce((a, r) => a + r.penaltyMaxVnd, 0),
      maxFilingDaysLate: activeRescue.reduce((a, r) => Math.max(a, r.filingDaysLate), 0),
      maxInterestDays: activeRescue.reduce((a, r) => Math.max(a, r.interestDays), 0),
      escalationRequired: rescuePeriods.some((r) => r.escalationRequired),
      formCode: pitData?.form ?? yearRules.pitRow.payload.finalizationForm,
      ledgerType: "PIT",
      workerMethod: "pit",
      resident: filingProfile?.resident ?? true,
      calendarEvents: calRes.data?.events ?? [],
      calendarIcs: calRes.data?.icsContent ?? "",
      trace: [...traceMap.values()],
      ...(pitRes.status !== "ok" && sku !== "risk_audit"
        ? { holdReason: `pit_engine_${pitRes.status}` }
        : {}),
    };
  }

  // =========================================================================
  // HKD / Rental Path
  // =========================================================================
  const hkdRules = yearRules.hkdRow.payload;
  const hkdReliefRow = yearRules.hkdReliefRow;
  const category: HkdBusinessCategory =
    filingProfile?.hkdCategory && filingProfile.hkdCategory in HKD_CATEGORY_LABELS_VI
      ? filingProfile.hkdCategory
      : "distribution";

  const hasExplicitResident = typeof filingProfile?.resident === "boolean";
  const effectiveResident = hasExplicitResident ? filingProfile!.resident! : true;

  const entityOwnRevenue = Math.round(
    intake.ledgerEntries
      .filter((e) => e.direction === "inflow")
      .reduce((acc, e) => acc + Math.max(0, Math.round(e.amount)), 0),
  );
  const platformVatWithheld = Math.round(
    intake.ledgerEntries.reduce((acc, e) => acc + Math.max(0, Math.round(e.taxWithheldVat ?? 0)), 0),
  );
  const platformPitWithheld = Math.round(
    intake.ledgerEntries.reduce((acc, e) => acc + Math.max(0, Math.round(e.taxWithheldPit ?? 0)), 0),
  );
  const hasPlatformStatement =
    platformVatWithheld > 0 ||
    platformPitWithheld > 0 ||
    intake.uploadedCertificatesForPayers.length > 0;

  const hkdLines: HkdPersonYearLineInput[] = [];
  if (evaluated.personYearHkdLines.length > 0) {
    for (const line of evaluated.personYearHkdLines) {
      hkdLines.push({
        entityId: line.entityId,
        lineId: `${line.entityId}:${category}`,
        category,
        annualRevenue: Math.max(0, Math.round(line.revenue)),
        annualExpenses: line.entityId === entity.id ? deductibleExpensesVnd : 0,
        siblingComplete: line.complete,
      });
    }
  } else {
    hkdLines.push({
      entityId: entity.id,
      lineId: `${entity.id}:${category}`,
      category,
      annualRevenue: entityOwnRevenue,
      annualExpenses: deductibleExpensesVnd,
      siblingComplete: true,
    });
  }

  const hkdRes = calcHkdTax(
    {
      mode: "compare",
      taxYear: entity.taxYear,
      period: filingProfile?.filingPeriod ?? "year",
      method: intake.hkdMethod === "profit" ? "profit" : "percentage",
      source: "vault",
      resident: effectiveResident,
      lines: hkdLines,
      ...(hasPlatformStatement
        ? {
            platformWithholding: {
              hasStatement: true,
              vatWithheld: platformVatWithheld,
              pitWithheld: platformPitWithheld,
            },
          }
        : {}),
    },
    scope,
    DEFAULT_RULE_BUNDLE,
  );
  addTrace(hkdRes.trace);

  const hkdData = hkdRes.data;
  const isAboveThreshold = hkdData?.isAboveThreshold ?? false;
  const hkdBand = !isAboveThreshold
    ? "exempt_le_1b"
    : hkdData?.mandatoryProfitMethod
      ? "profit_gt_3b"
      : "percentage_1b_3b";

  const calRes = generateTaxCalendarIcs(
    {
      entityType: entity.entityType,
      taxYear: entity.taxYear,
      hkdBand,
    },
    scope,
    DEFAULT_RULE_BUNDLE,
  );
  addTrace(calRes.trace);

  const vatRateObj = hkdRules.vatRates[category];
  const pitRateObj = hkdRules.pitRates[category];
  const firstProfitRate = hkdRules.profitBrackets[0]?.rate ?? { num: 15, den: 100 };
  const profitRateObj = hkdData?.computed.profitRateApplied ?? firstProfitRate;
  const reliefRateObj =
    hkdReliefRow?.status === "active" && hkdReliefRow.payload.enabled
      ? hkdReliefRow.payload.reliefRate
      : { num: 0, den: 100 };
  const reliefCeilingVnd =
    hkdReliefRow?.status === "active" && hkdReliefRow.payload.enabled
      ? hkdReliefRow.payload.revenueCeiling
      : 0;

  const rescuePeriods: ComputedRescuePeriod[] = [];
  if (sku === "tax_rescue" && filingProfile?.overduePeriods) {
    for (const p of filingProfile.overduePeriods) {
      const pYearRules = resolveTaxYearRuleSet(p.taxYear, DEFAULT_RULE_BUNDLE);
      let periodVat = hkdData?.computed.vatDue ?? 0;
      let periodPit = hkdData?.computed.pitDue ?? 0;
      let periodForm = hkdData?.form ?? hkdRules.quarterlyReturnForm;
      const revForPeriod = Math.max(
        0,
        (hkdData?.totalPersonYearRevenue ?? entityOwnRevenue) -
          (p.declaredRevenueVnd ?? 0),
      );

      if (pYearRules && p.taxYear !== entity.taxYear) {
        const pHkd = calcHkdTax(
          {
            mode: "single",
            taxYear: p.taxYear,
            period: "year",
            method: "percentage",
            source: "vault",
            resident: effectiveResident,
            lines: [
              {
                entityId: entity.id,
                lineId: `${entity.id}:${p.periodKey}`,
                category,
                annualRevenue: hkdData?.totalPersonYearRevenue ?? entityOwnRevenue,
              },
            ],
          },
          scope,
          DEFAULT_RULE_BUNDLE,
        );
        addTrace(pHkd.trace);
        if (pHkd.data) {
          periodVat = pHkd.data.computed.vatDue;
          periodPit = pHkd.data.computed.pitDue;
          periodForm = pHkd.data.form;
        }
      }

      const computed = computeSingleRescuePeriod({
        period: p,
        entityReconciledRevenue: hkdData?.totalPersonYearRevenue ?? entityOwnRevenue,
        entityVatDue: Math.max(0, periodVat - (p.taxAlreadyPaidVnd?.vat ?? 0)),
        entityPitDue: Math.max(0, periodPit - (p.taxAlreadyPaidVnd?.pit ?? 0)),
        defaultFormCode: periodForm,
        scope,
        addTrace,
        overrideDiffRevenue: revForPeriod,
      });
      if (computed) rescuePeriods.push(computed);
    }
  }

  const activeRescue = rescuePeriods.filter((r) => !r.excludedFromTotals);

  return {
    variant: "hkd",
    hkd: hkdData,
    hkdCategory: category,
    hkdCategoryLabelVi: HKD_CATEGORY_LABELS_VI[category],
    hkdRates: {
      vatRate: { num: vatRateObj.num, den: vatRateObj.den },
      pitRate: { num: pitRateObj.num, den: pitRateObj.den },
      profitTaxRate: { num: profitRateObj.num, den: profitRateObj.den },
      reliefRate: { num: reliefRateObj.num, den: reliefRateObj.den },
      reliefCeilingVnd,
      exemptThresholdVnd: hkdRules.exemptThreshold,
      profitMandatoryVnd: hkdRules.percentageMethodMaxRevenue ?? hkdRules.exemptThreshold,
    },
    pitSources: [],
    pitBrackets: [],
    rescuePeriods,
    dailyInterestRate: dailyRate,
    totalRevenueVnd: hkdData?.totalPersonYearRevenue ?? entityOwnRevenue,
    deductibleExpensesVnd,
    vatPayableVnd: hkdData?.computed.vatDue ?? 0,
    pitPayableVnd: hkdData?.computed.pitDue ?? 0,
    pitReliefVnd: hkdData?.computed.reliefPit ?? 0,
    totalLateInterestVnd: activeRescue.reduce((a, r) => a + r.lateInterestVnd, 0),
    totalPenaltyMinVnd: activeRescue.reduce((a, r) => a + r.penaltyMinVnd, 0),
    totalPenaltyMaxVnd: activeRescue.reduce((a, r) => a + r.penaltyMaxVnd, 0),
    maxFilingDaysLate: activeRescue.reduce((a, r) => Math.max(a, r.filingDaysLate), 0),
    maxInterestDays: activeRescue.reduce((a, r) => Math.max(a, r.interestDays), 0),
    escalationRequired: rescuePeriods.some((r) => r.escalationRequired),
    formCode: hkdData?.form ?? hkdRules.quarterlyReturnForm,
    ledgerType: !isAboveThreshold ? "S1a" : "S2a",
    workerMethod: !isAboveThreshold
      ? "exempt"
      : hkdData?.effectiveMethod === "profit"
        ? "profit"
        : "percentage",
    resident: effectiveResident,
    calendarEvents: calRes.data?.events ?? [],
    calendarIcs: calRes.data?.icsContent ?? "",
    trace: [...traceMap.values()],
    ...(hkdRes.status !== "ok" && sku !== "risk_audit"
      ? { holdReason: `hkd_engine_${hkdRes.status}` }
      : {}),
  };
}

function computeSingleRescuePeriod(args: {
  period: OverduePeriodInput;
  entityReconciledRevenue: number;
  entityVatDue: number;
  entityPitDue: number;
  defaultFormCode: string;
  scope: { taxpayerKey: string; entityId: string; asOfDate: CivilDate; versionSet: string };
  addTrace: (entries: readonly CalcTraceEntry[]) => void;
  overrideDiffRevenue?: number;
}): ComputedRescuePeriod | null {
  const { period: p, scope, addTrace } = args;
  const yearRules = resolveTaxYearRuleSet(p.taxYear, DEFAULT_RULE_BUNDLE);
  const due = resolveStatutoryDueDate(p.obligation, p.periodKey, p.regime, DEFAULT_RULE_BUNDLE);
  if (!yearRules || !due) return null;

  const { actionKind, actionLabelVi } = resolveRescueAction(p, args.defaultFormCode);
  const thresholdVnd =
    p.obligation === "hkd_return" ? yearRules.hkdRow.payload.exemptThreshold : 0;

  if (actionKind === "needs_professional") {
    return {
      periodKey: p.periodKey,
      taxYear: p.taxYear,
      obligation: p.obligation,
      regime: p.regime,
      kind: p.kind,
      actionKind,
      actionLabelVi,
      formCode: args.defaultFormCode,
      thresholdVnd,
      declaredRevenueVnd: p.declaredRevenueVnd ?? 0,
      reconciledRevenueVnd: args.entityReconciledRevenue,
      vatDiffVnd: 0,
      pitDiffVnd: 0,
      principalTaxVnd: 0,
      statutoryDueDate: due.statutoryDate,
      effectiveDueDate: due.shiftedDate,
      plannedFilingDate: p.plannedFilingDate,
      plannedPaymentDate: p.plannedPaymentDate,
      filingDaysLate: 0,
      interestDays: 0,
      lateInterestVnd: 0,
      penaltyBandId: null,
      penaltyMinVnd: 0,
      penaltyMaxVnd: 0,
      penaltyProvision: "",
      pastNinetyDayCliff: false,
      escalationRequired: true,
      excludedFromTotals: true,
      notes: [
        "Kỳ áp dụng thuế khoán trước năm 2026 không điều chỉnh theo quy trình khai bổ sung kê khai thông thường; cần trao đổi trực tiếp với Đại lý thuế / cơ quan thuế quản lý trực tiếp.",
      ],
    };
  }

  const principalTaxVnd = Math.max(0, args.entityVatDue + args.entityPitDue);
  const penRes = calcPenaltyAndInterest(
    {
      obligation: `${args.defaultFormCode} (${p.periodKey})`,
      taxYear: p.taxYear,
      dueDate: due.statutoryDate,
      filedDate:
        p.kind === "never_filed"
          ? p.plannedFilingDate
          : (p.originalFiledDate ?? due.shiftedDate),
      paidDate: p.plannedPaymentDate,
      taxAmount: principalTaxVnd,
      hasMitigatingCircumstances: p.hasMitigatingCircumstances,
      selfCorrectedBeforeInspection:
        p.kind === "filed_understated" && p.inspectionStatus === "none",
      isNeverFiled: p.kind === "never_filed",
    },
    scope,
    DEFAULT_RULE_BUNDLE,
  );
  addTrace(penRes.trace);

  const penData = penRes.data;
  const escalationRequired =
    Boolean(penData?.pastNinetyDayCliff && principalTaxVnd > 0) ||
    p.inspectionStatus !== "none" ||
    penRes.status !== "ok";

  return {
    periodKey: p.periodKey,
    taxYear: p.taxYear,
    obligation: p.obligation,
    regime: p.regime,
    kind: p.kind,
    actionKind,
    actionLabelVi,
    formCode: args.defaultFormCode,
    thresholdVnd,
    declaredRevenueVnd: p.declaredRevenueVnd ?? 0,
    reconciledRevenueVnd: args.entityReconciledRevenue,
    vatDiffVnd: args.entityVatDue,
    pitDiffVnd: args.entityPitDue,
    principalTaxVnd,
    statutoryDueDate: due.statutoryDate,
    effectiveDueDate: penData?.effectiveDueDate ?? due.shiftedDate,
    plannedFilingDate: p.plannedFilingDate,
    plannedPaymentDate: p.plannedPaymentDate,
    filingDaysLate: penData?.daysLate ?? 0,
    interestDays: penData?.interestDays ?? 0,
    lateInterestVnd: penData?.latePaymentInterest ?? 0,
    penaltyBandId: penData?.bandId ?? null,
    penaltyMinVnd: penData?.individualPenaltyRange?.min ?? 0,
    penaltyMaxVnd: penData?.individualPenaltyRange?.max ?? 0,
    penaltyProvision: penRes.trace[0]?.provision ?? "",
    pastNinetyDayCliff: penData?.pastNinetyDayCliff ?? false,
    escalationRequired,
    excludedFromTotals: penRes.status !== "ok",
    notes: penData?.notes ?? penRes.warnings,
  };
}

/**
 * Build real dated 30-day action plan milestones pulled earlier if an engine deadline falls sooner (G-18).
 */
export function buildDated30DayActionPlan(
  steps: readonly string[],
  asOfDate: CivilDate,
  calendarEvents: readonly TaxCalendarEvent[],
): Array<{
  title: string;
  target_date: string;
  form_or_guide: string;
  done_criteria: string;
}> {
  const offsets = [7, 14, 21, 30];
  const nextUpcomingDue = calendarEvents
    .filter((ev) => compareCivilDates(ev.dueDate, asOfDate) >= 0)
    .sort((a, b) => compareCivilDates(a.dueDate, b.dueDate))[0]?.dueDate;

  return steps.map((step, idx) => {
    const rawTarget = addDays(asOfDate, offsets[idx] ?? 30);
    const targetDate =
      nextUpcomingDue && compareCivilDates(nextUpcomingDue, rawTarget) < 0
        ? nextUpcomingDue
        : rawTarget;
    return {
      title: step,
      target_date: targetDate,
      form_or_guide:
        idx === 0
          ? "eTax Mobile · Tra cứu & đối soát"
          : "Kho hồ sơ Nobitax (Bản nháp tham khảo)",
      done_criteria: "Đã đối chiếu xong với chứng từ gốc và lưu xác nhận",
    };
  });
}

/**
 * Build structured named-field mapping (ZERO invented `[nn]` box codes per Astra RV-1!).
 */
export function buildNamedFieldMapping(args: {
  comp: PreparedEngineComputation;
  profile: FilingProfile | null;
  entityName: string;
  taxYear: number;
}): Array<{
  field_id: string;
  field_name: string;
  value: string | number | null;
  is_admin_field: boolean;
  screen_path: string;
}> {
  const { comp, profile, entityName, taxYear } = args;
  const adminRows = [
    {
      field_id: "taxpayer.id",
      field_name: "Số định danh cá nhân / Mã số thuế",
      value: profile?.taxCode ?? null,
      is_admin_field: true,
      screen_path: "Thông tin người nộp thuế",
    },
    {
      field_id: "taxpayer.name",
      field_name:
        comp.variant === "pit"
          ? "Họ và tên người nộp thuế"
          : "Tên người nộp thuế / Hộ kinh doanh",
      value: profile?.taxpayerName || entityName,
      is_admin_field: true,
      screen_path: "Thông tin người nộp thuế",
    },
    {
      field_id: "taxpayer.address",
      field_name:
        comp.variant === "pit" ? "Địa chỉ cư trú" : "Địa chỉ kinh doanh",
      value: profile?.businessAddress ?? null,
      is_admin_field: true,
      screen_path: "Thông tin người nộp thuế",
    },
    {
      field_id: "taxpayer.authority",
      field_name: "Cơ quan thuế quản lý trực tiếp",
      value: profile?.taxAuthority ?? null,
      is_admin_field: true,
      screen_path: "Cơ quan thuế tiếp nhận",
    },
  ];

  if (comp.variant === "pit") {
    return [
      ...adminRows,
      {
        field_id: "pit.total_gross_income",
        field_name: `Tổng thu nhập chịu thuế năm ${taxYear}`,
        value: comp.pit?.totalGrossIncome ?? 0,
        is_admin_field: false,
        screen_path: "Mục thu nhập chịu thuế (02/QTT-TNCN)",
      },
      {
        field_id: "pit.total_deductions",
        field_name: "Tổng các khoản giảm trừ (bản thân, người phụ thuộc, bảo hiểm)",
        value:
          (comp.pit?.personalDeductionAnnual ?? 0) +
          (comp.pit?.dependentDeductionAnnual ?? 0) +
          (comp.pit?.totalInsurance ?? 0),
        is_admin_field: false,
        screen_path: "Mục giảm trừ gia cảnh & bảo hiểm",
      },
      {
        field_id: "pit.annual_taxable_income",
        field_name: "Thu nhập tính thuế cả năm",
        value: comp.pit?.annualTaxableIncome ?? 0,
        is_admin_field: false,
        screen_path: "Mục tổng hợp tính thuế",
      },
      {
        field_id: "pit.annual_tax_liability",
        field_name: "Tổng số thuế TNCN phát sinh trong năm",
        value: comp.pit?.annualTaxLiability ?? 0,
        is_admin_field: false,
        screen_path: "Mục tổng hợp tính thuế",
      },
      {
        field_id: "pit.total_tax_withheld",
        field_name: "Tổng số thuế TNCN đã khấu trừ theo chứng từ",
        value: comp.pit?.totalTaxWithheld ?? 0,
        is_admin_field: false,
        screen_path: "Mục thuế đã nộp / khấu trừ",
      },
      {
        field_id:
          comp.pit?.balanceDirection === "refund"
            ? "pit.refund_requested"
            : "pit.balance_due",
        field_name:
          comp.pit?.balanceDirection === "refund"
            ? "Số thuế TNCN nộp thừa dự kiến đề nghị hoàn"
            : "Số thuế TNCN còn phải nộp dự kiến",
        value: comp.pit?.balanceAmount ?? 0,
        is_admin_field: false,
        screen_path: "Mục kết quả quyết toán",
      },
    ];
  }

  return [
    ...adminRows,
    {
      field_id: "hkd.sector_category",
      field_name: "Nhóm ngành nghề kê khai",
      value: comp.hkdCategoryLabelVi ?? "",
      is_admin_field: false,
      screen_path: `Phân nhóm ngành (${comp.formCode})`,
    },
    {
      field_id: "hkd.total_revenue",
      field_name: `Tổng doanh thu đối chiếu kỳ ${taxYear}`,
      value: comp.totalRevenueVnd,
      is_admin_field: false,
      screen_path: `Mục doanh thu (${comp.formCode})`,
    },
    {
      field_id: "hkd.vat_due",
      field_name: "Thuế GTGT dự kiến (không thuộc diện giảm NĐ 398)",
      value: comp.vatPayableVnd,
      is_admin_field: false,
      screen_path: "Mục thuế GTGT theo nhóm ngành",
    },
    {
      field_id: "hkd.pit_due",
      field_name:
        comp.pitReliefVnd > 0
          ? "Thuế TNCN dự kiến sau phần giảm NĐ 398/2026"
          : "Thuế TNCN dự kiến",
      value: comp.pitPayableVnd,
      is_admin_field: false,
      screen_path: "Mục thuế TNCN theo nhóm ngành",
    },
    ...(profile?.bankAccountNumber
      ? [
          {
            field_id: "hkd.bank_account",
            field_name: "Tài khoản ngân hàng kinh doanh",
            value: `${profile.bankName ? `${profile.bankName} — ` : ""}${profile.bankAccountNumber}`,
            is_admin_field: true,
            screen_path: "Mục thông báo / kê khai tài khoản ngân hàng",
          },
        ]
      : []),
  ];
}

/**
 * Build the embedded annotated visual walkthroughs passed into the Python worker (`snapshot.visual_walkthroughs`).
 */
export function buildDossierVisualWalkthroughs(args: {
  sku: "risk_audit" | "filing_pack" | "tax_rescue";
  comp: PreparedEngineComputation;
  profile: FilingProfile | null;
  taxYear: number;
}): unknown[] {
  const { sku, comp, profile, taxYear } = args;
  const specs: unknown[] = [];

  if (sku === "risk_audit") {
    const debt = buildVisualWalkthrough("etax_debt_check", {
      taxYear,
      profile,
      includeProfileRefs: Boolean(profile),
    });
    if (debt) specs.push(debt);
    return specs;
  }

  if (sku === "filing_pack") {
    if (comp.variant === "pit") {
      const w = buildVisualWalkthrough("etax_02_qtt", {
        taxYear,
        formCode: comp.formCode,
        boundValues: {
          totalRevenue: fmtVnd(comp.totalRevenueVnd),
          taxWithheld: fmtVnd(comp.pit?.totalTaxWithheld ?? 0),
          pitBalance: fmtVnd(comp.pitPayableVnd),
          balanceDirection: comp.pitBalanceDirection ?? "even",
        },
        profile,
        includeProfileRefs: Boolean(profile),
      });
      if (w) specs.push(w);
    } else {
      const guideId: VisualGuideId =
        comp.formCode === "01/TKN-CNKD" ? "etax_01_tkn_cnkd" : "etax_01_cnkd";
      const w = buildVisualWalkthrough(guideId, {
        taxYear,
        formCode: comp.formCode,
        filingPeriod: profile?.filingPeriod
          ? `${profile.filingPeriod}/${taxYear}`
          : `Năm ${taxYear}`,
        boundValues: {
          totalRevenue: fmtVnd(comp.totalRevenueVnd),
          vatDue: fmtVnd(comp.vatPayableVnd),
          pitDue: fmtVnd(comp.pitPayableVnd),
        },
        profile,
        includeProfileRefs: Boolean(profile),
      });
      if (w) specs.push(w);
    }
    return specs;
  }

  // tax_rescue: choose the exact walkthrough matching the oldest active period's actionKind (RV-1/RV-7!)
  const firstActive = comp.rescuePeriods.find((r) => !r.excludedFromTotals);
  let guideId: VisualGuideId = "hkd_correction_flow";
  if (firstActive?.actionKind === "never_filed_original") {
    guideId = comp.variant === "pit" ? "etax_02_qtt" : "etax_01_cnkd";
  } else if (firstActive?.actionKind === "general_khbs") {
    guideId = "general_khbs_flow";
  } else if (firstActive?.actionKind === "payment_only") {
    guideId = "etax_debt_check";
  }

  const w = buildVisualWalkthrough(guideId, {
    taxYear,
    formCode: firstActive?.formCode ?? comp.formCode,
    boundValues: {
      totalRevenue: fmtVnd(firstActive?.reconciledRevenueVnd ?? comp.totalRevenueVnd),
      principalTax: fmtVnd(firstActive?.principalTaxVnd ?? (comp.vatPayableVnd + comp.pitPayableVnd)),
      lateInterest: fmtVnd(firstActive?.lateInterestVnd ?? comp.totalLateInterestVnd),
      vatDue: fmtVnd(firstActive?.vatDiffVnd ?? comp.vatPayableVnd),
      pitDue: fmtVnd(firstActive?.pitDiffVnd ?? comp.pitPayableVnd),
    },
    profile,
    includeProfileRefs: Boolean(profile),
  });
  if (w) specs.push(w);
  return specs;
}
