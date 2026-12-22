import { NextResponse } from "next/server";
import {
  authenticateAtumLifecycleRequest,
  exactHttpsOrigin,
  isAtumClaimsEnabled,
} from "@/lib/atum/auth";
import {
  MAX_LIFECYCLE_BODY_BYTES,
  lifecyclePublicKeys,
  parseAtumLifecycleEnvelope,
  parseStrictJsonBytes,
  processAtumLifecycleEvent,
} from "@/lib/atum/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PRIVATE_HEADERS = { "cache-control": "private, no-store" };

async function readBoundedStrictJson(request: Request): Promise<unknown | null> {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_LIFECYCLE_BODY_BYTES) {
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await request.arrayBuffer());
  } catch {
    return null;
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_LIFECYCLE_BODY_BYTES) {
    return null;
  }
  try {
    return parseStrictJsonBytes(bytes, MAX_LIFECYCLE_BODY_BYTES);
  } catch {
    return null;
  }
}

/**
 * `POST /api/atum/link-events` — fail-closed `atum.app-lifecycle/2` Ed25519 receiver.
 *
 * Evaluation order (Andy parity):
 *   404 disabled -> 401 bearer -> 426 protocol version -> 400 body/JSON
 *   -> 503 unconfigured -> 401 Ed25519 signature/envelope -> 200 applied|replayed / 409 conflict
 */
export async function POST(request: Request): Promise<Response> {
  if (!isAtumClaimsEnabled()) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: PRIVATE_HEADERS },
    );
  }

  const credential = authenticateAtumLifecycleRequest(request);
  if (!credential) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }

  if (request.headers.get("atum-protocol-version") !== "0") {
    return NextResponse.json(
      { error: "unsupported_protocol_version" },
      { status: 426, headers: PRIVATE_HEADERS },
    );
  }

  const body = await readBoundedStrictJson(request);
  if (!body) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: PRIVATE_HEADERS },
    );
  }

  const issuer = exactHttpsOrigin(process.env.ATUM_PLATFORM_ISSUER?.trim());
  const audience = exactHttpsOrigin(process.env.ATUM_LIFECYCLE_AUDIENCE?.trim());
  const appId = process.env.ATUM_PLATFORM_APP_ID?.trim() || process.env.ATUM_APP_ID?.trim() || "";
  const appVersionId = process.env.ATUM_APP_VERSION_ID?.trim() ?? "";
  let publicKeys: ReturnType<typeof lifecyclePublicKeys>;
  try {
    publicKeys = lifecyclePublicKeys();
  } catch {
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }
  if (
    !issuer ||
    !audience ||
    !UUID_PATTERN.test(appId) ||
    !UUID_PATTERN.test(appVersionId) ||
    publicKeys.size < 1
  ) {
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }

  const priorUnlinkVersions =
    process.env.NOBITAX_ATUM_LIFECYCLE_PRIOR_APP_VERSION_IDS?.split(",")
      .map((id) => id.trim())
      .filter(Boolean);

  let parsed;
  try {
    parsed = parseAtumLifecycleEnvelope(body, {
      issuer,
      audience,
      appId,
      appVersionId,
      priorUnlinkVersions,
      now: new Date(),
      publicKeys,
    });
  } catch {
    return NextResponse.json(
      { error: "invalid_signature_or_event" },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }

  if (credential === "previous") {
    console.warn("[atum/link-events] accepted previous lifecycle bearer credential");
  }

  let applied;
  try {
    applied = await processAtumLifecycleEvent(parsed);
  } catch {
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }

  if (applied.outcome !== "conflict") {
    return NextResponse.json(
      { event_id: parsed.event_id, outcome: applied.outcome },
      { status: 200, headers: PRIVATE_HEADERS },
    );
  }

  console.warn("[atum/link-events] lifecycle conflict", {
    eventId: parsed.event_id,
    operation: parsed.payload.operation,
    error: applied.error,
  });
  return NextResponse.json(
    { error: applied.error },
    { status: 409, headers: PRIVATE_HEADERS },
  );
}
