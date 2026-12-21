import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { cancelAtumLinkClaim } from "@/lib/atum/account-link";
import {
  buildClearInFlightCookieHeader,
  browserOrigin,
  isAtumClaimsEnabled,
  isFormSubmissionRequest,
  parseBrowserAttempt,
  requestIsSameOrigin,
} from "@/lib/atum/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CancelSchema = z.object({
  claimToken: z.string().min(1),
});

async function handleNativeFormCancel(request: Request): Promise<Response> {
  if (!requestIsSameOrigin(request)) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "private, no-store" } },
    );
  }

  const form = await request.formData().catch(() => null);
  const parsedAttempt = parseBrowserAttempt(form?.get("attempt"));
  if (!parsedAttempt.value) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "private, no-store" } },
    );
  }

  const target = new URL("/chat", browserOrigin(request)).toString();
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      location: target,
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
  response.headers.append("Set-Cookie", buildClearInFlightCookieHeader());
  return response;
}

export async function POST(request: Request) {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
  if (isFormSubmissionRequest(request)) {
    return handleNativeFormCancel(request);
  }

  // Legacy JSON lane — preserved 100% unchanged
  const auth = await resolveAuthenticatedSession(request);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = CancelSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const res = await cancelAtumLinkClaim({
    claimToken: parsed.data.claimToken,
    accountId: auth?.account.id,
  });
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}
