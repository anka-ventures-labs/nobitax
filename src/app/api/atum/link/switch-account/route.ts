import { NextResponse } from "next/server";
import { ATUM_EMBEDDED_COOKIE_NAME } from "@/lib/atum/session-mint";
import { signOutBetterAuth } from "@/lib/auth/better-auth";
import {
  buildClearSessionCookieHeader,
  extractRawSessionToken,
  logoutSession,
} from "@/lib/auth/session";
import {
  atumLinkPath,
  buildClearInFlightCookieHeader,
  browserOrigin,
  isAtumClaimsEnabled,
  isFormSubmissionRequest,
  parseBrowserAttempt,
  parseClaimProfile,
  requestIsSameOrigin,
} from "@/lib/atum/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleNativeFormSwitchAccount(
  request: Request,
): Promise<Response> {
  if (!requestIsSameOrigin(request)) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "private, no-store" } },
    );
  }

  const form = await request.formData().catch(() => null);
  const parsedAttempt = parseBrowserAttempt(form?.get("attempt"));
  const profile = parseClaimProfile(form?.get("claim_profile"));
  if (!parsedAttempt.value || !profile) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "private, no-store" } },
    );
  }

  const rawToken = extractRawSessionToken(request);
  if (rawToken) {
    await logoutSession(rawToken);
  }
  const betterAuthCookies = await signOutBetterAuth(request);

  const nextPath = atumLinkPath(parsedAttempt.value, profile);
  const loginUrl = new URL("/login", browserOrigin(request));
  loginUrl.searchParams.set("next", nextPath);

  const response = new NextResponse(null, {
    status: 303,
    headers: {
      location: loginUrl.toString(),
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
  response.headers.append("Set-Cookie", buildClearSessionCookieHeader());
  response.headers.append("Set-Cookie", `${ATUM_EMBEDDED_COOKIE_NAME}=; Path=/; SameSite=Lax; Max-Age=0`);
  response.headers.append("Set-Cookie", buildClearInFlightCookieHeader());
  for (const cookie of betterAuthCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  return response;
}

/**
 * Allows the user on `/atum/lien-ket` to sign out of the current Nobitax account
 * and authenticate with another local account before authorizing the Atum link.
 */
export async function POST(request: Request) {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
  if (isFormSubmissionRequest(request)) {
    return handleNativeFormSwitchAccount(request);
  }

  // Legacy JSON lane — preserved 100% unchanged
  const rawToken = extractRawSessionToken(request);
  if (rawToken) {
    await logoutSession(rawToken);
  }
  const response = NextResponse.json({
    ok: true,
    switched: true,
    nextAction: "sign_in_other_account",
  });
  response.headers.set("Set-Cookie", buildClearSessionCookieHeader());
  response.headers.append("Set-Cookie", `${ATUM_EMBEDDED_COOKIE_NAME}=; Path=/; SameSite=Lax; Max-Age=0`);
  for (const cookie of await signOutBetterAuth(request)) {
    response.headers.append("Set-Cookie", cookie);
  }
  return response;
}
