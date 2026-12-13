import { NextResponse } from "next/server";
import { verifyDocumentConsentReceiptCurrent } from "@/lib/consent/service";
import { getRepository } from "@/lib/db";
import { getStorageAdapter, MAX_VAULT_UPLOAD_BYTES } from "@/lib/storage";

/**
 * P1.7: Direct signed vault upload.
 * Validates under `withAccountLock` that:
 * 1. Token is bound to `(documentId, accountId, consentCheckpointId)`
 * 2. Account is still active (not erased)
 * 3. Matching `vault_documents` row exists and is live (`pending_upload`, NOT purged/deleted)
 * 4. `sensitive_doc_processing` consent is STILL current at that exact checkpoint!
 */
export async function PUT(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "missing_token" }, { status: 400 });
  }

  const storage = getStorageAdapter();
  const payload = storage.verifySignedToken(token, "upload");
  if (!payload) {
    return NextResponse.json(
      { error: "invalid_or_expired_token" },
      { status: 403 },
    );
  }

  if (!payload.documentId || !payload.consentCheckpointId) {
    return NextResponse.json(
      { error: "invalid_token_binding" },
      { status: 403 },
    );
  }

  const buf = new Uint8Array(await request.arrayBuffer());
  const maxBytes = payload.maxBytes ?? MAX_VAULT_UPLOAD_BYTES;
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
    return NextResponse.json({ error: "invalid_size" }, { status: 413 });
  }

  const repo = getRepository();
  const result = await repo.withAccountLock(payload.accountId, async () => {
    const account = await repo.findAccountById(payload.accountId);
    if (!account || account.status !== "active") {
      return { ok: false as const, status: 403, error: "account_not_active" };
    }

    const docs = await repo.listVaultDocuments(payload.accountId);
    const matching = docs.find(
      (d) =>
        d.id === payload.documentId && d.storageKey === payload.storageKey,
    );
    if (!matching || matching.status !== "pending_upload") {
      return { ok: false as const, status: 409, error: "document_not_live" };
    }

    if (matching.consentReceiptId !== payload.consentCheckpointId) {
      return {
        ok: false as const,
        status: 403,
        error: "consent_checkpoint_mismatch",
      };
    }

    const consentStillCurrent = await verifyDocumentConsentReceiptCurrent(
      payload.accountId,
      payload.consentCheckpointId!,
      repo,
    );
    if (!consentStillCurrent) {
      return {
        ok: false as const,
        status: 403,
        error: "consent_checkpoint_invalid",
      };
    }

    const stored = await storage.putObject(payload.storageKey, buf);
    await repo.updateVaultDocument({
      ...matching,
      sha256: stored.sha256,
      sizeBytes: stored.sizeBytes,
      status: "uploaded",
      updatedAt: new Date().toISOString(),
    });
    await repo.bumpEntityEvidenceRevision(matching.accountId, matching.entityId);

    return {
      ok: true as const,
      documentId: matching.id,
      storageKey: payload.storageKey,
      sha256: stored.sha256,
      sizeBytes: stored.sizeBytes,
    };
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "missing_token" }, { status: 400 });
  }

  const storage = getStorageAdapter();
  const payload = storage.verifySignedToken(token, "download");
  if (!payload) {
    return NextResponse.json(
      { error: "invalid_or_expired_token" },
      { status: 403 },
    );
  }

  const repo = getRepository();
  const isVaultObject =
    Boolean(payload.documentId) || payload.storageKey.startsWith("vault/");

  if (isVaultObject) {
    const allowed = await repo.withAccountLock(payload.accountId, async () => {
      const account = await repo.findAccountById(payload.accountId);
      if (!account || account.status !== "active") {
        return { ok: false as const, status: 403, error: "account_not_active" };
      }
      if (!payload.documentId || !payload.consentCheckpointId) {
        return {
          ok: false as const,
          status: 403,
          error: "invalid_token_binding",
        };
      }
      const docs = await repo.listVaultDocuments(payload.accountId);
      const matching = docs.find(
        (d) =>
          d.id === payload.documentId && d.storageKey === payload.storageKey,
      );
      if (!matching || matching.status === "purged" || matching.status === "refused") {
        return { ok: false as const, status: 404, error: "document_not_live" };
      }
      const consentStillCurrent = await verifyDocumentConsentReceiptCurrent(
        payload.accountId,
        payload.consentCheckpointId,
        repo,
      );
      if (!consentStillCurrent) {
        return {
          ok: false as const,
          status: 403,
          error: "consent_checkpoint_invalid",
        };
      }
      return { ok: true as const };
    });

    if (!allowed.ok) {
      return NextResponse.json(
        { error: allowed.error },
        { status: allowed.status },
      );
    }
  }

  const data = await storage.getObject(payload.storageKey);
  if (!data) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  return new Response(Buffer.from(data), {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
    },
  });
}
