import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  buildClearInFlightCookieHeader,
  buildInFlightCookieHeader,
  isAtumClaimIssuancePaused,
  isAtumClaimsEnabled,
  parseBrowserAttempt,
  requestIsSameOrigin,
} from "@/lib/atum/auth";
import { issueAtumAccountClaim } from "@/lib/atum/claims";
import { verifyNativeLinkConsent } from "@/lib/atum/native-consent";
import { disconnectAtumLinkForAccount } from "@/lib/atum/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "cache-control": "private, no-store" };

export async function POST(request: Request): Promise<Response> {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: PRIVATE_HEADERS },
    );
  }
  if (isAtumClaimIssuancePaused()) {
    return NextResponse.json(
      { error: "claim_issuance_paused" },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }

  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (!idempotencyKey) {
    return NextResponse.json(
      { error: "idempotency_key_required" },
      { status: 400, headers: PRIVATE_HEADERS },
    );
  }

  const rawBody = await request.text().catch(() => null);
  let nativeAttempt: string | undefined;
  if (rawBody !== null && rawBody.trim() !== "") {
    let payload: { profile?: unknown; attempt?: unknown; consent?: unknown } | null =
      null;
    try {
      payload = JSON.parse(rawBody) as {
        profile?: unknown;
        attempt?: unknown;
        consent?: unknown;
      };
    } catch {
      return NextResponse.json(
        { error: "invalid_request" },
        { status: 400, headers: PRIVATE_HEADERS },
      );
    }

    const keys =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? Object.keys(payload).sort().join(",")
        : "";
    const parsedAttempt = parseBrowserAttempt(payload?.attempt);
    if (
      keys !== "attempt,consent,profile" ||
      payload?.profile !== "atum.claims/2" ||
      !parsedAttempt.value ||
      !requestIsSameOrigin(request) ||
      !verifyNativeLinkConsent(payload.consent, {
        accountId: auth.account.id,
        attempt: parsedAttempt.value,
        claimProfile: "atum.claims/2",
        idempotencyKey,
      })
    ) {
      return NextResponse.json(
        { error: "invalid_request" },
        { status: 400, headers: PRIVATE_HEADERS },
      );
    }
    nativeAttempt = parsedAttempt.value;
  }

  const result = await issueAtumAccountClaim({
    accountId: auth.account.id,
    idempotencyKey,
    nativeAttempt,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, retryable: result.retryable },
      { status: result.status, headers: PRIVATE_HEADERS },
    );
  }

  const response = NextResponse.json(
    {
      ok: true,
      redirectUrl: result.redemptionUrl,
      claimId: result.claimId,
      expiresAt: result.expiresAt,
      profile: result.profile,
    },
    {
      status: 200,
      headers: {
        ...PRIVATE_HEADERS,
        "referrer-policy": "no-referrer",
      },
    },
  );
  response.headers.append("Set-Cookie", buildInFlightCookieHeader());
  return response;
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: PRIVATE_HEADERS });
  }
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }

  const { unlinked } = await disconnectAtumLinkForAccount(auth.account.id);
  const response = NextResponse.json(
    { ok: true, unlinked },
    { status: 200, headers: PRIVATE_HEADERS },
  );
  response.headers.append("Set-Cookie", buildClearInFlightCookieHeader());
  return response;
}
