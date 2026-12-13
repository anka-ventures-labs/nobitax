import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { cancelAtumLinkClaim } from "@/lib/atum/account-link";

const CancelSchema = z.object({
  claimToken: z.string().min(1),
});

export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = CancelSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const res = await cancelAtumLinkClaim({
    claimToken: parsed.data.claimToken,
    accountId: auth?.account.id,
  });
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}
