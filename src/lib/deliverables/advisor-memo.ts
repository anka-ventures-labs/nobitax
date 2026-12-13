import {
  buildOpenRouterChatRequest,
  parseOpenRouterAccounting,
  resolveOpenRouterCostUsd,
  usdToIntegerVnd,
} from "@anka-ventures/expert-runtime";
import { recordLlmUsageEvent } from "@/lib/console/usage-store";
import { FORBIDDEN_GUARANTEE_PATTERNS } from "@/lib/copy/nobi-copy";
import { DEFAULT_WRITER_MODEL } from "@/lib/nobi/lc2-pipeline";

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
  readonly explanationReasonParagraph?: string;
  readonly generatedBy: "openrouter_luna" | "deterministic_fallback";
}

export interface GenerateAdvisorMemoInput {
  readonly accountId: string;
  readonly sku: "risk_audit" | "filing_pack" | "tax_rescue";
  readonly entityType: string;
  readonly taxYear: number;
  readonly totalRevenueVnd: number;
  readonly deductibleExpensesVnd: number;
  readonly hkdMethod: string;
  readonly vatPayableVnd: number;
  readonly pitPayableVnd: number;
  readonly pitReliefVnd: number;
  readonly topRiskSummaries: readonly string[];
  readonly softwareStack: readonly string[];
  readonly delayReason?: string;
  readonly lateInterestVnd?: number;
  readonly penaltyRangeVnd?: { readonly min: number; readonly max: number };
}

function fmtVnd(n: number): string {
  return `${Math.round(n).toLocaleString("vi-VN")}đ`;
}

function containsForbiddenWording(text: string): boolean {
  for (const re of FORBIDDEN_GUARANTEE_PATTERNS) {
    if (re.test(text)) return true;
  }
  if (/đèn giao thông/iu.test(text)) return true;
  return false;
}

function buildDeterministicAdvisorMemo(input: GenerateAdvisorMemoInput): AdvisorMemo {
  const rev = fmtVnd(input.totalRevenueVnd);
  const vat = fmtVnd(input.vatPayableVnd);
  const pit = fmtVnd(input.pitPayableVnd);
  const channels =
    input.softwareStack.length > 0 ? input.softwareStack.join(", ") : "sao kê ngân hàng & hóa đơn";

  if (input.sku === "risk_audit") {
    return {
      headline: `Chẩn đoán rủi ro thuế năm ${input.taxYear} trên doanh thu đối chiếu ${rev}`,
      executiveDiagnosis: [
        `Trên cơ sở đối chiếu chứng từ thực tế (${channels}) với tổng doanh thu ghi nhận ${rev} trong kỳ thuế ${input.taxYear}, nghĩa vụ tham chiếu hiện ở mức GTGT ${vat} và TNCN ${pit}. Điểm trọng yếu nhất cần kiểm soát là tính khớp đúng giữa dòng tiền về tài khoản, doanh thu kê khai và dữ liệu hóa đơn điện tử.`,
        input.topRiskSummaries.length > 0
          ? `Các hạng mục cần xử lý sớm nhất trong hồ sơ này gồm: ${input.topRiskSummaries.slice(0, 3).join("; ")}. Xử lý dứt điểm các hạng mục này trong 30 ngày giúp giảm đáng kể rủi ro ấn định thuế và tiền chậm nộp phát sinh.`
          : `Hiện các hạng mục trong phạm vi chứng từ đã tải lên tương đối đầy đủ; bạn vẫn nên duy trì lưu trữ chứng từ 5 năm và đối soát định kỳ cuối mỗi quý để tránh sai lệch phát sinh về sau.`,
      ],
      taxOfficerPriorities: [
        {
          title: "1. Đối chiếu dòng tiền ngân hàng & doanh thu sàn TMĐT",
          detail:
            "Cơ quan thuế thường rà chéo tổng tiền vào tài khoản kinh doanh và báo cáo từ sàn TMĐT với tờ khai 01/CNKD trước tiên. Các khoản chuyển khoản không phải doanh thu (vay, hoàn tiền, luân chuyển nội bộ) cần ghi chú tách bạch ngay.",
        },
        {
          title: "2. Hóa đơn điện tử đầu ra & thời điểm lập hóa đơn",
          detail:
            "Kiểm tra khớp tổng giá trị hóa đơn điện tử đã phát hành với sổ S1a/S2a-HKD; không bỏ sót đơn hàng thu tiền mặt hoặc chuyển khoản cá nhân.",
        },
        {
          title: "3. Chứng từ khấu trừ thuế tại nguồn",
          detail:
            "Nếu có sàn TMĐT hoặc đối tác đã khấu trừ thuế thay, phải lưu file chứng từ khấu trừ điện tử để đối trừ hợp lệ, tránh nộp trùng.",
        },
      ],
      strategicRecommendations: [
        "Tuần 1: Rà lại toàn bộ dòng tiền vào ngân hàng chưa phân loại và tách riêng khoản ngoài doanh thu có chứng từ đi kèm.",
        "Tuần 2: Đối chiếu bảng kê hóa đơn điện tử với doanh thu sàn TMĐT / phần mềm bán hàng theo từng quý.",
        "Tuần 3–4: Hoàn thiện lưu trữ sổ S1a/S2a-HKD (TT 152/2025) và cài lịch nhắc hạn thuế (.ics) để chủ động trước hạn nộp quý/năm.",
      ],
      generatedBy: "deterministic_fallback",
    };
  }

  if (input.sku === "filing_pack") {
    return {
      headline: `Nhận định tối ưu & lưu ý trước khi nộp tờ khai kỳ ${input.taxYear}`,
      executiveDiagnosis: [
        `Bộ hồ sơ đã tổng hợp đủ số liệu từ chứng từ đối chiếu (${channels}) với doanh thu ${rev}, thuế GTGT tham chiếu ${vat} và thuế TNCN tham chiếu ${pit}${input.pitReliefVnd > 0 ? ` (đã áp dụng giảm 30% thuế TNCN theo NĐ 398/2026 tương đương ${fmtVnd(input.pitReliefVnd)}, giữ nguyên phần GTGT)` : ""}.`,
        `Toàn bộ chỉ tiêu trên Sổ doanh thu Excel (TT 152/2025) và Bảng đối chiếu eTax Mobile / HTKK đã được điền sẵn đồng bộ. Bạn chỉ cần kiểm tra lại lần cuối từng chỉ tiêu trước khi nhập và ký OTP nộp trên eTax Mobile.`,
      ],
      taxOfficerPriorities: [
        {
          title: "1. Khớp số tổng giữa Sổ S1a/S2a-HKD và Tờ khai 01/CNKD",
          detail:
            "Đảm bảo tổng doanh thu từng nhóm ngành nghề trên Sheet 1 khớp 100% với chỉ tiêu [28] và [30] khi nhập trên eTax Mobile.",
        },
        {
          title: "2. Kê khai đủ tài khoản ngân hàng giao dịch",
          detail:
            "Trên eTax Mobile bước khai 01/CNKD, nhớ khai báo đầy đủ số tài khoản ngân hàng dùng nhận tiền bán hàng.",
        },
        {
          title: "3. Lưu bộ hồ sơ bàn giao tối thiểu 5 năm",
          detail:
            "Lưu trữ file Excel công thức sống, bản PDF hướng dẫn này, sao kê gốc và giấy nộp tiền ngân sách ít nhất 5 năm theo Thông tư 152/2025/TT-BTC.",
        },
      ],
      strategicRecommendations: [
        "Mở Sheet So_Sanh_Phuong_Phap để theo dõi tỷ suất chi phí có hóa đơn hợp lệ; nếu biên lợi nhuận ròng thấp hơn điểm hòa vốn, chuẩn bị lưu đủ hóa đơn đầu vào từ đầu kỳ sau.",
        "Trên eTax Mobile, nộp tờ khai 01/CNKD trước hạn ít nhất 3 ngày làm việc để tránh nghẽn hệ thống cuối quý.",
        "Sau khi nộp tờ khai thành công, thực hiện ngay mục Nộp thuế bằng QR ngân hàng trên eTax Mobile và lưu biên lai điện tử.",
      ],
      generatedBy: "deterministic_fallback",
    };
  }

  // tax_rescue
  const lateInt = fmtVnd(input.lateInterestVnd ?? 0);
  const penMin = fmtVnd(input.penaltyRangeVnd?.min ?? 0);
  const penMax = fmtVnd(input.penaltyRangeVnd?.max ?? 0);

  return {
    headline: `Chiến lược gỡ rối tồn đọng & chuẩn bị giải trình (ước tính tiền chậm nộp ${lateInt})`,
    executiveDiagnosis: [
      `Hồ sơ gỡ rối đã đối soát nghĩa vụ thuế tồn đọng trên doanh thu ${rev} (GTGT ${vat}, TNCN ${pit}), ước tính tiền chậm nộp 0,03%/ngày khoảng ${lateInt} và khung phạt hành chính tham khảo cho cá nhân từ ${penMin} đến ${penMax} (mức áp dụng thực tế do cơ quan thuế quyết định theo tình tiết).`,
      `Nguyên tắc quan trọng nhất theo Luật Quản lý thuế 38/2019 (Điều 47 & Điều 59) là chủ động lập tờ khai bổ sung 01/CNKD kèm 01-1/KHBS và nộp đủ tiền thuế gốc + tiền chậm nộp TRƯỚC khi cơ quan thuế công bố quyết định thanh tra/kiểm tra tại trụ sở.`,
    ],
    taxOfficerPriorities: [
      {
        title: "1. Thứ tự nộp hồ sơ bổ sung từ kỳ cũ nhất",
        detail:
          "Luôn nộp tờ khai bổ sung 01/KHBS theo trình tự thời gian từ kỳ cũ nhất đến kỳ mới nhất trên HTKK → thuedientu.gdt.gov.vn để số lũy kế và tiền chậm nộp khớp hệ thống.",
      },
      {
        title: "2. Nộp đủ tiền thuế thiếu + 0,03%/ngày càng sớm càng tốt",
        detail:
          "Tiền chậm nộp 0,03%/ngày cộng dồn từng ngày lịch; nộp sớm giúp chốt chặn chi phí phát sinh và thể hiện thiện chí tự giác khắc phục.",
      },
      {
        title: "3. Kèm Công văn giải trình trung thực, rõ nguồn số liệu",
        detail:
          "Chuẩn bị sẵn sao kê ngân hàng, bảng tổng hợp doanh thu sàn và Công văn giải trình (đã điền sẵn trong hồ sơ này) để nộp kèm phụ lục rời khi Chi cục Thuế yêu cầu.",
      },
    ],
    strategicRecommendations: [
      "Bước 1: Nhập số liệu từng kỳ từ Sheet Tong_Hop_Nhieu_Nam vào HTKK (mẫu 01/CNKD → Khai bổ sung) để tự sinh phụ lục 01-1/KHBS và kết xuất XML.",
      "Bước 2: Nộp file XML qua thuedientu.gdt.gov.vn (phân hệ Cá nhân → Khai thuế → Nộp tờ khai XML) và ký điện tử.",
      "Bước 3: Tra cứu mục Nghĩa vụ thuế trên eTax Mobile và nộp đủ phần thuế tăng thêm + tiền chậm nộp.",
      "Bước 4: Nếu số tiền lớn hoặc đã nhận thông báo kiểm tra trực tiếp, mang bộ hồ sơ đối soát này làm việc cùng Đại lý thuế / kế toán trưởng hành nghề.",
    ],
    officerQaPrep: [
      {
        question: "Vì sao kỳ trước hộ kinh doanh kê khai thiếu hoặc nộp chậm tờ khai?",
        guidance:
          "Trả lời thẳng thắn, ngắn gọn theo đúng nguyên nhân thực tế (ví dụ: tổng hợp thiếu doanh thu chuyển khoản/sàn TMĐT hoặc nhầm kỳ hạn), đồng thời nhấn mạnh đã chủ động rà soát toàn bộ sao kê và nộp tờ khai bổ sung đầy đủ.",
      },
      {
        question: "Con số doanh thu điều chỉnh lấy từ nguồn chứng từ nào?",
        guidance:
          "Xuất trình ngay file Excel Tong_Hop_Nhieu_Nam cùng sao kê ngân hàng và báo cáo sàn TMĐT đã đối chiếu khớp từng quý.",
      },
      {
        question: "Các khoản tiền vào tài khoản không tính vào doanh thu là khoản gì?",
        guidance:
          "Chuẩn bị sẵn sao kê đánh dấu rõ nội dung chuyển khoản (vay mượn gia đình, hoàn tiền hàng, chuyển nội bộ giữa các tài khoản chính chủ) để giải trình minh bạch.",
      },
      {
        question: "Đã nộp tiền thuế chênh lệch và tiền chậm nộp chưa?",
        guidance:
          "Đính kèm biên lai Giấy nộp tiền vào Ngân sách Nhà nước từ eTax Mobile / ngân hàng để cơ quan thuế ghi nhận thiện chí khắc phục hậu quả.",
      },
    ],
    explanationReasonParagraph:
      input.delayReason?.trim() ||
      `Trong quá trình tự rà soát lại sổ sách và đối chiếu sao kê ngân hàng/báo cáo bán hàng kỳ thuế ${input.taxYear}, hộ kinh doanh phát hiện còn thiếu sót trong việc tổng hợp doanh thu và kê khai đúng hạn. Chúng tôi chủ động lập hồ sơ khai bổ sung và nộp đầy đủ số thuế chênh lệch cùng tiền chậm nộp theo đúng quy định pháp luật.`,
    generatedBy: "deterministic_fallback",
  };
}

/**
 * Layer 2 Personalized Tax-Advisor Narrative Generator (`openai/gpt-6-luna` via OpenRouter).
 * Receives ONLY anonymized Layer 1 deterministic figures (ZERO raw PII, MST, or names),
 * validates against safety patterns, logs bounded numeric cost to Mission Control P&L,
 * and falls back cleanly to rich deterministic *đại lý thuế* copy when offline.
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

  const model = process.env.NOBITAX_WRITER_MODEL?.trim() || DEFAULT_WRITER_MODEL;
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
          "You are a senior Vietnamese tax advisor (chuyên viên tư vấn thuế hộ kinh doanh & TNCN) writing a personalized advisory memo for a paying Nobitax client.",
          "Return ONLY valid JSON matching this schema:",
          `{"headline": string, "executiveDiagnosis": [string, string], "taxOfficerPriorities": [{"title": string, "detail": string}, ...3 items], "strategicRecommendations": [string, ...3-4 items]${input.sku === "tax_rescue" ? ', "officerQaPrep": [{"question": string, "guidance": string}, ...4 items], "explanationReasonParagraph": string' : ""}}`,
          "Strict rules:",
          "- Ground EVERY figure strictly on the provided JSON facts. Never invent any new VND numbers, percentages, or legal articles.",
          "- Never guarantee zero penalties, never claim Nobitax files/signs returns, never use the phrase 'đèn giao thông'.",
          "- Write practical, warm, crisp Vietnamese like a real 2M-VND Vietnam tax agency handover memo tailored specifically to this client's revenue, tax year, channels, and risks.",
        ].join("\n"),
      },
      {
        role: "user",
        content: JSON.stringify({
          sku: input.sku,
          entityType: input.entityType,
          taxYear: input.taxYear,
          totalRevenueVnd: input.totalRevenueVnd,
          deductibleExpensesVnd: input.deductibleExpensesVnd,
          hkdMethod: input.hkdMethod,
          vatPayableVnd: input.vatPayableVnd,
          pitPayableVnd: input.pitPayableVnd,
          pitReliefVnd: input.pitReliefVnd,
          topRiskSummaries: input.topRiskSummaries.slice(0, 6),
          softwareStack: input.softwareStack,
          delayReason: input.delayReason ?? null,
          lateInterestVnd: input.lateInterestVnd ?? 0,
          penaltyRangeVnd: input.penaltyRangeVnd ?? null,
        }),
      },
    ],
  });

  try {
    const baseUrl = process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    let respJson: unknown;
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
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
    const parsed = JSON.parse(cleaned) as Partial<AdvisorMemo>;

    const blob = JSON.stringify(parsed);
    if (
      !parsed.headline ||
      !Array.isArray(parsed.executiveDiagnosis) ||
      parsed.executiveDiagnosis.length === 0 ||
      containsForbiddenWording(blob)
    ) {
      return fallback;
    }

    return {
      headline: String(parsed.headline),
      executiveDiagnosis: parsed.executiveDiagnosis.map(String).slice(0, 4),
      taxOfficerPriorities: Array.isArray(parsed.taxOfficerPriorities)
        ? parsed.taxOfficerPriorities.slice(0, 4).map((p) => ({
            title: String(p.title ?? ""),
            detail: String(p.detail ?? ""),
          }))
        : fallback.taxOfficerPriorities,
      strategicRecommendations: Array.isArray(parsed.strategicRecommendations)
        ? parsed.strategicRecommendations.map(String).slice(0, 5)
        : fallback.strategicRecommendations,
      ...(input.sku === "tax_rescue"
        ? {
            officerQaPrep: Array.isArray(parsed.officerQaPrep)
              ? parsed.officerQaPrep.slice(0, 5).map((q) => ({
                  question: String(q.question ?? ""),
                  guidance: String(q.guidance ?? ""),
                }))
              : fallback.officerQaPrep,
            explanationReasonParagraph: parsed.explanationReasonParagraph
              ? String(parsed.explanationReasonParagraph)
              : fallback.explanationReasonParagraph,
          }
        : {}),
      generatedBy: "openrouter_luna",
    };
  } catch {
    return fallback;
  }
}
