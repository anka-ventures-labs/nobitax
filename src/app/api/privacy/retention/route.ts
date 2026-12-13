import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { updateVaultRetentionPolicy } from "@/lib/privacy/rights";

const RetentionSchema = z.object({
  retentionPolicy: z.enum(["after_download", "30_days", "90_days"]),
});

export async function PATCH(request: Request) {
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

  const parsed = RetentionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const policy = await updateVaultRetentionPolicy(
    auth.account.id,
    parsed.data.retentionPolicy,
  );
  return NextResponse.json({ ok: true, retentionPolicy: policy });
}
