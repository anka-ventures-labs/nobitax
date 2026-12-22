import { createHash, randomUUID } from "node:crypto";
import { purgeBetterAuthUserForErasedAccount } from "@/lib/auth/better-auth";
import {
  getRepository,
  type NobitaxRepository,
  type PrivacyRequestRecord,
  type PrivacyRequestStatus,
  type PrivacyRequestType,
  type RetentionPolicy,
} from "@/lib/db";
import { getStorageAdapter, type VaultStorageAdapter } from "@/lib/storage";

export const ALL_PRIVACY_REQUEST_STATUSES: readonly PrivacyRequestStatus[] = [
  "requested",
  "verified",
  "processing",
  "completed",
  "exception",
];

/**
 * Add Vietnam working days (Mon–Fri) for Decree 356/2025/ND-CP Art. 5 2-working-day response clock.
 */
export function addWorkingDays(start: Date, workingDays: number): Date {
  const result = new Date(start.getTime());
  let added = 0;
  while (added < workingDays) {
    result.setUTCDate(result.getUTCDate() + 1);
    const day = result.getUTCDay();
    if (day !== 0 && day !== 6) {
      added += 1;
    }
  }
  return result;
}

export function addCalendarDays(start: Date, days: number): Date {
  const result = new Date(start.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export interface PrivacyClockStatus {
  respondDueAt: string;
  completeDueAt: string;
  respondRemainingMs: number;
  completeRemainingMs: number;
  alertTriggered: boolean;
  overdue: boolean;
}

export function evaluatePrivacyRequestClock(
  req: PrivacyRequestRecord,
  now: Date = new Date(),
): PrivacyClockStatus {
  const receivedMs = Date.parse(req.receivedAt);
  const respondDueMs = Date.parse(req.respondDueAt);
  const completeDueMs = Date.parse(req.completeDueAt);
  const nowMs = now.getTime();

  const respondTotal = Math.max(1, respondDueMs - receivedMs);
  const completeTotal = Math.max(1, completeDueMs - receivedMs);
  const respondRemainingMs = respondDueMs - nowMs;
  const completeRemainingMs = completeDueMs - nowMs;

  const isTerminal = req.status === "completed";
  const overdue =
    !isTerminal &&
    (completeRemainingMs < 0 ||
      (req.status === "requested" && respondRemainingMs < 0));
  const alertTriggered =
    !isTerminal &&
    (overdue ||
      completeRemainingMs <= completeTotal * 0.25 ||
      (req.status === "requested" && respondRemainingMs <= respondTotal * 0.25));

  return {
    respondDueAt: req.respondDueAt,
    completeDueAt: req.completeDueAt,
    respondRemainingMs,
    completeRemainingMs,
    alertTriggered,
    overdue,
  };
}

/**
 * Invariants I1.4-4 & I1.4-9:
 * Reachable for any authenticated account regardless of consent state (including declined or expired).
 */
export async function openPrivacyRequest(
  input: {
    accountId: string;
    requestType: PrivacyRequestType;
    surface?: string;
    verifiedSessionRef?: string | null;
    requiresThirdPartySweep?: boolean;
    now?: Date;
    /** Same key, same request: a repeated call returns the one already opened. */
    dedupeKey?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<PrivacyRequestRecord> {
  if (input.dedupeKey !== undefined) {
    const id = privacyRequestIdForKey(input.dedupeKey);
    const { dedupeKey: _key, ...rest } = input;
    return repo.withAccountLock(
      input.accountId,
      async () =>
        (await repo.findPrivacyRequestById(input.accountId, id)) ??
        repo.createPrivacyRequest(buildPrivacyRequest(id, rest)),
    );
  }
  return repo.createPrivacyRequest(buildPrivacyRequest(`prq_${randomUUID()}`, input));
}

export function privacyRequestIdForKey(dedupeKey: string): string {
  return `prq_${createHash("sha256").update(dedupeKey).digest("hex").slice(0, 32)}`;
}

function buildPrivacyRequest(
  id: string,
  input: {
    accountId: string;
    requestType: PrivacyRequestType;
    surface?: string;
    verifiedSessionRef?: string | null;
    requiresThirdPartySweep?: boolean;
    now?: Date;
  },
): PrivacyRequestRecord {
  const now = input.now ?? new Date();
  const respondDue = addWorkingDays(now, 2);
  const completeDays = input.requiresThirdPartySweep ? 30 : 20;
  const completeDue = addCalendarDays(now, completeDays);

  return {
    id,
    accountId: input.accountId,
    requestType: input.requestType,
    status: "requested",
    surface: input.surface ?? "web",
    verifiedSessionRef: input.verifiedSessionRef ?? null,
    receivedAt: now.toISOString(),
    respondDueAt: respondDue.toISOString(),
    completeDueAt: completeDue.toISOString(),
    requiresThirdPartySweep: Boolean(input.requiresThirdPartySweep),
    extensionReason: null,
    exceptionReason: null,
    completionProof: null,
    storageSweepRemaining: 0,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

export async function transitionPrivacyRequestStatus(
  input: {
    accountId: string;
    requestId: string;
    status: PrivacyRequestStatus;
    exceptionReason?: string | null;
    extensionReason?: string | null;
    completionProof?: Record<string, unknown> | null;
    storageSweepRemaining?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<PrivacyRequestRecord> {
  const existing = await repo.findPrivacyRequestById(
    input.accountId,
    input.requestId,
  );
  if (!existing) {
    throw new Error("Privacy request not found");
  }
  const updated: PrivacyRequestRecord = {
    ...existing,
    status: input.status,
    exceptionReason:
      input.exceptionReason !== undefined
        ? input.exceptionReason
        : existing.exceptionReason,
    extensionReason:
      input.extensionReason !== undefined
        ? input.extensionReason
        : existing.extensionReason,
    completionProof:
      input.completionProof !== undefined
        ? input.completionProof
        : existing.completionProof,
    storageSweepRemaining:
      input.storageSweepRemaining !== undefined
        ? input.storageSweepRemaining
        : existing.storageSweepRemaining,
    updatedAt: new Date().toISOString(),
  };
  return repo.updatePrivacyRequest(updated);
}

/**
 * Bounded self-only allowlist export (chat history, tax entity profiles, document list,
 * consent receipts, terms acceptances — excludes other people's data and internal secrets).
 */
export async function buildBoundedSelfExport(
  accountId: string,
  requestId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<{
  exportedAt: string;
  requestId: string;
  account: { id: string; email: string | null; displayName: string };
  entities: Array<{
    id: string;
    entityType: string;
    customName: string;
    taxYear: number;
    softwareStack: string[];
    urgentGoal: string | null;
    declaredFacts: Record<string, unknown>;
  }>;
  documents: Array<{
    id: string;
    entityId: string;
    taxPeriod: string;
    originalFilename: string;
    mimeType: string;
    sizeBytes: number;
    status: string;
    createdAt: string;
  }>;
  chatHistory: Array<{
    id: string;
    entityId: string;
    role: string;
    content: string;
    locale: string;
    createdAt: string;
  }>;
  consentReceipts: Array<{
    id: string;
    purpose: string;
    action: string;
    noticeVersion: string;
    noticeDigest: string;
    locale: string;
    surface: string;
    recordedAt: string;
  }>;
  termsAcceptances: Array<{
    id: string;
    termsVersion: string;
    locale: string;
    surface: string;
    acceptedAt: string;
  }>;
}> {
  const req = await repo.findPrivacyRequestById(accountId, requestId);
  if (!req || req.requestType !== "export") {
    throw new Error("Export request not found");
  }
  const account = await repo.findAccountById(accountId);
  if (!account) {
    throw new Error("Account not found");
  }

  const [entities, documents, messages, receipts, terms] = await Promise.all([
    repo.listTaxEntities(accountId),
    repo.listVaultDocuments(accountId),
    repo.listAllAccountTurnMessages(accountId),
    repo.listAllConsentReceipts(accountId),
    repo.listTermsAcceptances(accountId),
  ]);

  const declaredFacts = new Map(
    await Promise.all(
      entities.map(
        async ({ id }) => [id, (await repo.getDeclaredFacts(accountId, id)) ?? {}] as const,
      ),
    ),
  );

  return {
    exportedAt: new Date().toISOString(),
    requestId,
    account: {
      id: account.id,
      email: account.email,
      displayName: account.displayName,
    },
    entities: entities.map((e) => ({
      id: e.id,
      entityType: e.entityType,
      customName: e.customName,
      taxYear: e.taxYear,
      softwareStack: e.softwareStack,
      urgentGoal: e.urgentGoal,
      declaredFacts: declaredFacts.get(e.id) ?? {},
    })),
    documents: documents.map((d) => ({
      id: d.id,
      entityId: d.entityId,
      taxPeriod: d.taxPeriod,
      originalFilename: d.originalFilename,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      status: d.status,
      createdAt: d.createdAt,
    })),
    chatHistory: messages.map((m) => ({
      id: m.id,
      entityId: m.entityId,
      role: m.role,
      content: m.content,
      locale: m.locale,
      createdAt: m.createdAt,
    })),
    consentReceipts: receipts.map((r) => ({
      id: r.id,
      purpose: r.purpose,
      action: r.action,
      noticeVersion: r.notice.version,
      noticeDigest: r.notice.digest,
      locale: r.locale,
      surface: r.surface,
      recordedAt: r.recordedAt,
    })),
    termsAcceptances: terms.map((t) => ({
      id: t.id,
      termsVersion: t.termsVersion,
      locale: t.locale,
      surface: t.surface,
      acceptedAt: t.acceptedAt,
    })),
  };
}

/**
 * Deletion Outcome 1: Raw purge (removes originals, temporary renditions, extracted text;
 * keeps rows frozen in saved reports).
 */
export async function purgeOriginalVaultFiles(
  accountId: string,
  repo: NobitaxRepository = getRepository(),
  storage: VaultStorageAdapter = getStorageAdapter(),
): Promise<{
  purgedDocumentIds: string[];
  deletedStorageObjects: number;
  retainedFrozenCount: number;
}> {
  return repo.withAccountLock(accountId, async () => {
    const { purgedDocumentIds, purgedStorageKeys, retainedFrozenCount } =
      await repo.purgeRawVaultDocuments(accountId);

    let deletedStorageObjects = 0;
    for (const key of purgedStorageKeys) {
      const removed = await storage.deleteObject(key);
      if (removed) deletedStorageObjects += 1;
    }

    await repo.appendAuditLog({
      accountId,
      eventType: "raw_vault_purged",
      detail: {
        purgedDocumentCount: purgedDocumentIds.length,
        deletedStorageObjects,
        retainedFrozenCount,
      },
    });

    return {
      purgedDocumentIds,
      deletedStorageObjects,
      retainedFrozenCount,
    };
  });
}

/**
 * Deletion Outcome 3: Full erasure sweep + tombstone.
 * Stays in `exception` if storage sweep leaves residual objects; closes `completed` only when inventory === 0.
 */
export async function executeFullErasureSweep(
  accountId: string,
  requestId: string,
  repo: NobitaxRepository = getRepository(),
  storage: VaultStorageAdapter = getStorageAdapter(),
): Promise<PrivacyRequestRecord> {
  return repo.withAccountLock(accountId, async () => {
    const req = await repo.findPrivacyRequestById(accountId, requestId);
    if (!req || req.requestType !== "erasure") {
      throw new Error("Erasure request not found");
    }

    await transitionPrivacyRequestStatus(
      { accountId, requestId, status: "processing" },
      repo,
    );

    const receipts = await repo.listAllConsentReceipts(accountId);
    const consentDigest = createHash("sha256")
      .update(
        JSON.stringify(
          receipts.map((r) => ({ id: r.id, purpose: r.purpose, action: r.action })),
        ),
      )
      .digest("hex");

    const accountBeforeErase = await repo.findAccountById(accountId);
    await purgeBetterAuthUserForErasedAccount(
      {
        authUserId: accountBeforeErase?.authUserId,
        email: accountBeforeErase?.email,
      },
      repo,
    );
    const { purgedStorageKeys } = await repo.eraseAccountData(accountId);
    let vaultRemaining = 0;
    let artifactsRemaining = 0;
    let sweepError: string | null = null;

    try {
      for (const key of purgedStorageKeys) {
        await storage.deleteObject(key);
      }
      const vaultSweep = await storage.deletePrefix(`vault/${accountId}`);
      const artifactSweep = await storage.deletePrefix(`artifacts/${accountId}`);
      // Re-verify residual inventory strictly after deletion (catches late writes or silent failures)
      vaultRemaining = Math.max(
        vaultSweep.remainingCount,
        await storage.countPrefix(`vault/${accountId}`),
      );
      artifactsRemaining = Math.max(
        artifactSweep.remainingCount,
        await storage.countPrefix(`artifacts/${accountId}`),
      );
    } catch (error) {
      sweepError =
        error instanceof Error ? error.message : "storage_sweep_failed";
    }

    const remaining = vaultRemaining + artifactsRemaining;
    const now = new Date().toISOString();
    const completionProof = {
      sweptAt: now,
      vaultRemaining,
      artifactsRemaining,
      sweepError,
      unlinkedPaymentReceiptsRetained: true,
    };

    await repo.recordErasureTombstone({
      accountId,
      requestId,
      erasedAt: now,
      consentExistenceDigest: consentDigest,
      completionProof,
    });

    if (sweepError || remaining > 0) {
      return transitionPrivacyRequestStatus(
        {
          accountId,
          requestId,
          status: "exception",
          exceptionReason: sweepError
            ? `Storage sweep error (inventory unverified): ${sweepError}`
            : `Storage sweep residual inventory remaining: ${remaining}`,
          storageSweepRemaining: sweepError ? Math.max(remaining, 1) : remaining,
          completionProof,
        },
        repo,
      );
    }

    return transitionPrivacyRequestStatus(
      {
        accountId,
        requestId,
        status: "completed",
        storageSweepRemaining: 0,
        completionProof,
      },
      repo,
    );
  });
}

export async function updateVaultRetentionPolicy(
  accountId: string,
  policy: RetentionPolicy,
  repo: NobitaxRepository = getRepository(),
): Promise<RetentionPolicy> {
  if (
    policy !== "after_download" &&
    policy !== "30_days" &&
    policy !== "90_days"
  ) {
    throw new Error(`Invalid retention policy: ${policy}`);
  }
  return repo.setRetentionPolicy(accountId, policy);
}
