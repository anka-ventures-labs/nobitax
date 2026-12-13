import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { getRepository } from "@/lib/db";
import { listAccountDeliverableRunsAsync } from "@/lib/deliverables";
import { getOrCreateEntityIntakeState } from "@/lib/nobi/state";

/**
 * GET /api/risk/audit — read the latest frozen 14-rule Risk Scorecard (`R01`–`R14`)
 * for the authenticated user's active entity (or requested `entityId`).
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const repo = getRepository();
  const url = new URL(request.url);
  const entityId = url.searchParams.get("entityId") ?? undefined;
  const entity = entityId
    ? await repo.findTaxEntityById(auth.account.id, entityId)
    : await repo.getActiveTaxEntity(auth.account.id);

  if (!entity) {
    return NextResponse.json({ error: "no_active_entity" }, { status: 404 });
  }

  const state = getOrCreateEntityIntakeState(entity);
  let latest = state.latestAudit ?? null;
  if (!latest) {
    const runs = await listAccountDeliverableRunsAsync(
      auth.account.id,
      entity.id,
      repo,
    );
    const readyWithScorecard = runs.find(
      (r) => r.status === "ready" && r.scorecard !== null,
    );
    if (readyWithScorecard && readyWithScorecard.scorecard) {
      latest = {
        runId: readyWithScorecard.id,
        accountId: auth.account.id,
        entityId: entity.id,
        taxYear: readyWithScorecard.taxYear,
        evidenceRevision: readyWithScorecard.evidenceRevision,
        evidenceSnapshotHash: readyWithScorecard.evidenceSnapshotHash,
        audit: readyWithScorecard.scorecard,
        createdAt: readyWithScorecard.updatedAt,
      };
    }
  }

  if (!latest) {
    return NextResponse.json({
      ok: true,
      hasAudit: false,
      entityId: entity.id,
      entityName: entity.customName,
      entityType: entity.entityType,
      taxYear: entity.taxYear,
      evidenceRevision: entity.evidenceRevision,
      audit: null,
    });
  }

  return NextResponse.json({
    ok: true,
    hasAudit: true,
    runId: latest.runId,
    entityId: entity.id,
    entityName: entity.customName,
    entityType: entity.entityType,
    taxYear: latest.taxYear,
    evidenceRevision: latest.evidenceRevision,
    currentEvidenceRevision: entity.evidenceRevision,
    evidenceChangedSince: latest.evidenceRevision !== entity.evidenceRevision,
    evidenceSnapshotHash: latest.evidenceSnapshotHash,
    createdAt: latest.createdAt,
    audit: latest.audit,
  });
}
