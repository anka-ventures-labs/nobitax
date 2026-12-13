import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { getRepository } from "@/lib/db";
import {
  evaluatePrivacyRequestClock,
  openPrivacyRequest,
} from "@/lib/privacy/rights";

const CreatePrivacyRequestSchema = z.object({
  requestType: z.enum(["export", "erasure", "access", "correction"]),
  requiresThirdPartySweep: z.boolean().optional(),
});

/**
 * Invariants I1.4-4 & I1.4-9 / F1.4-02:
 * Privacy rights routes are NEVER gated by baseline or document consent.
 * Any signed-in account can reach them even after declining consent or notice expiry.
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const repo = getRepository();
  const [requests, retentionPolicy] = await Promise.all([
    repo.listPrivacyRequests(auth.account.id),
    repo.getRetentionPolicy(auth.account.id),
  ]);

  return NextResponse.json({
    ok: true,
    retentionPolicy,
    requests: requests.map((r) => ({
      ...r,
      clock: evaluatePrivacyRequestClock(r),
    })),
  });
}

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

  const parsed = CreatePrivacyRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const created = await openPrivacyRequest({
    accountId: auth.account.id,
    requestType: parsed.data.requestType,
    surface: auth.session.surface,
    verifiedSessionRef: auth.session.id,
    requiresThirdPartySweep: parsed.data.requiresThirdPartySweep,
  });

  return NextResponse.json(
    {
      ok: true,
      request: {
        ...created,
        clock: evaluatePrivacyRequestClock(created),
      },
    },
    { status: 201 },
  );
}
