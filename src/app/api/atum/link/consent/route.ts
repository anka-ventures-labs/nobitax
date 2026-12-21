import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  isAtumClaimIssuancePaused,
  isAtumClaimsEnabled,
  parseBrowserAttempt,
  parseClaimProfile,
} from "@/lib/atum/auth";
import { mintNativeLinkConsent } from "@/lib/atum/native-consent";
import { findActiveIdentityLinkForAccount } from "@/lib/atum/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "cache-control": "private, no-store" };

/**
 * `GET /api/atum/link/consent?attempt=<id>&claim_profile=<profile>`
 *
 * Authenticates the local Nobitax account holder and mints a short-lived
 * HMAC-SHA256 native consent token for `atum.claims/2` confirmation forms.
 */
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

  const url = new URL(request.url);
  const parsedAttempt = parseBrowserAttempt(url.searchParams.get("attempt"));
  const claimProfile = parseClaimProfile(url.searchParams.get("claim_profile"));
  const claimsEnabled = isAtumClaimsEnabled();
  const issuancePaused = isAtumClaimIssuancePaused();
  const activeLink = await findActiveIdentityLinkForAccount(auth.account.id);
  const alreadyLinked = Boolean(activeLink);
  const attemptValid = Boolean(parsedAttempt.value && claimProfile);

  let consent: string | null = null;
  let idempotencyKey: string | null = null;
  let error: string | undefined;

  if (issuancePaused) {
    error = "claim_issuance_paused";
  } else if (!parsedAttempt.value) {
    error = "invalid_attempt";
  } else if (!claimProfile) {
    error = "invalid_claim_profile";
  } else if (!alreadyLinked) {
    idempotencyKey = randomUUID();
    if (claimProfile === "atum.claims/2") {
      consent = mintNativeLinkConsent({
        accountId: auth.account.id,
        attempt: parsedAttempt.value,
        claimProfile: "atum.claims/2",
        idempotencyKey,
      });
      if (!consent) {
        error = "consent_not_configured";
      }
    }
  }

  return NextResponse.json(
    {
      ok: true,
      claimsEnabled,
      issuancePaused,
      alreadyLinked,
      consent,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(claimProfile ? { claimProfile } : {}),
      attemptValid,
      ...(error ? { error } : {}),
    },
    { status: 200, headers: PRIVATE_HEADERS },
  );
}
