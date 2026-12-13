import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeConsoleRequest, type PnlPeriod } from "@anka-ventures/expert-console";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { getNobitaxMissionControl, resolveStaffPrincipal } from "@/lib/console/service";

export async function GET(request: Request) {
  const traceId = `con_${randomUUID().slice(0, 8)}`;
  const auth = await resolveAuthenticatedSession(request);
  const staff = auth ? resolveStaffPrincipal(auth.account) : null;

  const decision = authorizeConsoleRequest(staff, "pnl:view", traceId);
  if (!decision.ok) {
    return NextResponse.json(decision.body, {
      status: decision.status,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const url = new URL(request.url);
  const rawPeriod = url.searchParams.get("period");
  const period: PnlPeriod =
    rawPeriod === "7d" || rawPeriod === "90d" ? rawPeriod : "30d";
  const bypassCache = url.searchParams.get("refresh") === "1";

  try {
    const payload = await getNobitaxMissionControl(period, { bypassCache });
    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      {
        error: "Không thể tải dữ liệu Mission Control.",
        code: "internal",
        traceId,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
