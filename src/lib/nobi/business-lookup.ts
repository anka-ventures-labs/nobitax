import {
  createFixtureBusinessLookupProvider,
  lookupPublicBusinessTaxId,
  type CivilDate,
  type RawPublicBusinessRecord,
} from "@nobitax/legal-core";

// Deterministic public registry fixture entries (zero personal CCCDs exposed; sanitized by `@nobitax/legal-core`)
const DEV_PUBLIC_BUSINESS_FIXTURES: readonly RawPublicBusinessRecord[] = [
  {
    legalName: "CÔNG TY TNHH CÀ PHÊ MÂY VIỆT NAM",
    taxCode: "0312345678",
    operatingStatus: "active",
    managingTaxAuthority: "Chi cục Thuế khu vực Quận 1 - TP.HCM",
    sourceUrl: "https://dangkykinhdoanh.gov.vn/0312345678",
    ownerCccd: "079090001234", // Must ALWAYS be stripped by `lookupPublicBusinessTaxId`!
  },
  {
    legalName: "CÔNG TY TNHH THƯƠNG MẠI BỎ ĐỊA CHỈ",
    taxCode: "0109998887",
    operatingStatus: "abandoned_address",
    managingTaxAuthority: "Chi cục Thuế quận Cầu Giấy - Hà Nội",
    sourceUrl: "https://tracuunnt.gdt.gov.vn/0109998887",
  },
];

/** The current provider only serves fixtures. Its records must be shown as test data. */
export const BUSINESS_LOOKUP_IS_TEST_DATA = true;

export function isBusinessLookupEnabled(): boolean {
  const flag = process.env.NOBITAX_PUBLIC_MST_LOOKUP_ENABLED;
  return flag === "1" || flag === "true";
}

/** The one gated lookup, shared by the lookup sheet and the in-chat action. */
export async function lookupBusinessTaxId(query: string, lookupDate: CivilDate) {
  const featureEnabled = isBusinessLookupEnabled();
  const result = await lookupPublicBusinessTaxId({
    query,
    lookupDate,
    featureEnabled,
    provider: createFixtureBusinessLookupProvider(DEV_PUBLIC_BUSINESS_FIXTURES),
  });
  return { featureEnabled, result };
}
