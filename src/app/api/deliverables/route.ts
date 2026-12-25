import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  listAccountEntitlementsAsync,
  resumeHeldEntitlement,
} from "@/lib/commerce";
import {
  admitAndExecuteDeliverableRun,
  listAccountDeliverableRunsAsync,
} from "@/lib/deliverables";

const ResumeSchema = z.object({
  action: z.literal("resume_held"),
  purchaseId: z.string().min(1),
});

/**
 * GET /api/deliverables — list saved deliverable runs & entitlements for the authenticated account.
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const entityId = url.searchParams.get("entityId") ?? undefined;
  const [runs, entitlements] = await Promise.all([
    listAccountDeliverableRunsAsync(auth.account.id, entityId),
    listAccountEntitlementsAsync(auth.account.id),
  ]);

  return NextResponse.json({
    ok: true,
    runs,
    entitlements,
  });
}

/**
 * POST /api/deliverables — resume a `held_for_evidence` entitlement once the user restores
 * missing evidence (`F1.5-12`). Never grants bonus messages twice.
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

  const parsed = ResumeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const resumed = await resumeHeldEntitlement({
    accountId: auth.account.id,
    purchaseId: parsed.data.purchaseId,
    onAdmitDeliverable: async (entitlement) => {
      const { run } = await admitAndExecuteDeliverableRun(entitlement);
      return run.id;
    },
  });

  if (!resumed.ok) {
    return NextResponse.json(
      { ok: false, error: resumed.code, message: resumed.message },
      { status: resumed.code === "not_found" ? 404 : 422 },
    );
  }

  return NextResponse.json({
    ok: true,
    entitlement: resumed.entitlement,
    deliverableRunId: resumed.deliverableRunId,
  });
}
