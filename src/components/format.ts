import { ENTITY_COPY } from "@/lib/copy/nobi-copy";
import type { EntityType } from "@/lib/db/types";
import { DRAFT_UI, ENTITY_TYPE_BADGE } from "./copy/ui-copy";

export function entityTypeBadge(type: EntityType): string {
  return ENTITY_TYPE_BADGE[type] ?? type;
}

export function entityTypeFull(type: EntityType): string {
  return ENTITY_COPY.types[type] ?? type;
}

/** `Đang xét: {EntityName} · {EntityTypeBadge} · Kỳ {TaxYear} ▾` split into pill parts. */
export function entityPillParts(entity: { customName: string; entityType: EntityType; taxYear: number }) {
  return {
    lead: "Đang xét:",
    name: entity.customName,
    rest: `· ${entityTypeBadge(entity.entityType)} · Kỳ ${entity.taxYear}`,
  };
}

export const ENTITY_ICON: Record<EntityType, string> = {
  salaried: "briefcase",
  freelancer: "laptop",
  hkd: "store",
  rental: "house",
  sme: "building",
};

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

export function maskEmail(email: string | null | undefined): string {
  if (!email) return "";
  const [user, domain] = email.split("@");
  if (!domain) return email;
  return `${user.slice(0, 1)}•••@${domain}`;
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "N";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

export function newRequestKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `web_${crypto.randomUUID()}`;
  }
  return `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

/** Integer VND → `190.000đ` (vi-VN thousands separator, no decimals). */
export function formatVnd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
  const sign = amount < 0 ? "-" : "";
  const digits = String(Math.round(Math.abs(amount))).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${digits}đ`;
}

/** Parse a user-typed VND amount ("1.200.000", "1200000đ") → integer, or null. */
export function parseVndInput(raw: string): number | null {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : null;
}

/** `mm:ss` countdown label. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

/** Deliverable run status → badge tone (`nx-bdg` modifier). */
export const RUN_STATUS_BADGE: Record<string, string> = {
  ready: "ok",
  queued: "na",
  running: "q",
  retrying: "q",
  held_for_evidence: "warn",
  needs_operator: "warn",
  failed: "risk",
  cancelled: "na",
};

const UPLOAD_MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  xml: "application/xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};
const ALLOWED_UPLOAD_MIMES = new Set([...Object.values(UPLOAD_MIME_BY_EXT), "text/xml"]);

export function resolveUploadMime(file: File): string | null {
  if (file.type && ALLOWED_UPLOAD_MIMES.has(file.type)) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return UPLOAD_MIME_BY_EXT[ext] ?? null;
}

export function sourceLabel(source: string): string {
  return DRAFT_UI.sourceKinds[source] ?? source;
}
