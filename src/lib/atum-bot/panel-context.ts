import type { AtumPanelContext } from "@anka-ventures/expert-atum/bot-api";
import { requireDocumentConsent } from "@/lib/consent/service";
import { RISK_CATEGORIES } from "@/lib/copy/nobi-copy";
import type { NobitaxRepository, TaxEntityRecord } from "@/lib/db";
import { findDeliverableRunByIdAsync } from "@/lib/deliverables/store";
import { buildEntityScopeParts } from "@/lib/entities/vault";

const VAULT_PATH = /^\/kho-ho-so(?:\/([^/]+))?$/;
const RISK_PATH = "/rui-ro";

const REPORT_NAMES: Readonly<Record<string, string>> = {
  risk_audit: "Báo cáo rà soát rủi ro",
  filing_pack: "Bộ hồ sơ khai thuế",
  tax_rescue: "Hồ sơ gỡ rối và giải trình thuế",
};

interface OpenItem {
  readonly kind: "tax_document" | "declaration" | "risk_item";
  readonly name: string;
}

async function findVaultItem(
  repo: NobitaxRepository,
  entity: TaxEntityRecord,
  id: string,
): Promise<OpenItem | null> {
  // The scoped read, without the audit entry: an unverified hint must not write anything.
  const document = await repo.findVaultDocumentInScope(buildEntityScopeParts(entity), id);
  if (document) {
    await requireDocumentConsent(entity.accountId, () => true, undefined, repo);
    return document.status === "purged" || document.status === "refused"
      ? null
      : { kind: "tax_document", name: `Chứng từ đã tải lên, kỳ ${document.taxPeriod}` };
  }
  const run = await findDeliverableRunByIdAsync(id, repo);
  if (!run || run.accountId !== entity.accountId || run.entityId !== entity.id ||
      run.taxYear !== entity.taxYear) return null;
  const name = REPORT_NAMES[run.sku];
  return name
    ? {
        kind: run.sku === "risk_audit" ? "tax_document" : "declaration",
        name: `${name}, kỳ ${run.taxYear}`,
      }
    : null;
}

function findRiskItem(entity: TaxEntityRecord, id: string): OpenItem | null {
  const split = id.lastIndexOf(":");
  const category = RISK_CATEGORIES.find((candidate) => candidate.id === id.slice(split + 1));
  return category && id.slice(0, split) === entity.id
    ? { kind: "risk_item", name: `Hạng mục rủi ro "${category.label}", kỳ ${entity.taxYear}` }
    : null;
}

async function resolveOpenPlace(
  repo: NobitaxRepository,
  entity: TaxEntityRecord,
  { routeId, path, entity: hint }: AtumPanelContext,
): Promise<string | null> {
  if (routeId === "risk") {
    if (path !== undefined && path !== RISK_PATH) return null;
    if (!hint) return "Trang Kiểm tra rủi ro";
    return (hint.kind === "risk_item" && findRiskItem(entity, hint.id)?.name) || null;
  }
  if (routeId !== "vault") return null;
  const matched = path === undefined ? null : VAULT_PATH.exec(path);
  if (path !== undefined && !matched) return null;
  const pathId = matched?.[1];
  if (pathId !== undefined && hint && pathId !== hint.id) return null;
  const id = hint?.id ?? pathId;
  if (id === undefined) return "Trang Kho hồ sơ";
  const item = await findVaultItem(repo, entity, id);
  return item && (!hint || hint.kind === item.kind) ? item.name : null;
}

/**
 * Turn the panel hint into one sentence for the model, using only what the
 * user's own active profile contains. Labels, paths and ids from the hint are
 * never repeated. Anything unknown, conflicting or owned by someone else is
 * simply no context.
 */
export async function describeAtumPanelItem(
  repo: NobitaxRepository,
  entity: TaxEntityRecord,
  context: AtumPanelContext,
): Promise<string | null> {
  try {
    const active = await repo.getActiveTaxEntity(entity.accountId);
    if (!active || active.id !== entity.id || active.entityRevision !== entity.entityRevision ||
        active.taxYear !== entity.taxYear) return null;
    const place = await resolveOpenPlace(repo, active, context);
    return (
      place &&
      `Người dùng đang mở trong Nobitax: ${place}. Nếu tin nhắn nói "cái này" hay "mục này" thì hiểu là mục đó. Nếu tin nhắn nêu nội dung khác thì theo tin nhắn. Đây không phải là yêu cầu thực hiện thao tác nào.`
    );
  } catch {
    return null;
  }
}
