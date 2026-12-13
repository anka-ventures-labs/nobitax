import type {
  CivilDate,
  LedgerClaim,
  TypedClaimValue,
  ValidityProjection,
} from "@nobitax/legal-core";
import type { ClaimRecord, MoneyRange, RationalRate, DateRange } from "@nobitax/tax-engine";

const FIELD_LABELS: Readonly<Record<string, { vi: string; en: string }>> = {
  // Salary PIT
  "pit.salary.gross": { vi: "Lương gross tháng", en: "Monthly gross salary" },
  "pit.rule.personal_deduction": { vi: "Giảm trừ gia cảnh bản thân", en: "Personal deduction" },
  "pit.rule.dependent_deduction": { vi: "Giảm trừ người phụ thuộc", en: "Dependent deduction" },
  "pit.salary.insurance_total": { vi: "Tổng bảo hiểm bắt buộc", en: "Total mandatory insurance" },
  "pit.salary.bhxh_cap": { vi: "Trần đóng BHXH/BHYT", en: "Social insurance base cap" },
  "pit.salary.taxable_income": { vi: "Thu nhập tính thuế TNCN", en: "Taxable income (PIT)" },
  "pit.salary.tax_due": { vi: "Thuế TNCN hàng tháng", en: "Monthly PIT" },
  "pit.salary.net": { vi: "Lương net thực nhận", en: "Net take-home salary" },
  // PIT finalization
  "pit.finalization.duty": { vi: "Nghĩa vụ quyết toán thuế TNCN", en: "PIT finalization duty" },
  "pit.finalization.tax_liability": { vi: "Tổng thuế TNCN phải nộp cả năm", en: "Annual PIT liability" },
  "pit.finalization.tax_withheld": { vi: "Tổng thuế TNCN đã khấu trừ", en: "Total PIT withheld" },
  "pit.finalization.balance": { vi: "Chênh lệch quyết toán TNCN", en: "PIT finalization balance" },
  "pit.finalization.form": { vi: "Mẫu tờ khai quyết toán TNCN", en: "PIT finalization form" },
  "pit.finalization.statutory_deadline": { vi: "Hạn nộp hồ sơ quyết toán TNCN", en: "PIT finalization deadline" },
  // HKD
  "hkd.person_year.total_revenue": { vi: "Tổng doanh thu HKD toàn cá nhân trong năm", en: "Person-year total HKD revenue" },
  "hkd.rule.exempt_threshold": { vi: "Ngưỡng doanh thu miễn thuế HKD", en: "HKD tax-exempt revenue threshold" },
  "hkd.threshold.remaining": { vi: "Khoảng cách còn lại đến ngưỡng miễn thuế", en: "Remaining revenue under exempt threshold" },
  "hkd.vat.due": { vi: "Thuế GTGT còn phải nộp", en: "VAT due" },
  "hkd.pit.base": { vi: "Thuế TNCN kinh doanh gốc (phương pháp % doanh thu)", en: "Base business PIT (percentage method)" },
  "hkd.pit.relief_nd398": { vi: "Giảm thuế TNCN kinh doanh (Nghị định 398)", en: "Business PIT relief (Decree 398)" },
  "hkd.pit.withholding": { vi: "Thuế TNCN sàn TMĐT đã khấu trừ", en: "Platform-withheld PIT credit" },
  "hkd.pit.due": { vi: "Thuế TNCN kinh doanh còn phải nộp", en: "Business PIT due" },
  "hkd.compare.percentage_pit_base": { vi: "Thuế TNCN theo phương pháp % doanh thu", en: "PIT under percentage-of-revenue method" },
  "hkd.compare.profit_pit_base": { vi: "Thuế TNCN theo phương pháp lợi nhuận", en: "PIT under profit method" },
  "hkd.compare.break_even_profit": { vi: "Mức lợi nhuận hòa vốn giữa hai phương pháp", en: "Break-even profit between methods" },
  "hkd.filing.form": { vi: "Mẫu tờ khai thuế HKD", en: "HKD tax return form" },
  "hkd.filing.deadline": { vi: "Hạn nộp tờ khai thuế HKD", en: "HKD filing deadline" },
  // Rental
  "rental.total_rent": { vi: "Tổng doanh thu cho thuê năm", en: "Total annual rental revenue" },
  "rental.rule.exempt_threshold": { vi: "Ngưỡng miễn thuế cho thuê tài sản", en: "Rental tax-exempt threshold" },
  "rental.vat.due": { vi: "Thuế GTGT cho thuê tài sản", en: "Rental VAT due" },
  "rental.pit.due": { vi: "Thuế TNCN cho thuê tài sản", en: "Rental PIT due" },
  "rental.total_tax.due": { vi: "Tổng thuế cho thuê tài sản", en: "Total rental tax due" },
  "rental.filing.form": { vi: "Mẫu tờ khai cho thuê tài sản", en: "Rental tax return form" },
  // Penalty
  "penalty.days_late": { vi: "Số ngày chậm nộp", en: "Days overdue" },
  "penalty.daily_interest_rate": { vi: "Mức tính tiền chậm nộp mỗi ngày", en: "Daily late-payment interest rate" },
  "penalty.late_payment_interest": { vi: "Tiền chậm nộp ước tính", en: "Estimated late-payment interest" },
  "penalty.late_filing_band": { vi: "Khung phạt hành chính chậm nộp tờ khai (cá nhân/HKD)", en: "Estimated late-filing penalty band (individual/HKD)" },
};

function isRationalRate(v: unknown): v is RationalRate {
  return (
    typeof v === "object" &&
    v !== null &&
    "num" in v &&
    "den" in v &&
    "basis" in v
  );
}

function isMoneyRange(v: unknown): v is MoneyRange {
  return (
    typeof v === "object" &&
    v !== null &&
    "min" in v &&
    "max" in v &&
    typeof (v as MoneyRange).min === "number"
  );
}

function isDateRange(v: unknown): v is DateRange {
  return (
    typeof v === "object" &&
    v !== null &&
    "start" in v &&
    "end" in v &&
    typeof (v as DateRange).start === "string"
  );
}

function mapClaimValue(claim: ClaimRecord): TypedClaimValue {
  const v = claim.value;
  if (typeof v === "number") {
    if (claim.unit === "VND") {
      return { kind: "money", vnd: v };
    }
    const unitMap: Record<string, "days" | "working_days" | "months" | "years" | "count"> = {
      days: "days",
      working_days: "working_days",
      months: "months",
      years: "years",
    };
    return { kind: "count", value: v, unit: unitMap[claim.unit] ?? "count" };
  }
  if (isRationalRate(v)) {
    return {
      kind: "rate",
      num: v.num,
      den: v.den,
      basis: v.basis === "per_day" ? "per_day" : "percent",
    };
  }
  if (isMoneyRange(v)) {
    return { kind: "money_range", min: v.min, max: v.max };
  }
  if (isDateRange(v)) {
    return { kind: "date_range", start: v.start, end: v.end };
  }
  if (typeof v === "string") {
    if (claim.unit === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return { kind: "date", date: v };
    }
    if (claim.unit === "form_code") {
      return { kind: "form_code", code: v };
    }
    return { kind: "text", text: v };
  }
  return { kind: "text", text: String(v) };
}

function parseCitationSpec(
  citationId: string | undefined,
  projection: ValidityProjection,
  onDate: CivilDate,
  taxYear: number,
  historicalOnly: boolean,
  versionSetId: string,
): LedgerClaim["citation"] | undefined {
  if (!citationId) return undefined;
  const parts = citationId.split(":");
  const actId = parts[0];
  if (!actId) return undefined;
  let article: string | undefined;
  let clause: string | undefined;
  let point: string | undefined;
  for (const seg of parts.slice(1)) {
    if (seg.startsWith("d")) article = seg.slice(1);
    else if (seg.startsWith("k")) clause = seg.slice(1);
    else if (seg.startsWith("p")) point = seg.slice(1);
  }
  // Verify the citation exists & is not held in the pinned projection before attaching as a binding
  const verdict = projection.lookupProvision({
    doc: actId,
    article,
    clause,
    point,
    onDate,
    targetTaxYear: taxYear,
    historicalRoleRequested: historicalOnly,
    versionSetId,
  });
  if (verdict.authority === "held") {
    return undefined;
  }
  return {
    citationId,
    actId,
    article,
    clause,
    point,
    historicalOnly: verdict.authority === "historical_only" ? true : undefined,
  };
}

export function convertTaxEngineClaimsToLedger(params: {
  claims: readonly ClaimRecord[];
  claimPrefix: string;
  projection: ValidityProjection;
  onDate: CivilDate;
  versionSetId: string;
}): LedgerClaim[] {
  return params.claims.map((c, idx) => {
    const labels = FIELD_LABELS[c.field] ?? {
      vi: c.field.replace(/\./g, " "),
      en: c.field.replace(/\./g, " "),
    };
    const isHistorical = c.qualifiers.includes("historical_only");
    const citation = parseCitationSpec(
      c.citationId,
      params.projection,
      params.onDate,
      c.period.taxYear,
      isHistorical,
      params.versionSetId,
    );
    return {
      claimId: `${params.claimPrefix}_${idx + 1}`,
      field: c.field,
      labelVi: labels.vi,
      labelEn: labels.en,
      role: c.role,
      taxpayerKey: c.taxpayerKey,
      entityId: c.entityId,
      period: { taxYear: c.period.taxYear, part: c.period.part },
      polarity: c.polarity,
      operator: c.operator,
      value: mapClaimValue(c),
      qualifiers: [...c.qualifiers],
      citation,
      versionSet: params.versionSetId,
      // Keep individual line claims optional unless grouped strictly; caller/tool controls required lines
      required: false,
      group: c.group,
    };
  });
}
