import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { isAtumClaimsEnabled } from "@/lib/atum/auth";
import {
  findActiveIdentityLinkForAccount,
  findLatestClaimRequestForAccount,
  findLatestIdentityLinkForAccount,
  type AtumClaimRequestStatus,
} from "@/lib/atum/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "cache-control": "private, no-store" };

export async function GET(request: Request): Promise<Response> {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: PRIVATE_HEADERS });
  }
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }

  const claimsEnabled = isAtumClaimsEnabled();
  const [activeLink, latestLink, latestClaim] = await Promise.all([
    findActiveIdentityLinkForAccount(auth.account.id),
    findLatestIdentityLinkForAccount(auth.account.id),
    findLatestClaimRequestForAccount(auth.account.id),
  ]);

  let latestClaimState: AtumClaimRequestStatus | null = null;
  if (latestClaim) {
    const isExpiredInFlight =
      (latestClaim.status === "pending" || latestClaim.status === "issued") &&
      Date.parse(latestClaim.expiresAt) <= Date.now();
    latestClaimState = isExpiredInFlight ? "expired" : latestClaim.status;
  }

  return NextResponse.json(
    {
      ok: true,
      claimsEnabled,
      linked: Boolean(activeLink),
      latestClaimState,
      linkEpoch: activeLink?.linkEpoch ?? latestLink?.linkEpoch ?? 0,
      linkedAt: activeLink?.createdAt ?? null,
    },
    { status: 200, headers: PRIVATE_HEADERS },
  );
}
