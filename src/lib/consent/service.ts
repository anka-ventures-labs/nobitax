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
  type AnyConsentPurpose,
  type BaselinePurpose,
  type NobitaxRepository,
  type ScopedDocumentPurpose,
  type StoredConsentReceipt,
} from "@/lib/db";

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

function createConsentReader<P extends AnyConsentPurpose>(
  repo: NobitaxRepository,
  accountId: string,
): ConsentReader<P> {
  return {
    async latest(purposes) {
      const found = await repo.listLatestConsentReceipts(
        NOBITAX_APP_ID,
        accountId,
        purposes,
      );
      return found as unknown as ReadonlyMap<P, ConsentReceipt<P>>;
    },
  };
}

/**
 * Determine the locale that a stored receipt was accepted on so locale switches
 * never alter or invalidate an already-accepted localized notice digest (I1.4-5 / F1.4-03).
 */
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
  for (const purpose of purposes) {
    const r = latest.get(purpose);
    if (r) return r.locale;
  }
  return fallbackLocale;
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

export async function getConsentSnapshot(
  accountId: string,
  options?: {
    activeNoticeVersion?: string;
    displayLocale?: CopyLocale;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<ConsentSnapshot> {
  const activeVersion = options?.activeNoticeVersion ?? CONSENT_NOTICE_VERSION;
  const fallbackLocale = options?.displayLocale ?? "vi";

  const baselineLocale = await resolveEvaluationLocale(
    repo,
    accountId,
    ["core", "adult", "memory", "deadline_alerts"],
    fallbackLocale,
  );
  const docLocale = await resolveEvaluationLocale(
    repo,
    accountId,
    ["sensitive_doc_processing"],
    fallbackLocale,
  );

  const baselineRegistry = await getBaselineRegistry(
    baselineLocale,
    activeVersion,
  );
  const docRegistry = await getScopedDocumentRegistry(docLocale, activeVersion);

  const baseReader = createConsentReader<BaselinePurpose>(repo, accountId);
  const docReader = createConsentReader<ScopedDocumentPurpose>(repo, accountId);

  const [core, adult, memory, deadline_alerts, sensitive_doc_processing] =
    await Promise.all([
      checkPurposeConsent(baseReader, baselineRegistry, "core"),
      checkPurposeConsent(baseReader, baselineRegistry, "adult"),
      checkPurposeConsent(baseReader, baselineRegistry, "memory"),
      checkPurposeConsent(baseReader, baselineRegistry, "deadline_alerts"),
      checkPurposeConsent(docReader, docRegistry, "sensitive_doc_processing"),
    ]);

  const purposes: AnyConsentPurpose[] = [
    "core",
    "adult",
    "memory",
    "deadline_alerts",
    "sensitive_doc_processing",
  ];
  const epochs = {} as Record<AnyConsentPurpose, number>;
  for (const p of purposes) {
    const ep = await repo.getConsentEpoch(accountId, p);
    epochs[p] = ep?.epoch ?? 0;
  }

  const receipts = await repo.listAllConsentReceipts(accountId);
  const terms = await repo.listTermsAcceptances(accountId);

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

/**
 * Host admission gate for general chat turns (requires `core` + `adult`, NEVER `sensitive_doc_processing`).
 */
export async function requireBaselineConsent<T>(
  accountId: string,
  proceed: () => Promise<T> | T,
  options?: { activeNoticeVersion?: string },
  repo: NobitaxRepository = getRepository(),
): Promise<T> {
  const version = options?.activeNoticeVersion ?? CONSENT_NOTICE_VERSION;
  const locale = await resolveEvaluationLocale(
    repo,
    accountId,
    ["core", "adult"],
    "vi",
  );
  const registry = await getBaselineRegistry(locale, version);
  const reader = createConsentReader<BaselinePurpose>(repo, accountId);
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
  return requireBaselineConsent(
    accountId,
    async () => {
      const docLocale = await resolveEvaluationLocale(
        repo,
        accountId,
        ["sensitive_doc_processing"],
        "vi",
      );
      const docRegistry = await getScopedDocumentRegistry(docLocale, version);
      const docReader = createConsentReader<ScopedDocumentPurpose>(
        repo,
        accountId,
      );
      return requireConsent(docReader, docRegistry, proceed);
    },
    { activeNoticeVersion: version },
    repo,
  );
}

export interface BaselineConsentCheckpoints {
  core: ConsentCheckpoint<BaselinePurpose>;
  adult: ConsentCheckpoint<BaselinePurpose>;
}

export async function captureBaselineConsentCheckpoints(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<BaselineConsentCheckpoints | null> {
  const locale = await resolveEvaluationLocale(
    repo,
    accountId,
    ["core", "adult"],
    "vi",
  );
  const registry = await getBaselineRegistry(locale);
  const reader = createConsentReader<BaselinePurpose>(repo, accountId);
  const [core, adult] = await Promise.all([
    captureConsent(reader, registry, "core"),
    captureConsent(reader, registry, "adult"),
  ]);
  if (!core || !adult) {
    return null;
  }
  return { core, adult };
}

export async function recheckBaselineConsentCheckpoints(
  accountId: string,
  checkpoints: BaselineConsentCheckpoints,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(accountId, async () => {
    const locale = await resolveEvaluationLocale(
      repo,
      accountId,
      ["core", "adult"],
      "vi",
    );
    const registry = await getBaselineRegistry(locale);
    const reader = createConsentReader<BaselinePurpose>(repo, accountId);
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
  const docLocale = await resolveEvaluationLocale(
    repo,
    accountId,
    ["sensitive_doc_processing"],
    "vi",
  );
  const docRegistry = await getScopedDocumentRegistry(docLocale);
  const docReader = createConsentReader<ScopedDocumentPurpose>(repo, accountId);
  return captureConsent(docReader, docRegistry, "sensitive_doc_processing");
}

export async function recheckDocumentConsentCheckpoint(
  accountId: string,
  checkpoint: ConsentCheckpoint<ScopedDocumentPurpose>,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(accountId, async () => {
    const docLocale = await resolveEvaluationLocale(
      repo,
      accountId,
      ["sensitive_doc_processing"],
      "vi",
    );
    const docRegistry = await getScopedDocumentRegistry(docLocale);
    const docReader = createConsentReader<ScopedDocumentPurpose>(
      repo,
      accountId,
    );
    return recheckConsent(docReader, docRegistry, checkpoint);
  });
}

export async function verifyDocumentConsentReceiptCurrent(
  accountId: string,
  expectedReceiptId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  return repo.withAccountLock(accountId, async () => {
    try {
      await requireDocumentConsent(accountId, () => true, undefined, repo);
    } catch {
      return false;
    }
    const latest = (
      await repo.listLatestConsentReceipts(NOBITAX_APP_ID, accountId, [
        "sensitive_doc_processing",
      ])
    ).get("sensitive_doc_processing");
    if (!latest || latest.action !== "grant") {
      return false;
    }
    return latest.id === expectedReceiptId;
  });
}

export { ConsentRequiredError };
