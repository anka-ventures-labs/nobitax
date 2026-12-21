import { NextResponse } from "next/server";
import {
  isGoogleOAuthEnabled,
  resolveAppBaseUrl,
} from "@/lib/auth/better-auth";
import { isDevAuthEnabled } from "@/lib/auth/session";

export async function GET() {
  return NextResponse.json(
    {
      googleEnabled: isGoogleOAuthEnabled(),
      emailPasswordEnabled: true,
      devAuthEnabled: isDevAuthEnabled(),
      appUrl: resolveAppBaseUrl(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
