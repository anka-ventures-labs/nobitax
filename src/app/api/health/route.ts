import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  CONSENT_NOTICE_VERSION,
  NOBI_COPY_PACK_PATH,
  NOBI_COPY_PACK_SHA256,
  NOBI_COPY_PACK_VERSION,
} from "@/lib/copy/nobi-copy";
import { getRepository } from "@/lib/db";
import { getStorageAdapter } from "@/lib/storage";

export async function GET() {
  const repo = getRepository();
  const storage = getStorageAdapter();

  let dbOk = false;
  try {
    dbOk = await repo.ping();
  } catch {
    dbOk = false;
  }

  const storageHealth = await storage.healthCheck();

  let copyHashOk = false;
  let actualCopyHash: string | null = null;
  try {
    const filePath = path.resolve(process.cwd(), NOBI_COPY_PACK_PATH);
    actualCopyHash = createHash("sha256")
      .update(readFileSync(filePath))
      .digest("hex");
    copyHashOk = actualCopyHash === NOBI_COPY_PACK_SHA256;
  } catch {
    copyHashOk = false;
  }

  const ok = dbOk && storageHealth.ok && copyHashOk;
  return NextResponse.json(
    {
      ok,
      service: "nobitax",
      db: { ok: dbOk, backend: repo.backend },
      storage: storageHealth,
      copyPack: {
        ok: copyHashOk,
        version: NOBI_COPY_PACK_VERSION,
        noticeVersion: CONSENT_NOTICE_VERSION,
        expectedSha256: NOBI_COPY_PACK_SHA256,
        actualSha256: actualCopyHash,
      },
    },
    { status: ok ? 200 : 503 },
  );
}
