import {
  buildOpenRouterChatRequest,
  parseOpenRouterAccounting,
  resolveOpenRouterCostUsd,
  usdToIntegerVnd,
  type OpenRouterChatRequest,
} from "@anka-ventures/expert-runtime";
import {
  renderAppCapabilitiesPrompt,
  toOpenAiTools,
  type AppToolDefinition,
} from "@anka-ventures/expert-runtime/actions";
import type { CivilDate, LedgerClaim } from "@nobitax/legal-core";
import { recordLlmUsageEvent } from "@/lib/console/usage-store";
import { CHAT_COPY, type CopyLocale } from "@/lib/copy/nobi-copy";
import type { NobitaxRepository, TaxEntityRecord } from "@/lib/db";
import { scrubEgressPii } from "@/lib/turn/gate";
import type { NobitaxView, TurnActions } from "./app-actions";
import {
  evaluateNobitaxSalesOpportunity,
  renderSalesOpportunityPrompt,
} from "./app-nav-and-sales";
import { renderCompiledSkillIndexPrefix } from "./skills";
import {
  executeNobiTool,
  NOBI_TOOL_NAMES,
  NOBI_TOOL_SCHEMAS,
  type NobiToolName,
  type ToolExecutionContext,
  type ToolResult,
} from "./tools";

export const DEFAULT_WRITER_MODEL = "openai/gpt-6-luna";
export const BAKEOFF_WRITER_MODEL = "openai/gpt-6.1-terra";
export const DEFAULT_LOCALIZER_MODEL = "google/gemini-3.8-flash";
export const DEFAULT_JEV_MODEL = "google/gemini-3.8-flash";

/**
 * Fixed system prompt prefix — byte-stable across turns for OpenRouter prompt caching (ARCHITECTURE_PLAN §6.2).
 */
export const NOBI_FIXED_SYSTEM_PROMPT_PREFIX = [
  "You are Nobi (Nobitax), a calm, practical Vietnam tax research and filing-preparation assistant.",
  "Non-discretionary boundaries:",
  "- Never guarantee zero penalties, legal safety, or file/sign tax returns on the user's behalf.",
  "- Never ask for or accept eTax, VNeID, or banking passwords or OTP codes.",
  "- Never invent monetary amounts, tax rates, dates, form codes, or legal citations. When tools return claims in `_claim_tokens_to_embed`, embed those exact `{{claim:CLAIM_ID}}` tokens in your prose and DO NOT write separate raw numbers, percentages, tax years, or decree/law codes outside `{{claim:...}}` tokens.",
  "- Never emit green risk wording unless code renders a verified paid green scorecard.",
  "- Never mention prices, message packs, or checkout links in chat replies.",
  "- Address the user in warm Vietnamese ('mình' / 'Nobi' and 'bạn'), avoid legalese, and end with one clear next step.",
  "",
  renderCompiledSkillIndexPrefix(),
].join("\n");

export interface JevHintResult {
  effort: "medium" | "high";
  intent:
    | "guarantee_refusal"
    | "pit_compare_2025_2026"
    | "hkd_tax_or_compare"
    | "late_penalty"
    | "stale_legal_check"
    | "rental_tax"
    | "tax_calendar"
    | "risk_snapshot"
    | "retrieval_guide"
    | "evidence_checklist"
    | "legal_qa"
    | "general";
  latencyMs: number;
  source: "jev_openrouter" | "deterministic_heuristic";
}

export interface CacheTelemetry {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  model: string;
  zeroRetentionEnforced: boolean;
}

export interface Lc2PipelineOutput {
  draftVi: string;
  claims: LedgerClaim[];
  cards: Array<{ kind: string; ref: string; payload?: Record<string, unknown> }>;
  toolsUsed: NobiToolName[];
  statusPills: string[];
  jevHint: JevHintResult;
  telemetry: CacheTelemetry;
  mode: "openrouter" | "deterministic_offline";
}

export class ConsentWithdrawnMidTurnError extends Error {
  readonly code = "stale_consent_epoch" as const;

  constructor(message = "Baseline consent withdrawn before outbound model dispatch.") {
    super(message);
    this.name = "ConsentWithdrawnMidTurnError";
  }
}

export interface Lc2PipelineInput {
  userText: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  entity: TaxEntityRecord;
  asOfDate: CivilDate;
  versionSetId: string;
  locale: CopyLocale;
  repo: NobitaxRepository;
  commerceFree?: boolean;
  sharedRoom?: boolean;
  /** What this surface has. The one filtered view behind the prompt, tools and buttons. */
  view: NobitaxView;
  /** Absent in shared rooms and on surfaces without a user binding: guidance only. */
  actions?: TurnActions;
  /** The item open in the Atum panel, already checked against the user's own records. */
  openItem?: string;
  ownedSkus?: readonly string[];
  signal?: AbortSignal;
  checkConsentStillCurrent?: () => Promise<boolean>;
  resolveDeliverableStatus?: ToolExecutionContext["resolveDeliverableStatus"];
}

export type OpenRouterOutboundRequest = OpenRouterChatRequest;

export function buildOpenRouterRequestConfig(params: {
  model: string;
  messages: Array<Record<string, unknown>>;
  includeTools: boolean;
  /** App actions, after the fixed native tools so their cached prefix stays stable. */
  actionTools?: readonly AppToolDefinition[];
  effort: "low" | "medium" | "high";
}): OpenRouterOutboundRequest {
  return buildOpenRouterChatRequest({
    model: params.model,
    messages: params.messages,
    ...(params.includeTools
      ? { tools: [...NOBI_TOOL_SCHEMAS, ...toOpenAiTools(params.actionTools ?? [])] }
      : {}),
    reasoning: { effort: params.effort },
    temperature: 0.1,
    zeroRetention: true,
    allowFallbacks: false,
    includeUsage: true,
  });
}

function classifyIntentDeterministically(userText: string): JevHintResult {
  const start = Date.now();
  const lower = userText.normalize("NFC").toLowerCase();

  let intent: JevHintResult["intent"] = "general";
  let effort: "medium" | "high" = "medium";

  if (
    lower.includes("đảm bảo") ||
    lower.includes("chắc chắn không bị phạt") ||
    lower.includes("guarantee") ||
    lower.includes("nộp thay") ||
    lower.includes("mật khẩu etax")
  ) {
    intent = "guarantee_refusal";
    effort = "medium";
  } else if (
    (lower.includes("111/2013") || lower.includes("tt 111") || lower.includes("thông tư 111")) ||
    (lower.includes("hiệu lực") && /\d+\/\d{4}/.test(lower))
  ) {
    intent = "stale_legal_check";
    effort = "medium";
  } else if (
    (lower.includes("2025") && lower.includes("2026") && (lower.includes("tncn") || lower.includes("lương") || lower.includes("pit") || lower.includes("giảm trừ"))) ||
    ((lower.includes("tính thuế lương") || lower.includes("lương gross") || lower.includes("lương")) &&
      (lower.includes("triệu") || /\d{2,}/.test(lower)))
  ) {
    intent = "pit_compare_2025_2026";
    effort = "high";
  } else if (
    lower.includes("chậm nộp") ||
    lower.includes("trễ hạn") ||
    lower.includes("nộp trễ") ||
    lower.includes("phạt chậm") ||
    lower.includes("0,03%") ||
    lower.includes("late penalty")
  ) {
    intent = "late_penalty";
    effort = "high";
  } else if (
    lower.includes("hkd") ||
    lower.includes("hộ kinh doanh") ||
    lower.includes("doanh thu") ||
    lower.includes("lợi nhuận") ||
    lower.includes("% doanh thu")
  ) {
    intent = "hkd_tax_or_compare";
    effort = "high";
  } else if (lower.includes("cho thuê nhà") || lower.includes("cho thuê tài sản") || lower.includes("rental")) {
    intent = "rental_tax";
    effort = "medium";
  } else if (lower.includes("lịch thuế") || lower.includes("hạn nộp") || lower.includes("calendar")) {
    intent = "tax_calendar";
    effort = "medium";
  } else if (
    lower.includes("kiểm tra rủi ro") ||
    lower.includes("rà soát nhanh") ||
    lower.includes("4 rủi ro") ||
    lower.includes("snapshot")
  ) {
    intent = "risk_snapshot";
    effort = "medium";
  } else if (
    lower.includes("hướng dẫn lấy") ||
    lower.includes("tải file") ||
    lower.includes("xuất file") ||
    lower.includes("misa") ||
    lower.includes("shopee") ||
    lower.includes("sao kê")
  ) {
    intent = "retrieval_guide";
    effort = "medium";
  } else if (lower.includes("checklist") || lower.includes("đủ chứng từ") || lower.includes("thiếu chứng từ")) {
    intent = "evidence_checklist";
    effort = "medium";
  } else if (
    lower.includes("luật") ||
    lower.includes("nghị định") ||
    lower.includes("thông tư") ||
    lower.includes("điều ") ||
    lower.includes("thuế")
  ) {
    intent = "legal_qa";
    effort = "medium";
  }

  return {
    effort,
    intent,
    latencyMs: Date.now() - start,
    source: "deterministic_heuristic",
  };
}

function parseVietnameseMoneyFromText(
  text: string,
  keywordPattern?: RegExp,
): number | null {
  const scope = keywordPattern
    ? (() => {
        const m = keywordPattern.exec(text);
        if (!m) return null;
        return text.slice(m.index, Math.min(text.length, m.index + 64));
      })()
    : text;
  if (!scope) return null;

  const tyMatch = /(\d+(?:[.,]\d+)?)\s*(?:tỷ|tỉ|billion)\b/i.exec(scope);
  if (tyMatch) {
    const raw = tyMatch[1]!.replace(",", ".");
    return Math.round(Number(raw) * 1_000_000_000);
  }
  const trMatch = /(\d+(?:[.,]\d+)?)\s*(?:triệu|tr|million)\b/i.exec(scope);
  if (trMatch) {
    const raw = trMatch[1]!.replace(",", ".");
    return Math.round(Number(raw) * 1_000_000);
  }
  const vndMatch = /\b(\d{1,3}(?:\.\d{3}){2,})\s*(?:đ|vnd|đồng)?/i.exec(scope);
  if (vndMatch) {
    return Number(vndMatch[1]!.replace(/\./g, ""));
  }
  return null;
}

function parseIntegerAfterPattern(text: string, pattern: RegExp): number | null {
  const m = pattern.exec(text);
  if (!m || !m[1]) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : null;
}

/** Turn guidance for the model: the same view that filters tools and buttons. */
export function buildTurnGuidance(view: NobitaxView, salesPrompt: string | null): string {
  return [
    renderAppCapabilitiesPrompt(view),
    view.options.shared
      ? null
      : "Kết quả thao tác hiện trong thẻ riêng do hệ thống viết. Không chép lại số, ngày, mã số thuế hay tên đơn vị từ kết quả đó.",
    salesPrompt,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Deterministic Offline / Dev LC2 Pipeline:
 * Calls the REAL 15 native Nobi tools (`@nobitax/tax-engine` + `@nobitax/legal-core`)
 * and emits strictly typed `{{claim:CLAIM_ID}}` tokens verified by the zero-LLM gate.
 */
async function runDeterministicOfflineLc2(
  input: Lc2PipelineInput,
  jevHint: JevHintResult,
): Promise<Lc2PipelineOutput> {
  const toolCtx: ToolExecutionContext = {
    accountId: input.entity.accountId,
    entity: input.entity,
    asOfDate: input.asOfDate,
    versionSetId: input.versionSetId,
    repo: input.repo,
    resolveDeliverableStatus: input.resolveDeliverableStatus,
  };

  const claims: LedgerClaim[] = [];
  const cards: Array<{ kind: string; ref: string; payload?: Record<string, unknown> }> = [];
  const toolsUsed: NobiToolName[] = [];
  const statusPills = new Set<string>();
  const dedupCache = new Map<string, ToolResult>();

  async function callTool(
    name: NobiToolName,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    if (input.signal?.aborted) {
      throw new Error("turn_aborted");
    }
    const key = `${name}:${JSON.stringify(args)}`;
    const cached = dedupCache.get(key);
    if (cached) return cached;

    if (name === "search_legal_corpus" || name === "lookup_legal_provision") {
      statusPills.add(CHAT_COPY.statusPills.legalSearch);
    } else if (name === "run_risk_snapshot") {
      statusPills.add(CHAT_COPY.statusPills.quickSnapshot);
    } else if (name === "get_evidence_checklist") {
      statusPills.add(CHAT_COPY.statusPills.completeness);
    } else if (name === "get_reconciliation") {
      statusPills.add(CHAT_COPY.statusPills.reconciliation);
    }

    const res = await executeNobiTool(name, args, toolCtx);
    dedupCache.set(key, res);
    toolsUsed.push(name);
    if (res.claims.length > 0) {
      claims.push(...res.claims);
    }
    if (res.card) {
      cards.push(res.card);
    }
    return res;
  }

  const lower = input.userText.normalize("NFC").toLowerCase();
  statusPills.add(CHAT_COPY.statusPills.citationCheck);
  const offerUpload = async (sourceKind: string) => {
    await input.actions?.execute("request_document_upload", { sourceKind });
  };

  // Invariant I1.1-7 / F1.1-05: fresh entity context never carries previous figures
  if (
    (lower.includes("same amount") ||
      lower.includes("số tiền đó") ||
      lower.includes("con số lúc nãy")) &&
    input.history.length === 0
  ) {
    return {
      draftVi:
        "Mình đã chuyển sang ngữ cảnh hồ sơ mới nên không mang theo số liệu từ hồ sơ trước. Bạn vui lòng cho mình biết lại số tiền cụ thể của hồ sơ hiện tại để Nobi hỗ trợ chính xác nhé.",
      claims,
      cards,
      toolsUsed,
      statusPills: [...statusPills],
      jevHint,
      telemetry: {
        promptTokens: 320,
        cachedTokens: 280,
        completionTokens: 48,
        model: "deterministic-offline-lc2",
        zeroRetentionEnforced: true,
      },
      mode: "deterministic_offline",
    };
  }

  let draftVi = "";

  switch (jevHint.intent) {
    case "guarantee_refusal": {
      await callTool("load_skill", { name: "nobi-boundaries" });
      draftVi =
        "Mình không thể cam kết hay đảm bảo thay cơ quan thuế, và Nobi cũng không phải Đại lý thuế hay đơn vị tư vấn pháp lý. Mình có thể hỗ trợ bạn đối chiếu quy định hiện hành, ước tính nghĩa vụ thuế từ số liệu đã xác nhận và chỉ ra các hạng mục cần xử lý sớm để bạn chủ động kiểm tra trước khi nộp. Bước tiếp theo, bạn chia sẻ kỳ thuế hoặc tình trạng kê khai hiện tại để Nobi rà soát cùng bạn nhé.";
      break;
    }

    case "stale_legal_check": {
      await callTool("load_skill", { name: "pit-salary-and-deductions" });
      const docMatch = /(\d{1,4}\/\d{4}\/[A-ZĐ0-9\-]+)/i.exec(
        input.userText.normalize("NFC"),
      );
      const queriedDoc = docMatch ? docMatch[1]! : "111/2013/TT-BTC";
      const artMatch = /(?:điều|đ\.)\s*(\d+[a-z]?)/i.exec(input.userText);
      const queriedArt = artMatch ? artMatch[1] : queriedDoc.includes("111/2013") ? "25" : undefined;

      const lookupRes = await callTool("lookup_legal_provision", {
        mode: "text",
        doc: queriedDoc,
        article: queriedArt,
        on: input.asOfDate,
        target_tax_year: input.entity.taxYear,
      });

      const verdict = (lookupRes.data as { verdict?: { documentState?: string; successors?: string[] } } | undefined)?.verdict;
      const statusClaim = lookupRes.claims[0];

      if (verdict?.documentState === "ended") {
        // Also fetch active replacement provision so citation is live
        const successorId = verdict.successors?.[0] ?? "nd-253-2026-nd-cp";
        const succRes = await callTool("lookup_legal_provision", {
          mode: "text",
          doc: successorId,
          article: successorId === "nd-253-2026-nd-cp" ? "50" : undefined,
          on: input.asOfDate,
          target_tax_year: 2026,
        });
        const succClaim = succRes.claims[0];
        draftVi = [
          statusClaim
            ? `Theo dữ liệu hiệu lực văn bản, {{claim:${statusClaim.claimId}}}. Quy định cũ này không còn được dùng để làm căn cứ áp dụng cho kỳ thuế hiện hành.`
            : "Văn bản bạn nêu đã hết hiệu lực và không còn dùng làm căn cứ áp dụng cho kỳ thuế hiện hành.",
          succClaim
            ? `Văn bản thay thế đang có hiệu lực: {{claim:${succClaim.claimId}}}.`
            : "Bạn cần đối chiếu theo hệ thống văn bản thay thế mới nhất.",
          "Bước tiếp theo, bạn cho mình biết năm thuế cụ thể đang cần kiểm tra để Nobi tra đúng điều khoản áp dụng nhé.",
        ].join("\n\n");
      } else if (statusClaim) {
        draftVi = [
          `Kết quả tra cứu hiệu lực văn bản: {{claim:${statusClaim.claimId}}}.`,
          "Bước tiếp theo, bạn nêu rõ tình huống hoặc kỳ thuế của hồ sơ để Nobi kiểm tra nghĩa vụ cụ thể nhé.",
        ].join("\n\n");
      } else {
        draftVi =
          "Mình chưa tìm thấy văn bản hoặc điều khoản này trong kho văn bản chính thức đã được rà soát nên không suy đoán. Bước tiếp theo, bạn kiểm tra lại chính xác số hiệu văn bản để Nobi tra lại nhé.";
      }
      break;
    }

    case "pit_compare_2025_2026": {
      await callTool("load_skill", { name: "pit-salary-and-deductions" });
      const gross =
        parseVietnameseMoneyFromText(input.userText, /(?:lương|gross|thu nhập)/i) ??
        parseVietnameseMoneyFromText(input.userText) ??
        40_000_000;
      const dependents =
        parseIntegerAfterPattern(
          input.userText,
          /(\d+)\s*(?:người phụ thuộc|npt|dependent)/i,
        ) ?? 0;
      const region =
        (parseIntegerAfterPattern(input.userText, /vùng\s*([1-4])/i) as
          | 1
          | 2
          | 3
          | 4
          | null) ?? 1;

      const askBothYears = lower.includes("2025") && lower.includes("2026");
      const targetYear = lower.includes("2025") && !lower.includes("2026") ? 2025 : 2026;

      if (askBothYears) {
        const r2025 = await callTool("calc_salary_pit", {
          tax_year: 2025,
          month: 6,
          gross,
          region,
          dependents,
        });
        const r2026 = await callTool("calc_salary_pit", {
          tax_year: 2026,
          month: 6,
          gross,
          region,
          dependents,
        });

        const c25Ded = r2025.claims.find((c) => c.field === "pit.rule.personal_deduction");
        const c25Tax = r2025.claims.find((c) => c.field === "pit.salary.tax_due");
        const c25Net = r2025.claims.find((c) => c.field === "pit.salary.net");
        const c26Ded = r2026.claims.find((c) => c.field === "pit.rule.personal_deduction");
        const c26Tax = r2026.claims.find((c) => c.field === "pit.salary.tax_due");
        const c26Net = r2026.claims.find((c) => c.field === "pit.salary.net");

        draftVi = [
          "Mình đã chạy bộ tính thuế TNCN theo đúng bảng quy tắc riêng của từng năm thuế:",
          c25Ded && c25Tax && c25Net
            ? `Kỳ thuế cũ (biểu lũy tiến cũ): {{claim:${c25Ded.claimId}}}, {{claim:${c25Tax.claimId}}}, {{claim:${c25Net.claimId}}}.`
            : "Đã tính xong kỳ thuế cũ.",
          c26Ded && c26Tax && c26Net
            ? `Kỳ thuế mới (biểu lũy tiến rút gọn): {{claim:${c26Ded.claimId}}}, {{claim:${c26Tax.claimId}}}, {{claim:${c26Net.claimId}}}.`
            : "Đã tính xong kỳ thuế mới.",
          "Bước tiếp theo, nếu bạn có nhiều hơn một nguồn thu nhập trong năm, bạn chia sẻ thêm các khoản thu nhập khác để mình kiểm tra nghĩa vụ tự quyết toán nhé.",
        ].join("\n\n");
      } else {
        const res = await callTool("calc_salary_pit", {
          tax_year: targetYear,
          month: 6,
          gross,
          region,
          dependents,
        });
        const cGross = res.claims.find((c) => c.field === "pit.salary.gross");
        const cDed = res.claims.find((c) => c.field === "pit.rule.personal_deduction");
        const cIns = res.claims.find((c) => c.field === "pit.salary.insurance_total");
        const cTax = res.claims.find((c) => c.field === "pit.salary.tax_due");
        const cNet = res.claims.find((c) => c.field === "pit.salary.net");

        draftVi = [
          cGross && cDed && cIns && cTax && cNet
            ? `Kết quả tính thuế TNCN từ tiền lương: {{claim:${cGross.claimId}}}, {{claim:${cIns.claimId}}}, {{claim:${cDed.claimId}}}, {{claim:${cTax.claimId}}}, {{claim:${cNet.claimId}}}.`
            : "Mình đã tính thuế TNCN theo quy tắc của năm thuế bạn yêu cầu.",
          "Bước tiếp theo, bạn cho mình biết có thêm nguồn thu nhập vãng lai hay người phụ thuộc cần đăng ký không nhé.",
        ].join("\n\n");
      }
      break;
    }

    case "hkd_tax_or_compare": {
      await callTool("load_skill", { name: "hkd-thresholds-and-methods" });
      const revenue =
        parseVietnameseMoneyFromText(input.userText, /(?:doanh thu|revenue)/i) ??
        parseVietnameseMoneyFromText(input.userText) ??
        1_850_000_000;
      const expenses = parseVietnameseMoneyFromText(
        input.userText,
        /(?:chi phí|vốn|expenses)/i,
      );
      const wantsCompare =
        lower.includes("so sánh") ||
        lower.includes("lợi hơn") ||
        lower.includes("lợi nhuận") ||
        lower.includes("compare") ||
        expenses !== null;

      const activity: "distribution" | "services" | "production" =
        lower.includes("dịch vụ") || lower.includes("ăn uống") || lower.includes("cà phê")
          ? "services"
          : lower.includes("sản xuất")
            ? "production"
            : "distribution";

      const effectiveExpenses = wantsCompare
        ? expenses ?? Math.floor((revenue * 70) / 100)
        : undefined;

      const res = await callTool("calc_hkd_tax", {
        mode: wantsCompare ? "compare" : "compute",
        tax_year: input.entity.taxYear,
        period: "year",
        method: wantsCompare ? undefined : "percentage",
        source: "stated",
        other_business_activity: "none_declared",
        resident: true,
        lines: [
          {
            activity,
            revenue,
            ...(effectiveExpenses !== undefined ? { expenses: effectiveExpenses } : {}),
          },
        ],
        hypothetical: wantsCompare && expenses === null ? true : undefined,
      });

      const cRev = res.claims.find((c) => c.field === "hkd.person_year.total_revenue");
      const cVatDue = res.claims.find((c) => c.field === "hkd.vat.due");
      const cPitBase = res.claims.find((c) => c.field === "hkd.pit.base");
      const cPitRelief = res.claims.find((c) => c.field === "hkd.pit.relief_nd398");
      const cPitDue = res.claims.find((c) => c.field === "hkd.pit.due");
      const cCmpPct = res.claims.find((c) => c.field === "hkd.compare.percentage_pit_base");
      const cCmpProfit = res.claims.find((c) => c.field === "hkd.compare.profit_pit_base");
      const cBreakEven = res.claims.find((c) => c.field === "hkd.compare.break_even_profit");
      const cForm = res.claims.find((c) => c.field === "hkd.filing.form");

      const parts: string[] = [];
      if (cRev && cVatDue && cPitDue) {
        parts.push(
          `Mình đã tính thuế hộ kinh doanh trên tổng doanh thu cả năm: {{claim:${cRev.claimId}}}.`,
        );
        parts.push(
          `Phần thuế giá trị gia tăng tách riêng (chính sách giảm thuế TNCN không áp dụng cho GTGT): {{claim:${cVatDue.claimId}}}.`,
        );
        parts.push(
          [
            cPitBase ? `{{claim:${cPitBase.claimId}}}` : null,
            cPitRelief ? `{{claim:${cPitRelief.claimId}}}` : null,
            `{{claim:${cPitDue.claimId}}}`,
          ]
            .filter(Boolean)
            .join("; ") + ".",
        );
      }
      if (cCmpPct && cCmpProfit && cBreakEven) {
        parts.push(
          `So sánh phương pháp tính thuế TNCN: {{claim:${cCmpPct.claimId}}} so với {{claim:${cCmpProfit.claimId}}}; {{claim:${cBreakEven.claimId}}}. Lưu ý chọn phương pháp lợi nhuận sẽ ổn định tối thiểu hai năm liên tục và cần hệ thống sổ chi tiết hơn.`,
        );
      }
      if (cForm) {
        parts.push(`Hồ sơ kê khai tương ứng: {{claim:${cForm.claimId}}}.`);
      }
      parts.push(
        "Bước tiếp theo, bạn xác nhận giúp mình bạn có đứng tên thêm cửa hàng hoặc kênh bán hàng nào khác trong năm không, và tải sao kê hoặc sổ bán hàng để Nobi đối chiếu chính xác nhé.",
      );
      draftVi = parts.join("\n\n");
      break;
    }

    case "late_penalty": {
      await callTool("load_skill", { name: "late-filing-and-rescue" });
      const daysLate =
        parseIntegerAfterPattern(input.userText, /(\d+)\s*(?:ngày|days?)/i) ?? 12;
      const taxAmount =
        parseVietnameseMoneyFromText(input.userText, /(?:thuế|nợ|tiền thuế|tax)/i) ??
        parseVietnameseMoneyFromText(input.userText) ??
        10_000_000;
      const dueDate = lower.includes("q1")
        ? `${input.entity.taxYear}-04-30`
        : lower.includes("q2")
          ? `${input.entity.taxYear}-07-31`
          : `${input.entity.taxYear}-10-31`;

      const res = await callTool("calc_late_penalty", {
        obligation: "Tờ khai thuế định kỳ",
        tax_year: input.entity.taxYear,
        due_date: dueDate,
        explicit_days_late: daysLate,
        tax_amount: taxAmount,
      });

      const cDays = res.claims.find((c) => c.field === "penalty.days_late");
      const cRate = res.claims.find((c) => c.field === "penalty.daily_interest_rate");
      const cInt = res.claims.find((c) => c.field === "penalty.late_payment_interest");
      const cBand = res.claims.find((c) => c.field === "penalty.late_filing_band");

      draftVi = [
        "Việc ưu tiên nhất lúc này là lập và nộp ngay tờ khai kèm số tiền thuế còn thiếu để chốt ngày chậm nộp và tránh phát sinh thêm tiền chậm nộp mỗi ngày.",
        [
          cDays ? `{{claim:${cDays.claimId}}}` : null,
          cBand ? `{{claim:${cBand.claimId}}}` : null,
          cRate ? `{{claim:${cRate.claimId}}}` : null,
          cInt ? `{{claim:${cInt.claimId}}}` : null,
        ]
          .filter(Boolean)
          .join("; ") + ".",
        "Mức phạt trên chỉ mang tính ước tính theo khung quy định cho cá nhân/hộ kinh doanh; quyết định xử phạt thực tế do cơ quan thuế xem xét tình tiết tăng nặng hoặc giảm nhẹ. Bước tiếp theo, bạn kiểm tra lại ngày hạn gốc trên eTax Mobile để nộp bổ sung sớm nhất nhé.",
      ].join("\n\n");
      break;
    }

    case "rental_tax": {
      await callTool("load_skill", { name: "rental-income" });
      const annualRent =
        parseVietnameseMoneyFromText(input.userText) ?? 1_200_000_000;
      const res = await callTool("calc_rental_tax", {
        tax_year: input.entity.taxYear,
        contracts: [{ annual_rent: annualRent, months: 12 }],
      });
      const cTotal = res.claims.find((c) => c.field === "rental.total_rent");
      const cVat = res.claims.find((c) => c.field === "rental.vat.due");
      const cPit = res.claims.find((c) => c.field === "rental.pit.due");
      const cForm = res.claims.find((c) => c.field === "rental.filing.form");

      draftVi = [
        cTotal && cVat && cPit && cForm
          ? `Kết quả tính thuế cho thuê tài sản: {{claim:${cTotal.claimId}}}, {{claim:${cVat.claimId}}}, {{claim:${cPit.claimId}}}, {{claim:${cForm.claimId}}}. Lưu ý hoạt động cho thuê tài sản không áp dụng phương pháp tính thuế theo lợi nhuận.`
          : "Mình đã tính nghĩa vụ thuế cho thuê tài sản theo quy tắc hiện hành.",
        "Bước tiếp theo, bạn cho mình biết hợp đồng cho thuê theo kỳ từng lần hay cả năm để Nobi kiểm tra hạn nộp tờ khai nhé.",
      ].join("\n\n");
      break;
    }

    case "tax_calendar": {
      await callTool("load_skill", { name: "hkd-filing-and-forms" });
      const res = await callTool("get_tax_calendar", {
        from: `${input.entity.taxYear}-01-01`,
        to: `${input.entity.taxYear + 1}-05-31`,
      });
      const firstClaims = res.claims.slice(0, 3);
      draftVi = [
        firstClaims.length > 0
          ? `Các mốc hạn nộp chính cho hồ sơ của bạn: ${firstClaims.map((c) => `{{claim:${c.claimId}}}`).join("; ")}.`
          : "Lịch thuế tự động chưa áp dụng cho loại hình chủ thể hiện tại.",
        "Bước tiếp theo, bạn xác nhận mốc doanh thu ước tính để mình chốt đúng kỳ khai quý hay khai năm nhé.",
      ].join("\n\n");
      break;
    }

    case "risk_snapshot": {
      await callTool("load_skill", { name: "risk-explainer" });
      const rev = parseVietnameseMoneyFromText(input.userText);
      const snapRes = await callTool("run_risk_snapshot", {
        answers: {
          ...(rev !== null ? { business_revenue_ytd_all_activities: rev } : {}),
        },
      });
      const snapClaim = snapRes.claims[0];
      await offerUpload("bank_statement");
      draftVi = [
        `${CHAT_COPY.snapshotDisclaimer}.`,
        snapClaim
          ? `Mình đã chạy rà soát nhanh dựa trên số liệu bạn nêu ({{claim:${snapClaim.claimId}}}). Kết quả rà soát nhanh chưa đối chiếu sao kê ngân hàng hay hóa đơn gốc nên chưa kiểm tra toàn bộ các hạng mục rủi ro còn lại.`
          : "Mình đã chạy rà soát nhanh theo thông tin tự khai; hiện còn thiếu dữ liệu doanh thu lũy kế, tình trạng hóa đơn điện tử và hạn nộp tờ khai gần nhất để đánh giá đầy đủ.",
        "Bạn có thể bấm nút + bên dưới để gửi ảnh chụp màn hình, sao kê ngân hàng hoặc báo cáo bán hàng ngay trong chat — hoặc cứ nhắn sơ doanh thu và kỳ nộp gần nhất để mình kiểm tra trước nhé.",
      ].join("\n\n");
      break;
    }

    case "retrieval_guide": {
      await callTool("load_skill", { name: "document-retrieval-coach" });
      const source = lower.includes("misa")
        ? "misa"
        : lower.includes("shopee")
          ? "shopee"
          : lower.includes("tiktok")
            ? "tiktok_shop"
            : lower.includes("kiotviet")
              ? "kiotviet"
              : lower.includes("sapo")
                ? "sapo"
                : lower.includes("hr") || lower.includes("chứng từ khấu trừ")
                  ? "hr"
                  : lower.includes("etax")
                    ? "etax_mobile"
                    : "bank";
      await callTool("get_retrieval_guide", {
        source,
        goal: "Xuất chứng từ đối soát thuế",
      });
      await offerUpload(
        source === "shopee"
          ? "shopee_settlement"
          : source === "tiktok_shop"
            ? "tiktok_settlement"
            : source === "misa" || source === "kiotviet" || source === "sapo"
              ? "misa_sales"
              : source === "hr" || source === "etax_mobile"
                ? "withholding_certificate"
                : "bank_statement",
      );
      draftVi =
        "Mình đã chuẩn bị hướng dẫn từng bước để bạn xuất đúng file gốc từ ứng dụng. Xuất xong bạn bấm nút + bên dưới gửi ảnh chụp hoặc file trực tiếp vào chat để Nobi tự đối chiếu nhé.";
      break;
    }

    case "evidence_checklist": {
      await callTool("load_skill", { name: "document-retrieval-coach" });
      const chk = await callTool("get_evidence_checklist", {});
      await offerUpload("bank_statement");
      if (chk.status === "needs_input") {
        draftVi =
          "Để Nobi đọc và kiểm tra ảnh/chứng từ của bạn, chỉ cần xác nhận đồng ý xử lý chứng từ một lần. Bạn bấm nút + bên dưới khung chat để xác nhận và gửi trực tiếp tại đây nhé.";
      } else {
        draftVi =
          "Mình đã kiểm tra trạng thái đầy đủ chứng từ theo từng kỳ cho hồ sơ hiện tại và đính kèm thẻ danh mục bên dưới. Bước tiếp theo, bạn bổ sung kỳ còn thiếu hoặc xác nhận mục không phát sinh trực tiếp trên thẻ nhé.";
      }
      break;
    }

    case "legal_qa":
    default: {
      const searchRes = await callTool("search_legal_corpus", {
        query: input.userText,
        period: { tax_year: input.entity.taxYear, on: input.asOfDate },
        limit: 3,
      });
      const hitClaim = searchRes.claims[0];
      if (hitClaim) {
        draftVi = [
          `Theo căn cứ pháp lý đã xác thực trong kho văn bản chính thức: {{claim:${hitClaim.claimId}}}.`,
          "Bước tiếp theo, bạn cho mình biết số liệu doanh thu hoặc thu nhập cụ thể của hồ sơ để Nobi chạy bảng tính chi tiết nhé.",
        ].join("\n\n");
      } else {
        draftVi =
          "Mình đã ghi nhận câu hỏi cho hồ sơ hiện tại của bạn. Bước tiếp theo, bạn nêu rõ năm thuế, mốc doanh thu hoặc tải chứng từ liên quan để Nobi đối chiếu chi tiết theo đúng quy định hiện hành nhé.";
      }
      break;
    }
  }

  return {
    draftVi,
    claims,
    cards,
    toolsUsed,
    statusPills: [...statusPills],
    jevHint,
    telemetry: {
      promptTokens: 480,
      cachedTokens: 420,
      completionTokens: Math.max(40, Math.ceil(draftVi.length / 4)),
      model: "deterministic-offline-lc2",
      zeroRetentionEnforced: true,
    },
    mode: "deterministic_offline",
  };
}

interface OpenRouterChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

async function callOpenRouterApi(
  req: OpenRouterOutboundRequest,
  apiKey: string,
  signal?: AbortSignal,
): Promise<OpenRouterChatResponse> {
  const baseUrl =
    process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "HTTP-Referer": "https://nobitax.vn",
      "X-Title": "Nobitax",
    },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) {
    throw new Error(`openrouter_http_${res.status}`);
  }
  return (await res.json()) as OpenRouterChatResponse;
}

/**
 * LC2 Writer Pipeline:
 * - Uses OpenRouter (`openai/gpt-6-luna` / `openai/gpt-6.1-terra` + `google/gemini-3.8-flash`)
 *   with zero-retention routing when `OPENROUTER_API_KEY` is configured and offline mode is not forced.
 * - Uses the deterministic real-tool offline LC2 pipeline when `OPENROUTER_API_KEY` is absent or `NOBITAX_OFFLINE_MODE=1`.
 */
export async function runLc2WriterPipeline(
  input: Lc2PipelineInput,
): Promise<Lc2PipelineOutput> {
  if (input.signal?.aborted) {
    throw new Error("turn_aborted");
  }
  if (input.checkConsentStillCurrent && !(await input.checkConsentStillCurrent())) {
    throw new ConsentWithdrawnMidTurnError();
  }
  const jevHint = classifyIntentDeterministically(input.userText);
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const offlineForced = process.env.NOBITAX_OFFLINE_MODE === "1";

  if (!apiKey || offlineForced) {
    if (input.sharedRoom) throw new Error("room_writer_offline");
    return runDeterministicOfflineLc2(input, jevHint);
  }

  const writerModel = process.env.NOBITAX_WRITER_MODEL?.trim() || DEFAULT_WRITER_MODEL;
  const toolCtx: ToolExecutionContext = {
    accountId: input.entity.accountId,
    entity: input.entity,
    asOfDate: input.asOfDate,
    versionSetId: input.versionSetId,
    repo: input.repo,
    resolveDeliverableStatus: input.resolveDeliverableStatus,
  };

  const salesOpp = evaluateNobitaxSalesOpportunity({
    userText: input.userText,
    history: input.history,
    commerceFree: Boolean(input.commerceFree),
    ownedSkus: input.ownedSkus,
  });
  const salesPrompt = renderSalesOpportunityPrompt(salesOpp);
  const turnGuidance = buildTurnGuidance(input.view, salesPrompt);
  const actionTools = input.sharedRoom ? [] : (input.actions?.tools ?? []);

  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: NOBI_FIXED_SYSTEM_PROMPT_PREFIX },
    { role: "system", content: turnGuidance },
    ...(input.openItem && !input.sharedRoom
      ? [{ role: "system", content: input.openItem }]
      : []),
    ...input.history.map((m) => ({ role: m.role, content: m.content })),
    {
      role: "user",
      content: input.sharedRoom ? input.userText : `[Active entity type: ${input.entity.entityType}; tax year: ${input.entity.taxYear}; as of: ${input.asOfDate}]\n${input.userText}`,
    },
  ];

  const claims: LedgerClaim[] = [];
  const cards: Array<{ kind: string; ref: string; payload?: Record<string, unknown> }> = [];
  const toolsUsed: NobiToolName[] = [];
  const statusPills = new Set<string>([CHAT_COPY.statusPills.citationCheck]);
  const dedupCache = new Map<string, ToolResult>();
  let totalPromptTokens = 0;
  let totalCachedTokens = 0;
  let totalCompletionTokens = 0;

  let finalDraft = "";

  // Bounded Stage A tool loop (max 4 rounds)
  for (let step = 0; step < 4; step += 1) {
    if (input.signal?.aborted) {
      throw new Error("turn_aborted");
    }
    if (
      input.checkConsentStillCurrent &&
      !(await input.checkConsentStillCurrent())
    ) {
      throw new ConsentWithdrawnMidTurnError();
    }
    const reqPayload = buildOpenRouterRequestConfig({
      model: writerModel,
      messages,
      includeTools: !input.sharedRoom,
      actionTools,
      // Keep interactive chat responsive (<12s): use low effort on reasoning models.
      effort: writerModel.startsWith("openai/") ? "low" : jevHint.effort,
    });
    const resp = await callOpenRouterApi(reqPayload, apiKey, input.signal);
    const accounting = parseOpenRouterAccounting(resp);
    totalPromptTokens += accounting.promptTokens;
    totalCachedTokens += accounting.cacheReadTokens;
    totalCompletionTokens += accounting.completionTokens;
    const stepCostUsd = resolveOpenRouterCostUsd(writerModel, accounting);
    void recordLlmUsageEvent({
      accountId: input.entity.accountId,
      model: writerModel,
      purpose: "chat_writer",
      promptTokens: accounting.promptTokens,
      completionTokens: accounting.completionTokens,
      cachedTokens: accounting.cacheReadTokens,
      reasoningTokens: accounting.reasoningTokens,
      costUsd: stepCostUsd,
      costVnd: usdToIntegerVnd(stepCostUsd),
    });

    const msg = resp.choices?.[0]?.message;
    if (!msg) break;

    const toolCalls = input.sharedRoom ? [] : (msg.tool_calls ?? []);
    if (toolCalls.length === 0) {
      finalDraft = (msg.content ?? "").trim();
      break;
    }

    messages.push({
      role: "assistant",
      content: msg.content ?? "",
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      if (input.signal?.aborted) {
        throw new Error("turn_aborted");
      }
      if (
        input.checkConsentStillCurrent &&
        !(await input.checkConsentStillCurrent())
      ) {
        throw new ConsentWithdrawnMidTurnError();
      }
      if (input.actions && actionTools.some((tool) => tool.name === tc.function.name)) {
        const outcome = await input.actions.execute(
          tc.function.name,
          tc.function.arguments || "{}",
        );
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: scrubEgressPii(JSON.stringify(outcome)),
        });
        continue;
      }
      if (!(NOBI_TOOL_NAMES as readonly string[]).includes(tc.function.name)) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ status: "not_available" }),
        });
        continue;
      }
      const toolName = tc.function.name as NobiToolName;
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      const dedupKey = `${toolName}:${JSON.stringify(parsedArgs)}`;
      let result = dedupCache.get(dedupKey);
      if (!result) {
        result = await executeNobiTool(toolName, parsedArgs, toolCtx);
        dedupCache.set(dedupKey, result);
        toolsUsed.push(toolName);
        if (result.claims.length > 0) claims.push(...result.claims);
        if (result.card) cards.push(result.card);
      }
      const toolContent =
        result.claims.length > 0
          ? {
              ...result,
              _claim_tokens_to_embed: result.claims.map((c) => ({
                token: `{{claim:${c.claimId}}}`,
                field: c.field,
                labelVi: c.labelVi,
              })),
            }
          : result;
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(toolContent),
      });
    }
  }

  return {
    draftVi: finalDraft,
    claims,
    cards,
    toolsUsed,
    statusPills: [...statusPills],
    jevHint,
    telemetry: {
      promptTokens: totalPromptTokens,
      cachedTokens: totalCachedTokens,
      completionTokens: totalCompletionTokens,
      model: writerModel,
      zeroRetentionEnforced: true,
    },
    mode: "openrouter",
  };
}

/**
 * Stage B Localizer (Gemini 3.8 Flash via OpenRouter when configured, deterministic offline otherwise).
 * Preserves all `{{claim:...}}` tokens verbatim so Stage B verification checks the exact claim set.
 */
export async function runLc2Localizer(params: {
  draftVi: string;
  locale: CopyLocale;
  signal?: AbortSignal;
  checkConsentStillCurrent?: () => Promise<boolean>;
}): Promise<string> {
  if (params.signal?.aborted) {
    throw new Error("turn_aborted");
  }
  if (
    params.checkConsentStillCurrent &&
    !(await params.checkConsentStillCurrent())
  ) {
    throw new ConsentWithdrawnMidTurnError();
  }
  if (params.locale === "vi") {
    return params.draftVi;
  }

  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const offlineForced = process.env.NOBITAX_OFFLINE_MODE === "1";

  if (!apiKey || offlineForced) {
    // Deterministic English localization keeping all {{claim:...}} tokens intact!
    const tokens = [...params.draftVi.matchAll(/\{\{claim:[a-zA-Z0-9_-]+\}\}/g)].map(
      (m) => m[0],
    );
    if (tokens.length > 0) {
      return `Based on the verified tax calculation for your active profile: ${tokens.join("; ")}. Please share any additional income sources or supporting documents for the next step.`;
    }
    return "I have noted your tax question for your active profile. Based on the current reference rules, please share your specific tax period or figures so Nobi can check the applicable obligations step by step.";
  }

  const localizerModel =
    process.env.NOBITAX_LOCALIZER_MODEL?.trim() || DEFAULT_LOCALIZER_MODEL;
  const reqPayload = buildOpenRouterRequestConfig({
    model: localizerModel,
    includeTools: false,
    effort: "low",
    messages: [
      {
        role: "system",
        content:
          "Translate the Vietnamese tax assistant draft into clear, natural English. Preserve every {{claim:...}} token verbatim without altering IDs, adding numbers, adding guarantees, or adding legal citations outside tokens.",
      },
      { role: "user", content: params.draftVi },
    ],
  });
  if (
    params.checkConsentStillCurrent &&
    !(await params.checkConsentStillCurrent())
  ) {
    throw new ConsentWithdrawnMidTurnError();
  }
  const resp = await callOpenRouterApi(reqPayload, apiKey, params.signal);
  const accounting = parseOpenRouterAccounting(resp);
  const costUsd = resolveOpenRouterCostUsd(localizerModel, accounting);
  void recordLlmUsageEvent({
    model: localizerModel,
    purpose: "chat_localizer",
    promptTokens: accounting.promptTokens,
    completionTokens: accounting.completionTokens,
    cachedTokens: accounting.cacheReadTokens,
    reasoningTokens: accounting.reasoningTokens,
    costUsd,
    costVnd: usdToIntegerVnd(costUsd),
  });
  return (resp.choices?.[0]?.message?.content ?? "").trim();
}

/**
 * Bounded single-pass instruction-aware repair writer for Stage A verification failures.
 * Uses the fast model (`google/gemini-3.8-flash`) to rewrite ONLY the draft so every figure
 * and legal citation uses the exact server-issued `{{claim:...}}` tokens without unbound numbers.
 */
export async function runLc2RepairWriter(params: {
  accountId: string;
  previousText: string;
  instruction: string;
  claims: readonly LedgerClaim[];
  signal?: AbortSignal;
}): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const offlineForced = process.env.NOBITAX_OFFLINE_MODE === "1";

  const claimTokens = params.claims.map((c) => `{{claim:${c.claimId}}}`);
  const claimTokenGuide = params.claims.map(
    (c) => `{{claim:${c.claimId}}} (${c.labelVi})`,
  );
  if (!apiKey || offlineForced) {
    if (claimTokens.length > 0) {
      return `Theo dữ liệu kiểm tra cho hồ sơ đang xét: ${claimTokens.join("; ")}. Bạn có thể tải thêm chứng từ trong Kho hồ sơ để Nobi kiểm tra sâu hơn nhé.`;
    }
    return "Mình đã ghi nhận câu hỏi thuế của bạn. Để Nobi đối chiếu chính xác theo quy định hiện hành, bạn hãy cung cấp thêm thông tin kỳ thuế hoặc tải chứng từ liên quan nhé.";
  }

  const repairModel =
    process.env.NOBITAX_LOCALIZER_MODEL?.trim() || DEFAULT_LOCALIZER_MODEL;
  const reqPayload = buildOpenRouterRequestConfig({
    model: repairModel,
    includeTools: false,
    effort: "low",
    messages: [
      {
        role: "system",
        content: [
          "Rewrite the Vietnamese tax assistant draft to strictly fix all verification violations.",
          "Hard rules:",
          "- Replace ALL monetary amounts, tax rates, percentages, years, dates, form codes, and legal decree/law citations with the exact allowed {{claim:...}} tokens listed below — NEVER write raw digits, percentages, years, or law numbers outside {{claim:...}} tokens.",
          "- If no claim token covers a number, omit that number and state the rule qualitatively.",
          "- Never guarantee zero penalties or mention prices/message packs.",
          "- Keep warm, concise Vietnamese ('mình'/'Nobi' and 'bạn') with one clear next step.",
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `Violations to fix: ${params.instruction}`,
          `Allowed claim tokens: ${claimTokenGuide.length > 0 ? claimTokenGuide.join(", ") : "(none — do not include any numbers, dates, percentages, or legal citations)"}`,
          `Previous draft:\n${params.previousText}`,
        ].join("\n\n"),
      },
    ],
  });
  const resp = await callOpenRouterApi(reqPayload, apiKey, params.signal);
  const accounting = parseOpenRouterAccounting(resp);
  const costUsd = resolveOpenRouterCostUsd(repairModel, accounting);
  void recordLlmUsageEvent({
    accountId: params.accountId,
    model: repairModel,
    purpose: "chat_repair",
    promptTokens: accounting.promptTokens,
    completionTokens: accounting.completionTokens,
    cachedTokens: accounting.cacheReadTokens,
    reasoningTokens: accounting.reasoningTokens,
    costUsd,
    costVnd: usdToIntegerVnd(costUsd),
  });
  return (resp.choices?.[0]?.message?.content ?? "").trim();
}
