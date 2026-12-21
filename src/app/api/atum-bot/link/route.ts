/**
 * Atum Bot DM Account-Link Redemption Route (`GET` & `POST /api/atum-bot/link`).
 *
 * - Validates HMAC-SHA256 signed 10-minute one-use token (from query/body or
 *   HttpOnly path-scoped cookie `nobitax_atum_bot_link` after `/login`).
 * - If visitor is NOT signed in to Nobitax: stores token in
 *   `HttpOnly; SameSite=Lax; Path=/api/atum-bot/link; Max-Age=600` cookie (`Secure` in prod)
 *   and `303` redirects to `/login?next=%2Fapi%2Fatum-bot%2Flink`.
 * - If visitor IS signed in: atomically redeems the one-use `atum_bot_login_nonces` row,
 *   binds `repo.upsertBotBinding(...)`, clears the cookie, and `303` redirects to
 *   `/chat?atumLinked=1`.
 */

import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  ATUM_BOT_LINK_PATH,
  getAtumBotConfig,
  isAtumBotEnabled,
  redeemAtumBotLoginNonce,
  verifyAtumBotLoginToken,
  type AtumBotLoginTokenClaim,
} from "@/lib/atum-bot";
import { getRepository } from "@/lib/db";

export const runtime = "nodejs";

const ATUM_BOT_LINK_COOKIE_NAME = "nobitax_atum_bot_link";
const LINK_COOKIE_MAX_AGE_SECONDS = 600;

function readCookieValue(request: Request, name: string): string {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === name) {
      try {
        return decodeURIComponent(trimmed.slice(eqIndex + 1));
      } catch {
        return trimmed.slice(eqIndex + 1);
      }
    }
  }
  return "";
}

function isSecureCookieEnvironment(): boolean {
  const appUrl = (
    process.env.NOBITAX_APP_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    ""
  )
    .trim()
    .toLowerCase();
  const isHttpDev =
    process.env.NOBITAX_ENV === "development" && appUrl.startsWith("http://");
  return process.env.NODE_ENV === "production" && !isHttpDev;
}

function buildLinkCookieHeader(token: string, maxAgeSeconds: number): string {
  const secure = isSecureCookieEnvironment() ? "; Secure" : "";
  return `${ATUM_BOT_LINK_COOKIE_NAME}=${encodeURIComponent(token)}; Path=${ATUM_BOT_LINK_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

function buildClearLinkCookieHeader(): string {
  const secure = isSecureCookieEnvironment() ? "; Secure" : "";
  return `${ATUM_BOT_LINK_COOKIE_NAME}=; Path=${ATUM_BOT_LINK_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

async function extractTokenFromRequest(
  request: Request,
): Promise<{ token: string; fromCookie: boolean }> {
  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim() ?? "";
  if (queryToken) {
    return { token: queryToken, fromCookie: false };
  }

  if (request.method === "POST") {
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json().catch(() => null)) as {
        token?: unknown;
      } | null;
      if (typeof body?.token === "string" && body.token.trim()) {
        return { token: body.token.trim(), fromCookie: false };
      }
    } else if (contentType.includes("application/x-www-form-urlencoded")) {
      const rawText = await request.text().catch(() => "");
      const formToken = new URLSearchParams(rawText).get("token")?.trim() ?? "";
      if (formToken) {
        return { token: formToken, fromCookie: false };
      }
    }
  }

  const cookieToken = readCookieValue(request, ATUM_BOT_LINK_COOKIE_NAME).trim();
  if (cookieToken) {
    return { token: cookieToken, fromCookie: true };
  }

  return { token: "", fromCookie: false };
}

async function handleAtumBotLink(request: Request) {
  if (!isAtumBotEnabled()) {
    return NextResponse.json(
      { ok: false, error: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  let expectedBotId: string;
  try {
    expectedBotId = getAtumBotConfig().botId;
  } catch {
    return NextResponse.json(
      { ok: false, error: "atum_bot_unconfigured" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { token, fromCookie } = await extractTokenFromRequest(request);
  const nowMs = Date.now();
  const requestUrl = new URL(request.url);

  let claim: AtumBotLoginTokenClaim;
  try {
    claim = verifyAtumBotLoginToken(token, {
      nowMs,
      expectedBotId,
      expectedRoute: ATUM_BOT_LINK_PATH,
    });
  } catch {
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (fromCookie) {
      headers["Set-Cookie"] = buildClearLinkCookieHeader();
    }
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_or_expired_link_token",
        message: "Liên kết đăng nhập không hợp lệ hoặc đã hết hạn.",
      },
      { status: 401, headers },
    );
  }

  const repo = getRepository();
  const auth = await resolveAuthenticatedSession(request, repo);

  if (!auth) {
    const remainingSeconds = Math.min(
      LINK_COOKIE_MAX_AGE_SECONDS,
      Math.max(1, Math.ceil((claim.expiresAt - nowMs) / 1000)),
    );
    const loginUrl = new URL("/login", requestUrl.origin);
    loginUrl.searchParams.set("next", ATUM_BOT_LINK_PATH);

    const response = NextResponse.redirect(loginUrl, 303);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set(
      "Set-Cookie",
      buildLinkCookieHeader(token, remainingSeconds),
    );
    return response;
  }

  const outcome = await repo.withAccountLock(auth.account.id, async () => {
    const redemption = await redeemAtumBotLoginNonce(
      {
        nonceId: claim.nonceId,
        botId: claim.botId,
        pairwiseUserId: claim.pairwiseUserId,
        chatId: claim.chatId,
        accountId: auth.account.id,
        nowMs,
      },
      repo,
    );
    if (!redemption.redeemed) {
      return { ok: false as const, reason: redemption.reason };
    }

    const [prevBot, prevEpochs] = await Promise.all([
      repo.findBotBinding(claim.pairwiseUserId),
      repo.getLatestAtumLinkEpoch(auth.account.id),
    ]);
    const nextBindingRevision =
      Math.max(prevBot?.bindingRevision ?? 0, prevEpochs.bindingRevision, 0) + 1;
    const nowIso = new Date(nowMs).toISOString();

    const binding = await repo.upsertBotBinding({
      botPersonId: claim.pairwiseUserId,
      accountId: auth.account.id,
      bindingRevision: nextBindingRevision,
      chipRevision: 0,
      status: "active",
      updatedAt: nowIso,
    });

    await repo.appendAuditLog({
      accountId: auth.account.id,
      eventType: "atum_bot_account_linked",
      detail: {
        botId: claim.botId,
        bindingRevision: binding.bindingRevision,
      },
    });

    return { ok: true as const, binding };
  });

  if (!outcome.ok) {
    const status = outcome.reason === "expired" ? 410 : 409;
    return NextResponse.json(
      {
        ok: false,
        error:
          outcome.reason === "expired" ? "link_expired" : "link_already_used",
        message: "Liên kết đã được sử dụng hoặc không còn hiệu lực.",
      },
      {
        status,
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": buildClearLinkCookieHeader(),
        },
      },
    );
  }

  const chatUrl = new URL("/chat?atumLinked=1", requestUrl.origin);
  const response = NextResponse.redirect(chatUrl, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Set-Cookie", buildClearLinkCookieHeader());
  return response;
}

export async function GET(request: Request) {
  return handleAtumBotLink(request);
}

export async function POST(request: Request) {
  return handleAtumBotLink(request);
}
