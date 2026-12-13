import {
  evaluateSalesOpportunity,
  renderSalesOpportunityPrompt,
  type SalesHistoryMessage,
  type SalesOpportunityDecision,
  type SalesProductRule,
} from "@anka-ventures/expert-commerce";
import {
  defineAppNavigationMap,
  renderAppNavigationPrompt,
  type InlineActionChip,
} from "@anka-ventures/expert-runtime";
import type { NobiToolName } from "./tools";

export const NOBITAX_APP_NAVIGATION = defineAppNavigationMap({
  appName: "Nobitax",
  routes: [
    {
      id: "chat",
      path: "/chat",
      label: "Chat với Nobi",
      description:
        "Trò chuyện hỏi đáp luật thuế, bấm nút `+` bên trái ô nhập để tải ảnh/chứng từ hoặc tra cứu MST công khai.",
      whenToSuggest: "Người dùng muốn hỏi tiếp hoặc tải nhanh ảnh/file chứng từ trong phiên chat.",
    },
    {
      id: "vault",
      path: "/kho-ho-so",
      label: "Kho hồ sơ",
      description:
        "Quản lý hồ sơ thuế theo từng chủ thể, xem tiến độ chứng từ bắt buộc và tải lại các báo cáo/bộ hồ sơ đã tạo.",
      whenToSuggest: "Người dùng muốn xem tài liệu đã tải lên, kiểm tra tiến độ hồ sơ, hoặc mở lại báo cáo đã mua.",
    },
    {
      id: "upload",
      path: "/tai-lieu",
      label: "Bổ sung & xác nhận chứng từ",
      description:
        "Tải sao kê ngân hàng, báo cáo sàn Shopee/TikTok, MISA, XML hóa đơn, xác nhận số liệu mờ [?] hoặc khai kỳ không phát sinh.",
      whenToSuggest: "Người dùng cần bổ sung chứng từ chi tiết hoặc xác nhận ô [?] / kỳ không phát sinh.",
    },
    {
      id: "quick-risk",
      path: "/rui-ro",
      label: "Kiểm tra nhanh 4 mốc rủi ro",
      description: "Rà soát miễn phí 4 dấu hiệu rủi ro chính từ thông tin tự khai.",
      whenToSuggest: "Người dùng muốn tự kiểm tra nhanh trước khi tải chứng từ.",
    },
    {
      id: "offers",
      path: "/goi-ho-so",
      label: "Gói dịch vụ (Rà soát rủi ro, Bộ hồ sơ khai thuế, Gỡ rối tồn đọng)",
      description:
        "Xem mẫu thật, điền sẵn thông tin hành chính tờ khai và đặt tạo bộ báo cáo chuyên sâu có kèm tin nhắn Nobi.",
      whenToSuggest: "Người dùng muốn báo cáo kiểm tra 14 hạng mục, bộ Excel/tờ khai sẵn nộp, hoặc hồ sơ giải trình tồn đọng.",
      commerceOnly: true,
    },
    {
      id: "topup",
      path: "/nap-tin-nhan",
      label: "Nạp tin nhắn",
      description: "Mở khóa nhanh hoặc nạp thêm gói tin nhắn để tiếp tục hỏi Nobi.",
      whenToSuggest: "Người dùng hỏi cách mua thêm lượt chat với Nobi.",
      commerceOnly: true,
    },
    {
      id: "profile",
      path: "/profile",
      label: "Tài khoản & Hồ sơ thuế",
      description: "Chuyển đổi hoặc thêm hồ sơ thuế mới, đổi giao diện chat sáng/tối, lấy link Mời bạn bè.",
      whenToSuggest: "Người dùng muốn thêm chủ thể thuế mới, mời bạn bè nhận tin thưởng, hoặc đổi chế độ tối.",
    },
    {
      id: "privacy",
      path: "/profile/privacy",
      label: "Quyền riêng tư & Dữ liệu cá nhân",
      description: "Bật/tắt ghi nhớ dài hạn, nhắc hạn nộp thuế, xuất toàn bộ dữ liệu hoặc yêu cầu xóa dữ liệu.",
      whenToSuggest: "Người dùng hỏi về bảo mật, đồng thuận PDPD, xuất dữ liệu hoặc xóa tài khoản.",
    },
    {
      id: "atum",
      path: "/atum/lien-ket",
      label: "Kết nối Atum",
      description: "Liên kết hoặc ngắt kết nối tài khoản Nobitax với ứng dụng Atum.",
      whenToSuggest: "Người dùng hỏi cách đồng bộ hoặc dùng Nobi trên Atum.",
    },
  ],
  supportPolicy:
    "Hỗ trợ người dùng trực tiếp ngay trong cuộc trò chuyện. Không hướng sang hotline, Zalo hay email hỗ trợ ngoài ứng dụng.",
});

export function renderNobitaxAppNavigationPrompt(commerceFree: boolean): string {
  return renderAppNavigationPrompt(NOBITAX_APP_NAVIGATION, { commerceFree });
}

export const NOBITAX_SALES_RULES: readonly SalesProductRule[] = [
  {
    sku: "tax_rescue",
    label: "Hồ Sơ Gỡ Rối & Giải Trình Thuế",
    priceVnd: 590_000,
    detailHref: "/goi-ho-so?product=tax_rescue",
    sampleHref: "/samples/tax-rescue-sample.html",
    ctaLabel: "Xem Gói Gỡ Rối & Giải Trình",
    explicitPatterns: [
      /goi go roi|giai trinh thue|ho so go roi|tax.?rescue|cong van giai trinh/i,
    ],
    contextualPatterns: [
      /cham nop|tre han|nop tre|khai bo sung|01\/khbs|bi phat|ton dong nhieu nam|truy thu|thong bao thue|co quan thue goi/i,
    ],
  },
  {
    sku: "filing_pack",
    label: "Bộ Hồ Sơ Khai & Quyết Toán Thuế",
    priceVnd: 390_000,
    detailHref: "/goi-ho-so?product=filing_pack",
    sampleHref: "/samples/filing-pack-sample.html",
    ctaLabel: "Xem Bộ Hồ Sơ Khai Thuế",
    explicitPatterns: [
      /bo ho so khai|goi khai thue|filing.?pack|lap so s1a|lap so s2a|lap to khai/i,
    ],
    contextualPatterns: [
      /ke khai|quyet toan|01\/cnkd|02\/qtt|s1a-hkd|s2a-hkd|so doanh thu|so sach ke toan|dien to khai|etax mobile|htkk/i,
    ],
  },
  {
    sku: "risk_audit",
    label: "Rà Soát Rủi Ro 14 Hạng Mục",
    priceVnd: 190_000,
    detailHref: "/goi-ho-so?product=risk_audit",
    sampleHref: "/samples/risk-audit-sample.html",
    ctaLabel: "Xem Rà Soát Rủi Ro 14 Hạng Mục",
    explicitPatterns: [
      /goi ra soat|kiem tra 14 hang muc|risk.?audit|bao cao rui ro/i,
    ],
    contextualPatterns: [
      /rui ro|kiem tra thue|doi chieu sao ke|sai lech doanh thu|hoa don dien tu|san tmdt|shopee|tiktok/i,
    ],
  },
];

export function evaluateNobitaxSalesOpportunity(input: {
  userText: string;
  history: readonly SalesHistoryMessage[];
  commerceFree: boolean;
  ownedSkus?: readonly string[];
}): SalesOpportunityDecision | null {
  if (input.commerceFree) return null;
  const owned = new Set(input.ownedSkus ?? []);
  const rules = NOBITAX_SALES_RULES.map((r) => ({
    ...r,
    alreadyPurchased: owned.has(r.sku),
  }));
  return evaluateSalesOpportunity({
    latestUserText: input.userText,
    history: input.history,
    products: rules,
    commerceFree: input.commerceFree,
    minProactiveUserTurns: 3,
  });
}

export { renderSalesOpportunityPrompt };

function inferUploadSourceFromText(text: string): {
  sourceKind: string;
  label: string;
} | null {
  const lower = text.toLowerCase();
  if (/sao kê|ngân hàng|bank/i.test(lower)) {
    return { sourceKind: "bank_statement", label: "Tải sao kê ngân hàng lên ngay" };
  }
  if (/shopee/i.test(lower)) {
    return { sourceKind: "shopee_settlement", label: "Tải báo cáo Shopee lên ngay" };
  }
  if (/tiktok/i.test(lower)) {
    return { sourceKind: "tiktok_settlement", label: "Tải báo cáo TikTok Shop lên ngay" };
  }
  if (/misa|kiotviet|sapo|sổ bán hàng/i.test(lower)) {
    return { sourceKind: "misa_sales", label: "Tải sổ bán hàng lên ngay" };
  }
  if (/hóa đơn|xml/i.test(lower)) {
    return { sourceKind: "einvoice_xml", label: "Tải hóa đơn XML lên ngay" };
  }
  if (/chứng từ khấu trừ|bảng lương|phiếu lương/i.test(lower)) {
    return { sourceKind: "withholding_certificate", label: "Tải chứng từ khấu trừ lên ngay" };
  }
  if (/tải thêm chứng từ|tải chứng từ|tải ảnh|thiếu dữ liệu|thiếu chứng từ|bổ sung hồ sơ|kho hồ sơ/i.test(lower)) {
    return { sourceKind: "bank_statement", label: "Tải chứng từ / ảnh chụp lên ngay" };
  }
  return null;
}

/**
 * Generates up to 3 seamless, tappable in-bubble action chips for a committed Nobi reply
 * (upload missing document right from the bubble, open MST lookup, view matched deliverable).
 * Strictly enforces commerce-free safety (zero offer chips on Atum/Bot).
 */
export function buildInlineActionsForTurn(input: {
  userText: string;
  replyText: string;
  toolsUsed: readonly NobiToolName[];
  salesOpportunity: SalesOpportunityDecision | null;
  commerceFree: boolean;
}): InlineActionChip[] {
  const actions: InlineActionChip[] = [];
  const combined = `${input.userText}\n${input.replyText}`;

  // 1. Seamless inline upload button whenever Nobi requests/needs evidence or ran checklist/snapshot
  const uploadHint = inferUploadSourceFromText(input.replyText);
  const usedEvidenceTool =
    input.toolsUsed.includes("get_evidence_checklist") ||
    input.toolsUsed.includes("run_risk_snapshot") ||
    input.toolsUsed.includes("get_retrieval_guide");

  if (uploadHint || usedEvidenceTool) {
    actions.push({
      id: `upload:${uploadHint?.sourceKind ?? "bank_statement"}`,
      kind: "upload",
      label: uploadHint?.label ?? "Tải chứng từ lên ngay",
      tone: "primary",
      payload: { sourceKind: uploadHint?.sourceKind ?? "bank_statement" },
    });
  }

  // 2. Seamless MST lookup chip if user or Nobi references checking a tax ID
  if (/tra cứu mst|mã số thuế|kiểm tra mst/i.test(combined)) {
    actions.push({
      id: "lookup:mst",
      kind: "lookup",
      label: "Tra cứu MST công khai",
      tone: "secondary",
    });
  }

  // 3. Soft Moon-style sales action chip (ONLY on web / non-commerce-free surfaces!)
  if (
    !input.commerceFree &&
    input.salesOpportunity &&
    !input.salesOpportunity.alreadyPurchased
  ) {
    const compactPrice = `${Math.round(input.salesOpportunity.priceVnd / 1000)}k`;
    actions.push({
      id: `offer:${input.salesOpportunity.sku}`,
      kind: "offer",
      label: input.salesOpportunity.ctaLabel,
      subtitle: compactPrice,
      href: input.salesOpportunity.detailHref,
      tone: actions.length === 0 ? "primary" : "accent",
      payload: { sku: input.salesOpportunity.sku },
    });
  }

  // 4. Direct navigation chip for Kho hồ sơ / Quyền riêng tư if explicitly discussed
  if (
    actions.length < 3 &&
    /quyền riêng tư|xóa dữ liệu|xuất dữ liệu|đồng thuận/i.test(input.userText)
  ) {
    actions.push({
      id: "nav:privacy",
      kind: "navigate",
      label: "Mở Quyền riêng tư",
      href: "/profile/privacy",
      tone: "secondary",
    });
  }

  return actions.slice(0, 3);
}
