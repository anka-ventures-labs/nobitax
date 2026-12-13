import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { getRepository } from "@/lib/db";
import {
  DELIVERABLE_STAGE_LABELS,
  findDeliverableRunByIdAsync,
  PRE_EXPORT_MODAL_COPY,
} from "@/lib/deliverables";

/**
 * GET /api/deliverables/[id] — read a frozen deliverable run, its 4 progress stages,
 * artifacts metadata, frozen scorecard, and pre-export confirmation modal copy.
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
  const run = await findDeliverableRunByIdAsync(id);
  if (!run || run.accountId !== auth.account.id) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const repo = getRepository();
  const entity = await repo.findTaxEntityById(auth.account.id, run.entityId);
  const evidenceChangedSince = entity
    ? entity.evidenceRevision !== run.evidenceRevision
    : false;

  return NextResponse.json({
    ok: true,
    run,
    evidenceChangedSince,
    stageLabels: DELIVERABLE_STAGE_LABELS,
    preExportModal: PRE_EXPORT_MODAL_COPY,
  });
}
