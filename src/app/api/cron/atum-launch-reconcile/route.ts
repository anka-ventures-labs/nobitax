import { NextResponse } from "next/server";
import { reconcileAtumLaunchLedger } from "@/lib/atum/session-mint";
import { verifyCronRequest } from "@/lib/cron/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleReconcile(request: Request): Promise<Response> {
  const auth = verifyCronRequest(request);
  if (!auth.ok) {
    return auth.response;
  }

  if (process.env.NOBITAX_ATUM_LAUNCH_ENABLED !== "true" &&
      process.env.NOBITAX_ATUM_PANEL_ENABLED !== "true" &&
      process.env.NOBITAX_ATUM_GROUP_ENABLED !== "true") {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const { expiredReserved, purgedGroupCache } =
    await reconcileAtumLaunchLedger();

  return NextResponse.json(
    {
      ok: true,
      expiredReserved,
      purgedGroupCache,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request): Promise<Response> {
  return handleReconcile(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleReconcile(request);
}
