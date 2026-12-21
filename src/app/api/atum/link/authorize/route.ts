import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { authorizeAtumLink } from "@/lib/atum/account-link";
import {
  ATUM_LINK_IN_FLIGHT_PATH,
  atumLinkPath,
  buildInFlightCookieHeader,
  isAtumClaimIssuancePaused,
  browserOrigin,
  isAtumClaimsEnabled,
  isFormSubmissionRequest,
  parseBrowserAttempt,
  parseClaimProfile,
  requestIsSameOrigin,
} from "@/lib/atum/auth";
import { issueAtumAccountClaim } from "@/lib/atum/claims";
import { verifyAndParseNativeLinkConsent } from "@/lib/atum/native-consent";
import { findActiveIdentityLinkForAccount } from "@/lib/atum/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DONE_PATH = "/atum/lien-ket/hoan-tat";

const AuthorizeSchema = z.object({
  claimToken: z.string().min(1),
  confirmLocalAccount: z.boolean(),
});

function redirect303(
  location: string,
  extraHeaders?: Record<string, string>,
): NextResponse {
  const headers = new Headers({
    location,
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
    ...extraHeaders,
  });
  return new NextResponse(null, { status: 303, headers });
}

function redirectBackWithError(
  request: Request,
  path: string,
  params: Record<string, string>,
): NextResponse {
  const url = new URL(path, browserOrigin(request));
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return redirect303(url.toString());
}

async function handleNativeFormAuthorize(request: Request): Promise<Response> {
  if (!requestIsSameOrigin(request)) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "private, no-store" } },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectBackWithError(request, ATUM_LINK_IN_FLIGHT_PATH, {
      loi: "phien-khong-hop-le",
    });
  }

  const parsedAttempt = parseBrowserAttempt(form.get("attempt"));
  const profile = parseClaimProfile(form.get("claim_profile"));
  if (!profile || (form.has("consent") && profile !== "atum.claims/2")) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "private, no-store" } },
    );
  }
  if (!parsedAttempt.value) {
    return redirectBackWithError(request, ATUM_LINK_IN_FLIGHT_PATH, {
      loi: "phien-khong-hop-le",
    });
  }

  const confirmPath = atumLinkPath(parsedAttempt.value, profile);
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    const loginUrl = new URL("/login", browserOrigin(request));
    loginUrl.searchParams.set("next", confirmPath);
    return redirect303(loginUrl.toString());
  }

  if (isAtumClaimIssuancePaused()) {
    return redirectBackWithError(request, confirmPath, { loi: "tam-dung" });
  }

  const formIdempotencyKey = form.get("idempotency_key");
  const explicitIdempotencyKey =
    typeof formIdempotencyKey === "string" && formIdempotencyKey.trim()
      ? formIdempotencyKey.trim()
      : undefined;

  let idempotencyKey: string;
  if (profile === "atum.claims/2") {
    const verified = verifyAndParseNativeLinkConsent(form.get("consent"), {
      accountId: auth.account.id,
      attempt: parsedAttempt.value,
      claimProfile: "atum.claims/2",
      ...(explicitIdempotencyKey
        ? { idempotencyKey: explicitIdempotencyKey }
        : {}),
    });
    if (!verified.ok) {
      return redirectBackWithError(request, confirmPath, {
        loi: "phien-khong-hop-le",
      });
    }
    idempotencyKey = verified.idempotencyKey;
  } else {
    idempotencyKey = explicitIdempotencyKey ?? randomUUID();
  }

  if (await findActiveIdentityLinkForAccount(auth.account.id)) {
    return redirectBackWithError(request, DONE_PATH, {
      trang_thai: "da-lien-ket",
    });
  }

  const issued = await issueAtumAccountClaim({
    accountId: auth.account.id,
    idempotencyKey,
    nativeAttempt:
      profile === "atum.claims/2" ? parsedAttempt.value : undefined,
  });

  if (!issued.ok) {
    const errorCode =
      issued.error === "claims_not_configured"
        ? "cau-hinh"
        : issued.error === "claim_restart_required"
          ? "thu-lai"
          : issued.error === "claim_conflict"
            ? "dang-xu-ly"
            : "that-bai";
    return redirectBackWithError(request, confirmPath, { loi: errorCode });
  }

  const response = redirect303(issued.redemptionUrl);
  response.headers.append("Set-Cookie", buildInFlightCookieHeader());
  return response;
}

export async function POST(request: Request) {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
  if (isFormSubmissionRequest(request)) {
    return handleNativeFormAuthorize(request);
  }

  // Legacy JSON lane — preserved 100% unchanged for existing clients & tests
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = AuthorizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await authorizeAtumLink({
    claimToken: parsed.data.claimToken,
    accountId: auth.account.id,
    confirmLocalAccount: parsed.data.confirmLocalAccount,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.code, message: result.message },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    claimToken: result.claim.claimToken,
    status: result.claim.status,
    localAccountConfirmed: result.claim.localAccountConfirmed,
  });
}
