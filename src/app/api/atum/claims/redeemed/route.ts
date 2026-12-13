import { NextResponse } from "next/server";
import { z } from "zod";
import {
  verifyBearerToken,
  verifyLifecycleEnvelopeSignature,
} from "@/lib/auth/verify";
import { redeemAtumLinkClaim } from "@/lib/atum/account-link";

const RedeemSchema = z.object({
  claimToken: z.string().min(1),
  eventId: z.string().min(1).max(128),
  lifecycleAcknowledged: z.boolean().optional(),
  botPersonId: z.number().int().positive().optional(),
  specialistSubject: z.string().min(1).max(256).optional(),
});

/**
 * P0.2: Require authenticated lifecycle Bearer token + signed lifecycle envelope HMAC verification.
 * NEVER trust an unsigned body boolean (`lifecycleAcknowledged: true`).
 */
export async function POST(request: Request) {
  const expectedBearer =
    process.env.ATUM_LIFECYCLE_TOKEN || process.env.ATUM_PLATFORM_TOKEN;
  if (!verifyBearerToken(request, expectedBearer)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  const signingSecret =
    process.env.ATUM_LIFECYCLE_SIGNING_SECRET ||
    process.env.ATUM_LIFECYCLE_HMAC_SECRET;
  if (!verifyLifecycleEnvelopeSignature(request, rawBody, signingSecret)) {
    return NextResponse.json(
      { error: "invalid_lifecycle_signature" },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = RedeemSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  if (parsed.data.lifecycleAcknowledged === false) {
    return NextResponse.json(
      {
        error: "lifecycle_acknowledgement_required",
        message: "Signed lifecycle envelope did not acknowledge binding.",
      },
      { status: 400 },
    );
  }

  const result = await redeemAtumLinkClaim({
    claimToken: parsed.data.claimToken,
    eventId: parsed.data.eventId,
    // Derived ONLY after authenticated Bearer token + verified signed lifecycle envelope
    lifecycleAcknowledged: true,
    botPersonId: parsed.data.botPersonId,
    specialistSubject: parsed.data.specialistSubject,
  });
  if (!result.ok) {
    const status = result.code === "duplicate_event_id" ? 409 : 400;
    return NextResponse.json(
      { error: result.code, message: result.message },
      { status },
    );
  }

  return NextResponse.json({
    ok: true,
    replayed: result.replayed,
    link: {
      id: result.link.id,
      status: result.link.status,
      linkEpoch: result.link.linkEpoch,
      bindingRevision: result.link.bindingRevision,
      acknowledgedAt: result.link.acknowledgedAt,
    },
  });
}
