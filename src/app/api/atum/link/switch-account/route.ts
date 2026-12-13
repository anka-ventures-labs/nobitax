import { NextResponse } from "next/server";
import {
  buildClearSessionCookieHeader,
  extractRawSessionToken,
  logoutSession,
} from "@/lib/auth/session";

/**
 * Allows the user on `/atum/lien-ket` to sign out of the current Nobitax account
 * and authenticate with another local account before authorizing the Atum link.
 */
export async function POST(request: Request) {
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
  return response;
}
