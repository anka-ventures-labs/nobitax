/**
 * UI copy for the B1.3 shell.
 *
 * `LOCKED_*` constants are verbatim transcriptions of `docs/design/nobi-copy-pack.md` v0.5
 * strings that `@/lib/copy/nobi-copy` does not (yet) export. Do not paraphrase them; change the
 * copy pack first. Anything exported from `DRAFT_UI` is non-legal interface microcopy that the
 * copy pack has not locked yet (labels, empty states, confirmations) — it must never carry
 * legal disclaimers, guarantees or liability wording. Legal wording always comes from
 * `@/lib/copy/nobi-copy`.
 */
import type { EntityType } from "@/lib/db/types";

export type IconName =
  | "shield-check"
  | "upload-simple"
  | "coins"
  | "book-open"
  | "archive"
  | "signal"
  | "lock"
  | "search"
  | "users"
  | "chat";

/** Copy pack §3 — Drawer & Panel Navigation (`AppShell` parity). */
export const LOCKED_NAV = [
  {
    href: "/kho-ho-so",
    label: "Kho hồ sơ",
    desc: "Báo cáo đã lưu & các chủ thể thuế của bạn",
    icon: "archive",
  },
  {
    href: "/tai-lieu",
    label: "Tải chứng từ",
    desc: "Gửi sao kê, Excel sàn, hóa đơn điện tử",
    icon: "upload-simple",
  },
  {
    href: "/rui-ro",
    label: "Đèn giao thông rủi ro",
    desc: "Rà soát 14 hạng mục tuân thủ thuế",
    icon: "signal",
  },
  {
    href: "/profile/privacy",
    label: "Quyền riêng tư & Dữ liệu",
    desc: "Đồng thuận, tự động xóa file & xuất dữ liệu",
    icon: "lock",
  },
] as const satisfies readonly { href: string; label: string; desc: string; icon: IconName }[];

/** Copy pack §3 — `+` composer popover (`ChatPlusMenu` parity). */
export const LOCKED_PLUS_MENU = [
  { id: "upload", label: "Tải chứng từ", desc: "PDF, Excel, CSV, hóa đơn XML", icon: "upload-simple" },
  { id: "switch", label: "Đổi chủ thể thuế", desc: "Tách riêng HKD, lương, nhà cho thuê", icon: "users" },
  { id: "risk", label: "Kiểm tra rủi ro", desc: "Rà nhanh 4 mốc phạt quan trọng", icon: "shield-check" },
  { id: "mst", label: "Tra cứu MST công khai", desc: "Tìm mã số thuế & trạng thái doanh nghiệp", icon: "search" },
] as const satisfies readonly { id: string; label: string; desc: string; icon: IconName }[];

export type PlusMenuAction = (typeof LOCKED_PLUS_MENU)[number]["id"];

/** Copy pack §3 — Active Entity Pill template. */
export const LOCKED_ENTITY_PILL = "Đang xét: {EntityName} · {EntityTypeBadge} · Kỳ {TaxYear} ▾";

/** Copy pack §3 — 3-step onboarding. */
export const LOCKED_ONBOARDING = {
  step1Crumb: "Tạo hồ sơ chủ thể thuế đầu tiên",
  step1Question: "Bạn muốn Nobi hỗ trợ cho hồ sơ nào của bạn trước?",
  step1Sub:
    "Mỗi nguồn thu hay cơ sở kinh doanh của bạn là một hồ sơ riêng trong Kho hồ sơ — giúp tách bạch số liệu giữa lương công ty, freelance, Hộ kinh doanh và nhà cho thuê trên từng ngữ cảnh trò chuyện riêng.",
  typeDescriptions: {
    salaried: "Lương 1 hoặc nhiều công ty, thưởng, ESOP, người phụ thuộc",
    freelancer: "Khấu trừ 10%, thu nhập nước ngoài, Upwork/YouTube/KOL, đầu tư",
    hkd: "Cửa hàng, F&B, Shopee/TikTok Shop, dịch vụ cá nhân",
    rental: "Hợp đồng thuê, tờ khai cho thuê tài sản, mốc miễn thuế theo kỳ",
    sme: "Hiện hỗ trợ tra cứu luật tham khảo — chưa áp dụng Đèn giao thông hay gói hồ sơ TNDN ở bản v1",
  } satisfies Record<EntityType, string>,
  namePlaceholder:
    'Đặt tên dễ nhớ (vd: "HKD Tiệm Cà Phê Mây" hoặc "Lương & Freelance của mình")',
  moreEntitiesLink: "+ Mình có nhiều hơn 1 hồ sơ (tạo thêm ngay sau bước này)",
  step2Question: "Hồ sơ này đang giữ số liệu ở đâu?",
  sources: [
    "KiotViet",
    "Sapo",
    "MISA (eShop / AMIS / meInvoice)",
    "Shopee / TikTok Shop",
    "eTax Mobile / Chứng từ HR",
    "Chỉ có sao kê ngân hàng",
    "Ghi sổ tay / Chưa có sổ gì cả",
  ],
  noBooksSource: "Ghi sổ tay / Chưa có sổ gì cả",
  noBooksHelper:
    "Chưa có sổ sách gì cũng không sao cả — Nobi sẽ chỉ bạn từng bước lấy đúng file từ ngân hàng hoặc app bán hàng.",
  step3Question: "Mục tiêu gấp nhất cho hồ sơ này?",
  goals: [
    "Kiểm tra xem có đang bị rủi ro phạt thuế không",
    "Chuẩn bị bộ hồ sơ khai / quyết toán thuế",
    "Mới nhận thông báo thuế hoặc lỡ trễ hạn, cần gỡ rối",
    "Chỉ muốn hỏi nhanh luật thuế 2026",
  ],
  recommendedTag: "Khuyên dùng",
  submitCta: "Tạo hồ sơ & gặp Nobi",
  saving: "Đang tạo hồ sơ cho bạn...",
} as const;

/** Copy pack §5 — Guided Retrieval Card + sample playbooks + HR template. */
export const LOCKED_RETRIEVAL = {
  header: "Hướng dẫn lấy chứng từ — {SoftwareName}",
  subtitle: "Mất khoảng 2 phút · Chọn đúng file bên dưới để Nobi đọc chính xác",
  fileLabel: "File đúng trông như thế này:",
  avoidLabel: "Lưu ý tránh nhầm:",
  staleUi:
    "Giao diện ứng dụng có thể thay đổi sau bản cập nhật gần nhất — nếu vị trí nút khác, cứ chụp màn hình gửi Nobi chỉ tiếp nhé.",
  cta: "Mở khung tải file lên Nobi",
  playbooks: {
    misa: {
      steps: [
        "1. Mở MISA eShop → Báo cáo → Bán hàng → Tổng hợp doanh thu theo kỳ",
        "2. Chọn khoảng thời gian đủ 4 quý (01/01–31/12)",
        "3. Bấm Xuất khẩu → chọn Excel (.xlsx) và tải lên Nobi",
      ],
      file: "Bao_cao_doanh_thu_MISA_2026.xlsx — có cột Ngày chứng từ, Doanh thu, Thuế GTGT",
      avoid: 'Không tải "Báo cáo lãi lỗ ước tính" vì thiếu mã hóa đơn và kỳ đối soát.',
    },
    shopee: {
      steps: [
        "1. Vào Kênh Người Bán → Tài chính → Thu nhập của tôi",
        "2. Chọn tab Đã thanh toán → lọc đủ từng quý hoặc cả năm",
        "3. Tải Báo cáo thu nhập (.xlsx) và mục Chứng từ khấu trừ thuế sàn",
      ],
      file: "Income_released_2026.xlsx — có cột Tổng tiền sàn thanh toán, Thuế GTGT/TNCN sàn đã khấu trừ",
      avoid:
        'Không tải "Danh sách đơn hàng" (Order List) — file này không thể hiện phần sàn đã khấu trừ thuế hộ.',
    },
    bank: {
      steps: [
        "1. Mở app ngân hàng → chọn tài khoản nhận tiền kinh doanh → Sao kê tài khoản",
        "2. Chọn kỳ sao kê theo từng quý hoặc cả năm → Xuất file Excel/CSV (ưu tiên hơn PDF)",
        "3. Tải lên Nobi — hệ thống sẽ tự che số tài khoản trước khi phân tích",
      ],
      file: "SaoKe_TCB_Q1_Q4_2026.xlsx — có cột Ngày giao dịch, Nội dung chuyển khoản, Phát sinh Có",
      avoid:
        "Không chụp từng màn hình lẻ khi có trên 20 giao dịch — rất dễ sót dòng và sai tổng doanh thu.",
    },
  },
  hrButton: "Chép mẫu tin nhắn gửi HR xin Chứng từ khấu trừ",
  hrTemplate:
    "Chào anh/chị phòng Nhân sự, em là {HoTen} (MST/CCCD: ...). Để làm quyết toán thuế TNCN năm {Nam}, nhờ anh/chị gửi giúp em Chứng từ khấu trừ thuế TNCN điện tử (file PDF/XML) và Thư xác nhận thu nhập năm {Nam} ạ. Em cảm ơn anh/chị nhiều!",
} as const;

export type RiskLevel = "green" | "amber" | "red" | "insufficient" | "na" | "hypothetical";

/** Copy pack §6 — status badges (full web banner + Atum short badge). */
export const LOCKED_RISK_LEVELS: Record<RiskLevel, { banner: string; short: string }> = {
  green: { banner: "KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA", short: "Chưa ghi nhận rủi ro" },
  amber: { banner: "CẦN XỬ LÝ SỚM TRƯỚC HẠN", short: "Cần xử lý trước hạn" },
  red: { banner: "CÓ NGUY CƠ PHẠT — NÊN GỠ NGAY", short: "Có nguy cơ phạt" },
  insufficient: { banner: "CHƯA ĐỦ CHỨNG TỪ ĐỂ KẾT LUẬN", short: "Chưa đủ dữ liệu" },
  na: { banner: "KHÔNG ÁP DỤNG CHO HỒ SƠ NÀY", short: "Không áp dụng" },
  hypothetical: {
    banner: "GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)",
    short: "Giả định tạm",
  },
};

/** Copy pack §6 — green subcopy. */
export const LOCKED_RISK_GREEN_SUB =
  "Đã đối chiếu 14 hạng mục theo quy định hiệu lực đến {asOfDate} trên hồ sơ bạn cung cấp. Chưa kiểm tra được các tài khoản ngân hàng hoặc tiền mặt ngoài bộ chứng từ đã tải lên.";

/** Copy pack §7 — catalog & message packs (verbatim, rendered on `/chinh-sach/chinh-sach-ve-gia`). */
export const LOCKED_CATALOG = {
  products: [
    {
      sku: "risk_audit",
      name: "Kiểm Tra Rủi Ro Thuế Toàn Diện",
      price: "190.000đ",
      includes: "Tặng kèm 20 tin nhắn hỏi sâu cùng Nobi",
      tagline:
        "Biết chính xác mình có đang hở sườn ở đâu không — trước khi cơ quan thuế gửi thông báo.",
      bullets: [
        "Báo cáo Đèn Giao Thông (14 hạng mục rủi ro HKD & TNCN 2026)",
        "Ước tính khung phạt hành chính hiện hành & tiền chậm nộp 0,03%/ngày (nếu có)",
        "Kế hoạch xử lý gọn trong 30 ngày + Lịch thuế cá nhân (.ics)",
      ],
    },
    {
      sku: "filing_pack",
      name: "Bộ Hồ Sơ Khai & Quyết Toán Thuế",
      price: "390.000đ",
      includes: "Tặng kèm 30 tin nhắn hỏi đáp cùng Nobi",
      tagline:
        "Xong sổ sách, tối ưu mọi khoản giảm trừ & hoàn thuế hợp lệ — chỉ việc nhập theo đúng từng ô.",
      bullets: [
        "Sổ doanh thu S1a/S2a-HKD (Excel có công thức, TT 152/2025) hoặc Bảng tổng hợp TNCN đa nguồn",
        "So sánh cách tính lợi nhất (% doanh thu vs 15% lợi nhuận / tối ưu miễn thuế & hoàn thuế)",
        "Bản nháp tờ khai đúng mẫu hiện hành + Hướng dẫn điền từng ô trên eTax Mobile / HTKK",
      ],
    },
    {
      sku: "tax_rescue",
      name: "Hồ Sơ Gỡ Rối & Giải Trình Thuế",
      price: "590.000đ",
      includes: "Tặng kèm 50 tin nhắn đồng hành cùng Nobi",
      tagline:
        "Dành cho trường hợp đã trễ hạn, lệch doanh thu sàn/ngân hàng hoặc vừa nhận thông báo thuế.",
      bullets: [
        "Bảng tính chi tiết tiền thuế bổ sung, tiền phạt khung cá nhân & lãi chậm nộp 0,03%/ngày",
        "Lộ trình khai bổ sung từng bước & danh sách tình tiết giảm nhẹ hợp lệ",
        "Bản nháp Công văn giải trình (DOCX/PDF) sẵn sàng rà soát trước khi gửi cơ quan thuế",
      ],
    },
  ],
  packs: [
    {
      sku: "msg_pack_unlock_mini",
      name: "Gói mở khóa 20 tin nhắn",
      price: "70.000đ",
      sub: "Mở khóa trò chuyện cùng Nobi · Không ảnh hưởng ưu đãi lần đầu cho gói 40 tin",
    },
    {
      sku: "msg_pack_s",
      name: "Gói 40 tin nhắn",
      price: "150.000đ",
      firstTimeBadge: "-53% Lần đầu",
      firstTimePrice: "70.000đ",
    },
    {
      sku: "monthly_pass",
      name: "Nobi Đồng Hành 30 Ngày (200 tin nhắn)",
      price: "350.000đ",
      sub: "~1.750đ/lượt hỏi · Nhắc hạn thuế, rà hóa đơn và hỏi Nobi suốt tháng",
    },
  ],
  reassurance: "Tự động mở hồ sơ ngay sau khi chuyển khoản · Không cần gửi ảnh chụp biên lai.",
} as const;

/** Short entity-type badges used in the Active Entity Pill (mockup M03 `TYPES.b`). */
export const ENTITY_TYPE_BADGE: Record<EntityType, string> = {
  salaried: "Làm công ăn lương",
  freelancer: "Freelancer",
  hkd: "Hộ kinh doanh",
  rental: "Cho thuê nhà",
  sme: "Doanh nghiệp nhỏ",
};

/** Non-legal interface microcopy not yet locked by the copy pack. */
export const DRAFT_UI = {
  brand: "Nobitax",
  assistant: "Nobi",
  menuOpen: "Mở menu",
  menuClose: "Đóng menu",
  help: "Trợ giúp & chính sách",
  today: "Hôm nay",
  chatNav: "Trò chuyện với Nobi",
  chatNavDesc: "Hỏi luật, tính thuế, rà rủi ro",
  navSection: "Không gian làm việc",
  darkChat: "Giao diện chat tối",
  signOut: "Đăng xuất",
  policies: "Chính sách",
  loading: "Đang tải...",
  retry: "Thử lại",
  close: "Đóng",
  back: "Quay lại",
  next: "Tiếp tục",
  cancel: "Hủy",
  genericError: "Có lỗi khi kết nối máy chủ. Bạn thử lại sau ít phút nhé.",
  signInEmailLabel: "Email",
  signInNameLabel: "Tên hiển thị (không bắt buộc)",
  signInEmailPlaceholder: "ten@email.com",
  signInNote: "Chưa trả lời câu hỏi thuế nào ở bước này.",
  addEntityTitle: "Thêm chủ thể thuế",
  entityNameLabel: "Tên hồ sơ",
  entityActive: "Đang xét",
  entityOpenInChat: "Mở trong chat",
  entitySwitching: "Đang chuyển hồ sơ...",
  entitySwitched: "Đã chuyển sang hồ sơ {name} — Nobi bắt đầu ngữ cảnh mới, không mang số liệu hồ sơ cũ.",
  step: "Bước {n}/3",
  sendLabel: "Gửi",
  attachLabel: "Tải chứng từ",
  plusLabel: "Thêm thao tác",
  starterRemaining: "Còn {n}/5",
  mstPrefill: "Tra giúp mình MST và tình trạng hoạt động của: ",
  waitingRetry: "Thử gửi lại",
  noEntityTitle: "Bạn cần chọn một hồ sơ chủ thể thuế trước khi hỏi Nobi.",
  noEntityCta: "+ Thêm chủ thể thuế",
  reconsentCta: "Xem & xác nhận bản cập nhật",
  pricingLink: "Xem bảng giá",
  articleVerify: "Đối chiếu văn bản gốc",
  articleOpenVbpl: "Mở văn bản gốc trên vbpl.vn",
  articleBody:
    "Nobi trích dẫn văn bản này trong câu trả lời. Bạn mở văn bản gốc để đối chiếu đúng Điều/Khoản và ngày hiệu lực trước khi áp dụng.",
  vaultTitle: "Kho hồ sơ",
  uploadTitle: "Tải chứng từ",
  scopedTitle: "Một xác nhận trước khi tải chứng từ",
  scopedCta: "Đồng ý & tải chứng từ",
  scopedNote: "Chỉ hỏi một lần · Hỏi luật và quyền riêng tư không cần bước này.",
  dropTitle: "Kéo thả file vào đây",
  dropSub: "PDF, Excel .xlsx/.xls, CSV, hóa đơn XML, ảnh JPG/PNG · tối đa 25 MB",
  dropPick: "Chọn file từ máy",
  filesTitle: "Chứng từ vừa tải lên",
  filesEmpty: "Chưa có file nào trong phiên này.",
  fileUploading: "Đang tải lên",
  fileDone: "Đã nhận vào kho",
  fileFailed: "Chưa tải lên được",
  copied: "Đã chép vào bộ nhớ tạm",
  hrTab: "eTax Mobile",
  riskTitle: "Đèn giao thông rủi ro",
  riskPreRun:
    "Chưa có lần rà soát nào cho hồ sơ này. Bạn chạy kiểm tra nhanh trong chat hoặc tải thêm chứng từ để Nobi có đủ dữ liệu đối chiếu.",
  riskUnchecked: "Phạm vi chưa kiểm tra",
  riskUncheckedItems: [
    "Toàn bộ 14 hạng mục — chưa có lần chạy nào cho hồ sơ này.",
    "Sao kê ngân hàng, báo cáo sàn và chứng từ gốc chưa được đối chiếu.",
    "Các hồ sơ chủ thể thuế khác của bạn được rà soát riêng.",
  ],
  riskFreeTag: "Rà nhanh miễn phí",
  riskLegend: "Cách đọc Đèn giao thông",
  privacyConsentSection: "Tùy chọn đồng thuận",
  privacyDocSection: "Xử lý chứng từ tài chính",
  privacyDocOn: "Đang bật",
  privacyDocOff: "Chưa bật",
  privacyDocWithdraw: "Rút đồng ý xử lý chứng từ",
  privacyDocGrant: "Bật xử lý chứng từ",
  privacyVaultSection: "Kho chứng từ & tự động dọn dẹp",
  privacyRetentionSaved: "Đã lưu thời hạn tự động xóa",
  privacyRightsSection: "Quyền của chủ thể dữ liệu",
  privacyRequests: "Yêu cầu của bạn",
  privacyNoRequests: "Chưa có yêu cầu nào.",
  privacyExportSent: "Đã gửi yêu cầu xuất dữ liệu",
  privacyExportDownload: "Tải dữ liệu (.json)",
  privacyErasureSent: "Đã gửi yêu cầu xóa vĩnh viễn",
  privacyPurged: "Đã đưa {n} file gốc vào hàng đợi xóa",
  privacyReceived: "Tiếp nhận {date} · Hạn hoàn tất {due}",
  privacyOverdue: "Quá hạn xử lý",
  privacyRequestType: { export: "Xuất dữ liệu", erasure: "Xóa vĩnh viễn", access: "Truy cập dữ liệu", correction: "Chỉnh sửa dữ liệu" },
  confirmStep2: "Bước 2/2 · Nhập {word} để xác nhận",
  confirmWord: "XÓA",
  atumNoClaim: "Thiếu mã lời mời liên kết từ Atum. Bạn mở lại liên kết từ ứng dụng Atum nhé.",
  atumCancelled: "Đã hủy lời mời liên kết. Không có gì được liên kết với Atum.",
  atumBackToChat: "Về trò chuyện với Nobi",
  policyDraftNote:
    "Bản cấu trúc tham khảo — văn bản pháp lý chính thức đang được hoàn thiện và sẽ thay thế nội dung này.",
  policyUpdated: "Phiên bản {version}",
  policyOperator: "Đơn vị vận hành: CTY ANKA",
  policyIndexTitle: "Chính sách của Nobitax",
} as const;

export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
