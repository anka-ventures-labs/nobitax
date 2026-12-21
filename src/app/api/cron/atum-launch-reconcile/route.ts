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
