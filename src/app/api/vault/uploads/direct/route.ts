import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db";
import { getStorageAdapter, MAX_VAULT_UPLOAD_BYTES } from "@/lib/storage";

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

  const buf = new Uint8Array(await request.arrayBuffer());
  const maxBytes = payload.maxBytes ?? MAX_VAULT_UPLOAD_BYTES;
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
    return NextResponse.json({ error: "invalid_size" }, { status: 413 });
  }

  const stored = await storage.putObject(payload.storageKey, buf);

  // Update matching vault_documents row if present
  const repo = getRepository();
  const docs = await repo.listVaultDocuments(payload.accountId);
  const matching = docs.find((d) => d.storageKey === payload.storageKey);
  if (matching) {
    await repo.updateVaultDocument({
      ...matching,
      sha256: stored.sha256,
      sizeBytes: stored.sizeBytes,
      status: "uploaded",
      updatedAt: new Date().toISOString(),
    });
    await repo.bumpEntityEvidenceRevision(matching.accountId, matching.entityId);
  }

  return NextResponse.json({
    ok: true,
    storageKey: payload.storageKey,
    sha256: stored.sha256,
    sizeBytes: stored.sizeBytes,
  });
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
