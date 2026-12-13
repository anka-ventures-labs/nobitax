import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyBearerToken } from "@/lib/auth/verify";
import { matchAtumMember } from "@/lib/atum/account-link";

const MatchSchema = z.object({
  atumMemberId: z.string().min(1).max(128),
  candidateEmail: z.string().email().optional(),
});

/**
 * Moon `ATUM_ACCOUNT_LINK.md` I1.1-1: Discovery only — NEVER creates a link,
 * NEVER opens a session, NEVER returns vault data or entity names.
 * P0.2: Fail closed (401) unless verified Bearer token matches ATUM_MATCH_TOKEN or ATUM_PLATFORM_TOKEN.
 */
export async function POST(request: Request) {
  const expectedToken =
    process.env.ATUM_MATCH_TOKEN || process.env.ATUM_PLATFORM_TOKEN;
  if (!verifyBearerToken(request, expectedToken)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = MatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await matchAtumMember(parsed.data);
  return NextResponse.json(result);
}
