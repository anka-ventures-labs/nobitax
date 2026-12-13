import { NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/auth/verify";
import { getRepository } from "@/lib/db";
import {
  buildBoundedSelfExport,
  evaluatePrivacyRequestClock,
  executeFullErasureSweep,
  transitionPrivacyRequestStatus,
} from "@/lib/privacy/rights";
import { getStorageAdapter } from "@/lib/storage";

/**
 * P1.7: Authenticated operator endpoint to execute privacy requests (erasure sweep / export).
 * Strictly gated by `NOBITAX_OPERATOR_TOKEN` timing-safe Bearer verification (fail closed 401).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!verifyBearerToken(request, process.env.NOBITAX_OPERATOR_TOKEN)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!id || !id.trim()) {
    return NextResponse.json({ error: "missing_request_id" }, { status: 400 });
  }

  const repo = getRepository();
  const privacyReq = await repo.findPrivacyRequestByIdOnly(id);
  if (!privacyReq) {
    return NextResponse.json(
      { error: "privacy_request_not_found" },
      { status: 404 },
    );
  }

  if (privacyReq.requestType === "erasure") {
    const storage = getStorageAdapter();
    const updated = await executeFullErasureSweep(
      privacyReq.accountId,
      privacyReq.id,
      repo,
      storage,
    );
    return NextResponse.json(
      {
        ok: updated.status === "completed",
        request: {
          ...updated,
          clock: evaluatePrivacyRequestClock(updated),
        },
      },
      { status: updated.status === "completed" ? 200 : 202 },
    );
  }

  if (privacyReq.requestType === "export") {
    const bundle = await buildBoundedSelfExport(
      privacyReq.accountId,
      privacyReq.id,
      repo,
    );
    const updated = await transitionPrivacyRequestStatus(
      {
        accountId: privacyReq.accountId,
        requestId: privacyReq.id,
        status: "completed",
        completionProof: { exportedAt: bundle.exportedAt },
      },
      repo,
    );
    return NextResponse.json({
      ok: true,
      request: {
        ...updated,
        clock: evaluatePrivacyRequestClock(updated),
      },
      export: bundle,
    });
  }

  const verified = await transitionPrivacyRequestStatus(
    {
      accountId: privacyReq.accountId,
      requestId: privacyReq.id,
      status: "verified",
    },
    repo,
  );
  return NextResponse.json({
    ok: true,
    request: {
      ...verified,
      clock: evaluatePrivacyRequestClock(verified),
    },
  });
}
