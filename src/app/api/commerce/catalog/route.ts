import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { buildCatalogForAccount } from "@/lib/commerce";

/**
 * GET /api/commerce/catalog
 * Returns server-resolved pricing (Moon pricing-v2 first-time discount),
 * server-side SKU eligibility, and evidence completeness count for the active entity.
 * On commerce-free reader sessions, returns the locked neutral card and zero offers.
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const entityId = url.searchParams.get("entityId") ?? undefined;
  const catalog = await buildCatalogForAccount({
    accountId: auth.account.id,
    entityId,
    commerceFree: auth.session.commerceFree,
  });

  return NextResponse.json({
    ok: true,
    ...catalog,
  });
}
