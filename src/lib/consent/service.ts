import { randomUUID } from "node:crypto";
import {
  captureConsent,
  checkPurposeConsent,
  ConsentRequiredError,
  definePurposes,
  digestNotice,
  recheckConsent,
  recordConsent,
  requireConsent,
  type ConsentChangeResult,
  type ConsentCheckpoint,
  type ConsentDecision,
  type ConsentReader,
  type ConsentReceipt,
  type ConsentScope,
  type ConsentStorage,
  type PurposeRegistry,
} from "@anka-ventures/expert-consent";
import {
  buildBaselineNoticePayload,
  buildScopedDocumentNoticePayload,
  CONSENT_NOTICE_VERSION,
  TERMS_VERSION,
  type CopyLocale,
} from "@/lib/copy/nobi-copy";
import {
  getRepository,
  resolvePgExecutor,
  type AnyConsentPurpose,
  type BaselinePurpose,
  type NobitaxRepository,
  type ScopedDocumentPurpose,
  type StoredConsentReceipt,
} from "@/lib/db";

const BASELINE_PURPOSES: readonly BaselinePurpose[] = [
  "core",
  "adult",
  "memory",
  "deadline_alerts",
];
const REQUIRED_BASELINE_PURPOSES: readonly BaselinePurpose[] = ["core", "adult"];
const DOC_PURPOSES: readonly ScopedDocumentPurpose[] = ["sensitive_doc_processing"];
const ALL_CONSENT_PURPOSES: readonly AnyConsentPurpose[] = [
  ...BASELINE_PURPOSES,
  ...DOC_PURPOSES,
];

export const NOBITAX_APP_ID = process.env.ATUM_APP_ID || "nobitax";

export interface LocalizedNoticeInfo {
  registryKind: "baseline" | "scoped_document";
  locale: CopyLocale;
  version: string;
  digest: string;
  payloadJson: string;
}

const noticeCache = new Map<string, LocalizedNoticeInfo>();

export async function getLocalizedNotice(
  registryKind: "baseline" | "scoped_document",
  locale: CopyLocale,
  version: string = CONSENT_NOTICE_VERSION,
): Promise<LocalizedNoticeInfo> {
  const key = `${registryKind}:${version}:${locale}`;
  const cached = noticeCache.get(key);
  if (cached) return cached;

  const basePayload =
    registryKind === "baseline"
      ? buildBaselineNoticePayload(locale)
      : buildScopedDocumentNoticePayload(locale);
  const payloadJson =
    version === CONSENT_NOTICE_VERSION
      ? basePayload
      : JSON.stringify({ ...JSON.parse(basePayload), noticeVersion: version });
  const digest = await digestNotice(payloadJson);
  const info: LocalizedNoticeInfo = {
    registryKind,
    locale,
    version,
    digest,
    payloadJson,
  };
  noticeCache.set(key, info);
  return info;
}

export async function getBaselineRegistry(
  locale: CopyLocale,
  version: string = CONSENT_NOTICE_VERSION,
): Promise<PurposeRegistry<BaselinePurpose>> {
  const notice = await getLocalizedNotice("baseline", locale, version);
  const noticeVersion = { version: notice.version, digest: notice.digest };
  return definePurposes<BaselinePurpose>({
    core: {
      kind: "required",
      notice: noticeVersion,
      onWithdrawal: ["stop_memory", "cancel_queued_work"],
    },
    adult: {
      kind: "required",
      notice: noticeVersion,
      onWithdrawal: ["stop_memory", "cancel_queued_work"],
    },
    memory: {
      kind: "optional",
      notice: noticeVersion,
      onWithdrawal: ["stop_memory"],
    },
    deadline_alerts: {
      kind: "optional",
      notice: noticeVersion,
      onWithdrawal: ["cancel_queued_work"],
    },
  });
}

export async function getScopedDocumentRegistry(
  locale: CopyLocale,
  version: string = CONSENT_NOTICE_VERSION,
): Promise<PurposeRegistry<ScopedDocumentPurpose>> {
  const notice = await getLocalizedNotice("scoped_document", locale, version);
  return definePurposes<ScopedDocumentPurpose>({
    sensitive_doc_processing: {
      kind: "required",
      notice: { version: notice.version, digest: notice.digest },
      onWithdrawal: ["cancel_queued_work"],
    },
  });
}

function createConsentStorage<P extends AnyConsentPurpose>(
  repo: NobitaxRepository,
  registryKind: "baseline" | "scoped_document",
  locale: CopyLocale,
): ConsentStorage<P> {
  return {
    async transact<T>(
      scope: ConsentScope,
      work: (tx: import("@anka-ventures/expert-consent").ConsentTransaction<P>) => T | PromiseLike<T>,
    ): Promise<T> {
      return repo.withAccountLock<T>(scope.accountId, async () => {
        return await work({
          async latest(purposes) {
            const found = await repo.listLatestConsentReceipts(
              scope.appId,
              scope.accountId,
              purposes,
            );
            return found as unknown as ReadonlyMap<P, ConsentReceipt<P>>;
          },
          async findReceipt(id) {
            const found = await repo.findConsentReceiptById(
              scope.appId,
              scope.accountId,
              id,
            );
            return (found ?? undefined) as ConsentReceipt<P> | undefined;
          },
          async append(receipt, effects) {
            await repo.appendConsentReceipt({
              receipt: {
                ...(receipt as ConsentReceipt<AnyConsentPurpose>),
                registryKind,
                locale,
              },
              effects,
            });
          },
        });
      });
    },
  };
}

function createSnapshotConsentReader<P extends AnyConsentPurpose>(
  latest: ReadonlyMap<AnyConsentPurpose, StoredConsentReceipt>,
): ConsentReader<P> {
  return {
    async latest() {
      return latest as unknown as ReadonlyMap<P, ConsentReceipt<P>>;
    },
  };
}

/**
 * Determine the locale that a stored receipt was accepted on so locale switches
 * never alter or invalidate an already-accepted localized notice digest (I1.4-5 / F1.4-03).
 */
function pickLocaleFromReceipts(
  latest: ReadonlyMap<AnyConsentPurpose, StoredConsentReceipt>,
  purposes: readonly AnyConsentPurpose[],
  fallbackLocale: CopyLocale = "vi",
): CopyLocale {
  for (const purpose of purposes) {
    const r = latest.get(purpose);
    if (r) return r.locale;
  }
  return fallbackLocale;
}

async function resolveEvaluationLocale(
  repo: NobitaxRepository,
  accountId: string,
  purposes: readonly AnyConsentPurpose[],
  fallbackLocale: CopyLocale = "vi",
): Promise<CopyLocale> {
  const latest = await repo.listLatestConsentReceipts(
    NOBITAX_APP_ID,
    accountId,
    purposes,
  );
  return pickLocaleFromReceipts(latest, purposes, fallbackLocale);
}

export interface RecordBaselineConsentInput {
  accountId: string;
  locale: CopyLocale;
  surface: string;
  coreAccepted: boolean;
  adultAccepted: boolean;
  termsAccepted: boolean;
  memoryOptIn?: boolean;
  deadlineAlertsOptIn?: boolean;
  evidenceReference?: string;
  actionIdPrefix?: string;
  noticeVersion?: string;
}

export interface RecordBaselineConsentOutput {
  results: Record<string, ConsentChangeResult<BaselinePurpose>>;
  termsAcceptanceId: string | null;
  notice: LocalizedNoticeInfo;
}

export async function recordBaselineConsent(
  input: RecordBaselineConsentInput,
  repo: NobitaxRepository = getRepository(),
): Promise<RecordBaselineConsentOutput> {
  if (!input.coreAccepted || !input.adultAccepted) {
    throw new Error(
      "Both required baseline consents (core and adult) must be explicitly accepted.",
    );
  }
  const version = input.noticeVersion ?? CONSENT_NOTICE_VERSION;
  const notice = await getLocalizedNotice("baseline", input.locale, version);
  await repo.saveConsentNotice({
    id: `cn_${notice.registryKind}_${notice.version}_${notice.locale}_${notice.digest.slice(0, 12)}`,
    registryKind: "baseline",
    noticeVersion: notice.version,
    locale: notice.locale,
    digest: notice.digest,
    payloadJson: notice.payloadJson,
    createdAt: new Date().toISOString(),
  });

  const registry = await getBaselineRegistry(input.locale, version);
  const storage = createConsentStorage<BaselinePurpose>(
    repo,
    "baseline",
    input.locale,
  );
  const scope: ConsentScope = {
    appId: NOBITAX_APP_ID,
    accountId: input.accountId,
  };
  const prefix = input.actionIdPrefix ?? `base_${randomUUID()}`;
  const evidenceRef = input.evidenceReference ?? `explicit_${prefix}`;
  const noticeVer = { version: notice.version, digest: notice.digest };

  const results: Record<string, ConsentChangeResult<BaselinePurpose>> = {};

  results.core = await recordConsent(storage, registry, scope, {
    id: `${prefix}:core`,
    purpose: "core",
    action: "grant",
    notice: noticeVer,
    surface: input.surface,
    evidence: { kind: "explicit_action", reference: evidenceRef },
  });

  results.adult = await recordConsent(storage, registry, scope, {
    id: `${prefix}:adult`,
    purpose: "adult",
    action: "grant",
    notice: noticeVer,
    surface: input.surface,
    evidence: { kind: "explicit_action", reference: evidenceRef },
  });

  if (input.memoryOptIn !== undefined) {
    results.memory = await recordConsent(storage, registry, scope, {
      id: `${prefix}:memory`,
      purpose: "memory",
      action: input.memoryOptIn ? "grant" : "withdraw",
      notice: noticeVer,
      surface: input.surface,
      evidence: { kind: "explicit_action", reference: evidenceRef },
    });
  }

  if (input.deadlineAlertsOptIn !== undefined) {
    results.deadline_alerts = await recordConsent(storage, registry, scope, {
      id: `${prefix}:deadline_alerts`,
      purpose: "deadline_alerts",
      action: input.deadlineAlertsOptIn ? "grant" : "withdraw",
      notice: noticeVer,
      surface: input.surface,
      evidence: { kind: "explicit_action", reference: evidenceRef },
    });
  }

  // Record terms_version strictly separate from purpose receipts (I1.4-1)
  let termsAcceptanceId: string | null = null;
  if (input.termsAccepted) {
    const terms = await repo.recordTermsAcceptance({
      id: `trm_${randomUUID()}`,
      accountId: input.accountId,
      termsVersion: TERMS_VERSION,
      locale: input.locale,
      surface: input.surface,
      evidenceReference: evidenceRef,
      acceptedAt: new Date().toISOString(),
    });
    termsAcceptanceId = terms.id;
  }

  return { results, termsAcceptanceId, notice };
}

export async function recordScopedDocumentConsent(
  input: {
    accountId: string;
    locale: CopyLocale;
    surface: string;
    action: "grant" | "withdraw";
    evidenceReference?: string;
    actionId?: string;
    noticeVersion?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<{
  result: ConsentChangeResult<ScopedDocumentPurpose>;
  notice: LocalizedNoticeInfo;
}> {
  const version = input.noticeVersion ?? CONSENT_NOTICE_VERSION;
  const notice = await getLocalizedNotice(
    "scoped_document",
    input.locale,
    version,
  );
  await repo.saveConsentNotice({
    id: `cn_${notice.registryKind}_${notice.version}_${notice.locale}_${notice.digest.slice(0, 12)}`,
    registryKind: "scoped_document",
    noticeVersion: notice.version,
    locale: notice.locale,
    digest: notice.digest,
    payloadJson: notice.payloadJson,
    createdAt: new Date().toISOString(),
  });

  const registry = await getScopedDocumentRegistry(input.locale, version);
  const storage = createConsentStorage<ScopedDocumentPurpose>(
    repo,
    "scoped_document",
    input.locale,
  );
  const scope: ConsentScope = {
    appId: NOBITAX_APP_ID,
    accountId: input.accountId,
  };
  const nonce = randomUUID();
  const id =
    input.actionId ??
    `doc_${input.action}:${input.accountId}:${notice.digest.slice(0, 12)}:${nonce}`;

  const result = await recordConsent(storage, registry, scope, {
    id,
    purpose: "sensitive_doc_processing",
    action: input.action,
    notice: { version: notice.version, digest: notice.digest },
    surface: input.surface,
    evidence: {
      kind: "explicit_action",
      reference: input.evidenceReference ?? `explicit_${id}`,
    },
  });

  return { result, notice };
}

export async function recordSingleBaselinePurposeChange(
  input: {
    accountId: string;
    purpose: BaselinePurpose;
    action: "grant" | "withdraw";
    locale: CopyLocale;
    surface: string;
    evidenceReference?: string;
    actionId?: string;
    noticeVersion?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<ConsentChangeResult<BaselinePurpose>> {
  const version = input.noticeVersion ?? CONSENT_NOTICE_VERSION;
  // For withdrawals or optional toggles, match the existing baseline receipt's locale if present
  const evalLocale =
    input.action === "withdraw"
      ? await resolveEvaluationLocale(
          repo,
          input.accountId,
          ["core", "adult", input.purpose],
          input.locale,
        )
      : input.locale;
  const notice = await getLocalizedNotice("baseline", evalLocale, version);
  await repo.saveConsentNotice({
    id: `cn_${notice.registryKind}_${notice.version}_${notice.locale}_${notice.digest.slice(0, 12)}`,
    registryKind: "baseline",
    noticeVersion: notice.version,
    locale: notice.locale,
    digest: notice.digest,
    payloadJson: notice.payloadJson,
    createdAt: new Date().toISOString(),
  });

  const registry = await getBaselineRegistry(evalLocale, version);
  const storage = createConsentStorage<BaselinePurpose>(
    repo,
    "baseline",
    evalLocale,
  );
  const id = input.actionId ?? `chg_${input.purpose}_${randomUUID()}`;
  return recordConsent(
    storage,
    registry,
    { appId: NOBITAX_APP_ID, accountId: input.accountId },
    {
      id,
      purpose: input.purpose,
      action: input.action,
      notice: { version: notice.version, digest: notice.digest },
      surface: input.surface,
      evidence: {
        kind: "explicit_action",
        reference: input.evidenceReference ?? `explicit_${id}`,
      },
    },
  );
}

export interface ConsentSnapshot {
  noticeVersion: string;
  baselineGranted: boolean;
  documentGrantCurrent: boolean;
  decisions: Record<AnyConsentPurpose, ConsentDecision>;
  epochs: Record<AnyConsentPurpose, number>;
  receipts: StoredConsentReceipt[];
  latestTermsVersion: string | null;
}

async function loadConsentEpochsMap(
  accountId: string,
  repo: NobitaxRepository,
): Promise<Record<AnyConsentPurpose, number>> {
  const epochs: Record<AnyConsentPurpose, number> = {
    core: 0,
    adult: 0,
    memory: 0,
    deadline_alerts: 0,
    sensitive_doc_processing: 0,
  };
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      "SELECT purpose, epoch FROM consent_epochs WHERE account_id = $1",
      [accountId],
    );
    for (const row of res.rows) {
      const p = row.purpose as AnyConsentPurpose;
      if (p in epochs) epochs[p] = Number(row.epoch ?? 0);
    }
    return epochs;
  }
  const records = await Promise.all(
    ALL_CONSENT_PURPOSES.map((p) => repo.getConsentEpoch(accountId, p)),
  );
  ALL_CONSENT_PURPOSES.forEach((p, idx) => {
    epochs[p] = records[idx]?.epoch ?? 0;
  });
  return epochs;
}

export async function getConsentSnapshot(
  accountId: string,
  options?: {
    activeNoticeVersion?: string;
    displayLocale?: CopyLocale;
    includeHistory?: boolean;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<ConsentSnapshot> {
  const activeVersion = options?.activeNoticeVersion ?? CONSENT_NOTICE_VERSION;
  const fallbackLocale = options?.displayLocale ?? "vi";
  const includeHistory = options?.includeHistory !== false;

  const [latest, epochs, receipts, terms] = await Promise.all([
    repo.listLatestConsentReceipts(NOBITAX_APP_ID, accountId, ALL_CONSENT_PURPOSES),
    includeHistory
      ? loadConsentEpochsMap(accountId, repo)
      : Promise.resolve({
          core: 0,
          adult: 0,
          memory: 0,
          deadline_alerts: 0,
          sensitive_doc_processing: 0,
        } as Record<AnyConsentPurpose, number>),
    includeHistory ? repo.listAllConsentReceipts(accountId) : Promise.resolve([]),
    includeHistory ? repo.listTermsAcceptances(accountId) : Promise.resolve([]),
  ]);

  const baselineLocale = pickLocaleFromReceipts(latest, BASELINE_PURPOSES, fallbackLocale);
  const docLocale = pickLocaleFromReceipts(latest, DOC_PURPOSES, fallbackLocale);
  const [baselineRegistry, docRegistry] = await Promise.all([
    getBaselineRegistry(baselineLocale, activeVersion),
    getScopedDocumentRegistry(docLocale, activeVersion),
  ]);

  const baseReader = createSnapshotConsentReader<BaselinePurpose>(latest);
  const docReader = createSnapshotConsentReader<ScopedDocumentPurpose>(latest);

  const [core, adult, memory, deadline_alerts, sensitive_doc_processing] =
    await Promise.all([
      checkPurposeConsent(baseReader, baselineRegistry, "core"),
      checkPurposeConsent(baseReader, baselineRegistry, "adult"),
      checkPurposeConsent(baseReader, baselineRegistry, "memory"),
      checkPurposeConsent(baseReader, baselineRegistry, "deadline_alerts"),
      checkPurposeConsent(docReader, docRegistry, "sensitive_doc_processing"),
    ]);

  return {
    noticeVersion: activeVersion,
    baselineGranted: core.state === "current" && adult.state === "current",
    documentGrantCurrent: sensitive_doc_processing.state === "current",
    decisions: {
      core,
      adult,
      memory,
      deadline_alerts,
      sensitive_doc_processing,
    },
    epochs,
    receipts,
    latestTermsVersion: terms[0]?.termsVersion ?? null,
  };
}

async function loadBaselineSnapshot(
  accountId: string,
  repo: NobitaxRepository,
  version: string = CONSENT_NOTICE_VERSION,
) {
  const latest = await repo.listLatestConsentReceipts(
    NOBITAX_APP_ID,
    accountId,
    REQUIRED_BASELINE_PURPOSES,
  );
  const registry = await getBaselineRegistry(
    pickLocaleFromReceipts(latest, REQUIRED_BASELINE_PURPOSES, "vi"),
    version,
  );
  return { registry, reader: createSnapshotConsentReader<BaselinePurpose>(latest) };
}

async function loadDocumentSnapshot(
  accountId: string,
  repo: NobitaxRepository,
  version: string = CONSENT_NOTICE_VERSION,
) {
  const latest = await repo.listLatestConsentReceipts(
    NOBITAX_APP_ID,
    accountId,
    DOC_PURPOSES,
  );
  const registry = await getScopedDocumentRegistry(
    pickLocaleFromReceipts(latest, DOC_PURPOSES, "vi"),
    version,
  );
  return { registry, reader: createSnapshotConsentReader<ScopedDocumentPurpose>(latest) };
}

/**
 * Host admission gate for general chat turns (requires `core` + `adult`, NEVER `sensitive_doc_processing`).
 */
export async function requireBaselineConsent<T>(
  accountId: string,
  proceed: () => Promise<T> | T,
  options?: { activeNoticeVersion?: string },
  repo: NobitaxRepository = getRepository(),
): Promise<T> {
  const { registry, reader } = await loadBaselineSnapshot(
    accountId,
    repo,
    options?.activeNoticeVersion ?? CONSENT_NOTICE_VERSION,
  );
  return requireConsent(reader, registry, proceed);
}

/**
 * Host admission gate for document upload/parse/vault access (requires BOTH baseline + `sensitive_doc_processing`).
 */
export async function requireDocumentConsent<T>(
  accountId: string,
  proceed: () => Promise<T> | T,
  options?: { activeNoticeVersion?: string },
  repo: NobitaxRepository = getRepository(),
): Promise<T> {
  const version = options?.activeNoticeVersion ?? CONSENT_NOTICE_VERSION;
  const latest = await repo.listLatestConsentReceipts(
    NOBITAX_APP_ID,
    accountId,
    ["core", "adult", "sensitive_doc_processing"],
  );
  const [baseRegistry, docRegistry] = await Promise.all([
    getBaselineRegistry(pickLocaleFromReceipts(latest, REQUIRED_BASELINE_PURPOSES, "vi"), version),
    getScopedDocumentRegistry(pickLocaleFromReceipts(latest, DOC_PURPOSES, "vi"), version),
  ]);
  return requireConsent(
    createSnapshotConsentReader<BaselinePurpose>(latest),
    baseRegistry,
    () =>
      requireConsent(
        createSnapshotConsentReader<ScopedDocumentPurpose>(latest),
        docRegistry,
        proceed,
      ),
  );
}

export interface BaselineConsentCheckpoints {
  core: ConsentCheckpoint<BaselinePurpose>;
  adult: ConsentCheckpoint<BaselinePurpose>;
}

/**
 * Single-query combined baseline consent check + checkpoint capture for turn admission.
 * Throws `ConsentRequiredError` if baseline consent is missing/withdrawn/outdated.
 */
export async function requireAndCaptureBaselineConsent(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<BaselineConsentCheckpoints | null> {
  const { registry, reader } = await loadBaselineSnapshot(accountId, repo);
  await requireConsent(reader, registry, () => true);
  const [core, adult] = await Promise.all([
    captureConsent(reader, registry, "core"),
    captureConsent(reader, registry, "adult"),
  ]);
  return core && adult ? { core, adult } : null;
}

export async function captureBaselineConsentCheckpoints(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<BaselineConsentCheckpoints | null> {
  const { registry, reader } = await loadBaselineSnapshot(accountId, repo);
  const [core, adult] = await Promise.all([
    captureConsent(reader, registry, "core"),
    captureConsent(reader, registry, "adult"),
  ]);
  return core && adult ? { core, adult } : null;
}

export async function recheckBaselineConsentCheckpoints(
  accountId: string,
  checkpoints: BaselineConsentCheckpoints,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(accountId, async () => {
    const { registry, reader } = await loadBaselineSnapshot(accountId, repo);
    const [coreOk, adultOk] = await Promise.all([
      recheckConsent(reader, registry, checkpoints.core),
      recheckConsent(reader, registry, checkpoints.adult),
    ]);
    return coreOk && adultOk;
  });
}

export async function captureDocumentConsentCheckpoint(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<ConsentCheckpoint<ScopedDocumentPurpose> | undefined> {
  const { registry, reader } = await loadDocumentSnapshot(accountId, repo);
  return captureConsent(reader, registry, "sensitive_doc_processing");
}

export async function recheckDocumentConsentCheckpoint(
  accountId: string,
  checkpoint: ConsentCheckpoint<ScopedDocumentPurpose>,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(accountId, async () => {
    const { registry, reader } = await loadDocumentSnapshot(accountId, repo);
    return recheckConsent(reader, registry, checkpoint);
  });
}

export async function verifyDocumentConsentReceiptCurrent(
  accountId: string,
  expectedReceiptId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(accountId, async () => {
    const latest = await repo.listLatestConsentReceipts(
      NOBITAX_APP_ID,
      accountId,
      ["core", "adult", "sensitive_doc_processing"],
    );
    const docReceipt = latest.get("sensitive_doc_processing");
    if (!docReceipt || docReceipt.action !== "grant" || docReceipt.id !== expectedReceiptId) {
      return false;
    }
    const baseLocale = pickLocaleFromReceipts(latest, REQUIRED_BASELINE_PURPOSES, "vi");
    const docLocale = docReceipt.locale;
    const [baseRegistry, docRegistry] = await Promise.all([
      getBaselineRegistry(baseLocale),
      getScopedDocumentRegistry(docLocale),
    ]);
    const baseReader = createSnapshotConsentReader<BaselinePurpose>(latest);
    const docReader = createSnapshotConsentReader<ScopedDocumentPurpose>(latest);
    try {
      await requireConsent(baseReader, baseRegistry, () =>
        requireConsent(docReader, docRegistry, () => true),
      );
      return true;
    } catch {
      return false;
    }
  });
}

export { ConsentRequiredError };
