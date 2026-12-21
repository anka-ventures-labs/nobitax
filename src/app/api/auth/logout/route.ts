import { NextResponse } from "next/server";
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
  for (const cookie of baClearCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  return response;
}
