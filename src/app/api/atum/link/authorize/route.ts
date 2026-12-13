import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { authorizeAtumLink } from "@/lib/atum/account-link";

const AuthorizeSchema = z.object({
  claimToken: z.string().min(1),
  confirmLocalAccount: z.boolean(),
});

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
  const parsed = AuthorizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await authorizeAtumLink({
    claimToken: parsed.data.claimToken,
    accountId: auth.account.id,
    confirmLocalAccount: parsed.data.confirmLocalAccount,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.code, message: result.message },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    claimToken: result.claim.claimToken,
    status: result.claim.status,
    localAccountConfirmed: result.claim.localAccountConfirmed,
  });
}
