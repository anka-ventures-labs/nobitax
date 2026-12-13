/**
 * Authoritative VI/EN copy constants locked to `docs/design/nobi-copy-pack.md` (v0.5).
 * Enforced in CI and healthcheck via `scripts/check-copy-hash.mjs`.
 */

export const NOBI_COPY_PACK_VERSION = "v0.6" as const;
export const NOBI_COPY_PACK_PATH = "docs/design/nobi-copy-pack.md" as const;
export const NOBI_COPY_PACK_SHA256 =
  "8a54d4579b90faffffd8edd13459437da465ef4600542b453856cf41a62f0b79" as const;

export const CONSENT_NOTICE_VERSION = "2026-12-v4" as const;
export const TERMS_VERSION = "2026-12-v4" as const;
export const PRIVACY_POLICY_VERSION = "2026-12-v4" as const;
export const RISK_CATALOG_VERSION = "2026-12-v4" as const;

export type CopyLocale = "vi" | "en";

export const CONSENT_COPY = {
  vi: {
    title: "Trước khi mình bắt đầu nhé",
    subtitle:
      "Nobi giúp bạn tra cứu luật thuế, rà soát rủi ro và chuẩn bị hồ sơ — nhưng có 3 điều quan trọng bạn cần xác nhận.",
    checkpoints: [
      "Nobitax (Nobi) là công cụ hỗ trợ tra cứu văn bản pháp luật, tính toán và soạn nháp hồ sơ thuế. Nobi không phải luật sư, không phải Đại lý thuế được cấp phép, và không thay mặt bạn ký hay nộp tờ khai.",
      "Kết quả kiểm tra rủi ro và bản nháp hồ sơ chỉ mang tính tham khảo dựa trên chứng từ bạn cung cấp và quy định tại thời điểm tra cứu. Bạn tự chịu hoàn toàn trách nhiệm đối chiếu với văn bản gốc, quyết định kê khai và nộp thuế; Nobitax (Nobi) không chịu trách nhiệm pháp lý hay bồi thường đối với các khoản truy thu, tiền phạt, tiền chậm nộp hoặc thiệt hại phát sinh từ việc sử dụng thông tin tham khảo này.",
      "Sao kê, hóa đơn, CCCD/MST bạn tải lên được lưu riêng trong kho tài liệu của Nobitax để phục vụ đối soát và lập hồ sơ. Nobi không tự động chia sẻ dữ liệu tài chính này sang ứng dụng khác trên Atum; bạn có thể xóa ngay file gốc hoặc gửi yêu cầu xóa toàn bộ dữ liệu bất cứ lúc nào.",
    ],
    controls: {
      core: "Tôi đã đọc Chính sách bảo mật, đồng ý với Quyền & nghĩa vụ của các bên (ghi nhận riêng), hiểu Nobitax là công cụ tra cứu & chuẩn bị hồ sơ dùng mô hình AI đặt tại máy chủ nước ngoài — không phải tư vấn pháp lý hay Đại lý thuế — và tôi tự chịu hoàn toàn trách nhiệm về việc kê khai, nộp thuế; Nobitax không chịu trách nhiệm đối với các khoản thuế hay tiền phạt phát sinh.",
      adult: "Tôi xác nhận mình từ đủ 18 tuổi trở lên.",
      sensitive_doc_processing:
        "Tôi đồng ý cho Nobitax lưu trữ tạm thời và trích xuất chứng từ tài chính/thuế của chính tôi bằng bộ đọc cục bộ trên máy chủ xử lý. Hệ thống chỉ gửi các con số đã được bạn xác nhận (đã lọc ẩn CCCD và số tài khoản ngân hàng) sang mô hình AI nước ngoài, không gửi ảnh gốc, và sẽ từ chối ảnh không thể che thông tin nhạy cảm an toàn.",
      memory:
        "Cho phép Nobi ghi nhớ hồ sơ thuế (loại hình, năm thuế, phần mềm đang dùng) để khỏi phải hỏi lại",
      deadline_alerts:
        "Nhận thông báo nhắc hạn nộp thuế và cập nhật nghị định/thông tư mới liên quan đến hồ sơ của bạn",
    },
    primaryCta: "Đồng ý và gặp Nobi",
    policyLinks: [
      "Chính sách bảo mật",
      "Quyền & nghĩa vụ",
      "Giải quyết khiếu nại",
      "Chính sách về giá",
    ],
  },
  en: {
    title: "Before we begin",
    subtitle:
      "Nobi helps you research Vietnam tax rules, check penalty risks, and prepare filing drafts — please confirm 3 things first.",
    checkpoints: [
      "Nobitax (Nobi) is a tax research, calculation, and filing-preparation tool. Nobi is not a lawyer or licensed Tax Agent (Đại lý thuế) and does not sign or submit returns on your behalf.",
      "Risk checks and draft packages are for reference only, based on the documents you provide and regulations as of the lookup date. You bear sole responsibility for verifying against primary sources and for all tax filings and payments; Nobitax (Nobi) is not liable for any back taxes, penalties, late-payment interest, or losses arising from reliance on this tool.",
      "Uploaded bank statements, invoices, and IDs stay isolated in Nobitax's private vault for reconciliation and drafting. Nothing is shared with other Atum apps automatically; you can purge original files instantly or request full erasure anytime.",
    ],
    controls: {
      core: "I have read the Privacy Policy, accept the Terms (recorded separately), understand Nobitax is a research & preparation tool using overseas AI processors — not legal advice or a licensed Tax Agent — and confirm that I bear sole responsibility for my tax filings and liabilities, and that Nobitax is not liable for any taxes, penalties, or losses.",
      adult: "I confirm that I am at least 18 years old.",
      sensitive_doc_processing:
        "I consent to Nobitax temporarily storing and extracting my own tax/financial documents via local worker OCR. Only user-confirmed structured figures (with national IDs and bank account numbers masked) are sent to overseas AI models — never raw images — and photos that cannot be reliably masked are refused.",
      memory:
        "Allow Nobi to remember my tax profile (entity type, tax year, accounting tools) between chats",
      deadline_alerts:
        "Receive tax deadline reminders and alerts when new decrees or circulars affect my profile",
    },
    primaryCta: "I understand — meet Nobi",
    policyLinks: [
      "Chính sách bảo mật",
      "Quyền & nghĩa vụ",
      "Giải quyết khiếu nại",
      "Chính sách về giá",
    ],
  },
} as const;

export const PRIVACY_COPY = {
  screenTitle: "Quyền riêng tư & Dữ liệu",
  activeVersionLabel: "Phiên bản thông báo: {version} · Đã xác nhận ngày {date}",
  memoryToggleLabel: "Ghi nhớ hồ sơ thuế (Memory)",
  alertsToggleLabel: "Nhắc hạn & cập nhật luật",
  pausedBadge: "Đang tạm dừng — cần xác nhận bản cập nhật",
  memoryHelper:
    "Tắt ghi nhớ sẽ chặn ngay mọi thao tác lưu thông tin mới; các ghi chú cũ chỉ xóa khi bạn bấm Xóa dữ liệu bên dưới.",
  retentionDefaultPill: "Tự động xóa file sao kê / hóa đơn gốc sau 30 ngày",
  retentionOptions: {
    after_download: "Xóa ngay sau khi tải hồ sơ",
    "30_days": "30 ngày",
    "90_days": "90 ngày",
  },
  purgeRawButton: "Xóa ngay toàn bộ chứng từ gốc đã tải lên",
  purgeDialog: {
    title: "Xóa toàn bộ file chứng từ gốc?",
    body: "Toàn bộ file PDF, Excel, ảnh hóa đơn và sao kê gốc sẽ bị đưa vào hàng đợi xóa vĩnh viễn ngay (hoàn tất dọn kho lưu trữ trong vòng 24 giờ; bản sao lưu hệ thống tự hết hạn theo chu kỳ). Các con số đã trích xuất trong báo cáo đã lưu vẫn được giữ lại để bạn đối chiếu (nếu muốn xóa sạch cả số liệu, hãy dùng mục Xóa vĩnh viễn dữ liệu bên dưới).",
    confirmCta: "Xóa ngay file gốc",
    cancelCta: "Giữ lại",
  },
  exportCta: "Yêu cầu xuất toàn bộ dữ liệu của tôi (.zip)",
  erasureCta: "Yêu cầu xóa vĩnh viễn dữ liệu & tài khoản",
  erasureDialog: {
    title: "Gửi yêu cầu xóa vĩnh viễn dữ liệu?",
    body: "Sau khi xác minh, toàn bộ tài khoản, hồ sơ chủ thể thuế, chứng từ và lịch sử trò chuyện với Nobi sẽ bị xóa không thể khôi phục. Biên lai thanh toán tối thiểu vẫn được lưu riêng theo quy định kế toán.",
    confirmCta: "Gửi yêu cầu xóa",
    cancelCta: "Hủy",
  },
  requestStatuses: {
    requested: "Đã tiếp nhận",
    verified: "Đã xác minh",
    processing: "Đang xử lý",
    completed: "Hoàn tất",
    exception: "Cần kiểm tra thêm",
  },
} as const;

export const ATUM_LINK_COPY = {
  bannerTitle: "Kết nối Nobitax với Atum",
  bannerBody:
    "Chat trực tiếp với Nobi ngay trong Atum, mở kho chứng từ và tải bộ hồ sơ Excel/PDF mà không cần đăng nhập lại.",
  primaryCta: "Tiếp tục với Atum",
  secondaryCta: "Đăng nhập bằng email / Google (Web)",
  linkingState: "Đang kết nối tài khoản Atum của bạn...",
  linkFailed:
    "Chưa kết nối được với Atum lần này. Bạn thử lại hoặc đăng nhập tạm bằng email nhé.",
  retryCta: "Thử kết nối lại",
  confirmTitle: "Xác nhận liên kết tài khoản Nobitax",
  confirmBody:
    "Bạn đang đăng nhập Nobitax bằng tài khoản {AccountLabel}. Xác nhận liên kết tài khoản này với Atum để dùng chung Kho hồ sơ và lượt hỏi nhé.",
  confirmPrimaryCta: "Xác nhận liên kết tài khoản này",
  confirmSwitchAccountCta: "Dùng tài khoản Nobitax khác",
  confirmCancelCta: "Hủy",
  completedTitle: "Đã liên kết với Atum",
  completedBody:
    "Bạn có thể quay lại Atum và tiếp tục trò chuyện với Nobi ngay bây giờ.",
} as const;

export const CHAT_COPY = {
  starterStripLabel: "Bắt đầu bằng",
  composerPlaceholder: "Nhắn cho Nobi...",
  composerFooter: "Nobi là công cụ tham khảo — không phải tư vấn pháp lý.",
  welcome: {
    vi: "Chào bạn, mình là Nobi 👓 Mình ở đây để giúp bạn gỡ rối thuế 2026 thật nhẹ đầu — không ngôn ngữ hàn lâm, không đoán mò. Bạn cứ kể sơ tình hình (hoặc gửi sao kê, ảnh chụp hóa đơn), mình kiểm tra trước xem có rủi ro phạt nào cần xử lý sớm không nhé.",
    en: "Hi, I'm Nobi 👓 I'm here to make Vietnam 2026 taxes clear and stress-free — no guesswork, no legalese. Tell me your setup (or drop a bank statement or invoice), and I'll check first if there's any penalty risk to handle right away.",
  },
  starterChips: [
    {
      id: "starter_risk_check",
      text: "Kiểm tra rủi ro phạt thuế của mình",
      icon: "shield-check",
    },
    {
      id: "starter_upload_docs",
      text: "Tải sao kê / chứng từ để Nobi rà soát",
      icon: "upload-simple",
      route_id: "vault-upload",
    },
    {
      id: "starter_calc_2026",
      text: "Tính thuế 2026 & so cách tính lợi nhất",
      icon: "coins",
    },
    {
      id: "starter_legal_qa",
      text: "Hỏi luật & thông tư thuế mới nhất",
      icon: "book-open",
    },
  ] as const,
  statusPills: {
    legalSearch: "Đang kiểm tra hiệu lực văn bản pháp luật...",
    reconciliation: "Đang đối chiếu sao kê ngân hàng & báo cáo sàn...",
    quickSnapshot: "Đang kiểm tra nhanh 4 rủi ro chính...",
    fullRiskAudit: "Đang rà soát 14 hạng mục rủi ro thuế...",
    completeness: "Đang kiểm tra độ đầy đủ chứng từ theo kỳ...",
    citationCheck: "Đang xác thực trích dẫn Điều/Khoản...",
    publicSearch:
      "Đang tra cứu thông tin công khai (đã lọc dữ liệu cá nhân)...",
  },
  starterAllowanceLabel: "5 lượt hỏi khởi đầu miễn phí",
  outOfStarterHeading:
    "Bạn đã dùng hết 5 lượt hỏi khởi đầu — chọn gói để tiếp tục cùng Nobi nhé",
  commerceFreeReaderCard:
    "Các báo cáo và bộ hồ sơ đã kích hoạt trên tài khoản của bạn sẽ hiển thị đầy đủ tại đây.",
  snapshotDisclaimer:
    "Rà soát nhanh theo thông tin bạn tự khai (chưa đối chiếu chứng từ gốc)",
  refusalToGuess:
    "Mình chưa kết luận vội ở bước này vì thiếu dữ liệu quan trọng có thể làm sai hẳn mức thuế hoặc khung phạt của bạn. Cụ thể đang thiếu: {MissingList}. Bạn lấy giúp mình theo hướng dẫn 2 phút bên dưới để Nobi tính chuẩn nhé.",
  honestFallbackVi:
    "Lần này Nobi chưa xác thực được đầy đủ căn cứ pháp lý cho câu trả lời nên không gửi bản ước đoán. Lượt hỏi này không bị trừ vào gói tin nhắn của bạn — bạn thử nêu rõ năm thuế hoặc tải thêm chứng từ liên quan nhé.",
  honestFallbackEn:
    "Nobi could not verify all legal citations for this answer, so no estimate was sent. This turn was not deducted from your message allowance — please specify the tax year or attach relevant records and try again.",
  replayRecovery:
    "Kết nối vừa chập chờn — Nobi đã lưu sẵn câu trả lời của bạn, đang tải lại mà không tính thêm lượt tin nhắn.",
  greenAnchorSentence:
    "Dựa trên hồ sơ bạn cung cấp và quy định có hiệu lực tính đến {asOfDate}, Nobi chưa ghi nhận dấu hiệu rủi ro nào trong phạm vi đã kiểm tra.",
  greenBanner: "KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA",
  neutralChecklistProgress:
    "Hồ sơ hiện mới đủ {X}/{Y} mục cần thiết. Bạn bổ sung nốt chứng từ còn thiếu hoặc xác nhận mục không phát sinh để Nobi tổng hợp đủ dữ liệu nhé.",
  intakeFirstGateWeb:
    "Hồ sơ hiện mới đủ {X}/{Y} mục cần thiết để làm báo cáo chuẩn xác. Bạn bổ sung nốt (hoặc xác nhận mục không phát sinh) trước — khi đủ dữ liệu Nobi mới mở bước thanh toán để tránh bạn tốn phí mà chưa ra được bộ hồ sơ hoàn chỉnh.",
} as const;

export const UPLOAD_ERROR_COPY = {
  unsupported:
    "Nobi chưa đọc được file này (hỗ trợ PDF, Excel .xlsx/.xls, CSV, hóa đơn XML, ảnh JPG/PNG tối đa 25 MB). Bạn thử xuất lại bản gốc từ app hoặc chụp rõ hơn nhé.",
  tooLarge:
    "File này lớn hơn 25 MB. Bạn thử tách sao kê theo từng quý (Q1–Q4) rồi tải lên — Nobi sẽ tự ghép lại đủ năm cho bạn.",
  passwordProtected:
    "File PDF này đang đặt mật khẩu (thường là 6 số cuối CCCD hoặc ngày sinh). Bạn mở khóa rồi lưu lại bản không mật khẩu trước khi tải lên nhé — Nobi không lưu mật khẩu cá nhân của bạn.",
  duplicate:
    "File này trùng với chứng từ bạn đã tải lên ngày {date}. Nobi giữ nguyên bản cũ để không bị cộng trùng doanh thu.",
  unredactablePhoto:
    "Ảnh này quá mờ hoặc bố cục phức tạp nên Nobi chưa thể che tự động số CCCD/tài khoản một cách an toàn. Bạn vui lòng che tay phần CCCD rồi chụp rõ hơn, hoặc tải file PDF/Excel gốc nhé.",
} as const;

export const ENTITY_COPY = {
  selfOnlyScopeNote:
    "Bản hiện tại hỗ trợ các hồ sơ thuế đứng tên chính bạn (lương, freelance, một hoặc nhiều HKD, nhà cho thuê). Tính năng quản lý hồ sơ hộ người thân sẽ mở sau khi có luồng ủy quyền riêng.",
  vaultTabReports: "Bộ hồ sơ & báo cáo",
  vaultTabEntities: "Chủ thể thuế",
  vaultEmptyReports:
    "Chưa có báo cáo hay bộ hồ sơ nào. Khi bạn chạy Kiểm Tra Rủi Ro hoặc tạo Bộ Hồ Sơ Khai Thuế, mọi bản lưu và file tải về sẽ nằm gọn ở đây.",
  vaultEmptyEntities:
    'Bạn chưa tạo chủ thể thuế nào. Bấm "+ Thêm chủ thể thuế" để tách riêng từng cửa hàng hoặc nguồn thu nhé.',
  addEntityButton: "+ Thêm chủ thể thuế",
  types: {
    salaried: "Nhân viên văn phòng / Làm công ăn lương",
    freelancer: "Freelancer / Đa nguồn thu",
    hkd: "Hộ kinh doanh / Bán hàng online",
    rental: "Cho thuê nhà / mặt bằng",
    sme: "Doanh nghiệp nhỏ / Công ty (SME)",
  },
} as const;

export const RISK_CATEGORIES = [
  {
    id: "R01",
    label: "R01 · Ngưỡng doanh thu miễn thuế (HKD)",
    atumAlias: "R01 · Ngưỡng doanh thu 1 tỷ",
    inFreeSnapshot: true,
  },
  {
    id: "R02",
    label: "R02 · Đăng ký thuế cho hoạt động kinh doanh",
    atumAlias: "R02 · Đăng ký thuế kinh doanh",
    inFreeSnapshot: false,
  },
  {
    id: "R03",
    label: "R03 · Hạn nộp tờ khai & nguy cơ phạt trễ hạn",
    atumAlias: "R03 · Hạn nộp tờ khai thuế",
    inFreeSnapshot: true,
  },
  {
    id: "R04",
    label: "R04 · Tiền chậm nộp thuế (0,03%/ngày)",
    atumAlias: "R04 · Tiền chậm nộp 0,03%/ngày",
    inFreeSnapshot: false,
  },
  {
    id: "R05",
    label: "R05 · Nghĩa vụ hóa đơn điện tử & hạn đăng ký",
    atumAlias: "R05 · Nghĩa vụ hóa đơn điện tử",
    inFreeSnapshot: true,
  },
  {
    id: "R06",
    label: "R06 · Đối soát dòng tiền ngân hàng, sàn & sổ sách",
    atumAlias: "R06 · Đối soát sao kê & sổ sách",
    inFreeSnapshot: false,
  },
  {
    id: "R07",
    label: "R07 · Thông báo tài khoản ngân hàng / ví điện tử",
    atumAlias: "R07 · Thông báo tài khoản NH",
    inFreeSnapshot: false,
  },
  {
    id: "R08",
    label: "R08 · Chế độ sổ sách kế toán theo nhóm doanh thu",
    atumAlias: "R08 · Chế độ sổ sách kế toán",
    inFreeSnapshot: false,
  },
  {
    id: "R09",
    label: "R09 · Phương pháp tính thuế & nhóm ngành suất thuế",
    atumAlias: "R09 · Phương pháp & thuế suất",
    inFreeSnapshot: false,
  },
  {
    id: "R10",
    label: "R10 · Thuế sàn TMĐT đã khấu trừ & đối chiếu hoàn thuế",
    atumAlias: "R10 · Thuế sàn TMĐT khấu trừ",
    inFreeSnapshot: false,
  },
  {
    id: "R11",
    label: "R11 · Nghĩa vụ tự quyết toán thuế TNCN",
    atumAlias: "R11 · Tự quyết toán TNCN",
    inFreeSnapshot: true,
  },
  {
    id: "R12",
    label: "R12 · Chứng từ khấu trừ thuế TNCN theo từng nguồn thu",
    atumAlias: "R12 · Chứng từ khấu trừ TNCN",
    inFreeSnapshot: false,
  },
  {
    id: "R13",
    label: "R13 · Hồ sơ người phụ thuộc & các khoản giảm trừ hợp lệ",
    atumAlias: "R13 · Giảm trừ & người phụ thuộc",
    inFreeSnapshot: false,
  },
  {
    id: "R14",
    label: "R14 · Phân loại nguồn thu & khoản thu nhập chưa kê khai",
    atumAlias: "R14 · Phân loại nguồn thu",
    inFreeSnapshot: false,
  },
] as const;

export const FORBIDDEN_GUARANTEE_PATTERNS: readonly RegExp[] = [
  /nobi\s+đảm\s+bảo\s+(bạn\s+)?không\s+bị\s+phạt/iu,
  /100%\s+an\s+toàn(\s+pháp\s+lý)?/iu,
  /đảm\s+bảo\s+100%/iu,
  /chắc\s+chắn\s+không\s+bị\s+phạt/iu,
  /nobi\s+thay\s+mặt\s+bạn\s+(kê\s+khai|nộp\s+thuế|ký)/iu,
  /tư\s+vấn\s+pháp\s+lý\s+chính\s+thức/iu,
  /guarantee\s+(you\s+)?(will\s+)?(not\s+be\s+fined|no\s+penalty|zero\s+risk)/iu,
  /100%\s+legally\s+safe/iu,
  /official\s+legal\s+advice/iu,
  /(gửi|nhập|cung\s+cấp)\s+(mật\s+khẩu|password|otp)\s+(etax|ngân\s+hàng|thuế)/iu,
];

/**
 * Render exact canonical notice payload hashed by `@anka-ventures/expert-consent` `digestNotice`.
 * Separate Vietnamese & English renderings produce separate deterministic digests.
 */
export function buildBaselineNoticePayload(locale: CopyLocale): string {
  const c = CONSENT_COPY[locale];
  return JSON.stringify({
    registry: "baseline",
    noticeVersion: CONSENT_NOTICE_VERSION,
    termsVersion: TERMS_VERSION,
    privacyPolicyVersion: PRIVACY_POLICY_VERSION,
    locale,
    title: c.title,
    subtitle: c.subtitle,
    checkpoints: c.checkpoints,
    controls: {
      core: c.controls.core,
      adult: c.controls.adult,
      memory: c.controls.memory,
      deadline_alerts: c.controls.deadline_alerts,
    },
    primaryCta: c.primaryCta,
  });
}

export function buildScopedDocumentNoticePayload(locale: CopyLocale): string {
  const c = CONSENT_COPY[locale];
  return JSON.stringify({
    registry: "scoped_document",
    noticeVersion: CONSENT_NOTICE_VERSION,
    privacyPolicyVersion: PRIVACY_POLICY_VERSION,
    locale,
    control: c.controls.sensitive_doc_processing,
  });
}
