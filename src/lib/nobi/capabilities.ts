import { createHash } from "node:crypto";
import type { CivilDate } from "@nobitax/legal-core";
import {
  defineAppCapabilities,
  resolveCapabilityView,
  type ActionExecutionContext,
  type ActionInputSchema,
  type ActionOutcome,
  type AppActionDefinition,
  type AppCapabilities,
  type AppScreenDefinition,
  type CapabilityView,
  type CapabilityViewOptions,
  type JsonObject,
  type Localized,
} from "@anka-ventures/expert-runtime/actions";
import {
  getConsentSnapshot,
  recordSingleBaselinePurposeChange,
} from "@/lib/consent/service";
import { formatScopeKey, type NobitaxRepository, type TaxEntityRecord } from "@/lib/db";
import { openPrivacyRequest } from "@/lib/privacy/rights";
import {
  BUSINESS_LOOKUP_IS_TEST_DATA,
  isBusinessLookupEnabled,
  lookupBusinessTaxId,
} from "./business-lookup";
import { hydrateDeclaredFacts, saveDeclaredFact, type DeclaredFactRecord } from "./state";

/** What the server gives an action handler. None of it comes from the model. */
export interface NobitaxActionHost {
  readonly repo: NobitaxRepository;
  /** The tax profile this turn, or this confirmation, is bound to. */
  readonly entity: TaxEntityRecord;
  readonly legalDataAsOf: CivilDate;
  /** Enterprise tax codes the user typed in this message. The model only sees them masked. */
  readonly typedTaxCodes: readonly string[];
  readonly surface: string;
  readonly sessionRef: string | null;
  readonly isCurrent: () => Promise<boolean>;
}

export function entityScopeKey(entity: TaxEntityRecord): string {
  return formatScopeKey({
    accountId: entity.accountId,
    taxpayerKey: entity.taxpayerKey,
    entityId: entity.id,
    taxPeriod: String(entity.taxYear),
    revision: entity.entityRevision,
  });
}

/** Ties a stored change to the confirmation that caused it, without storing the id. */
export function proposalReference(proposalId: string): string {
  return createHash("sha256").update(`proposal:${proposalId}`).digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

export const PACKAGE_SKUS = ["risk_audit", "filing_pack", "tax_rescue"] as const;

const SCREENS: readonly AppScreenDefinition[] = [
  {
    id: "chat",
    path: "/chat",
    label: "Chat với Nobi",
    description:
      "Trò chuyện hỏi đáp luật thuế, bấm nút `+` bên trái ô nhập để tải ảnh/chứng từ hoặc tra cứu MST công khai.",
    whenToSuggest: "Người dùng muốn hỏi tiếp hoặc tải nhanh ảnh/file chứng từ trong phiên chat.",
    localized: { en: { label: "Chat with Nobi" } },
  },
  {
    id: "vault",
    path: "/kho-ho-so",
    atumRouteId: "vault",
    label: "Kho hồ sơ",
    description:
      "Quản lý hồ sơ thuế theo từng chủ thể, xem tiến độ chứng từ bắt buộc và tải lại các báo cáo/bộ hồ sơ đã tạo.",
    whenToSuggest:
      "Người dùng muốn xem tài liệu đã tải lên, kiểm tra tiến độ hồ sơ, hoặc mở lại báo cáo đã tạo.",
    howTo: ["Mở Kho hồ sơ.", "Chọn báo cáo hoặc chứng từ cần xem."],
    localized: { en: { label: "Document vault" } },
  },
  {
    id: "upload",
    path: "/tai-lieu",
    label: "Bổ sung & xác nhận chứng từ",
    description:
      "Tải sao kê ngân hàng, báo cáo sàn Shopee/TikTok, MISA, XML hóa đơn, xác nhận số liệu mờ [?] hoặc khai kỳ không phát sinh.",
    whenToSuggest:
      "Người dùng cần bổ sung chứng từ chi tiết hoặc xác nhận ô [?] / kỳ không phát sinh.",
    howTo: [
      "Mở trang Bổ sung & xác nhận chứng từ.",
      "Chọn loại chứng từ và kỳ.",
      "Chọn file rồi kiểm tra lại số liệu Nobi đọc được.",
    ],
    localized: { en: { label: "Add and check documents" } },
  },
  {
    id: "risk",
    path: "/rui-ro",
    atumRouteId: "risk",
    label: "Kiểm tra nhanh 4 mốc rủi ro",
    description: "Rà soát miễn phí 4 dấu hiệu rủi ro chính từ thông tin tự khai.",
    whenToSuggest: "Người dùng muốn tự kiểm tra nhanh trước khi tải chứng từ.",
    howTo: ["Mở trang Kiểm tra rủi ro.", "Trả lời các câu hỏi tự khai.", "Bấm từng mục để đọc giải thích."],
    localized: { en: { label: "Quick risk check" } },
  },
  {
    id: "offers",
    path: "/goi-ho-so",
    query: { product: [...PACKAGE_SKUS] },
    label: "Gói dịch vụ (Rà soát rủi ro, Bộ hồ sơ khai thuế, Gỡ rối tồn đọng)",
    description:
      "Xem mẫu thật, điền sẵn thông tin hành chính tờ khai và đặt tạo bộ báo cáo chuyên sâu có kèm tin nhắn Nobi.",
    whenToSuggest:
      "Người dùng muốn báo cáo kiểm tra 14 hạng mục, bộ Excel/tờ khai sẵn nộp, hoặc hồ sơ giải trình tồn đọng.",
    commerceOnly: true,
    localized: { en: { label: "Service packages" } },
  },
  {
    id: "topup",
    path: "/nap-tin-nhan",
    label: "Nạp tin nhắn",
    description: "Mở khóa nhanh hoặc nạp thêm gói tin nhắn để tiếp tục hỏi Nobi.",
    whenToSuggest: "Người dùng hỏi cách mua thêm lượt chat với Nobi.",
    commerceOnly: true,
    localized: { en: { label: "Top up messages" } },
  },
  {
    id: "profile",
    path: "/profile",
    atumRouteId: "account",
    label: "Tài khoản & Hồ sơ thuế",
    description:
      "Chuyển đổi hoặc thêm hồ sơ thuế mới, đổi giao diện chat sáng/tối, lấy link Mời bạn bè.",
    whenToSuggest:
      "Người dùng muốn thêm chủ thể thuế mới, mời bạn bè nhận tin thưởng, hoặc đổi chế độ tối.",
    howTo: ["Mở Tài khoản & Hồ sơ thuế.", "Chọn hồ sơ cần dùng, hoặc bấm thêm hồ sơ mới."],
    localized: { en: { label: "Account and tax profiles" } },
  },
  {
    id: "privacy",
    path: "/profile/privacy",
    atumRouteId: "settings",
    label: "Quyền riêng tư & Dữ liệu cá nhân",
    description:
      "Bật/tắt ghi nhớ dài hạn, nhắc hạn nộp thuế, xuất toàn bộ dữ liệu hoặc yêu cầu xóa dữ liệu.",
    whenToSuggest:
      "Người dùng hỏi về bảo mật, đồng thuận PDPD, xuất dữ liệu hoặc xóa tài khoản.",
    howTo: ["Mở Quyền riêng tư & Dữ liệu cá nhân.", "Bật hoặc tắt từng mục, hoặc gửi yêu cầu xuất/xóa dữ liệu."],
    localized: { en: { label: "Privacy and personal data" } },
  },
  {
    id: "atum",
    path: "/atum/lien-ket",
    label: "Kết nối Atum",
    description: "Liên kết hoặc ngắt kết nối tài khoản Nobitax với ứng dụng Atum.",
    whenToSuggest: "Người dùng hỏi cách đồng bộ hoặc dùng Nobi trên Atum.",
    localized: { en: { label: "Connect Atum" } },
  },
];

const SUPPORT_POLICY =
  "Hỗ trợ người dùng trực tiếp ngay trong cuộc trò chuyện. Không hướng sang hotline, Zalo hay email hỗ trợ ngoài ứng dụng.";

// ---------------------------------------------------------------------------
// Declared facts
// ---------------------------------------------------------------------------

const YES_NO: Readonly<Record<string, Localized>> = {
  true: { vi: "Có", en: "Yes" },
  false: { vi: "Không", en: "No" },
};

interface DeclarableFact {
  readonly label: Localized;
  readonly values: Readonly<Record<string, Localized>>;
}

/** The eight facts only the user can know, each with its closed list of values. */
export const DECLARABLE_FACTS: Readonly<Record<string, DeclarableFact>> = {
  tax_registered: { label: { vi: "Đã đăng ký thuế", en: "Registered for tax" }, values: YES_NO },
  return_filed: { label: { vi: "Đã nộp tờ khai", en: "Return filed" }, values: YES_NO },
  method_chosen: {
    label: { vi: "Phương pháp tính thuế", en: "Tax method" },
    values: {
      percentage: { vi: "Tỷ lệ trên doanh thu", en: "Percentage of revenue" },
      profit: { vi: "Theo lợi nhuận", en: "On profit" },
      exempt: { vi: "Thuộc diện miễn", en: "Exempt" },
    },
  },
  einvoice_registered: {
    label: { vi: "Đã đăng ký hóa đơn điện tử", en: "Registered for e-invoices" },
    values: YES_NO,
  },
  bank_accounts_notified: {
    label: { vi: "Đã thông báo tài khoản ngân hàng", en: "Bank accounts notified" },
    values: YES_NO,
  },
  dependents_registered: {
    label: { vi: "Đã đăng ký người phụ thuộc", en: "Dependents registered" },
    values: YES_NO,
  },
  resident_status: {
    label: { vi: "Tình trạng cư trú", en: "Residency" },
    values: {
      resident: { vi: "Cư trú", en: "Resident" },
      non_resident: { vi: "Không cư trú", en: "Non-resident" },
    },
  },
  other_business_activity: {
    label: { vi: "Có hoạt động kinh doanh khác", en: "Other business activity" },
    values: YES_NO,
  },
};

const FACT_VALUES = [
  ...new Set(Object.values(DECLARABLE_FACTS).flatMap((fact) => Object.keys(fact.values))),
];

function vietnamToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(now);
}

function parseDeclaredFactInput(input: JsonObject): {
  fact: string;
  definition: DeclarableFact;
  value: string;
  date: string;
} | null {
  const fact = String(input.fact);
  const value = String(input.value);
  const date = String(input.effective_date);
  const definition = Object.hasOwn(DECLARABLE_FACTS, fact) ? DECLARABLE_FACTS[fact] : undefined;
  if (!definition || !Object.hasOwn(definition.values, value)) return null;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (
    !parsed ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date ||
    date < "1990-01-01" ||
    date > vietnamToday()
  ) {
    return null;
  }
  return { fact, definition, value, date };
}

function factFingerprint(
  entity: TaxEntityRecord,
  fact: string,
  prior: DeclaredFactRecord | null,
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        entityScopeKey(entity),
        entity.evidenceRevision,
        fact,
        prior && [prior.value, prior.date, prior.source, prior.recordedAt],
      ]),
    )
    .digest("hex");
  return `fact:${entity.id}:${digest}`;
}

/** The profile a declared-fact proposal was made for, read back from its fingerprint. */
export function entityIdFromFactFingerprint(fingerprint: string): string | null {
  return /^fact:(.+):[a-f0-9]{64}$/.exec(fingerprint)?.[1] ?? null;
}

type Context = ActionExecutionContext<NobitaxActionHost>;

const STALE_PROFILE: Localized = {
  vi: "Hồ sơ đã thay đổi từ lúc đề xuất nên chưa có gì được lưu. Bạn yêu cầu lại nếu vẫn cần nhé.",
  en: "The profile changed since this was proposed, so nothing was saved. Ask again if you still need it.",
};

function vnDate(date: string): string {
  return date.split("-").reverse().join("/");
}

function loc(text: Localized, locale: "vi" | "en"): string {
  return typeof text === "string" ? text : text[locale];
}

/** Runs only while the confirmation that started it still owns the pending row. */
async function whileExecuting(
  context: Context,
  write: () => Promise<ActionOutcome>,
): Promise<ActionOutcome> {
  const { repo } = context.host;
  const { accountId } = context.scope;
  return repo.withAccountLock(accountId, async () => {
    const row = await repo.pendingActions.find(accountId, context.idempotencyKey);
    if (row?.state !== "executing") return { status: "failed", retryable: false };
    // Recheck under the write lock. A consent withdrawal followed by a new
    // grant must not revive a proposal from the previous consent epoch.
    const turn = await repo.findTurnById(row.turnId);
    const core = await repo.getConsentEpoch(accountId, "core");
    const adult = await repo.getConsentEpoch(accountId, "adult");
    if (!turn?.receiptCompleted || turn.accountId !== accountId ||
        turn.scopeKey !== entityScopeKey(context.host.entity) ||
        core?.currentAction !== "grant" || core.epoch !== turn.consentEpoch ||
        adult?.currentAction !== "grant" || adult.epoch !== turn.adultConsentEpoch ||
        !(await context.host.isCurrent())) {
      return { status: "refused", reason: STALE_PROFILE };
    }
    return write();
  });
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const NO_INPUT: ActionInputSchema = { type: "object", properties: {}, additionalProperties: false };
/** At most a few words between a verb and its object, so claims match but prose does not. */
const GAP = "\\s+(?:[^\\s.!?…]+\\s+){0,3}?";
const claim = (source: string) => new RegExp(source, "iu");

export const UPLOAD_SOURCE_LABELS: Readonly<Record<string, Localized>> = {
  bank_statement: { vi: "Tải sao kê ngân hàng", en: "Upload bank statement" },
  misa_sales: { vi: "Tải sổ bán hàng", en: "Upload sales ledger" },
  shopee_settlement: { vi: "Tải báo cáo Shopee", en: "Upload Shopee report" },
  tiktok_settlement: { vi: "Tải báo cáo TikTok Shop", en: "Upload TikTok Shop report" },
  einvoice_xml: { vi: "Tải hóa đơn XML", en: "Upload XML invoices" },
  withholding_certificate: { vi: "Tải chứng từ khấu trừ", en: "Upload withholding certificate" },
  ocr_photo: { vi: "Tải ảnh chụp chứng từ", en: "Upload a document photo" },
};
export const UPLOAD_SOURCE_KINDS = Object.keys(UPLOAD_SOURCE_LABELS);

const uploadInput: ActionInputSchema = {
  type: "object",
  properties: {
    sourceKind: {
      type: "string",
      description: "The kind of document the user is about to upload.",
      enum: UPLOAD_SOURCE_KINDS,
    },
  },
  required: ["sourceKind"],
  additionalProperties: false,
};

const requestUpload: AppActionDefinition<NobitaxActionHost> = {
  id: "request_document_upload",
  policy: "execute_now",
  effect: "read",
  label: { vi: "Tải chứng từ", en: "Upload a document" },
  description: "Shows the user an upload button for one kind of document. It uploads nothing by itself.",
  whenToUse: "The user wants to send a document, or a specific document is missing for the next step.",
  input: uploadInput,
  publicData: uploadInput,
  screen: "upload",
  howTo: ["Bấm nút tải chứng từ.", "Chọn file hoặc ảnh từ máy."],
  handler: (input) => ({
    status: "ok",
    summary: {
      vi: "Đã có nút tải chứng từ bên dưới.",
      en: "An upload button is ready below.",
    },
    data: { sourceKind: String(input.sourceKind) },
  }),
};

const lookupBusiness: AppActionDefinition<NobitaxActionHost> = {
  id: "lookup_business_mst",
  policy: "execute_now",
  effect: "read",
  label: { vi: "Tra cứu MST doanh nghiệp", en: "Look up a business tax code" },
  description:
    "Looks up one business in public registry data by name, or by the tax code the user typed. Tax codes are masked in the conversation: leave company_name out and the server uses the code from the user's message.",
  whenToUse: "The user asks to check a company or supplier by name or by its business tax code.",
  input: {
    type: "object",
    properties: {
      company_name: {
        type: "string",
        description: "Company name exactly as the user wrote it. Omit when the user gave a tax code.",
        minLength: 3,
        maxLength: 120,
      },
    },
    additionalProperties: false,
  },
  claimPatterns: [
    claim("tra(?:\\s+cứu)?\\s+(?:được\\s+)?(?:MST|mã\\s+số\\s+thuế)"),
    claim("looked\\s+up\\s+(?:the\\s+)?(?:tax\\s+code|company|business)"),
  ],
  handler: async (input, { host }) => {
    const missing: ActionOutcome = {
      status: "needs_input",
      missing: ["company_name"],
      message: {
        vi: "Bạn gửi giúp mình tên doanh nghiệp hoặc một mã số thuế doanh nghiệp gồm 10 chữ số nhé.",
        en: "Please send the company name or one 10-digit business tax code.",
      },
    };
    const name = typeof input.company_name === "string" ? input.company_name.trim() : "";
    // A number from the model is either masked or made up. Only the user's own text counts.
    if (/\d{6,}|MASKED/i.test(name)) return missing;
    if (!name && host.typedTaxCodes.length !== 1) return missing;
    const { result } = await lookupBusinessTaxId(name || host.typedTaxCodes[0]!, host.legalDataAsOf);
    if (result.status === "ok" && result.record) {
      const { legalName, taxCode, operatingStatusLabelVi, managingTaxAuthority, warningBanner } =
        result.record;
      const lines = [
        ...(BUSINESS_LOOKUP_IS_TEST_DATA ? ["Dữ liệu thử nghiệm, không dùng để hạch toán."] : []),
        `${legalName} — MST ${taxCode}`,
        `Trạng thái: ${operatingStatusLabelVi}. Quản lý: ${managingTaxAuthority}.`,
        ...(warningBanner ? [warningBanner] : []),
      ];
      return { status: "ok", summary: lines.join("\n") };
    }
    if (result.status === "multiple_matches") {
      return {
        status: "needs_input",
        missing: ["company_name"],
        message: {
          vi: "Có nhiều đơn vị trùng tên. Bạn gửi tên đầy đủ hoặc mã số thuế doanh nghiệp để mình tìm đúng nhé.",
          en: "Several companies match. Please send the full name or the business tax code.",
        },
      };
    }
    if (result.status === "not_found") {
      return {
        status: "ok",
        summary: {
          vi: "Không tìm thấy đơn vị phù hợp trên nguồn tra cứu hiện có.",
          en: "No matching company was found in the available source.",
        },
      };
    }
    return {
      status: "refused",
      reason: {
        vi: "Mình không tra cứu nội dung này. Bạn chỉ gửi tên hoặc mã số thuế của doanh nghiệp, không gửi thông tin cá nhân nhé.",
        en: "I can't look this up. Please send only a company name or business tax code, not personal details.",
      },
    };
  },
};

const recordDeclaredFact: AppActionDefinition<NobitaxActionHost> = {
  id: "record_declared_fact",
  policy: "confirm_first",
  effect: "update",
  label: { vi: "Ghi nhận thông tin tự khai", en: "Save a declared fact" },
  description: `Proposes saving one fact about the active tax profile. Allowed values: ${Object.entries(
    DECLARABLE_FACTS,
  )
    .map(([fact, { values }]) => `${fact}=${Object.keys(values).join("|")}`)
    .join("; ")}.`,
  whenToUse:
    "The user states one of these facts about themselves and wants it saved. Ask for the date first if the user did not give one.",
  input: {
    type: "object",
    properties: {
      fact: { type: "string", enum: Object.keys(DECLARABLE_FACTS) },
      value: { type: "string", enum: FACT_VALUES, description: "Must be allowed for this fact." },
      effective_date: {
        type: "string",
        description: "Date the user said it applies from, as YYYY-MM-DD. Not in the future.",
        minLength: 10,
        maxLength: 10,
      },
    },
    required: ["fact", "value", "effective_date"],
    additionalProperties: false,
  },
  screen: "vault",
  claimPatterns: [
    claim(
      "(?:ghi\\s+nhận|ghi\\s+lại|lưu|cập\\s+nhật)\\s*(?:$|[.!…,;:]|(?:rồi|xong|nhé|nha|ạ|giúp|cho\\s+bạn|vào|rằng|là|thành\\s+công|thông\\s+tin|dữ\\s+kiện|việc|tình\\s+trạng|phương\\s+pháp|ngày|hồ\\s+sơ)(?![\\p{L}]))",
    ),
    claim("(?:thông\\s+tin|dữ\\s+kiện|hồ\\s+sơ)\\s+(?:đã|vừa)?\\s*(?:được\\s+)?(?:ghi\\s+nhận|lưu|cập\\s+nhật)"),
    claim("(?:recorded|saved|updated)\\s+(?:it|this|that|your|the)(?![\\p{L}])"),
  ],
  prepare: async (input, { host, channel, locale }) => {
    const parsed = parseDeclaredFactInput(input);
    if (!parsed) throw new Error("declared_fact_input");
    const facts = await hydrateDeclaredFacts(host.entity, host.repo);
    const prior = facts[parsed.fact] ?? null;
    const priorLabel = prior ? (parsed.definition.values[prior.value] ?? prior.value) : null;
    const vi = locale === "vi";
    // Only the app itself shows the profile name. A bot message leaves the app.
    const profile = channel === "web" ? `${host.entity.customName}, ` : "";
    return {
      summary: {
        title: { vi: "Lưu thông tin này vào hồ sơ?", en: "Save this to your profile?" },
        lines: [
          `${loc(parsed.definition.label, locale)}: ${loc(parsed.definition.values[parsed.value]!, locale)}`,
          `${vi ? "Áp dụng từ" : "Applies from"}: ${vnDate(parsed.date)}`,
          `${vi ? "Hồ sơ đang mở" : "Open profile"}: ${profile}${vi ? "năm thuế" : "tax year"} ${host.entity.taxYear}`,
          ...(prior && priorLabel
            ? [
                `${vi ? "Thay cho" : "Replaces"}: ${loc(priorLabel, locale)} (${/^\d{4}-\d{2}-\d{2}$/.test(prior.date) ? vnDate(prior.date) : prior.date})`,
              ]
            : []),
        ],
      },
      fingerprint: factFingerprint(host.entity, parsed.fact, prior),
    };
  },
  handler: (input, context) =>
    whileExecuting(context, async () => {
      const { repo } = context.host;
      const parsed = parseDeclaredFactInput(input);
      const entity = await repo.getActiveTaxEntity(context.scope.accountId);
      if (!parsed || !entity) return { status: "failed", retryable: false };
      const prior = (await hydrateDeclaredFacts(entity, repo))[parsed.fact] ?? null;
      if (factFingerprint(entity, parsed.fact, prior) !== context.expectedFingerprint) {
        return { status: "refused", reason: STALE_PROFILE };
      }
      const saved = await saveDeclaredFact(
        {
          entity,
          expectedPrior: prior,
          record: {
            fact: parsed.fact,
            value: parsed.value,
            date: parsed.date,
            source: "user_declared",
            recordedAt: new Date().toISOString(),
            proposalRef: proposalReference(context.idempotencyKey),
          },
        },
        repo,
      );
      if (!saved) return { status: "refused", reason: STALE_PROFILE };
      const label = parsed.definition.label;
      const value = parsed.definition.values[parsed.value]!;
      return {
        status: "ok",
        summary: {
          vi: `Đã lưu: ${loc(label, "vi")} — ${loc(value, "vi")}, áp dụng từ ${vnDate(parsed.date)}.`,
          en: `Saved: ${loc(label, "en")} — ${loc(value, "en")}, from ${vnDate(parsed.date)}.`,
        },
      };
    }),
};

function turnOff(input: {
  id: string;
  purpose: "memory" | "deadline_alerts";
  label: Localized;
  description: string;
  whenToUse: string;
  claimPatterns: readonly RegExp[];
  done: Localized;
  already: Localized;
}): AppActionDefinition<NobitaxActionHost> {
  const { purpose, done, already, ...rest } = input;
  return {
    ...rest,
    policy: "execute_now",
    effect: "opt_out",
    input: NO_INPUT,
    screen: "privacy",
    handler: async (_input, { scope, locale, idempotencyKey, host }) =>
      host.repo.withAccountLock(scope.accountId, async () => {
        if (!(await host.isCurrent())) return { status: "refused", reason: STALE_PROFILE };
        const { decisions } = await getConsentSnapshot(
          scope.accountId,
          { displayLocale: locale, includeHistory: false },
          host.repo,
        );
        if (decisions[purpose].state !== "current") return { status: "ok", summary: already };
        await recordSingleBaselinePurposeChange(
          {
            accountId: scope.accountId,
            purpose,
            action: "withdraw",
            locale,
            surface: host.surface,
            actionId: idempotencyKey,
          },
          host.repo,
        );
        return { status: "ok", summary: done };
      }),
  };
}

const TURN_OFF_VERB = "(?:tắt|ngừng|dừng|hủy|huỷ|vô\\s+hiệu\\s+hóa)";
const TURN_ON_VERB = "(?:bật|mở|kích\\s+hoạt)";
const MEMORY_OBJECT = "ghi\\s+nhớ";
const REMINDER_OBJECT = "nhắc\\s+(?:hạn|lịch|nhở|nộp)";

const turnOffMemory = turnOff({
  id: "turn_off_long_term_memory",
  purpose: "memory",
  label: { vi: "Tắt ghi nhớ dài hạn", en: "Turn off long-term memory" },
  description: "Turns off long-term memory for this account. Stored files are not deleted.",
  whenToUse: "The user clearly asks, in this message, to turn off long-term memory.",
  claimPatterns: [
    claim(`${TURN_OFF_VERB}${GAP}${MEMORY_OBJECT}`),
    claim(`${MEMORY_OBJECT}${GAP}${TURN_OFF_VERB}`),
    claim("(?:turned|switched)\\s+off\\s+(?:\\S+\\s+){0,2}memory"),
  ],
  done: {
    vi: "Đã tắt ghi nhớ dài hạn. Bạn có thể bật lại trong Quyền riêng tư.",
    en: "Long-term memory is off. You can turn it back on in Privacy.",
  },
  already: { vi: "Ghi nhớ dài hạn đang tắt sẵn.", en: "Long-term memory was already off." },
});

const turnOffReminders = turnOff({
  id: "turn_off_deadline_reminders",
  purpose: "deadline_alerts",
  label: { vi: "Tắt nhắc hạn nộp thuế", en: "Turn off deadline reminders" },
  description: "Turns off tax deadline reminders for this account.",
  whenToUse: "The user clearly asks, in this message, to turn off deadline reminders.",
  claimPatterns: [
    claim(`${TURN_OFF_VERB}${GAP}${REMINDER_OBJECT}`),
    claim(`${REMINDER_OBJECT}${GAP}${TURN_OFF_VERB}`),
    claim("(?:turned|switched)\\s+off\\s+(?:\\S+\\s+){0,2}reminders?"),
  ],
  done: {
    vi: "Đã tắt nhắc hạn nộp thuế. Bạn có thể bật lại trong Quyền riêng tư.",
    en: "Deadline reminders are off. You can turn them back on in Privacy.",
  },
  already: { vi: "Nhắc hạn nộp thuế đang tắt sẵn.", en: "Deadline reminders were already off." },
});

const requestExport: AppActionDefinition<NobitaxActionHost> = {
  id: "request_data_export",
  policy: "confirm_first",
  effect: "create",
  label: { vi: "Yêu cầu xuất dữ liệu", en: "Request a data export" },
  description: "Proposes sending a request to export all personal data of this account.",
  whenToUse: "The user asks for a copy of their own personal data.",
  input: NO_INPUT,
  screen: "privacy",
  claimPatterns: [
    claim("yêu\\s+cầu\\s+xuất(?:\\s+(?:[^\\s.!?…]+\\s+){0,2}?dữ\\s+liệu)?"),
    claim("xuất\\s+(?:toàn\\s+bộ\\s+|hết\\s+)?dữ\\s+liệu\\s+(?:của\\s+bạn|cá\\s+nhân|tài\\s+khoản)"),
    claim("(?:requested|submitted|sent|exported)\\s+(?:\\S+\\s+){0,3}(?:data|export)"),
  ],
  prepare: (_input, { scope }) => ({
    summary: {
      title: { vi: "Gửi yêu cầu xuất dữ liệu?", en: "Send a data export request?" },
      lines: [
        {
          vi: "Yêu cầu gồm toàn bộ dữ liệu cá nhân của tài khoản này trên Nobitax.",
          en: "The request covers all personal data of this account in Nobitax.",
        },
        {
          vi: "Bạn theo dõi tiến độ trong Quyền riêng tư & Dữ liệu cá nhân.",
          en: "You can follow its progress in Privacy and personal data.",
        },
      ],
    },
    fingerprint: `export:${createHash("sha256").update(scope.accountId).digest("hex")}`,
  }),
  handler: (_input, context) =>
    whileExecuting(context, async () => {
      await openPrivacyRequest(
        {
          accountId: context.scope.accountId,
          requestType: "export",
          surface: context.host.surface,
          verifiedSessionRef: context.host.sessionRef,
          dedupeKey: context.idempotencyKey,
        },
        context.host.repo,
      );
      return {
        status: "ok",
        summary: {
          vi: "Đã gửi yêu cầu xuất dữ liệu. File chưa có ngay, bạn theo dõi trong Quyền riêng tư nhé.",
          en: "Your export request was sent. The file is not ready yet; follow it in Privacy.",
        },
      };
    }),
};

function handoff(input: {
  id: string;
  effect: "opt_in" | "identity" | "payment";
  label: Localized;
  description: string;
  whenToUse: string;
  screen: string;
  reason: Localized;
  claimPatterns: readonly RegExp[];
  schema?: ActionInputSchema;
  params?: (input: JsonObject) => Readonly<Record<string, string>>;
}): AppActionDefinition<NobitaxActionHost> {
  const { screen, reason, schema, params, ...rest } = input;
  return {
    ...rest,
    policy: "handoff_only",
    input: schema ?? NO_INPUT,
    ...(input.effect === "payment" ? { commerce: true } : {}),
    handoff: { screen, reason, ...(params ? { params } : {}) },
  };
}

const HANDOFFS: readonly AppActionDefinition<NobitaxActionHost>[] = [
  handoff({
    id: "turn_on_long_term_memory",
    effect: "opt_in",
    label: { vi: "Bật ghi nhớ dài hạn", en: "Turn on long-term memory" },
    description: "Opens the page where the user can turn long-term memory on.",
    whenToUse: "The user wants long-term memory on.",
    screen: "privacy",
    reason: {
      vi: "Bạn cần tự bật ghi nhớ dài hạn trong Quyền riêng tư, vì đây là lựa chọn đồng ý của bạn.",
      en: "You need to turn long-term memory on yourself in Privacy, because it is your consent.",
    },
    claimPatterns: [
      claim(`${TURN_ON_VERB}${GAP}${MEMORY_OBJECT}`),
      claim(`${MEMORY_OBJECT}${GAP}${TURN_ON_VERB}`),
      claim("(?:turned|switched)\\s+on\\s+(?:\\S+\\s+){0,2}memory"),
    ],
  }),
  handoff({
    id: "turn_on_deadline_reminders",
    effect: "opt_in",
    label: { vi: "Bật nhắc hạn nộp thuế", en: "Turn on deadline reminders" },
    description: "Opens the page where the user can turn deadline reminders on.",
    whenToUse: "The user wants deadline reminders on.",
    screen: "privacy",
    reason: {
      vi: "Bạn cần tự bật nhắc hạn nộp thuế trong Quyền riêng tư, vì đây là lựa chọn đồng ý của bạn.",
      en: "You need to turn deadline reminders on yourself in Privacy, because it is your consent.",
    },
    claimPatterns: [
      claim(`${TURN_ON_VERB}${GAP}${REMINDER_OBJECT}`),
      claim(`${REMINDER_OBJECT}${GAP}${TURN_ON_VERB}`),
      claim("(?:turned|switched)\\s+on\\s+(?:\\S+\\s+){0,2}reminders?"),
    ],
  }),
  handoff({
    id: "request_data_deletion",
    effect: "identity",
    label: { vi: "Yêu cầu xóa dữ liệu", en: "Request data deletion" },
    description: "Opens the page where the user can request deletion of their data or account.",
    whenToUse: "The user wants their data or account deleted.",
    screen: "privacy",
    reason: {
      vi: "Xóa dữ liệu không thể hoàn tác nên bạn cần tự gửi yêu cầu trong Quyền riêng tư.",
      en: "Deletion cannot be undone, so you need to request it yourself in Privacy.",
    },
    claimPatterns: [
      claim("yêu\\s+cầu\\s+x(?:óa|oá)"),
      claim("x(?:óa|oá)\\s+(?:toàn\\s+bộ\\s+|hết\\s+)?(?:dữ\\s+liệu|tài\\s+khoản)"),
      claim(`(?:dữ\\s+liệu|tài\\s+khoản)${GAP}x(?:óa|oá)`),
      claim("(?:deleted|erased|removed)\\s+(?:\\S+\\s+){0,3}(?:data|account)"),
    ],
  }),
  handoff({
    id: "switch_tax_profile",
    effect: "identity",
    label: { vi: "Chuyển hồ sơ thuế", en: "Switch tax profile" },
    description: "Opens the page where the user can choose which tax profile is active.",
    whenToUse: "The user wants to work on another tax profile.",
    screen: "profile",
    reason: {
      vi: "Bạn cần tự chọn hồ sơ trong Tài khoản & Hồ sơ thuế. Hồ sơ đang mở chưa thay đổi.",
      en: "Choose the profile yourself in Account and tax profiles. The open profile has not changed.",
    },
    claimPatterns: [
      claim("(?:chuyển|đổi)\\s+(?:sang\\s+)?hồ\\s+sơ"),
      claim("(?:switched|changed)\\s+(?:\\S+\\s+){0,3}profile"),
    ],
  }),
  handoff({
    id: "add_tax_profile",
    effect: "identity",
    label: { vi: "Thêm hồ sơ thuế", en: "Add a tax profile" },
    description: "Opens the page where the user can add a tax profile.",
    whenToUse: "The user wants to add another taxpayer or tax profile.",
    screen: "profile",
    reason: {
      vi: "Bạn cần tự thêm hồ sơ trong Tài khoản & Hồ sơ thuế.",
      en: "Add the profile yourself in Account and tax profiles.",
    },
    claimPatterns: [
      claim("(?:thêm|tạo)\\s+(?:[^\\s.!?…]+\\s+)?hồ\\s+sơ\\s+(?:thuế|mới)"),
      claim("(?:added|created)\\s+(?:\\S+\\s+){0,3}profile"),
    ],
  }),
  handoff({
    id: "manage_atum_link",
    effect: "identity",
    label: { vi: "Quản lý kết nối Atum", en: "Manage the Atum connection" },
    description: "Opens the page where the user can connect or disconnect Atum.",
    whenToUse: "The user wants to connect or disconnect Atum.",
    screen: "atum",
    reason: {
      vi: "Bạn cần tự liên kết hoặc ngắt kết nối trong trang Kết nối Atum.",
      en: "Connect or disconnect it yourself on the Connect Atum page.",
    },
    claimPatterns: [
      claim(`(?:liên\\s+kết|kết\\s+nối)${GAP}Atum`),
      claim("(?:linked|connected|disconnected|unlinked)\\s+(?:\\S+\\s+){0,4}Atum"),
    ],
  }),
  handoff({
    id: "purchase_package",
    effect: "payment",
    label: { vi: "Xem gói hồ sơ", en: "View the package" },
    description: "Opens the page of one package. It creates no order and takes no payment.",
    whenToUse: "The user asks to buy or see one of the packages.",
    screen: "offers",
    reason: {
      vi: "Mình không thể thanh toán thay bạn. Bạn xem gói và tự đặt trên trang này nhé.",
      en: "I can't pay for you. Review the package and order it yourself on this page.",
    },
    schema: {
      type: "object",
      properties: { sku: { type: "string", enum: [...PACKAGE_SKUS] } },
      required: ["sku"],
      additionalProperties: false,
    },
    params: (input) => ({ product: String(input.sku) }),
    claimPatterns: [
      claim(`(?:mua|đặt|thanh\\s+toán|kích\\s+hoạt)${GAP}(?:gói|bộ\\s+hồ\\s+sơ)`),
      claim(`gói${GAP}(?:mua|thanh\\s+toán|kích\\s+hoạt)`),
      claim("(?:bought|purchased|ordered|paid\\s+for|activated)\\s+(?:\\S+\\s+){0,4}package"),
    ],
  }),
  handoff({
    id: "top_up_messages",
    effect: "payment",
    label: { vi: "Nạp tin nhắn", en: "Top up messages" },
    description: "Opens the page where the user can buy more messages.",
    whenToUse: "The user wants more messages.",
    screen: "topup",
    reason: {
      vi: "Mình không thể thanh toán thay bạn. Bạn tự nạp thêm trên trang Nạp tin nhắn nhé.",
      en: "I can't pay for you. Top up yourself on the Top up messages page.",
    },
    claimPatterns: [
      claim(`(?:nạp|cộng|mua)${GAP}tin\\s+nhắn`),
      claim("(?:added|topped\\s+up|credited|bought)\\s+(?:\\S+\\s+){0,3}messages"),
    ],
  }),
];

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

function buildCapabilities(withBusinessLookup: boolean): AppCapabilities<NobitaxActionHost> {
  return defineAppCapabilities<NobitaxActionHost>({
    appName: "Nobitax",
    supportPolicy: SUPPORT_POLICY,
    routes: SCREENS,
    actions: [
      ...(withBusinessLookup ? [lookupBusiness] : []),
      requestUpload,
      recordDeclaredFact,
      turnOffMemory,
      turnOffReminders,
      requestExport,
      ...HANDOFFS,
    ],
  });
}

const registries = new Map<boolean, AppCapabilities<NobitaxActionHost>>();

function registry(withBusinessLookup: boolean): AppCapabilities<NobitaxActionHost> {
  let capabilities = registries.get(withBusinessLookup);
  if (!capabilities) {
    capabilities = buildCapabilities(withBusinessLookup);
    registries.set(withBusinessLookup, capabilities);
  }
  return capabilities;
}

/** What the app offers right now. The lookup is absent, not just refused, while it is off. */
export function getNobitaxCapabilities(): AppCapabilities<NobitaxActionHost> {
  return registry(isBusinessLookupEnabled());
}

/** Everything the app could ever offer. The guard uses it to catch claims about hidden actions. */
export function getFullNobitaxCapabilities(): AppCapabilities<NobitaxActionHost> {
  return registry(true);
}

export function resolveNobitaxView(
  options: CapabilityViewOptions,
): CapabilityView<NobitaxActionHost> {
  return resolveCapabilityView(getNobitaxCapabilities(), options);
}
