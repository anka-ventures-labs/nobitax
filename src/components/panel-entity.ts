import type { AtumPanelEntity } from "@anka-ventures/expert-react";
import { RISK_CATEGORIES } from "@/lib/copy/nobi-copy";

/** Labels say only the document type and period: never a taxpayer name or tax code. */
const REPORT_LABELS: Readonly<Record<string, string>> = {
  risk_audit: "Rà soát rủi ro",
  filing_pack: "Bộ hồ sơ khai thuế",
  tax_rescue: "Hồ sơ gỡ rối thuế",
};
const MAX_LABEL_CHARACTERS = 48;

function shortLabel(name: string, period: number): string {
  const suffix = ` ${period}`;
  const room = MAX_LABEL_CHARACTERS - suffix.length;
  const characters = Array.from(name.normalize("NFC"));
  return (
    (characters.length > room ? `${characters.slice(0, room - 1).join("").trimEnd()}…` : name.normalize("NFC")) +
    suffix
  );
}

export function reportPanelEntity(run: {
  id: string;
  sku: string;
  taxYear: number;
}): AtumPanelEntity | null {
  const name = REPORT_LABELS[run.sku];
  return name
    ? {
        kind: run.sku === "risk_audit" ? "tax_document" : "declaration",
        id: run.id,
        label: shortLabel(name, run.taxYear),
      }
    : null;
}

export function riskPanelEntity(
  profile: { id: string; taxYear: number },
  riskId: string,
): AtumPanelEntity | null {
  const category = RISK_CATEGORIES.find(({ id }) => id === riskId);
  return category
    ? {
        kind: "risk_item",
        id: `${profile.id}:${category.id}`,
        label: shortLabel(category.label, profile.taxYear),
      }
    : null;
}
