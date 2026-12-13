import { NextResponse } from "next/server";
import { z } from "zod";
import { redeemAtumLinkClaim } from "@/lib/atum/account-link";

const RedeemSchema = z.object({
  claimToken: z.string().min(1),
  eventId: z.string().min(1).max(128),
  lifecycleAcknowledged: z.boolean(),
  botPersonId: z.number().int().positive().optional(),
  specialistSubject: z.string().min(1).max(256).optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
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

  const result = await redeemAtumLinkClaim(parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.code, message: result.message },
      { status: 400 },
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
