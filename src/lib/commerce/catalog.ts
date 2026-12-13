export type ProductSku =
  | "risk_audit"
  | "filing_pack"
  | "tax_rescue"
  | "msg_pack_unlock_mini"
  | "msg_pack_s"
  | "monthly_pass";

export type ProductKind = "anchor" | "pack" | "pass";

export interface ProductConfig {
  readonly sku: ProductSku;
  readonly name: string;
  readonly basePriceVnd: number;
  readonly firstTimePriceVnd?: number;
  readonly compactPrice: string;
  readonly bonusMessages: number;
  readonly kind: ProductKind;
  readonly sellable: boolean;
  readonly rolloutStage: string;
  readonly unlockGateOnly?: boolean;
  readonly durationDays?: number;
  readonly consumesFirstTimeOffer: boolean;
  readonly tagline: string;
  readonly bullets: readonly string[];
}

export const PRODUCT_CATALOG: Readonly<Record<ProductSku, ProductConfig>> = Object.freeze({
  risk_audit: {
    sku: "risk_audit",
    name: "Kiểm Tra Rủi Ro Thuế Toàn Diện",
    basePriceVnd: 190_000,
    compactPrice: "190k",
    bonusMessages: 20,
    kind: "anchor",
    sellable: true,
    rolloutStage: "stage_1",
    consumesFirstTimeOffer: false,
    tagline: "Rà soát 14 hạng mục rủi ro thuế HKD & TNCN 2026 trên chứng từ thực tế",
    bullets: [
      "Bảng phân loại rủi ro 14 hạng mục tuân thủ thuế HKD & TNCN 2026 trên chứng từ thực tế",
      "Ước tính khung phạt hành chính hiện hành & tiền chậm nộp 0,03%/ngày (nếu có)",
      "Thư tư vấn cá nhân hóa + kế hoạch xử lý gọn trong 30 ngày + Lịch thuế cá nhân (.ics)",
    ],
  },
  filing_pack: {
    sku: "filing_pack",
    name: "Bộ Hồ Sơ Khai & Quyết Toán Thuế",
    basePriceVnd: 390_000,
    compactPrice: "390k",
    bonusMessages: 30,
    kind: "anchor",
    sellable: true,
    rolloutStage: "stage_2",
    consumesFirstTimeOffer: false,
    tagline: "Sổ doanh thu có công thức + so sánh phương pháp + bản nháp tờ khai",
    bullets: [
      "Sổ doanh thu S1a/S2a-HKD (Excel có công thức, TT 152/2025) hoặc Bảng tổng hợp TNCN đa nguồn",
      "So sánh cách tính lợi nhất (% doanh thu vs 15% lợi nhuận / tối ưu miễn thuế & hoàn thuế)",
      "Bản nháp tờ khai đúng mẫu hiện hành + Hướng dẫn điền từng ô trên eTax Mobile / HTKK",
    ],
  },
  tax_rescue: {
    sku: "tax_rescue",
    name: "Hồ Sơ Gỡ Rối & Giải Trình Thuế",
    basePriceVnd: 590_000,
    compactPrice: "590k",
    bonusMessages: 50,
    kind: "anchor",
    sellable: true,
    rolloutStage: "stage_3",
    consumesFirstTimeOffer: false,
    tagline: "Đối soát tồn đọng nhiều năm, trình tự khai bổ sung 01/KHBS & Công văn giải trình điền sẵn",
    bullets: [
      "Bảng Excel đối soát tồn đọng 2024–2026 có công thức sống tính thuế & tiền chậm nộp 0,03%/ngày",
      "Trình tự nộp tờ khai bổ sung 01/KHBS từng kỳ trên HTKK & thuedientu.gdt.gov.vn",
      "Công văn giải trình thuế điền sẵn thông tin + bộ câu hỏi chuẩn bị khi cơ quan thuế liên hệ",
    ],
  },
  msg_pack_unlock_mini: {
    sku: "msg_pack_unlock_mini",
    name: "Mở khóa nhanh",
    basePriceVnd: 70_000,
    compactPrice: "70k",
    bonusMessages: 20,
    kind: "pack",
    sellable: true,
    rolloutStage: "stage_1",
    unlockGateOnly: true,
    consumesFirstTimeOffer: false, // Moon pricing-v2 parity: one-time unlock pack for first-time users; does NOT burn first-time 40-msg discount!
    tagline: "20 tin nhắn để tiếp tục hỏi Nobi",
    bullets: ["20 lượt hỏi đáp cùng Nobi, không hết hạn"],
  },
  msg_pack_s: {
    sku: "msg_pack_s",
    name: "Gói 40 tin nhắn",
    basePriceVnd: 150_000,
    firstTimePriceVnd: 70_000,
    compactPrice: "70k",
    bonusMessages: 40,
    kind: "pack",
    sellable: true,
    rolloutStage: "stage_1",
    consumesFirstTimeOffer: true,
    tagline: "40 lượt hỏi sâu cùng Nobi — ưu đãi -53% cho lần nạp đầu tiên",
    bullets: ["40 lượt hỏi đáp cùng Nobi, không hết hạn"],
  },
  monthly_pass: {
    sku: "monthly_pass",
    name: "Nobi Đồng Hành 30 Ngày (200 tin nhắn)",
    basePriceVnd: 350_000,
    compactPrice: "350k",
    bonusMessages: 200,
    kind: "pass",
    sellable: true,
    rolloutStage: "stage_1",
    durationDays: 30,
    consumesFirstTimeOffer: true, // Moon pricing-v2 parity: paid monthly_pass consumes first-time eligibility
    tagline: "Nhắc hạn thuế, rà hóa đơn và hỏi Nobi suốt tháng",
    bullets: ["200 lượt hỏi đáp trong 30 ngày kể từ lúc thanh toán"],
  },
});

export const SELLABLE_CATALOG_ORDER: readonly ProductSku[] = [
  "risk_audit",
  "filing_pack",
  "tax_rescue",
  "msg_pack_unlock_mini",
  "msg_pack_s",
  "monthly_pass",
];

export interface ResolvedPriceResult {
  sku: ProductSku;
  basePriceVnd: number;
  finalPriceVnd: number;
  firstTimeApplied: boolean;
  discountBadge: string | null;
}

/**
 * Moon `pricing-v2` first-time eligibility rule (`ARCHITECTURE_PLAN.md §1.2 row 2`):
 * - `msg_pack_unlock_mini` does NOT consume first-time eligibility for `msg_pack_s`.
 * - Paid `msg_pack_s` or `monthly_pass` DOES consume first-time eligibility.
 * - If eligibility lookup throws, fail open to the lower first-time price (70,000đ).
 */
export async function isFirstMessagePackTopUp(
  lookupPaidSkus: () => Promise<readonly ProductSku[]>,
): Promise<boolean> {
  try {
    const paidSkus = await lookupPaidSkus();
    return !paidSkus.some(
      (sku) => PRODUCT_CATALOG[sku]?.consumesFirstTimeOffer === true,
    );
  } catch {
    // Fail open to the lower first-time price per Moon pricing-v2 rule
    return true;
  }
}

export async function resolvePurchasePrice(
  sku: ProductSku,
  lookupPaidSkus: () => Promise<readonly ProductSku[]>,
): Promise<ResolvedPriceResult> {
  const cfg = PRODUCT_CATALOG[sku];
  if (!cfg) {
    throw new Error(`Unknown SKU: ${sku}`);
  }
  if (sku === "msg_pack_s" && cfg.firstTimePriceVnd !== undefined) {
    const eligibleFirstTime = await isFirstMessagePackTopUp(lookupPaidSkus);
    if (eligibleFirstTime) {
      return {
        sku,
        basePriceVnd: cfg.basePriceVnd,
        finalPriceVnd: cfg.firstTimePriceVnd,
        firstTimeApplied: true,
        discountBadge: "-53% Lần đầu",
      };
    }
  }
  return {
    sku,
    basePriceVnd: cfg.basePriceVnd,
    finalPriceVnd: cfg.basePriceVnd,
    firstTimeApplied: false,
    discountBadge: null,
  };
}
