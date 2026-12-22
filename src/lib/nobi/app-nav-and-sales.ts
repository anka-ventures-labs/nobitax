import {
  evaluateSalesOpportunity,
  renderSalesOpportunityPrompt,
  type SalesHistoryMessage,
  type SalesOpportunityDecision,
  type SalesProductRule,
} from "@anka-ventures/expert-commerce";
import type { InlineActionChip } from "@anka-ventures/expert-runtime";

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

/** The one sales button of a reply. Never on a commerce-free surface. */
export function buildSalesOfferChip(
  opportunity: SalesOpportunityDecision | null,
  options: { commerceFree: boolean; primary: boolean },
): InlineActionChip | null {
  if (options.commerceFree || !opportunity || opportunity.alreadyPurchased) return null;
  return {
    id: `offer:${opportunity.sku}`,
    kind: "offer",
    label: opportunity.ctaLabel,
    subtitle: `${Math.round(opportunity.priceVnd / 1000)}k`,
    href: opportunity.detailHref,
    tone: options.primary ? "primary" : "accent",
    payload: { sku: opportunity.sku },
  };
}
