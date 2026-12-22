import { NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/cron/auth";
import {
  getRepository,
  resolvePgExecutor,
  type NobitaxRepository,
  type PrivacyRequestRecord,
  type PrivacyRequestStatus,
  type PrivacyRequestType,
  type VaultDocumentRecord,
} from "@/lib/db";
import { evaluatePrivacyRequestClock } from "@/lib/privacy/rights";
import { getStorageAdapter } from "@/lib/storage";

const MAX_PURGE_BATCH = 200;

interface MemoryRepoInternalView {
  readonly vaultDocuments?: Map<string, VaultDocumentRecord>;
  readonly privacyRequests?: Map<string, PrivacyRequestRecord>;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

async function listExpiredVaultDocuments(
  repo: NobitaxRepository,
  nowIso: string,
): Promise<VaultDocumentRecord[]> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT id, account_id, taxpayer_key, entity_id, tax_period, evidence_revision,
              storage_key, original_filename, mime_type, size_bytes, sha256, status,
              consent_receipt_id, extracted_text_present, frozen_in_report,
              purge_after, purged_at, created_at, updated_at
       FROM vault_documents
       WHERE status <> 'purged'
         AND purge_after IS NOT NULL
         AND purge_after <= $1
       ORDER BY purge_after ASC
       LIMIT $2`,
      [nowIso, MAX_PURGE_BATCH],
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      accountId: String(r.account_id),
      taxpayerKey: String(r.taxpayer_key),
      entityId: String(r.entity_id),
      taxPeriod: String(r.tax_period),
      evidenceRevision: Number(r.evidence_revision),
      storageKey: String(r.storage_key),
      originalFilename: String(r.original_filename),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      sha256: r.sha256 ? String(r.sha256) : null,
      status: String(r.status) as VaultDocumentRecord["status"],
      consentReceiptId: String(r.consent_receipt_id),
      extractedTextPresent: Boolean(r.extracted_text_present),
      frozenInReport: Boolean(r.frozen_in_report),
      purgeAfter: toNullableIso(r.purge_after),
      purgedAt: toNullableIso(r.purged_at),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }));
  }

  const nowMs = Date.parse(nowIso);
  const mem = repo as unknown as MemoryRepoInternalView;
  if (!mem.vaultDocuments) return [];
  return [...mem.vaultDocuments.values()]
    .filter(
      (doc) =>
        doc.status !== "purged" &&
        doc.purgeAfter !== null &&
        Date.parse(doc.purgeAfter) <= nowMs,
    )
    .sort((a, b) => (a.purgeAfter ?? "").localeCompare(b.purgeAfter ?? ""))
    .slice(0, MAX_PURGE_BATCH)
    .map((doc) => ({ ...doc }));
}

async function listOpenPrivacyRequests(
  repo: NobitaxRepository,
): Promise<PrivacyRequestRecord[]> {
  const pg = resolvePgExecutor(repo);
  if (pg) {
    const res = await pg.query(
      `SELECT id, account_id, request_type, status, surface, verified_session_ref,
              received_at, respond_due_at, complete_due_at, requires_third_party_sweep,
              extension_reason, exception_reason, completion_proof_json,
              storage_sweep_remaining, created_at, updated_at
       FROM privacy_requests
       WHERE status <> 'completed'
       ORDER BY complete_due_at ASC`,
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      accountId: String(r.account_id),
      requestType: String(r.request_type) as PrivacyRequestType,
      status: String(r.status) as PrivacyRequestStatus,
      surface: String(r.surface),
      verifiedSessionRef: r.verified_session_ref
        ? String(r.verified_session_ref)
        : null,
      receivedAt: toIso(r.received_at),
      respondDueAt: toIso(r.respond_due_at),
      completeDueAt: toIso(r.complete_due_at),
      requiresThirdPartySweep: Boolean(r.requires_third_party_sweep),
      extensionReason: r.extension_reason ? String(r.extension_reason) : null,
      exceptionReason: r.exception_reason ? String(r.exception_reason) : null,
      completionProof:
        r.completion_proof_json && typeof r.completion_proof_json === "object"
          ? (r.completion_proof_json as Record<string, unknown>)
          : null,
      storageSweepRemaining: Number(r.storage_sweep_remaining ?? 0),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }));
  }

  const mem = repo as unknown as MemoryRepoInternalView;
  if (!mem.privacyRequests) return [];
  return [...mem.privacyRequests.values()]
    .filter((req) => req.status !== "completed")
    .map((req) => ({ ...req }));
}

async function handlePrivacyRetentionCron(request: Request) {
  const auth = verifyCronRequest(request);
  if (!auth.ok) {
    return auth.response;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const repo = getRepository();
  const storage = getStorageAdapter();

  const expiredDocs = await listExpiredVaultDocuments(repo, nowIso);
  const byAccount = new Map<string, VaultDocumentRecord[]>();
  for (const doc of expiredDocs) {
    const bucket = byAccount.get(doc.accountId) ?? [];
    bucket.push(doc);
    byAccount.set(doc.accountId, bucket);
  }

  let purgedFiles = 0;
  for (const [accountId, docs] of byAccount.entries()) {
    await repo.withAccountLock(accountId, async () => {
      let accountPurged = 0;
      let accountDeletedObjects = 0;

      for (const candidate of docs) {
        const currentDocs = await repo.listVaultDocuments(
          accountId,
          candidate.entityId,
        );
        const fresh = currentDocs.find((d) => d.id === candidate.id);
        if (
          !fresh ||
          fresh.status === "purged" ||
          !fresh.purgeAfter ||
          Date.parse(fresh.purgeAfter) > nowMs
        ) {
          continue;
        }

        const removed = await storage.deleteObject(fresh.storageKey);
        if (removed) {
          accountDeletedObjects += 1;
        }

        await repo.updateVaultDocument({
          ...fresh,
          status: "purged",
          extractedTextPresent: false,
          purgedAt: nowIso,
          updatedAt: nowIso,
        });

        purgedFiles += 1;
        accountPurged += 1;
      }

      if (accountPurged > 0) {
        await repo.appendAuditLog({
          accountId,
          eventType: "cron_retention_raw_vault_purged",
          detail: {
            purgedFiles: accountPurged,
            deletedStorageObjects: accountDeletedObjects,
            checkedAt: nowIso,
          },
        });
      }
    });
  }

  // Used confirmation codes and inputs are blanked after a day, rows removed after 30.
  const prunedActions = await repo.pendingActions.prune(nowMs);

  const openRequests = await listOpenPrivacyRequests(repo);
  let dueSoonRightsRequests = 0;
  let overdueRightsRequests = 0;

  for (const req of openRequests) {
    const clock = evaluatePrivacyRequestClock(req, now);
    if (clock.overdue) {
      overdueRightsRequests += 1;
    } else if (clock.alertTriggered) {
      dueSoonRightsRequests += 1;
    }
  }

  return NextResponse.json(
    {
      ok: true,
      purgedFiles,
      prunedActions,
      dueSoonRightsRequests,
      overdueRightsRequests,
      checkedAt: nowIso,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  return handlePrivacyRetentionCron(request);
}

export async function POST(request: Request) {
  return handlePrivacyRetentionCron(request);
}
