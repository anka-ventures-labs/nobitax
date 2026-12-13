import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  captureDocumentConsentCheckpoint,
  ConsentRequiredError,
  requireDocumentConsent,
} from "@/lib/consent/service";
import { CONSENT_COPY, UPLOAD_ERROR_COPY } from "@/lib/copy/nobi-copy";
import { getRepository } from "@/lib/db";
import {
  getStorageAdapter,
  MAX_VAULT_UPLOAD_BYTES,
} from "@/lib/storage";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/xml",
  "text/xml",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

const UploadSlotSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive(),
  entityId: z.string().optional(),
});

/**
 * Invariant I1.4-2 / F1.4-01:
 * Upload slot allocation requires BOTH baseline consent AND scoped `sensitive_doc_processing` grant.
 * Without the scoped grant, returns 403 `scoped_document_consent_required` with the scoped consent sheet prompt.
 */
export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = UploadSlotSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  if (parsed.data.sizeBytes > MAX_VAULT_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: "file_too_large", message: UPLOAD_ERROR_COPY.tooLarge },
      { status: 413 },
    );
  }

  if (!ALLOWED_MIME_TYPES.has(parsed.data.mimeType)) {
    return NextResponse.json(
      { error: "unsupported_mime_type", message: UPLOAD_ERROR_COPY.unsupported },
      { status: 400 },
    );
  }

  const repo = getRepository();
  try {
    const slot = await repo.withAccountLock(auth.account.id, async () =>
      requireDocumentConsent(
        auth.account.id,
        async () => {
          const entity = parsed.data.entityId
            ? await repo.findTaxEntityById(auth.account.id, parsed.data.entityId)
            : await repo.getActiveTaxEntity(auth.account.id);
          if (!entity) {
            throw new Error("no_active_entity");
          }

          const docCheckpoint = await captureDocumentConsentCheckpoint(
            auth.account.id,
            repo,
          );
          if (!docCheckpoint) {
            throw new Error("consent_checkpoint_unavailable");
          }

          const docId = `doc_${randomUUID()}`;
          const storageKey = `vault/${auth.account.id}/${entity.id}/${docId}`;
          const retention = await repo.getRetentionPolicy(auth.account.id);
          const days = retention === "90_days" ? 90 : 30;
          const purgeAfter = new Date(
            Date.now() + days * 24 * 60 * 60 * 1000,
          ).toISOString();
          const now = new Date().toISOString();

          const doc = await repo.createVaultDocument({
            id: docId,
            accountId: auth.account.id,
            taxpayerKey: entity.taxpayerKey,
            entityId: entity.id,
            taxPeriod: String(entity.taxYear),
            evidenceRevision: entity.evidenceRevision,
            storageKey,
            originalFilename: parsed.data.filename,
            mimeType: parsed.data.mimeType,
            sizeBytes: parsed.data.sizeBytes,
            sha256: null,
            status: "pending_upload",
            consentReceiptId: docCheckpoint.receiptId,
            extractedTextPresent: false,
            frozenInReport: false,
            purgeAfter,
            purgedAt: null,
            createdAt: now,
            updatedAt: now,
          });

          const storage = getStorageAdapter();
          const upload = await storage.createSignedUploadUrl({
            storageKey,
            accountId: auth.account.id,
            documentId: docId,
            consentCheckpointId: docCheckpoint.receiptId,
            mimeType: parsed.data.mimeType,
            maxBytes: parsed.data.sizeBytes,
          });

          return { document: doc, upload };
        },
        undefined,
        repo,
      ),
    );

    return NextResponse.json({ ok: true, ...slot }, { status: 201 });
  } catch (error) {
    if (error instanceof ConsentRequiredError) {
      return NextResponse.json(
        {
          error:
            error.purpose === "sensitive_doc_processing"
              ? "scoped_document_consent_required"
              : "baseline_consent_required",
          purpose: error.purpose,
          decision: error.decision,
          offerScopedSheet: error.purpose === "sensitive_doc_processing",
          scopedConsentControl: {
            vi: CONSENT_COPY.vi.controls.sensitive_doc_processing,
            en: CONSENT_COPY.en.controls.sensitive_doc_processing,
          },
        },
        { status: 403 },
      );
    }
    return NextResponse.json(
      {
        error: "upload_slot_failed",
        message: error instanceof Error ? error.message : "Upload slot failed",
      },
      { status: 400 },
    );
  }
}
