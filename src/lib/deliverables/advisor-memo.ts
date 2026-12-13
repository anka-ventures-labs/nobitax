import {
  buildOpenRouterChatRequest,
  parseOpenRouterAccounting,
  resolveOpenRouterCostUsd,
  usdToIntegerVnd,
} from "@anka-ventures/expert-runtime";
import { recordLlmUsageEvent } from "@/lib/console/usage-store";
import { FORBIDDEN_GUARANTEE_PATTERNS } from "@/lib/copy/nobi-copy";
import { DEFAULT_WRITER_MODEL } from "@/lib/nobi/lc2-pipeline";
import { scrubEgressPii } from "@/lib/turn/gate";

export interface AdvisorMemo {
  readonly headline: string;
  readonly executiveDiagnosis: readonly string[];
  readonly taxOfficerPriorities: readonly {
    readonly title: string;
    readonly detail: string;
  }[];
  readonly strategicRecommendations: readonly string[];
  readonly officerQaPrep?: readonly {
    readonly question: string;
    readonly guidance: string;
  }[];
  readonly generatedBy: "openrouter_luna" | "deterministic_fallback";
}

export type RescueActionKind =
  | "never_filed_original"
  | "hkd_corrected_return"
  | "general_khbs"
  | "payment_only"
  | "needs_professional";

const ALLOWED_HKD_CATEGORIES = new Set([
  "distribution",
  "services",
  "rental_agency",
  "production",
  "digital_content",
  "other",
]);

const ALLOWED_SOFTWARE_CHANNELS = new Set([
  "shopee",
  "tiktok_shop",
  "lazada",
  "kiotviet",
  "sapo",
  "misa",
  "bank_statement",
  "einvoice",
  "payroll_certificate",
]);

const ALLOWED_RISK_IDS = new Set([
  "R01",
  "R02",
  "R03",
  "R04",
  "R05",
  "R06",
  "R07",
  "R08",
  "R09",
  "R10",
  "R11",
  "R12",
  "R13",
  "R14",
]);

const ALLOWED_RISK_SEVERITIES = new Set([
  "red",
  "yellow",
  "green",
  "insufficient_evidence",
  "not_applicable",
]);

export interface GenerateAdvisorMemoInput {
  readonly accountId: string;
  readonly sku: "risk_audit" | "filing_pack" | "tax_rescue";
  readonly entityType: "hkd" | "salaried" | "freelancer" | "rental" | "sme" | string;
  readonly taxYear: number;
  readonly totalRevenueVnd: number;
  readonly deductibleExpensesVnd: number;
  readonly hkdMethod: string;
  readonly categories?: readonly string[];
  readonly formCode?: string;
  readonly vatPayableVnd: number;
  readonly pitPayableVnd: number;
  readonly pitReliefVnd: number;
  readonly pitBalanceDirection?: "due" | "refund" | "even";
  readonly riskCodes?: readonly { readonly id: string; readonly severity: string }[];
  readonly softwareStack: readonly string[];
  readonly filingDaysLate?: number;
  readonly interestDays?: number;
  readonly lateInterestVnd?: number;
  readonly penaltyRangeVnd?: { readonly min: number; readonly max: number };
  readonly rescueActionKinds?: readonly RescueActionKind[];
  readonly escalationRequired?: boolean;
  readonly fetchImpl?: typeof fetch;
}

function fmtVnd(n: number): string {
  return `${Math.round(n).toLocaleString("vi-VN")}đ`;
}

function isPitEntity(entityType: string): boolean {
  return entityType === "salaried" || entityType === "freelancer";
}

function sanitizeSoftwareChannels(raw: readonly string[]): string[] {
  const out = new Set<string>();
  for (const item of raw) {
    const norm = item.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (ALLOWED_SOFTWARE_CHANNELS.has(norm)) {
      out.add(norm);
    } else if (norm.includes("shopee")) {
      out.add("shopee");
    } else if (norm.includes("tiktok")) {
      out.add("tiktok_shop");
    } else if (norm.includes("lazada")) {
      out.add("lazada");
    } else if (norm.includes("kiot")) {
      out.add("kiotviet");
    } else if (norm.includes("sapo")) {
      out.add("sapo");
    } else if (norm.includes("misa")) {
      out.add("misa");
    }
  }
  return Array.from(out);
}

function sanitizeCategories(raw?: readonly string[]): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(raw.filter((c) => ALLOWED_HKD_CATEGORIES.has(c))),
  );
}

function sanitizeRiskCodes(
  raw?: readonly { readonly id: string; readonly severity: string }[],
): Array<{ id: string; severity: string }> {
  if (!raw) return [];
  return raw
    .filter(
      (r) =>
        ALLOWED_RISK_IDS.has(r.id) && ALLOWED_RISK_SEVERITIES.has(r.severity),
    )
    .slice(0, 14)
    .map((r) => ({ id: r.id, severity: r.severity }));
}

export function isAllowedLlmEndpoint(rawBaseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:" && parsed.hostname === "openrouter.ai") {
    return true;
  }
  const allowLocalStub =
    process.env.NODE_ENV === "test" ||
    process.env.NOBITAX_ALLOW_LOCAL_LLM_STUB === "1";
  if (
    allowLocalStub &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
  ) {
    return true;
  }
  return false;
}

/**
 * Build the strictly closed-enum, zero-PII, zero-free-text outbound payload for Layer 2.
 * Notice: NO names, NO MST/CCCD, NO address, NO phone/email, NO filenames,
 * NO delayReason, NO delayReasonCode, NO risk summary prose.
 */
export function buildSanitizedMemoFactsPayload(
  input: GenerateAdvisorMemoInput,
): Record<string, unknown> {
  const pitMode = isPitEntity(input.entityType);
  const channels = sanitizeSoftwareChannels(input.softwareStack);
  const categories = pitMode ? [] : sanitizeCategories(input.categories);
  const riskCodes = sanitizeRiskCodes(input.riskCodes);
  const actionKinds = Array.from(
    new Set(
      (input.rescueActionKinds ?? []).filter((k) =>
        [
          "never_filed_original",
          "hkd_corrected_return",
          "general_khbs",
          "payment_only",
          "needs_professional",
        ].includes(k),
      ),
    ),
  );

  return {
    sku: input.sku,
    entityType: pitMode
      ? input.entityType
      : input.entityType === "rental"
        ? "rental"
        : "hkd",
    taxYear: input.taxYear,
    hkdMethod: pitMode ? "n_a" : input.hkdMethod,
    categories,
    formCode: input.formCode ?? (pitMode ? "02/QTT-TNCN" : "01/CNKD"),
    amounts: {
      totalRevenueVnd: Math.max(0, Math.round(input.totalRevenueVnd)),
      deductibleExpensesVnd: Math.max(0, Math.round(input.deductibleExpensesVnd)),
      ...(pitMode
        ? {
            pitBalanceAmountVnd: Math.max(0, Math.round(input.pitPayableVnd)),
            pitBalanceDirection: input.pitBalanceDirection ?? "even",
          }
        : {
            vatPayableVnd: Math.max(0, Math.round(input.vatPayableVnd)),
            pitPayableVnd: Math.max(0, Math.round(input.pitPayableVnd)),
            pitReliefVnd: Math.max(0, Math.round(input.pitReliefVnd)),
          }),
      ...(input.sku === "tax_rescue"
        ? {
            lateInterestVnd: Math.max(0, Math.round(input.lateInterestVnd ?? 0)),
            penaltyMinVnd: Math.max(0, Math.round(input.penaltyRangeVnd?.min ?? 0)),
            penaltyMaxVnd: Math.max(0, Math.round(input.penaltyRangeVnd?.max ?? 0)),
          }
        : {}),
    },
    ...(input.sku === "tax_rescue"
      ? {
          dayCounts: {
            filingDaysLate: Math.max(0, Math.round(input.filingDaysLate ?? 0)),
            interestDays: Math.max(0, Math.round(input.interestDays ?? 0)),
          },
          rescueActionKinds: actionKinds,
          escalationRequired: Boolean(input.escalationRequired),
        }
      : {}),
    riskCodes,
    softwareChannels: channels,
  };
}

function collectAllowedNumbers(input: GenerateAdvisorMemoInput): Set<number> {
  const allowed = new Set<number>([
    // Structural enumerations & standard day-plan milestones
    0, 1, 2, 3, 4, 5, 7, 10, 14, 21, 30, 50, 90,
    input.taxYear,
    input.taxYear + 1,
    input.taxYear - 1,
    // Statutory identifiers referenced by signed rules
    2025, 2026, 2027, 109, 108, 141, 152, 398, 125, 310, 291, 252, 253, 48, 38, 80, 40, 18, 50, 86, 174,
    // Standard rates & statutory caps
    0.03, 0.5, 1, 1.5, 2, 3, 5, 10, 15, 17, 20, 30, 35,
  ]);

  const rawValues = [
    input.totalRevenueVnd,
    input.deductibleExpensesVnd,
    input.vatPayableVnd,
    input.pitPayableVnd,
    input.pitReliefVnd,
    input.vatPayableVnd + input.pitPayableVnd,
    input.lateInterestVnd ?? 0,
    input.vatPayableVnd + input.pitPayableVnd + (input.lateInterestVnd ?? 0),
    input.penaltyRangeVnd?.min ?? 0,
    input.penaltyRangeVnd?.max ?? 0,
    input.filingDaysLate ?? 0,
    input.interestDays ?? 0,
  ];

  for (const v of rawValues) {
    if (!Number.isFinite(v) || v < 0) continue;
    const rounded = Math.round(v);
    allowed.add(rounded);
    // Allow shorthand millions/billions (e.g. 1.8 tỷ, 18 triệu, 2.8 triệu)
    if (rounded >= 1_000_000) {
      allowed.add(Number((rounded / 1_000_000).toFixed(2)));
      allowed.add(Number((rounded / 1_000_000).toFixed(1)));
      allowed.add(Math.round(rounded / 1_000_000));
    }
    if (rounded >= 1_000_000_000) {
      allowed.add(Number((rounded / 1_000_000_000).toFixed(2)));
      allowed.add(Number((rounded / 1_000_000_000).toFixed(1)));
    }
  }
  return allowed;
}

function containsUnboundNumeral(text: string, allowed: Set<number>): boolean {
  // Match formatted Vietnamese numbers (e.g., 18.000.000, 1,8, 0,03, 122.700, 409)
  const matches = text.match(/\b\d+(?:[.,]\d+)*\b/g) ?? [];
  for (const raw of matches) {
    // Strip dot thousands separators when matching Vietnamese grouping (e.g. 18.000.000)
    let normalized: number;
    if (/^\d{1,3}(?:\.\d{3})+$/.test(raw)) {
      normalized = Number(raw.replace(/\./g, ""));
    } else if (/^\d+,\d+$/.test(raw)) {
      normalized = Number(raw.replace(",", "."));
    } else {
      normalized = Number(raw.replace(/,/g, ""));
    }
    if (!Number.isFinite(normalized)) continue;
    // Allow small structural ordinals / risk ID suffixes (1..31)
    if (Number.isInteger(normalized) && normalized >= 0 && normalized <= 31) continue;
    if (!allowed.has(normalized)) {
      return true;
    }
  }
  return false;
}

function containsForbiddenWording(text: string, entityType: string): boolean {
  for (const re of FORBIDDEN_GUARANTEE_PATTERNS) {
    if (re.test(text)) return true;
  }
  if (/đèn giao thông/iu.test(text)) return true;
  if (/chi cục thuế/iu.test(text)) return true;
  if (isPitEntity(entityType)) {
    if (/\bgtgt\b|01\/cnkd|s1a|s2a|hộ kinh doanh/iu.test(text)) return true;
  }
  return false;
}

export function buildDeterministicAdvisorMemo(
  input: GenerateAdvisorMemoInput,
): AdvisorMemo {
  const pitMode = isPitEntity(input.entityType);
  const rev = fmtVnd(input.totalRevenueVnd);
  const vat = fmtVnd(input.vatPayableVnd);
  const pit = fmtVnd(input.pitPayableVnd);
  const flaggedCodes = (input.riskCodes ?? [])
    .filter((r) => r.severity === "red" || r.severity === "yellow")
    .map((r) => r.id);

  if (pitMode) {
    const balLabel =
      input.pitBalanceDirection === "refund"
        ? `ước tính nộp thừa (có thể đề nghị hoàn) ${pit}`
        : input.pitBalanceDirection === "due"
          ? `ước tính còn phải nộp thêm ${pit}`
          : "cân bằng (0đ chênh lệch)";

    if (input.sku === "risk_audit") {
      return {
        headline: `Rà soát nghĩa vụ thuế TNCN kỳ ${input.taxYear} trên thu nhập đối chiếu ${rev}`,
        executiveDiagnosis: [
          `Trên cơ sở chứng từ thu nhập và khấu trừ thuế TNCN đã tải lên cho kỳ ${input.taxYear} (tổng thu nhập đối chiếu ${rev}), số quyết toán tham chiếu hiện ở trạng thái ${balLabel}.`,
          flaggedCodes.length > 0
            ? `Các nhóm mục cần ưu tiên hoàn thiện gồm ${flaggedCodes.slice(0, 4).join(", ")}. Bạn cần bổ sung đầy đủ chứng từ khấu trừ từ từng đơn vị chi trả trước khi tự quyết toán.`
            : `Các hạng mục trong phạm vi chứng từ hiện đã có dữ liệu cơ bản; bạn vẫn nên đối chiếu lại thông tin người phụ thuộc và số thuế đã khấu trừ trên eTax Mobile trước khi lập tờ khai.`,
        ],
        taxOfficerPriorities: [
          {
            title: "1. Đủ chứng từ khấu trừ thuế TNCN từ tất cả đơn vị chi trả",
            detail:
              "Mỗi công ty hoặc đơn vị trả thu nhập vãng lai cần cấp chứng từ khấu trừ thuế TNCN khớp với số liệu đơn vị đã kê khai lên cơ quan thuế quản lý trực tiếp.",
          },
          {
            title: "2. Kiểm tra điều kiện giảm trừ người phụ thuộc & bảo hiểm",
            detail:
              "Rà soát thời điểm đăng ký người phụ thuộc, số tháng tính giảm trừ hợp lệ và chứng từ đóng bảo hiểm bắt buộc / hưu trí tự nguyện.",
          },
          {
            title: "3. Đối chiếu tờ khai gợi ý trên eTax Mobile",
            detail:
              "So sánh từng khoản thu nhập tổng hợp tự động trên eTax Mobile với bảng tổng hợp đa nguồn trong hồ sơ này trước khi xác nhận nộp.",
          },
        ],
        strategicRecommendations: [
          "Thu thập đủ chứng từ khấu trừ thuế TNCN điện tử cho các nguồn thu nhập còn thiếu.",
          "Kiểm tra danh sách người phụ thuộc và hồ sơ chứng minh giảm trừ trước hạn nộp.",
          "Kiểm tra số tài khoản ngân hàng chính chủ nếu có số thuế nộp thừa đề nghị hoàn.",
        ],
        generatedBy: "deterministic_fallback",
      };
    }

    if (input.sku === "filing_pack") {
      return {
        headline: `Lưu ý kiểm tra trước khi tự quyết toán thuế TNCN kỳ ${input.taxYear}`,
        executiveDiagnosis: [
          `Bộ hồ sơ đã tổng hợp toàn bộ nguồn thu nhập chịu thuế kỳ ${input.taxYear} (${rev}) theo biểu thuế lũy tiến áp dụng cho năm ${input.taxYear}, kết quả tham chiếu ${balLabel}.`,
          `Bảng Excel tổng hợp đa nguồn và bảng đối chiếu các trường thông tin cho ${input.formCode ?? "02/QTT-TNCN"} được tính trực tiếp từ công cụ tính thuế Nobitax. Bạn tự đối chiếu với số liệu trên eTax Mobile trước khi xác nhận OTP.`,
        ],
        taxOfficerPriorities: [
          {
            title: "1. Đối chiếu số liệu từng đơn vị chi trả",
            detail:
              "Kiểm tra tổng thu nhập chịu thuế và tổng thuế TNCN đã khấu trừ trên từng chứng từ so với dữ liệu hiển thị tại mục Hỗ trợ quyết toán thuế TNCN trên eTax Mobile.",
          },
          {
            title: "2. Kiểm tra tài khoản nhận hoàn thuế (nếu nộp thừa)",
            detail:
              "Đảm bảo tài khoản ngân hàng đăng ký hoàn thuế mang đúng tên và định danh của người nộp thuế; số tiền hoàn thực tế do cơ quan thuế giải quyết theo hồ sơ.",
          },
          {
            title: "3. Lưu giữ đầy đủ chứng từ khấu trừ & biên lai điện tử",
            detail:
              "Lưu bảng Excel, bản hướng dẫn đối chiếu, chứng từ khấu trừ và thông báo tiếp nhận hồ sơ từ cơ quan thuế quản lý trực tiếp.",
          },
        ],
        strategicRecommendations: [
          "Mở sheet Tong_Hop_TNCN và Bieu_Thue trong file Excel để rà lại từng nguồn thu nhập và bậc thuế áp dụng.",
          "Đính kèm đầy đủ bản chụp/PDF chứng từ khấu trừ khi nộp hồ sơ quyết toán điện tử.",
          "Chủ động nộp trước hạn ít nhất vài ngày làm việc để tránh nghẽn hệ thống cuối kỳ.",
        ],
        generatedBy: "deterministic_fallback",
      };
    }

    // PIT tax_rescue
    const lateInt = fmtVnd(input.lateInterestVnd ?? 0);
    return {
      headline: `Kế hoạch xử lý hồ sơ quyết toán TNCN quá hạn / điều chỉnh kỳ ${input.taxYear}`,
      executiveDiagnosis: [
        `Hồ sơ đã tổng hợp số thuế TNCN chênh lệch tham chiếu ${pit} và tiền chậm nộp tạm tính 0,03%/ngày ${lateInt} theo số ngày thực tế loại trừ ngày nộp tiền.`,
        `Tùy từng kỳ chưa nộp lần đầu hay đã nộp cần khai bổ sung, bạn cần thực hiện đúng trình tự tờ khai quy định và chủ động nộp đủ số tiền thuế phát sinh trước khi cơ quan thuế quản lý trực tiếp ban hành quyết định kiểm tra.`,
      ],
      taxOfficerPriorities: [
        {
          title: "1. Phân biệt đúng nộp lần đầu quá hạn và khai bổ sung",
          detail:
            "Kỳ chưa từng nộp tờ khai phải nộp tờ khai lần đầu; chỉ kỳ đã nộp mới lập hồ sơ khai bổ sung theo quy định hiện hành.",
        },
        {
          title: "2. Nộp đủ thuế TNCN chênh lệch & tiền chậm nộp sớm",
          detail:
            "Tiền chậm nộp 0,03%/ngày phát sinh theo từng ngày chưa thanh toán; nộp sớm giúp hạn chế phát sinh thêm.",
        },
        {
          title: "3. Chuẩn bị đầy đủ chứng từ khấu trừ & giải trình rõ ràng",
          detail:
            "Đính kèm bảng đối chiếu nguồn thu nhập, chứng từ khấu trừ và văn bản giải trình do người nộp thuế tự xác nhận nếu cơ quan thuế yêu cầu.",
        },
      ],
      strategicRecommendations: [
        "Rà lại bảng Tong_Hop_Nhieu_Nam trong file Excel và kiểm tra ngày dự kiến nộp tiền tại cột K.",
        "Nộp hồ sơ theo đúng thứ tự kỳ cũ nhất trước, lưu thông báo tiếp nhận và chứng từ nộp ngân sách.",
        "Nếu có khoản phát sinh lớn hoặc đã nhận thông báo làm việc từ cơ quan thuế, cân nhắc làm việc cùng Đại lý thuế / kế toán hành nghề.",
      ],
      officerQaPrep: [
        {
          question: "Nguồn thu nhập chênh lệch được xác định từ chứng từ nào?",
          guidance:
            "Xuất trình bảng tổng hợp thu nhập đa nguồn và toàn bộ chứng từ khấu trừ thuế TNCN từ các đơn vị chi trả.",
        },
        {
          question: "Người nộp thuế đã nộp phần thuế thiếu và tiền chậm nộp chưa?",
          guidance:
            "Cung cấp giấy nộp tiền vào ngân sách nhà nước trên eTax Mobile hoặc ngân hàng để cơ quan thuế ghi nhận.",
        },
        {
          question: "Vì sao có sai lệch hoặc chậm nộp hồ sơ quyết toán?",
          guidance:
            "Trình bày ngắn gọn, trung thực đúng nguyên nhân thực tế của bản thân theo văn bản đã xác nhận.",
        },
        {
          question: "Các khoản giảm trừ gia cảnh có đủ hồ sơ chứng minh không?",
          guidance:
            "Đính kèm giấy tờ đăng ký người phụ thuộc và chứng từ bảo hiểm/giảm trừ tương ứng theo kỳ.",
        },
      ],
      generatedBy: "deterministic_fallback",
    };
  }

  // HKD / business entity deterministic memos
  if (input.sku === "risk_audit") {
    return {
      headline: `Chẩn đoán rủi ro thuế kỳ ${input.taxYear} trên doanh thu đối chiếu ${rev}`,
      executiveDiagnosis: [
        `Trên cơ sở chứng từ thực tế đã tải lên cho kỳ ${input.taxYear} với tổng doanh thu đối chiếu ${rev}, nghĩa vụ tham chiếu hiện gồm GTGT ${vat} và TNCN ${pit}. Điểm trọng yếu cần kiểm soát là sự khớp đúng giữa dòng tiền ngân hàng, doanh thu sàn và hóa đơn điện tử.`,
        flaggedCodes.length > 0
          ? `Các hạng mục cần ưu tiên xử lý sớm trong hồ sơ gồm: ${flaggedCodes.slice(0, 4).join(", ")}. Hoàn thiện các chứng từ còn thiếu giúp giảm rủi ro chênh lệch khi cơ quan thuế quản lý trực tiếp rà soát.`
          : `Các hạng mục đã có chứng từ đối chiếu bước đầu; bạn cần duy trì lưu trữ chứng từ và đối soát định kỳ theo từng quý để kịp thời phát hiện sai lệch.`,
      ],
      taxOfficerPriorities: [
        {
          title: "1. Đối chiếu dòng tiền ngân hàng và doanh thu sàn TMĐT",
          detail:
            "Tách bạch rõ các khoản chuyển khoản không phải doanh thu bán hàng (vay, hoàn tiền, luân chuyển nội bộ) kèm chứng từ chứng minh.",
        },
        {
          title: "2. Khớp hóa đơn điện tử đầu ra với bảng kê doanh thu",
          detail:
            "Kiểm tra tổng giá trị hóa đơn đã phát hành và thời điểm lập hóa đơn đối với cả đơn hàng chuyển khoản lẫn tiền mặt.",
        },
        {
          title: "3. Lưu chứng từ khấu trừ thuế tại nguồn từ sàn TMĐT",
          detail:
            "Chỉ các khoản thuế sàn đã khấu trừ có chứng từ hợp lệ mới được đưa vào đối trừ khi xác định số thuế phải nộp.",
        },
      ],
      strategicRecommendations: [
        "Rà soát toàn bộ giao dịch chưa phân loại và bổ sung chứng từ còn thiếu theo danh mục yêu cầu.",
        "Đối chiếu bảng kê doanh thu theo đúng nhóm ngành nghề áp dụng trước mỗi kỳ kê khai.",
        "Kiểm tra tình trạng nghĩa vụ thuế trên eTax Mobile và lưu lịch hạn thuế (.ics) đính kèm.",
      ],
      generatedBy: "deterministic_fallback",
    };
  }

  if (input.sku === "filing_pack") {
    return {
      headline: `Lưu ý rà soát trước khi kê khai thuế kỳ ${input.taxYear}`,
      executiveDiagnosis: [
        `Bộ hồ sơ đã tổng hợp số liệu từ chứng từ đối chiếu kỳ ${input.taxYear} với doanh thu ${rev}, thuế GTGT tham chiếu ${vat} và thuế TNCN tham chiếu ${pit}${input.pitReliefVnd > 0 ? ` (đã tính phần giảm 30% thuế TNCN theo NĐ 398/2026 là ${fmtVnd(input.pitReliefVnd)}, không áp dụng giảm cho GTGT)` : ""}.`,
        `File Excel công thức sống và bảng đối chiếu từng trường thông tin cho ${input.formCode ?? "01/CNKD"} đã đồng bộ từ công cụ tính thuế Nobitax. Bạn tự kiểm tra lại từng mục và tự khai, xác nhận OTP trên cổng thuế chính thức.`,
      ],
      taxOfficerPriorities: [
        {
          title: "1. Kiểm tra phân nhóm ngành nghề và thuế suất áp dụng",
          detail:
            "Xác nhận mỗi dòng doanh thu trên sheet Tinh_Thue đã xếp đúng nhóm ngành nghề (phân phối hàng hóa, dịch vụ, sản xuất/vận tải, v.v.) và khớp với mặt hàng kinh doanh thực tế.",
        },
        {
          title: "2. Kiểm tra điều kiện giảm thuế và số thuế sàn đã khấu trừ",
          detail:
            "Lưu ý NĐ 398/2026 chỉ áp dụng giảm trên thuế TNCN (nếu đủ điều kiện cá nhân cư trú và doanh thu năm trong hạn mức), không giảm thuế GTGT.",
        },
        {
          title: "3. Lưu trữ bộ hồ sơ đối chiếu và chứng từ gốc",
          detail:
            "Lưu file Excel công thức sống, bảng tự đối chiếu, sao kê, báo cáo sàn và biên lai nộp thuế đầy đủ theo quy định của cơ quan thuế quản lý trực tiếp.",
        },
      ],
      strategicRecommendations: [
        "Kiểm tra lại từng mục trong Bảng kê doanh thu (định dạng Nobitax) và sheet Tinh_Thue trước khi nhập vào eTax Mobile.",
        "Nộp tờ khai trước hạn ít nhất vài ngày làm việc để kịp xử lý nếu hệ thống yêu cầu bổ sung thông tin.",
        "Sau khi nộp tờ khai, thực hiện nộp thuế qua kênh chính thức và lưu giữ chứng từ nộp ngân sách.",
      ],
      generatedBy: "deterministic_fallback",
    };
  }

  // HKD tax_rescue
  const lateInt = fmtVnd(input.lateInterestVnd ?? 0);
  const penMin = fmtVnd(input.penaltyRangeVnd?.min ?? 0);
  const penMax = fmtVnd(input.penaltyRangeVnd?.max ?? 0);
  const hasPenaltyRange = (input.penaltyRangeVnd?.max ?? 0) > 0;

  return {
    headline: `Chiến lược xử lý hồ sơ tồn đọng kỳ ${input.taxYear} (tiền chậm nộp tạm tính ${lateInt})`,
    executiveDiagnosis: [
      `Hồ sơ đã đối soát số liệu theo từng kỳ tồn đọng với thuế GTGT chênh lệch ${vat}, thuế TNCN chênh lệch ${pit} và tiền chậm nộp 0,03%/ngày tạm tính ${lateInt}${hasPenaltyRange ? `; khung phạt hành chính tham khảo cho cá nhân từ ${penMin} đến ${penMax} (mức áp dụng thực tế do cơ quan thuế quản lý trực tiếp quyết định)` : ""}.`,
      `Mỗi kỳ được phân loại riêng giữa nộp tờ khai lần đầu quá hạn, điều chỉnh tờ khai HKD theo kỳ hoặc khai bổ sung chung. Việc chủ động nộp đủ tiền thuế gốc và tiền chậm nộp trước khi có quyết định kiểm tra là ưu tiên số một.`,
    ],
    taxOfficerPriorities: [
      {
        title: "1. Thực hiện đúng loại thủ tục theo lịch sử nộp từng kỳ",
        detail:
          "Kỳ chưa nộp tờ khai phải nộp tờ khai lần đầu quá hạn; kỳ HKD đã nộp theo chế độ kê khai mới thực hiện điều chỉnh theo đúng thủ tục hiện hành từ kỳ cũ nhất đến mới nhất.",
      },
      {
        title: "2. Nộp đủ tiền thuế thiếu và tiền chậm nộp 0,03%/ngày sớm",
        detail:
          "Tiền chậm nộp tính từ ngày kế tiếp sau hạn nộp đến ngày liền trước ngày nộp tiền thực tế; nộp sớm giúp giảm phần phát sinh thêm.",
      },
      {
        title: "3. Chuẩn bị hồ sơ chứng từ đối chiếu minh bạch",
        detail:
          "Lưu sẵn file Excel đối soát nhiều năm, sao kê ngân hàng, báo cáo sàn TMĐT và văn bản giải trình do chính người nộp thuế xác nhận.",
      },
    ],
    strategicRecommendations: [
      "Mở sheet Tong_Hop_Nhieu_Nam và cập nhật ngày dự kiến nộp tiền tại cột K để xem số tiền chậm nộp tạm tính tương ứng.",
      "Thực hiện theo đúng trình tự từng kỳ tại sheet Trinh_Tu_Xu_Ly từ kỳ cũ nhất đến kỳ mới nhất.",
      "Chủ động kiểm tra lại nghĩa vụ thuế phát sinh trên eTax Mobile và lưu toàn bộ biên lai nộp ngân sách.",
      "Nếu có kỳ quá 90 ngày phát sinh thuế hoặc đã có thông báo kiểm tra, nên làm việc trực tiếp cùng Đại lý thuế / kế toán hành nghề.",
    ],
    officerQaPrep: [
      {
        question: "Con số doanh thu đối chiếu lại được tổng hợp từ những nguồn nào?",
        guidance:
          "Xuất trình sheet Tong_Hop_Nhieu_Nam kèm sao kê ngân hàng, báo cáo sàn TMĐT và danh mục hóa đơn điện tử đã đối khớp.",
      },
      {
        question: "Các khoản chuyển khoản không phải doanh thu được tách như thế nào?",
        guidance:
          "Đánh dấu rõ nội dung giao dịch và chuẩn bị chứng từ giải thích cho khoản vay, hoàn tiền hàng hoặc chuyển khoản nội bộ.",
      },
      {
        question: "Người nộp thuế đã nộp phần thuế chênh lệch và tiền chậm nộp chưa?",
        guidance:
          "Xuất trình chứng từ nộp tiền vào ngân sách nhà nước sau khi thực hiện nộp qua eTax Mobile hoặc ngân hàng.",
      },
      {
        question: "Vì sao có sai lệch hoặc chậm nộp hồ sơ của các kỳ trước?",
        guidance:
          "Trình bày trung thực, ngắn gọn đúng nguyên nhân thực tế do chính người nộp thuế xác nhận.",
      },
    ],
    generatedBy: "deterministic_fallback",
  };
}

/**
 * Layer 2 Personalized Tax-Advisor Narrative Generator (`openai/gpt-6-luna` via OpenRouter).
 * S0 Hardened:
 * - Strictly closed-enum `AdvisorMemoFacts` (ZERO free text, ZERO delayReason, ZERO names/MST/CCCD/filenames).
 * - Endpoint allowlist verification + pre-egress `scrubEgressPii` verification (fails closed to deterministic fallback).
 * - Output number-binding verifier + forbidden guarantee / entity-mismatch checks.
 * - NEVER writes the taxpayer's explanation-letter reason paragraph.
 */
export async function generatePersonalizedAdvisorMemo(
  input: GenerateAdvisorMemoInput,
): Promise<AdvisorMemo> {
  const fallback = buildDeterministicAdvisorMemo(input);
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const offlineForced = process.env.NOBITAX_OFFLINE_MODE === "1";

  if (!apiKey || offlineForced) {
    return fallback;
  }

  const baseUrl = (
    process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1"
  ).trim();
  if (!isAllowedLlmEndpoint(baseUrl)) {
    return fallback;
  }

  const sanitizedFacts = buildSanitizedMemoFactsPayload(input);
  const serializedFacts = JSON.stringify(sanitizedFacts);

  // S0 Pre-egress PII screen: if ANY identifier pattern survives into the facts payload, refuse dispatch!
  if (scrubEgressPii(serializedFacts) !== serializedFacts) {
    return fallback;
  }

  const model = process.env.NOBITAX_WRITER_MODEL?.trim() || DEFAULT_WRITER_MODEL;
  const pitMode = isPitEntity(input.entityType);
  const reqPayload = buildOpenRouterChatRequest({
    model,
    reasoning: { effort: "low" },
    zeroRetention: true,
    allowFallbacks: false,
    includeUsage: true,
    messages: [
      {
        role: "system",
        content: [
          "You are a senior Vietnamese tax compliance specialist writing a concise reference brief for a Nobitax user.",
          "Return ONLY valid JSON matching this exact schema (no extra keys):",
          `{"headline": string, "executiveDiagnosis": [string, string], "taxOfficerPriorities": [{"title": string, "detail": string}, {"title": string, "detail": string}, {"title": string, "detail": string}], "strategicRecommendations": [string, string, string]${input.sku === "tax_rescue" ? ', "officerQaPrep": [{"question": string, "guidance": string}, {"question": string, "guidance": string}, {"question": string, "guidance": string}, {"question": string, "guidance": string}]' : ""}}`,
          "Strict rules:",
          "- Use ONLY numbers present in the provided JSON facts. Never invent any new VND amounts, day counts, percentages, or legal articles.",
          "- Never guarantee zero penalties, never claim Nobitax is a licensed tax agency or files/signs returns, never write 'đèn giao thông', never write 'Chi cục Thuế' (say 'cơ quan thuế quản lý trực tiếp').",
          pitMode
            ? "- This is a salaried/freelancer PIT entity: NEVER mention VAT, GTGT, 01/CNKD, S1a, S2a, or hộ kinh doanh."
            : "- Keep Decree 398 relief strictly PIT-only (never VAT).",
          "- Never invent any reason for late filing or write an explanation letter paragraph.",
        ].join("\n"),
      },
      {
        role: "user",
        content: serializedFacts,
      },
    ],
  });

  const allowedNumbers = collectAllowedNumbers(input);
  const fetchFn = input.fetchImpl ?? fetch;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    let respJson: unknown;
    try {
      const res = await fetchFn(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "HTTP-Referer": "https://nobitax.vn",
          "X-Title": "Nobitax",
        },
        body: JSON.stringify(reqPayload),
        signal: controller.signal,
      });
      if (!res.ok) return fallback;
      respJson = await res.json();
    } finally {
      clearTimeout(timer);
    }

    const accounting = parseOpenRouterAccounting(respJson);
    const costUsd = resolveOpenRouterCostUsd(model, accounting);
    void recordLlmUsageEvent({
      accountId: input.accountId,
      model,
      purpose: `deliverable_memo_${input.sku}`,
      promptTokens: accounting.promptTokens,
      completionTokens: accounting.completionTokens,
      cachedTokens: accounting.cacheReadTokens,
      reasoningTokens: accounting.reasoningTokens,
      costUsd,
      costVnd: usdToIntegerVnd(costUsd),
    });

    const content = String(
      (respJson as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0]
        ?.message?.content ?? "",
    ).trim();
    const cleaned = content.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;

    // Reject extra unexpected keys (e.g., explanationReasonParagraph)
    const allowedKeys = new Set([
      "headline",
      "executiveDiagnosis",
      "taxOfficerPriorities",
      "strategicRecommendations",
      ...(input.sku === "tax_rescue" ? ["officerQaPrep"] : []),
    ]);
    for (const key of Object.keys(parsed)) {
      if (!allowedKeys.has(key)) {
        return fallback;
      }
    }

    if (
      typeof parsed.headline !== "string" ||
      !parsed.headline.trim() ||
      !Array.isArray(parsed.executiveDiagnosis) ||
      parsed.executiveDiagnosis.length === 0
    ) {
      return fallback;
    }

    const candidate: AdvisorMemo = {
      headline: parsed.headline.trim(),
      executiveDiagnosis: parsed.executiveDiagnosis.map(String).slice(0, 4),
      taxOfficerPriorities: Array.isArray(parsed.taxOfficerPriorities)
        ? parsed.taxOfficerPriorities.slice(0, 4).map((p) => {
            const obj = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
            return {
              title: String(obj.title ?? ""),
              detail: String(obj.detail ?? ""),
            };
          })
        : fallback.taxOfficerPriorities,
      strategicRecommendations: Array.isArray(parsed.strategicRecommendations)
        ? parsed.strategicRecommendations.map(String).slice(0, 5)
        : fallback.strategicRecommendations,
      ...(input.sku === "tax_rescue"
        ? {
            officerQaPrep: Array.isArray(parsed.officerQaPrep)
              ? parsed.officerQaPrep.slice(0, 5).map((q) => {
                  const obj = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
                  return {
                    question: String(obj.question ?? ""),
                    guidance: String(obj.guidance ?? ""),
                  };
                })
              : fallback.officerQaPrep,
          }
        : {}),
      generatedBy: "openrouter_luna",
    };

    const textToCheck = [
      candidate.headline,
      ...candidate.executiveDiagnosis,
      ...candidate.taxOfficerPriorities.flatMap((p) => [p.title, p.detail]),
      ...candidate.strategicRecommendations,
      ...(candidate.officerQaPrep?.flatMap((q) => [q.question, q.guidance]) ?? []),
    ].join("\n");

    if (
      containsForbiddenWording(textToCheck, input.entityType) ||
      containsUnboundNumeral(textToCheck, allowedNumbers)
    ) {
      return fallback;
    }

    return candidate;
  } catch {
    return fallback;
  }
}
