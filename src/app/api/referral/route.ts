import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  claimNobitaxReferral,
  getAccountReferralSummary,
} from "@/lib/commerce/referrals";

export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const origin =
    process.env.NOBITAX_APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, "") ||
    new URL(request.url).origin;
  const summary = await getAccountReferralSummary(auth.account.id, origin);
  return NextResponse.json({ ok: true, ...summary });
}

const ClaimReferralSchema = z.object({
  code: z.string().min(4).max(32),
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

  const parsed = ClaimReferralSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_code" }, { status: 400 });
  }

  const result = await claimNobitaxReferral({
    code: parsed.data.code,
    refereeAccountId: auth.account.id,
    refereeDisplayName: auth.account.displayName,
  });

  if (result.status === "not_found") {
    return NextResponse.json({ ok: false, error: "code_not_found" }, { status: 404 });
  }
  if (result.status === "self_referral") {
    return NextResponse.json(
      { ok: false, error: "self_referral_not_allowed" },
      { status: 400 },
    );
  }
  if (result.status === "invalid_code" || result.status === "ineligible") {
    return NextResponse.json({ ok: false, error: result.status }, { status: 400 });
  }
  if (result.status === "already_claimed") {
    return NextResponse.json({ ok: true, alreadyClaimed: true });
  }
  if (result.status === "reward_unconfirmed") {
    return NextResponse.json({
      ok: true,
      rewarded: false,
      rewardUnconfirmed: true,
    });
  }

  return NextResponse.json({
    ok: true,
    rewarded: true,
    bonusMessages: result.bonusMessages,
  });
}
