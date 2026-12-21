import { NextResponse } from "next/server";
import { verifyBearerToken, verifyHeaderSecret } from "@/lib/auth/verify";

export type CronAuthResult =
  | { ok: true }
  | {
      ok: false;
      status: 401 | 503;
      code: "unauthorized" | "cron_unconfigured";
      response: NextResponse;
    };

/**
 * Reusable constant-time `CRON_SECRET` verifier for `/api/cron/*` routes.
 *
 * Accepts either:
 * - `Authorization: Bearer <CRON_SECRET>`
 * - `X-Cron-Secret: <CRON_SECRET>`
 *
 * Fails closed:
 * - Returns 503 `cron_unconfigured` whenever `process.env.CRON_SECRET` is unset or blank.
 * - Returns 401 `unauthorized` when credentials are missing or do not match in constant time.
 */
export function verifyCronRequest(request: Request): CronAuthResult {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    return {
      ok: false,
      status: 503,
      code: "cron_unconfigured",
      response: NextResponse.json(
        {
          ok: false,
          error: "cron_unconfigured",
          message: "CRON_SECRET is not configured.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  const bearerOk = verifyBearerToken(request, expected);
  const headerOk = verifyHeaderSecret(request, "x-cron-secret", expected);

  if (!bearerOk && !headerOk) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      response: NextResponse.json(
        {
          ok: false,
          error: "unauthorized",
          message: "Invalid or missing cron credentials.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  return { ok: true };
}
