import { NextResponse } from "next/server";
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
  const response = NextResponse.json({ ok: true });
  response.headers.set("Set-Cookie", buildClearSessionCookieHeader());
  return response;
}
