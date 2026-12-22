import { createHash } from "node:crypto";
import {
  ValidityProjection,
  type CivilDate,
} from "@nobitax/legal-core";
import {
  analyzeEvidenceGaps,
  DEFAULT_RULE_BUNDLE,
  runRiskAudit,
  type BlurryFieldItem,
  type CivilDate as EngineCivilDate,
  type EvidenceGapAnalysisOutput,
  type HkdBusinessCategory,
  type NormalizedLedgerEntry,
  type RiskAuditInput,
  type RiskAuditOutput,
  type RiskSnapshotOutput,
  type ZeroActivityDeclaration,
} from "@nobitax/tax-engine";
import {
  getRepository,
  resolvePgExecutor,
  type EntityType,
  type NobitaxRepository,
  type TaxEntityRecord,
} from "@/lib/db";

export type TaxIdKind = "personal_id12" | "mst10" | "mst13";

export type OverdueKind =
  | "never_filed"
  | "filed_understated"
  | "filed_paid_late";

export type InspectionStatus =
  | "none"
  | "notice_received"
  | "decision_announced";

export type OverdueRegime =
  | "ke_khai"
  | "khoan"
  | "exempt_notice"
  | "pit_self_finalization";

export interface OverduePeriodInput {
  periodKey: string; // e.g. "2025-Q3", "2026-Q1", "2025"
  taxYear: number;
  obligation: "hkd_return" | "pit_finalization";
  regime: OverdueRegime;
  kind: OverdueKind;
  originalFiledDate?: EngineCivilDate;
  declaredRevenueVnd?: number;
  taxAlreadyPaidVnd?: {
    vat: number;
    pit: number;
    paidDate?: EngineCivilDate;
  };
  plannedFilingDate: EngineCivilDate;
  plannedPaymentDate: EngineCivilDate;
  hasMitigatingCircumstances?: boolean;
  inspectionStatus: InspectionStatus;
}

export interface FilingProfile {
  taxpayerName: string;
  taxIdKind?: TaxIdKind;
  taxCode: string;
  businessAddress: string;
  taxAuthority: string;
  hkdCategory?: HkdBusinessCategory;
  sectorLine?: string;
  resident?: boolean;
  bankName?: string;
  bankAccountNumber?: string;
  bankHolderName?: string;
  filingPeriod?: "year" | "Q1" | "Q2" | "Q3" | "Q4";
  signPlace?: string;
  plannedFilingDate?: string;
  plannedPaymentDate?: string;
  phone?: string;
  delayReason?: string;
  overduePeriods?: OverduePeriodInput[];
}

export const HKD_CATEGORY_LABELS_VI: Readonly<Record<HkdBusinessCategory, string>> = Object.freeze({
  distribution: "Phân phối, cung cấp hàng hóa (TMĐT / bán lẻ — GTGT 1%, TNCN 0,5%)",
  services: "Dịch vụ, xây dựng không bao thầu NVL (GTGT 5%, TNCN 2%)",
  rental_agency: "Cho thuê tài sản, đại lý bảo hiểm/xổ số/bán hàng đa cấp (GTGT 5%, TNCN 5%)",
  production: "Sản xuất, vận tải, dịch vụ gắn với hàng hóa, xây dựng có bao thầu NVL (GTGT 3%, TNCN 1,5%)",
  digital_content: "Nội dung thông tin số / sản phẩm phần mềm số (GTGT 5%, TNCN 5%)",
  other: "Hoạt động kinh doanh khác (GTGT 2%, TNCN 1%)",
});

export function validateTaxId(raw: string): {
  valid: boolean;
  kind?: TaxIdKind;
  normalized?: string;
  reason?: string;
} {
  const trimmed = raw.trim().replace(/\s+/g, "");
  if (/^\d{12}$/.test(trimmed)) {
    return { valid: true, kind: "personal_id12", normalized: trimmed };
  }
  if (/^\d{10}$/.test(trimmed)) {
    return { valid: true, kind: "mst10", normalized: trimmed };
  }
  const m13 = /^(\d{10})-?(\d{3})$/.exec(trimmed);
  if (m13) {
    return { valid: true, kind: "mst13", normalized: `${m13[1]}-${m13[2]}` };
  }
  return {
    valid: false,
    reason:
      "Mã số định danh / MST phải là 12 chữ số (Số định danh cá nhân từ 01/07/2025), 10 chữ số (MST) hoặc 10-3 chữ số (MST chi nhánh).",
  };
}

export function maskTaxIdForDisplay(taxCode?: string | null): string {
  const clean = (taxCode ?? "").trim();
  if (!clean) return "";
  if (clean.length <= 4) return "****";
  return `${"*".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

export function isFilingProfileComplete(profile?: FilingProfile | null): boolean {
  if (!profile) return false;
  const idCheck = validateTaxId(profile.taxCode ?? "");
  return Boolean(
    profile.taxpayerName.trim().length >= 2 &&
      idCheck.valid &&
      profile.businessAddress.trim().length >= 3 &&
      profile.taxAuthority.trim().length >= 3,
  );
}

export interface FilingProfileGateResult {
  complete: boolean;
  missing: string[];
  filledCount: number;
  totalCount: number;
}

export function evaluateFilingProfileGate(
  entity: Pick<TaxEntityRecord, "entityType" | "taxYear">,
  profile: FilingProfile | null | undefined,
  sku: "risk_audit" | "filing_pack" | "tax_rescue",
): FilingProfileGateResult {
  if (sku === "risk_audit") {
    return { complete: true, missing: [], filledCount: 0, totalCount: 0 };
  }
  const checks: Array<{ key: string; ok: boolean }> = [
    { key: "taxpayerName", ok: Boolean(profile?.taxpayerName?.trim() && profile.taxpayerName.trim().length >= 2) },
    { key: "taxCode", ok: validateTaxId(profile?.taxCode ?? "").valid },
    { key: "businessAddress", ok: Boolean(profile?.businessAddress?.trim() && profile.businessAddress.trim().length >= 3) },
    { key: "taxAuthority", ok: Boolean(profile?.taxAuthority?.trim() && profile.taxAuthority.trim().length >= 3) },
  ];
  if (entity.entityType === "hkd") {
    checks.push({
      key: "hkdCategory",
      ok: Boolean(profile?.hkdCategory && profile.hkdCategory in HKD_CATEGORY_LABELS_VI),
    });
    checks.push({
      key: "resident",
      ok: typeof profile?.resident === "boolean",
    });
  }
  if (sku === "tax_rescue") {
    const periods = profile?.overduePeriods ?? [];
    const hasSupportedPeriod =
      periods.length > 0 &&
      periods.every(
        (p) =>
          (p.taxYear === 2025 || p.taxYear === 2026) &&
          Boolean(p.periodKey?.trim()) &&
          Boolean(p.plannedPaymentDate?.trim()),
      );
    checks.push({
      key: "overduePeriods",
      ok: hasSupportedPeriod,
    });
  }
  const missing = checks.filter((c) => !c.ok).map((c) => c.key);
  return {
    complete: missing.length === 0,
    missing,
    filledCount: checks.length - missing.length,
    totalCount: checks.length,
  };
}

export interface DeclaredFactRecord {
  fact: string;
  value: string;
  date: string;
  source: "user_declared" | "public_lookup";
  recordedAt: string;
  /** Hash of the confirmed proposal that wrote it, so an interrupted write can be told apart. */
  proposalRef?: string;
}

export interface StoredRiskAuditRecord {
  runId: string;
  accountId: string;
  entityId: string;
  taxYear: number;
  evidenceRevision: number;
  evidenceSnapshotHash: string;
  audit: RiskAuditOutput;
  createdAt: string;
}

export interface EntityIntakeState {
  entityId: string;
  accountId: string;
  taxYear: number;
  knownSources: string[];
  requiredPeriods: string[];
  uploadedSourcesByPeriod: Record<string, string[]>;
  uploadedCertificatesForPayers: string[];
  ledgerEntries: NormalizedLedgerEntry[];
  blurryFields: BlurryFieldItem[];
  zeroDeclarations: ZeroActivityDeclaration[];
  declaredFacts: Record<string, DeclaredFactRecord>;
  hkdMethod?: "percentage" | "profit" | "exempt" | "unknown";
  freelancerClassification?: "salary_type" | "business_income" | "unclassified";
  invoiceXmlByDocId: Record<string, string>;
  pendingParseCount: number;
  rulesUnderReviewCount: number;
  latestSnapshot?: RiskSnapshotOutput;
  latestAudit?: StoredRiskAuditRecord;
  filingProfile?: FilingProfile;
  updatedAt: string;
}

interface NobiGlobalStore {
  intakeByEntity: Map<string, EntityIntakeState>;
  projection: ValidityProjection;
}

declare global {
  var __nobitaxNobiStore: NobiGlobalStore | undefined;
}

function getStore(): NobiGlobalStore {
  if (!globalThis.__nobitaxNobiStore) {
    globalThis.__nobitaxNobiStore = {
      intakeByEntity: new Map(),
      projection: new ValidityProjection(),
    };
  }
  return globalThis.__nobitaxNobiStore;
}

export function resetNobiState(): void {
  globalThis.__nobitaxNobiStore = {
    intakeByEntity: new Map(),
    projection: new ValidityProjection(),
  };
}

export function getValidityProjection(): ValidityProjection {
  return getStore().projection;
}

export function defaultKnownSourcesForEntity(entity: TaxEntityRecord): string[] {
  const stack = new Set(entity.softwareStack.map((s) => s.toLowerCase()));
  if (entity.entityType === "hkd") {
    const sources: string[] = ["bank_statement"];
    if (stack.has("misa") || stack.has("kiotviet") || stack.has("sapo")) {
      sources.push("misa_sales");
    }
    if (stack.has("shopee") || stack.has("shopee / tiktok shop")) {
      sources.push("shopee_settlement");
    }
    if (stack.has("tiktok") || stack.has("tiktok_shop")) {
      sources.push("tiktok_settlement");
    }
    return sources;
  }
  if (entity.entityType === "salaried" || entity.entityType === "freelancer") {
    return ["bank_statement"];
  }
  if (entity.entityType === "rental") {
    return ["bank_statement"];
  }
  return [];
}

export function defaultRequiredPeriodsForEntity(entityType: EntityType): string[] {
  if (entityType === "hkd") return ["Q1", "Q2", "Q3", "Q4"];
  if (entityType === "salaried" || entityType === "freelancer") return ["Q1", "Q2", "Q3", "Q4"];
  if (entityType === "rental") return ["Q1", "Q2", "Q3", "Q4"];
  return [];
}

export function getOrCreateEntityIntakeState(
  entity: TaxEntityRecord,
): EntityIntakeState {
  const store = getStore();
  const existing = store.intakeByEntity.get(entity.id);
  if (existing) {
    return existing;
  }
  const initial: EntityIntakeState = {
    entityId: entity.id,
    accountId: entity.accountId,
    taxYear: entity.taxYear,
    knownSources: defaultKnownSourcesForEntity(entity),
    requiredPeriods: defaultRequiredPeriodsForEntity(entity.entityType),
    uploadedSourcesByPeriod: {},
    uploadedCertificatesForPayers: [],
    ledgerEntries: [],
    blurryFields: [],
    zeroDeclarations: [],
    declaredFacts: {},
    hkdMethod: entity.entityType === "hkd" ? "percentage" : undefined,
    freelancerClassification:
      entity.entityType === "freelancer" ? "unclassified" : undefined,
    invoiceXmlByDocId: {},
    pendingParseCount: 0,
    rulesUnderReviewCount: 0,
    updatedAt: new Date().toISOString(),
  };
  store.intakeByEntity.set(entity.id, initial);
  return initial;
}

export function saveEntityIntakeState(state: EntityIntakeState): EntityIntakeState {
  const updated: EntityIntakeState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  getStore().intakeByEntity.set(state.entityId, updated);
  return updated;
}

function parseDeclaredFacts(raw: Record<string, unknown>): Record<string, DeclaredFactRecord> {
  const facts: Record<string, DeclaredFactRecord> = {};
  for (const [fact, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") continue;
    const r = value as Partial<DeclaredFactRecord>;
    if (typeof r.value !== "string" || typeof r.date !== "string" || typeof r.recordedAt !== "string") {
      continue;
    }
    facts[fact] = {
      fact,
      value: r.value,
      date: r.date,
      source: r.source === "public_lookup" ? "public_lookup" : "user_declared",
      recordedAt: r.recordedAt,
      ...(typeof r.proposalRef === "string" ? { proposalRef: r.proposalRef } : {}),
    };
  }
  return facts;
}

/**
 * Replace the process-local declared facts with the stored ones. Throws when the
 * entity is gone or the read fails: a missing answer must not look like "no facts".
 */
export async function hydrateDeclaredFacts(
  entity: TaxEntityRecord,
  repo: NobitaxRepository = getRepository(),
): Promise<Record<string, DeclaredFactRecord>> {
  const stored = await repo.getDeclaredFacts(entity.accountId, entity.id);
  if (stored === null) throw new Error("declared_facts_entity_not_found");
  const facts = parseDeclaredFacts(stored);
  getOrCreateEntityIntakeState(entity).declaredFacts = facts;
  return facts;
}

/**
 * The single write path for declared facts. With `expectedPrior` the write also
 * requires the same active entity, revision, evidence, year and prior value.
 * Returns false when nothing was written.
 */
export async function saveDeclaredFact(
  input: {
    entity: TaxEntityRecord;
    record: DeclaredFactRecord;
    expectedPrior?: DeclaredFactRecord | null;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  const { entity, record, expectedPrior } = input;
  const written = await repo.compareAndSetDeclaredFact({
    accountId: entity.accountId,
    entityId: entity.id,
    fact: record.fact,
    next: { ...record },
    ...(expectedPrior === undefined
      ? {}
      : {
          expected: {
            entityRevision: entity.entityRevision,
            evidenceRevision: entity.evidenceRevision,
            taxYear: entity.taxYear,
            prior: expectedPrior === null ? null : { ...expectedPrior },
          },
        }),
  });
  if (written) {
    const state = getOrCreateEntityIntakeState(entity);
    state.declaredFacts = { ...state.declaredFacts, [record.fact]: record };
  }
  return written;
}

export async function getEntityFilingProfileAsync(
  entity: TaxEntityRecord,
): Promise<FilingProfile | null> {
  const state = getOrCreateEntityIntakeState(entity);
  if (state.filingProfile) return state.filingProfile;
  const pg = resolvePgExecutor();
  if (!pg) return null;
  try {
    const res = await pg.query(
      `SELECT filing_profile_json FROM tax_entities WHERE id = $1 AND account_id = $2`,
      [entity.id, entity.accountId],
    );
    const raw = res.rows[0]?.filing_profile_json;
    if (raw && typeof raw === "object") {
      const p = raw as Partial<FilingProfile>;
      const profile: FilingProfile = {
        taxpayerName: String(p.taxpayerName ?? ""),
        taxCode: String(p.taxCode ?? ""),
        businessAddress: String(p.businessAddress ?? ""),
        taxAuthority: String(p.taxAuthority ?? ""),
        ...(p.taxIdKind ? { taxIdKind: p.taxIdKind } : {}),
        ...(p.hkdCategory ? { hkdCategory: p.hkdCategory } : {}),
        ...(p.sectorLine ? { sectorLine: String(p.sectorLine) } : {}),
        ...(typeof p.resident === "boolean" ? { resident: p.resident } : {}),
        ...(p.bankName ? { bankName: String(p.bankName) } : {}),
        ...(p.bankAccountNumber ? { bankAccountNumber: String(p.bankAccountNumber) } : {}),
        ...(p.bankHolderName ? { bankHolderName: String(p.bankHolderName) } : {}),
        ...(p.filingPeriod ? { filingPeriod: p.filingPeriod } : {}),
        ...(p.signPlace ? { signPlace: String(p.signPlace) } : {}),
        ...(p.plannedFilingDate ? { plannedFilingDate: String(p.plannedFilingDate) } : {}),
        ...(p.plannedPaymentDate ? { plannedPaymentDate: String(p.plannedPaymentDate) } : {}),
        ...(p.phone ? { phone: String(p.phone) } : {}),
        ...(p.delayReason ? { delayReason: String(p.delayReason) } : {}),
        ...(Array.isArray(p.overduePeriods) ? { overduePeriods: p.overduePeriods } : {}),
      };
      saveEntityIntakeState({ ...state, filingProfile: profile });
      return profile;
    }
  } catch {
    /* ignore if migration not yet applied */
  }
  return null;
}

export async function saveEntityFilingProfileAsync(
  entity: TaxEntityRecord,
  profile: FilingProfile,
): Promise<FilingProfile> {
  const idCheck = validateTaxId(profile.taxCode ?? "");
  if (!idCheck.valid || !idCheck.normalized || !idCheck.kind) {
    throw new Error(idCheck.reason ?? "invalid_tax_code");
  }

  const hkdCat =
    profile.hkdCategory && profile.hkdCategory in HKD_CATEGORY_LABELS_VI
      ? profile.hkdCategory
      : undefined;

  const clean: FilingProfile = {
    taxpayerName: profile.taxpayerName.trim(),
    taxIdKind: idCheck.kind,
    taxCode: idCheck.normalized,
    businessAddress: profile.businessAddress.trim(),
    taxAuthority: profile.taxAuthority.trim(),
    ...(hkdCat ? { hkdCategory: hkdCat } : {}),
    ...(profile.sectorLine?.trim()
      ? { sectorLine: profile.sectorLine.trim() }
      : hkdCat
        ? { sectorLine: HKD_CATEGORY_LABELS_VI[hkdCat] }
        : {}),
    ...(typeof profile.resident === "boolean" ? { resident: profile.resident } : {}),
    ...(profile.bankName?.trim() ? { bankName: profile.bankName.trim() } : {}),
    ...(profile.bankAccountNumber?.trim()
      ? { bankAccountNumber: profile.bankAccountNumber.trim().replace(/\s+/g, "") }
      : {}),
    ...(profile.bankHolderName?.trim()
      ? { bankHolderName: profile.bankHolderName.trim() }
      : {}),
    ...(profile.filingPeriod ? { filingPeriod: profile.filingPeriod } : {}),
    ...(profile.signPlace?.trim() ? { signPlace: profile.signPlace.trim() } : {}),
    ...(profile.plannedFilingDate?.trim()
      ? { plannedFilingDate: profile.plannedFilingDate.trim() }
      : {}),
    ...(profile.plannedPaymentDate?.trim()
      ? { plannedPaymentDate: profile.plannedPaymentDate.trim() }
      : {}),
    ...(profile.phone?.trim() ? { phone: profile.phone.trim() } : {}),
    ...(profile.delayReason?.trim() ? { delayReason: profile.delayReason.trim() } : {}),
    ...(Array.isArray(profile.overduePeriods) && profile.overduePeriods.length > 0
      ? { overduePeriods: profile.overduePeriods }
      : {}),
  };

  // G-13 / F-TA-14: Persist to PostgreSQL FIRST and fail loudly on write error or zero rows affected.
  const pg = resolvePgExecutor();
  if (pg) {
    const res = await pg.query(
      `UPDATE tax_entities SET filing_profile_json = $3::jsonb, updated_at = NOW() WHERE id = $1 AND account_id = $2`,
      [entity.id, entity.accountId, JSON.stringify(clean)],
    );
    if (res.rowCount !== null && res.rowCount === 0) {
      throw new Error("filing_profile_entity_not_found");
    }
  }

  const state = getOrCreateEntityIntakeState(entity);
  saveEntityIntakeState({ ...state, filingProfile: clean });
  return clean;
}

export function computeEvidenceSnapshotHash(
  entity: TaxEntityRecord,
  state: EntityIntakeState,
): string {
  const canonical = JSON.stringify({
    entityId: entity.id,
    taxYear: entity.taxYear,
    evidenceRevision: entity.evidenceRevision,
    knownSources: [...state.knownSources].sort(),
    requiredPeriods: [...state.requiredPeriods],
    uploadedSourcesByPeriod: Object.fromEntries(
      Object.entries(state.uploadedSourcesByPeriod)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, [...v].sort()]),
    ),
    uploadedCertificatesForPayers: [...state.uploadedCertificatesForPayers].sort(),
    ledgerEntries: state.ledgerEntries.map((e) => ({
      date: e.date,
      direction: e.direction,
      amount: e.amount,
      sourceKind: e.sourceKind,
      taxWithheldVat: e.taxWithheldVat ?? 0,
      taxWithheldPit: e.taxWithheldPit ?? 0,
    })),
    filingProfileHash: state.filingProfile
      ? createHash("sha256").update(JSON.stringify(state.filingProfile)).digest("hex").slice(0, 16)
      : null,
    blurryFields: state.blurryFields.map((b) => ({
      fieldId: b.fieldId,
      confirmedValue: b.confirmedValue ?? null,
    })),
    zeroDeclarations: state.zeroDeclarations.map((z) => ({
      cellKey: z.cellKey,
      declaredAt: z.declaredAt,
    })),
    hkdMethod: state.hkdMethod ?? null,
    freelancerClassification: state.freelancerClassification ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export interface EvaluatedEntityEvidence {
  entity: TaxEntityRecord;
  state: EntityIntakeState;
  gapAnalysis: EvidenceGapAnalysisOutput;
  evidenceSnapshotHash: string;
  incompleteSiblingEntityNames: string[];
  personYearHkdRevenue: number;
  personYearHkdLines: Array<{
    entityId: string;
    entityName: string;
    revenue: number;
    complete: boolean;
  }>;
}

/**
 * Evaluate cell-level completeness & verified person-year HKD aggregation (F1.5-01..06, F1.5-09).
 */
export async function evaluateEntityEvidence(
  entity: TaxEntityRecord,
  repo: NobitaxRepository = getRepository(),
): Promise<EvaluatedEntityEvidence> {
  await hydrateDeclaredFacts(entity, repo);
  const state = getOrCreateEntityIntakeState(entity);
  const allAccountEntities = await repo.listTaxEntities(entity.accountId);
  const samePersonHkdEntities = allAccountEntities.filter(
    (e) =>
      e.taxpayerKey === entity.taxpayerKey &&
      e.entityType === "hkd" &&
      e.taxYear === entity.taxYear,
  );

  const incompleteSiblingEntityNames: string[] = [];
  const personYearHkdLines: Array<{
    entityId: string;
    entityName: string;
    revenue: number;
    complete: boolean;
  }> = [];

  for (const sib of samePersonHkdEntities) {
    const sibState = getOrCreateEntityIntakeState(sib);
    const sibRev = computeEntityKnownRevenue(sibState);
    if (sib.id !== entity.id) {
      const sibGap = analyzeEvidenceGaps({
        entityType: sib.entityType,
        taxYear: sib.taxYear,
        requiredPeriods: sibState.requiredPeriods,
        knownSources: sibState.knownSources,
        ledgerEntries: sibState.ledgerEntries,
        uploadedSourcesByPeriod: sibState.uploadedSourcesByPeriod,
        uploadedCertificatesForPayers: sibState.uploadedCertificatesForPayers,
        blurryFields: sibState.blurryFields,
        zeroDeclarations: sibState.zeroDeclarations,
        knownRevenueExcludingUnclassified: sibRev,
        pendingParseCount: sibState.pendingParseCount,
        rulesUnderReviewCount: sibState.rulesUnderReviewCount,
        currentEvidenceRevision: sib.evidenceRevision,
      });
      if (!sibGap.complete) {
        incompleteSiblingEntityNames.push(sib.customName);
      }
      personYearHkdLines.push({
        entityId: sib.id,
        entityName: sib.customName,
        revenue: sibRev,
        complete: sibGap.complete,
      });
    } else {
      personYearHkdLines.push({
        entityId: sib.id,
        entityName: sib.customName,
        revenue: sibRev,
        complete: true, // updated below after gap analysis
      });
    }
  }

  const knownRev = computeEntityKnownRevenue(state);
  const gapAnalysis = analyzeEvidenceGaps({
    entityType: entity.entityType,
    taxYear: entity.taxYear,
    requiredPeriods: state.requiredPeriods,
    knownSources: state.knownSources,
    ledgerEntries: state.ledgerEntries,
    uploadedSourcesByPeriod: state.uploadedSourcesByPeriod,
    uploadedCertificatesForPayers: state.uploadedCertificatesForPayers,
    blurryFields: state.blurryFields,
    zeroDeclarations: state.zeroDeclarations,
    knownRevenueExcludingUnclassified: knownRev,
    incompleteSiblingEntities:
      entity.entityType === "hkd" ? incompleteSiblingEntityNames : [],
    pendingParseCount: state.pendingParseCount,
    rulesUnderReviewCount: state.rulesUnderReviewCount,
    currentEvidenceRevision: entity.evidenceRevision,
  });

  // Update self line completion status
  const selfLine = personYearHkdLines.find((l) => l.entityId === entity.id);
  if (selfLine) {
    selfLine.complete = gapAnalysis.complete;
  }

  // Persist invalidated zero declarations if any conflicting upload arrived (F1.5-02)
  if (gapAnalysis.invalidatedZeroDeclarations.length > 0) {
    const invalidatedKeys = new Set(
      gapAnalysis.invalidatedZeroDeclarations.map((z) => z.cellKey),
    );
    state.zeroDeclarations = state.zeroDeclarations.filter(
      (z) => !invalidatedKeys.has(z.cellKey),
    );
    saveEntityIntakeState(state);
  }

  const personYearHkdRevenue = personYearHkdLines.reduce(
    (sum, l) => sum + l.revenue,
    0,
  );
  const evidenceSnapshotHash = computeEvidenceSnapshotHash(entity, state);

  return {
    entity,
    state,
    gapAnalysis,
    evidenceSnapshotHash,
    incompleteSiblingEntityNames,
    personYearHkdRevenue,
    personYearHkdLines,
  };
}

export function computeEntityKnownRevenue(state: EntityIntakeState): number {
  // Prefer structured books/platform inflows; exclude internal transfers, loans, and unclassified inflows
  const booksOrSales = state.ledgerEntries.filter(
    (e) =>
      e.direction === "inflow" &&
      (e.sourceKind === "misa_sales" ||
        e.sourceKind === "shopee_settlement" ||
        e.sourceKind === "tiktok_settlement"),
  );
  if (booksOrSales.length > 0) {
    return booksOrSales.reduce((acc, e) => acc + e.amount, 0);
  }
  return state.ledgerEntries
    .filter(
      (e) =>
        e.direction === "inflow" &&
        e.counterpartyClass !== "internal_transfer" &&
        e.counterpartyClass !== "loan_or_refund" &&
        e.counterpartyClass !== "unclassified",
    )
    .reduce((acc, e) => acc + e.amount, 0);
}

/**
 * Execute the deterministic 14-rule Risk Audit over the evaluated entity evidence snapshot.
 */
export function computeDeterministicRiskAudit(
  evaluated: EvaluatedEntityEvidence,
  asOfDate: CivilDate,
  versionSet: string,
  options?: {
    legalDataStale?: boolean;
    legalDataLastUpdated?: CivilDate;
    overrideFacts?: Partial<RiskAuditInput["facts"]>;
  },
): RiskAuditOutput {
  const { entity, state, gapAnalysis, personYearHkdRevenue } = evaluated;
  const unresolvedBlurryFieldsCount = state.blurryFields.filter(
    (b) => b.confirmedValue === undefined,
  ).length;
  const unclassifiedBlocks = gapAnalysis.blockers.some(
    (b) => b.kind === "unclassified_inflow",
  );

  const booksRevenue = state.ledgerEntries
    .filter((e) => e.sourceKind === "misa_sales" && e.direction === "inflow")
    .reduce((sum, e) => sum + e.amount, 0);
  const bankBusinessInflows = state.ledgerEntries
    .filter(
      (e) =>
        e.sourceKind === "bank_statement" &&
        e.direction === "inflow" &&
        e.counterpartyClass !== "internal_transfer" &&
        e.counterpartyClass !== "loan_or_refund" &&
        e.counterpartyClass !== "unclassified",
    )
    .reduce((sum, e) => sum + e.amount, 0);
  const platformRevenue = state.ledgerEntries
    .filter(
      (e) =>
        (e.sourceKind === "shopee_settlement" ||
          e.sourceKind === "tiktok_settlement") &&
        e.direction === "inflow",
    )
    .reduce((sum, e) => sum + e.amount, 0);
  const platformWithheldTax = state.ledgerEntries.reduce(
    (sum, e) => sum + (e.taxWithheldVat ?? 0) + (e.taxWithheldPit ?? 0),
    0,
  );

  const regFact = state.declaredFacts["tax_registered"];
  const einvFact = state.declaredFacts["einvoice_registered"];
  const bankNotifFact = state.declaredFacts["bank_accounts_notified"];
  const salaryEmployers = new Set(
    state.ledgerEntries
      .filter((e) => e.counterpartyClass === "salary_employer")
      .map((e) => e.counterpartyKey),
  );
  const missingCertCount = gapAnalysis.cells.filter(
    (c) =>
      c.obligation === "pit_withholding_certificate" &&
      c.state === "unmatched_source",
  ).length;

  const auditInput: RiskAuditInput = {
    entityType: entity.entityType,
    taxYear: entity.taxYear,
    completeness: {
      complete: gapAnalysis.complete,
      missingItems: gapAnalysis.missingSummaryList,
      unresolvedBlurryFieldsCount,
      unclassifiedInflowBlocksThreshold: unclassifiedBlocks,
      incompleteSiblingEntities: evaluated.incompleteSiblingEntityNames,
    },
    legalDataStale: options?.legalDataStale ?? false,
    legalDataLastUpdated: options?.legalDataLastUpdated ?? asOfDate,
    facts: {
      personYearRevenue:
        entity.entityType === "hkd" ? personYearHkdRevenue : undefined,
      businessRegistered:
        regFact !== undefined ? regFact.value === "true" : true,
      hasBusinessInflows:
        entity.entityType === "hkd" &&
        (personYearHkdRevenue > 0 || bankBusinessInflows > 0),
      einvoiceRegistered:
        einvFact !== undefined
          ? einvFact.value === "true"
          : personYearHkdRevenue <= 1_000_000_000,
      booksRevenue: booksRevenue > 0 ? booksRevenue : bankBusinessInflows,
      bankBusinessInflows,
      platformRevenue: platformRevenue > 0 ? platformRevenue : undefined,
      bankAccountsNotified01BkStk:
        bankNotifFact !== undefined ? bankNotifFact.value === "true" : true,
      hasBusinessBankAccount: entity.entityType === "hkd",
      ledgersPresent:
        personYearHkdRevenue <= 1_000_000_000
          ? ["S1a"]
          : state.hkdMethod === "profit"
            ? ["S2b", "S2c", "S2d", "S2e"]
            : ["S2a"],
      chosenMethod:
        state.hkdMethod === "profit" ? "profit" : "percentage",
      platformWithheldTax:
        platformWithheldTax > 0 ? platformWithheldTax : undefined,
      hasPlatformWithholdingStatement: platformWithheldTax > 0,
      salarySourcesCount:
        entity.entityType === "salaried" || entity.entityType === "freelancer"
          ? Math.max(1, salaryEmployers.size)
          : undefined,
      missingWithholdingCertificateCount: missingCertCount,
      rentalAnnualRevenue:
        entity.entityType === "rental" ? bankBusinessInflows : undefined,
      ...(options?.overrideFacts ?? {}),
    },
  };

  return runRiskAudit(
    auditInput,
    {
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      asOfDate,
      versionSet,
    },
    DEFAULT_RULE_BUNDLE,
  );
}
