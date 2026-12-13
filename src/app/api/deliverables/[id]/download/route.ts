import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { confirmAndDownloadDeliverableArtifact } from "@/lib/deliverables";

const DownloadRequestSchema = z.object({
  filename: z.string().min(1).optional(),
  kind: z.string().min(1).optional(),
  confirmedDraftDisclaimer: z.boolean(),
});

function buildContentDisposition(filename: string): string {
  const asciiFallback =
    filename
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/_+/g, "_") || "nobitax_deliverable";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * POST /api/deliverables/[id]/download
 * Enforces explicit pre-export draft confirmation checkbox (`confirmedDraftDisclaimer === true`)
 * before streaming `.html`/`.xlsx`/`.ics`/`.pdf` bytes from `LocalFsStorageAdapter` and recording a receipt.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = DownloadRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const res = await confirmAndDownloadDeliverableArtifact({
    accountId: auth.account.id,
    runId: id,
    filename: parsed.data.filename,
    kind: parsed.data.kind,
    confirmedDraftDisclaimer: parsed.data.confirmedDraftDisclaimer,
  });

  if (!res.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: res.code,
        message: res.message,
        modalCopy: res.modalCopy,
      },
      { status: res.httpStatus },
    );
  }

  return new NextResponse(Buffer.from(res.bytes), {
    status: 200,
    headers: {
      "Content-Type": res.artifact.contentType,
      "Content-Disposition": buildContentDisposition(res.artifact.filename),
      "X-Nobitax-Artifact-Sha256": res.artifact.sha256,
      "X-Nobitax-PreExport-Receipt": res.receipt.id,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * GET /api/deliverables/[id]/download?filename=...&confirmed=true
 * Supports browser direct download ONLY when `confirmed=true` is explicitly supplied;
 * otherwise refuses with `422 pre_export_confirmation_required`.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const url = new URL(request.url);
  const confirmed = url.searchParams.get("confirmed") === "true";
  const filename = url.searchParams.get("filename") ?? undefined;
  const kind = url.searchParams.get("kind") ?? undefined;

  const res = await confirmAndDownloadDeliverableArtifact({
    accountId: auth.account.id,
    runId: id,
    filename,
    kind,
    confirmedDraftDisclaimer: confirmed,
  });

  if (!res.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: res.code,
        message: res.message,
        modalCopy: res.modalCopy,
      },
      { status: res.httpStatus },
    );
  }

  return new NextResponse(Buffer.from(res.bytes), {
    status: 200,
    headers: {
      "Content-Type": res.artifact.contentType,
      "Content-Disposition": buildContentDisposition(res.artifact.filename),
      "X-Nobitax-Artifact-Sha256": res.artifact.sha256,
      "X-Nobitax-PreExport-Receipt": res.receipt.id,
      "Cache-Control": "no-store",
    },
  });
}
