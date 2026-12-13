import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { purgeOriginalVaultFiles } from "@/lib/privacy/rights";

export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const result = await purgeOriginalVaultFiles(auth.account.id);
  return NextResponse.json({
    ok: true,
    ...result,
  });
}
