import { NextResponse } from "next/server";
import { ATUM_EMBEDDED_COOKIE_NAME } from "@/lib/atum/session-mint";
import { signOutBetterAuth } from "@/lib/auth/better-auth";
import {
  buildClearSessionCookieHeader,
  extractRawSessionToken,
  logoutSession,
} from "@/lib/auth/session";

export async function POST(request: Request) {
  const rawToken = extractRawSessionToken(request);
  if (rawToken) {
    await logoutSession(rawToken);
  }
  const baClearCookies = await signOutBetterAuth(request);

  const response = NextResponse.json({ ok: true });
  response.headers.append("Set-Cookie", buildClearSessionCookieHeader());
  response.headers.append("Set-Cookie", `${ATUM_EMBEDDED_COOKIE_NAME}=; Path=/; SameSite=Lax; Max-Age=0`);
  for (const cookie of baClearCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  return response;
}
