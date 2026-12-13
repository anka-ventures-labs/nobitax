import { NextResponse } from "next/server";
import { z } from "zod";
import {
  buildSessionCookieHeader,
  devLoginWithEmail,
  isSyntheticDevEmail,
} from "@/lib/auth/session";
import { verifyHeaderSecret } from "@/lib/auth/verify";

const DevLoginSchema = z.object({
  email: z.string().email(),
  displayName: z.string().min(1).max(120).optional(),
  magicCode: z.string().min(4).max(16).optional(),
  surface: z.enum(["web", "atum_panel", "atum_reader"]).optional(),
  commerceFree: z.boolean().optional(),
});

function isDevAuthEnabled(): boolean {
  if (
    process.env.NOBITAX_DEV_AUTH === "0" ||
    process.env.NOBITAX_DEV_AUTH_ENABLED === "false"
  ) {
    return false;
  }
  if (process.env.NOBITAX_DEV_AUTH === "1") {
    return true;
  }
  return process.env.NODE_ENV === "test";
}

export async function POST(request: Request) {
  // P0.2: Fail closed unless explicitly opted in via NOBITAX_DEV_AUTH=1 (or NODE_ENV=test)
  if (!isDevAuthEnabled()) {
    return NextResponse.json(
      { error: "dev_auth_disabled" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = DevLoginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  // Restrict dev-login to isolated synthetic emails unless an explicit configured secret matches
  const email = parsed.data.email.trim().toLowerCase();
  if (!isSyntheticDevEmail(email)) {
    const devSecret = process.env.NOBITAX_DEV_LOGIN_SECRET;
    if (
      !verifyHeaderSecret(request, "x-nobitax-dev-login-secret", devSecret)
    ) {
      return NextResponse.json(
        {
          error: "dev_login_email_restricted",
          message:
            "Dev login is restricted to synthetic emails (@nobitax.test, @example.com, +dev@) unless a valid dev login secret is presented.",
        },
        { status: 403 },
      );
    }
  }

  try {
    const result = await devLoginWithEmail(parsed.data);
    const response = NextResponse.json({
      ok: true,
      account: {
        id: result.account.id,
        email: result.account.email,
        displayName: result.account.displayName,
      },
      session: {
        id: result.session.id,
        surface: result.session.surface,
        commerceFree: result.session.commerceFree,
        expiresAt: result.session.expiresAt,
      },
      token: result.rawToken,
    });
    response.headers.set("Set-Cookie", buildSessionCookieHeader(result.rawToken));
    return response;
  } catch (error) {
    return NextResponse.json(
      {
        error: "login_failed",
        message: error instanceof Error ? error.message : "Login failed",
      },
      { status: 400 },
    );
  }
}
