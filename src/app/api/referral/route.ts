import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { grantMessagesOnceAsync } from "@/lib/commerce";
import { getRepository } from "@/lib/db";

const REFERRAL_BONUS_MESSAGES = 3;

interface ReferralState {
  codeToAccountId: Map<string, string>;
  referredByAccountId: Map<string, string>;
  referralsByReferrer: Map<
    string,
    Array<{ accountId: string; displayName: string; rewarded: boolean; createdAt: string }>
  >;
}

declare global {
  var __nobitaxReferralState: ReferralState | undefined;
}

function getReferralState(): ReferralState {
  if (!globalThis.__nobitaxReferralState) {
    globalThis.__nobitaxReferralState = {
      codeToAccountId: new Map(),
      referredByAccountId: new Map(),
      referralsByReferrer: new Map(),
    };
  }
  return globalThis.__nobitaxReferralState;
}

function referralCodeForAccount(accountId: string): string {
  const digest = createHash("sha256")
    .update(`nobitax-ref-v1:${accountId}`)
    .digest("hex")
    .slice(0, 6)
    .toUpperCase();
  return `NOBI-${digest}`;
}

export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const state = getReferralState();
  const referralCode = referralCodeForAccount(auth.account.id);
  state.codeToAccountId.set(referralCode, auth.account.id);

  const origin =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, "") ||
    new URL(request.url).origin;
  const inviteLink = `${origin}/?ref=${encodeURIComponent(referralCode)}`;
  const referred = state.referralsByReferrer.get(auth.account.id) ?? [];
  const rewardedCount = referred.filter((r) => r.rewarded).length;

  return NextResponse.json({
    ok: true,
    referralCode,
    inviteLink,
    bonusMessages: REFERRAL_BONUS_MESSAGES,
    referredCount: referred.length,
    rewardedCount,
    referred: referred.map((r) => ({
      name: r.displayName,
      rewarded: r.rewarded,
      createdAt: r.createdAt,
    })),
  });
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

  const normalized = parsed.data.code.trim().toUpperCase();
  const state = getReferralState();
  const referrerId = state.codeToAccountId.get(normalized);

  if (!referrerId) {
    return NextResponse.json({ ok: false, error: "code_not_found" }, { status: 404 });
  }
  if (referrerId === auth.account.id) {
    return NextResponse.json({ ok: false, error: "self_referral_not_allowed" }, { status: 400 });
  }
  if (state.referredByAccountId.has(auth.account.id)) {
    return NextResponse.json({ ok: true, alreadyClaimed: true });
  }

  state.referredByAccountId.set(auth.account.id, referrerId);
  const repo = getRepository();
  const grant = await grantMessagesOnceAsync(
    {
      accountId: referrerId,
      amount: REFERRAL_BONUS_MESSAGES,
      sourceKind: "bonus",
      sourceRef: `referral:${auth.account.id}`,
      expiresAt: null,
    },
    repo,
  );

  const list = state.referralsByReferrer.get(referrerId) ?? [];
  list.push({
    accountId: auth.account.id,
    displayName: auth.account.displayName,
    rewarded: grant.granted,
    createdAt: new Date().toISOString(),
  });
  state.referralsByReferrer.set(referrerId, list);

  return NextResponse.json({
    ok: true,
    rewarded: grant.granted,
    bonusMessages: REFERRAL_BONUS_MESSAGES,
  });
}
