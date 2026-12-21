import {
  createHash,
  createPublicKey,
  randomUUID,
  verify as verifySignature,
} from "node:crypto";
import {
  APP_LAUNCH_PROFILE,
  APP_LAUNCH_REDEEM_PROFILE,
  AppLaunchCodeSchema,
  AppLaunchEnvelopeWireSchema,
  isCanonicalAppLaunchOrigin,
  parseAppLaunchEnvelope,
  type AppLaunchEnvelopePayload,
  type AppLaunchEnvelopeWire,
} from "@atum/protocol";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import {
  activateLaunchRedemption,
  ATUM_LAUNCH_MAX_TTL_SECONDS,
  ATUM_LAUNCH_MIN_TTL_SECONDS,
  failLaunchRedemption,
  findAtumIdentityLink,
  findLaunchRedemption,
  mintAtumLaunchSession,
  reserveLaunchRedemption,
  revokeAtumLaunchSession,
  type AtumLaunchSurface,
} from "./session-mint";

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const TRANSPORT_VERSION = "0";
const DEFAULT_REDEEM_TIMEOUT_MS = 5_000;
const PENDING_RETRY_LIMIT = 4;
const PENDING_RETRY_DELAY_MS = 1_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const KEY_ID_PATTERN = /^[!-~]{1,128}$/u;
const RAW_ED25519_B64URL_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/**
 * Declared Nobitax Atum App Launch route ids and their fixed local destinations.
 * Signed `route_id` is the ONLY routing input; nothing from the request URL is ever
 * used as a redirect destination.
 */
export const ATUM_LAUNCH_ROUTES: Readonly<Record<string, string>> =
  Object.freeze({
    chat: "/chat",
    vault: "/kho-ho-so",
    risk: "/rui-ro",
    offers: "/goi-ho-so",
    "chat-reader": "/chat?embedded=1&commerceFree=1",
    "vault-reader": "/kho-ho-so?embedded=1&commerceFree=1",
    "risk-reader": "/rui-ro?embedded=1&commerceFree=1",
  });

export type LaunchFailureClass =
  | "launch_disabled"
  | "launch_not_configured"
  | "launch_invalid"
  | "launch_replayed"
  | "launch_unsupported"
  | "not_linked"
  | "unlinked"
  | "app_credential_invalid"
  | "app_version_incompatible"
  | "temporarily_unavailable";

export const LAUNCH_FAILURE_STATUS: Readonly<
  Record<LaunchFailureClass, number>
> = Object.freeze({
  launch_disabled: 404,
  launch_not_configured: 503,
  launch_invalid: 400,
  launch_replayed: 400,
  launch_unsupported: 409,
  not_linked: 409,
  unlinked: 409,
  app_credential_invalid: 503,
  app_version_incompatible: 503,
  temporarily_unavailable: 503,
});

const LAUNCH_FAILURE_COPY: Readonly<
  Record<LaunchFailureClass, { title: string; body: string }>
> = Object.freeze({
  launch_disabled: {
    title: "Chưa mở tính năng này",
    body: "Nobitax chưa bật lối mở trực tiếp từ Atum. Bạn vui lòng quay lại Atum và thử lại sau.",
  },
  launch_not_configured: {
    title: "Chưa sẵn sàng kết nối",
    body: "Cấu hình mở trực tiếp từ Atum của Nobitax chưa hoàn tất. Đội kỹ thuật đã ghi nhận.",
  },
  launch_invalid: {
    title: "Liên kết mở không hợp lệ",
    body: "Mã mở Nobitax không hợp lệ hoặc đã hết hạn. Bạn vui lòng quay lại Atum và mở lại.",
  },
  launch_replayed: {
    title: "Liên kết mở đã được dùng",
    body: "Mã mở Nobitax chỉ dùng một lần. Bạn vui lòng quay lại Atum để mở lại phiên mới.",
  },
  launch_unsupported: {
    title: "Loại tài khoản chưa hỗ trợ",
    body: "Nobitax cần tài khoản đã liên kết để mở trực tiếp từ Atum.",
  },
  not_linked: {
    title: "Chưa liên kết tài khoản",
    body: "Tài khoản Atum này chưa được liên kết với Nobitax. Bạn hãy liên kết trong Atum trước khi mở.",
  },
  unlinked: {
    title: "Liên kết đã bị gỡ hoặc thay đổi",
    body: "Liên kết giữa Atum và Nobitax đã kết thúc hoặc đã cập nhật. Bạn vui lòng liên kết lại trong Atum.",
  },
  app_credential_invalid: {
    title: "Tạm thời gián đoạn xác thực",
    body: "Nobitax tạm thời chưa xác thực được với nền tảng Atum. Bạn vui lòng thử lại sau ít phút.",
  },
  app_version_incompatible: {
    title: "Phiên bản chưa tương thích",
    body: "Nobitax cần cập nhật giao thức mở từ Atum. Bạn vui lòng thử lại sau ít phút.",
  },
  temporarily_unavailable: {
    title: "Tạm thời chưa thể mở",
    body: "Nobitax đang gặp gián đoạn tạm thời. Bạn vui lòng quay lại Atum và thử lại sau ít phút.",
  },
});

export const LAUNCH_REDIRECT_SECURITY_HEADERS: Readonly<
  Record<string, string>
> = Object.freeze({
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
});

export const LAUNCH_FAILURE_SECURITY_HEADERS: Readonly<
  Record<string, string>
> = Object.freeze({
  ...LAUNCH_REDIRECT_SECURITY_HEADERS,
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
});

export class LaunchError extends Error {
  constructor(
    public readonly failureClass: LaunchFailureClass,
    public readonly retryable = false,
  ) {
    super(failureClass);
    this.name = "LaunchError";
  }
}

export function launchFailure(error: unknown): {
  failureClass: LaunchFailureClass;
  retryable: boolean;
} {
  if (error instanceof LaunchError) {
    return {
      failureClass: error.failureClass,
      retryable: error.retryable,
    };
  }
  return { failureClass: "temporarily_unavailable", retryable: true };
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch] as string,
  );
}

/**
 * Chromeless Vietnamese HTML refusal page carrying `atum-launch-error: <class>`.
 * Never redirects to `/login`: the Atum host owns the retry or linking flow.
 */
export function buildLaunchFailureResponse(
  failureClass: LaunchFailureClass,
): Response {
  const copy = LAUNCH_FAILURE_COPY[failureClass];
  const html = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Nobitax</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f7f5f0;color:#1b1a17;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  main{max-width:520px;margin:24px;padding:32px;border:1px solid rgba(27,26,23,.1);border-radius:20px;background:#fff}
  h1{margin:0 0 12px;font-size:22px;font-weight:600}
  p{margin:0;font-size:15px;line-height:1.6;color:#57534e}
</style></head>
<body><main data-atum-launch-error="${escapeHtml(failureClass)}"><h1>${escapeHtml(copy.title)}</h1><p>${escapeHtml(copy.body)}</p></main></body></html>`;

  return new Response(html, {
    status: LAUNCH_FAILURE_STATUS[failureClass],
    headers: {
      ...LAUNCH_FAILURE_SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "atum-launch-error": failureClass,
    },
  });
}

export function isAtumLaunchEnabled(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  return env.NOBITAX_ATUM_LAUNCH_ENABLED === "true";
}

/**
 * Only top-level navigations may spend a one-shot launch code; prefetches,
 * subresource fetches, or cross-origin XHRs must be refused before redemption.
 */
export function isTopLevelNavigation(request: Request): boolean {
  const mode = request.headers.get("sec-fetch-mode");
  const dest = request.headers.get("sec-fetch-dest");
  if (mode === null && dest === null) return true;
  return mode === "navigate" && (dest === null || dest === "document");
}

/** Strict single-parameter query parser: only `?code=<opaque base64url>`. */
export function parseLaunchCode(url: URL): string | null {
  const keys = Array.from(url.searchParams.keys());
  if (keys.length !== 1 || keys[0] !== "code") return null;
  const values = url.searchParams.getAll("code");
  if (values.length !== 1) return null;
  const parsed = AppLaunchCodeSchema.safeParse(values[0]);
  return parsed.success ? parsed.data : null;
}

export function normalizeCanonicalOrigin(
  value: string | undefined,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!isCanonicalAppLaunchOrigin(trimmed)) return null;
  return trimmed.replace(/\/$/u, "");
}

/**
 * Launch Ed25519 key ring (`ATUM_LAUNCH_KEY_ID_{CURRENT,PREVIOUS}` +
 * `ATUM_LAUNCH_PUBLIC_KEY_{CURRENT,PREVIOUS}`). Distinct from lifecycle keys
 * (contract invariant LA-10 / IO-4).
 */
export function launchPublicKeys(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  now: Date = new Date(),
): ReadonlyMap<string, Buffer> {
  const keys = new Map<string, Buffer>();
  const lifecycleKeys = new Set(
    [
      env.ATUM_LIFECYCLE_PUBLIC_KEY_CURRENT?.trim(),
      env.ATUM_LIFECYCLE_PUBLIC_KEY_PREVIOUS?.trim(),
    ].filter((v): v is string => Boolean(v)),
  );

  for (const slot of ["CURRENT", "PREVIOUS"] as const) {
    const id = env[`ATUM_LAUNCH_KEY_ID_${slot}`]?.trim();
    const keyB64 = env[`ATUM_LAUNCH_PUBLIC_KEY_${slot}`]?.trim();
    if (Boolean(id) !== Boolean(keyB64)) {
      throw new Error(`incomplete launch key slot ${slot}`);
    }
    if (!id || !keyB64) continue;

    if (slot === "PREVIOUS") {
      const verifyUntilRaw = env.ATUM_LAUNCH_PREVIOUS_VERIFY_UNTIL?.trim();
      if (verifyUntilRaw) {
        const untilMs = Date.parse(verifyUntilRaw);
        if (!Number.isFinite(untilMs)) {
          throw new Error("invalid ATUM_LAUNCH_PREVIOUS_VERIFY_UNTIL");
        }
        if (untilMs <= now.getTime()) {
          continue; // retired previous key
        }
      }
    }

    if (
      !KEY_ID_PATTERN.test(id) ||
      !RAW_ED25519_B64URL_PATTERN.test(keyB64)
    ) {
      throw new Error(`invalid launch key slot ${slot}`);
    }
    const rawKey = Buffer.from(keyB64, "base64url");
    if (rawKey.length !== 32 || rawKey.toString("base64url") !== keyB64) {
      throw new Error(`non-canonical launch public key in slot ${slot}`);
    }
    if (keys.has(id)) {
      throw new Error("duplicate launch key id");
    }
    if (lifecycleKeys.has(keyB64)) {
      throw new Error("launch key collides with lifecycle ring");
    }
    keys.set(id, rawKey);
  }

  return keys;
}

export interface LaunchVerificationConfig {
  issuer: string;
  audience: string;
  appId: string;
  appVersionId: string;
  publicKeys: ReadonlyMap<string, Buffer>;
  otpLifetimeSeconds: number;
}

export interface AppLaunchConfig extends LaunchVerificationConfig {
  redeemUrl: string;
  credential: string;
  protocolVersion: string;
}

export function launchVerificationConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  now: Date = new Date(),
): LaunchVerificationConfig | null {
  const issuer = normalizeCanonicalOrigin(
    env.ATUM_PLATFORM_ISSUER ?? env.ATUM_LAUNCH_ISSUER,
  );
  const audience = normalizeCanonicalOrigin(env.ATUM_LAUNCH_AUDIENCE);
  const appId = env.ATUM_APP_ID?.trim() ?? "";
  const appVersionId = env.ATUM_APP_VERSION_ID?.trim() ?? "";

  const otpRaw = env.ATUM_LAUNCH_OTP_LIFETIME_SECONDS?.trim();
  const otpLifetimeSeconds = otpRaw
    ? Number(otpRaw)
    : ATUM_LAUNCH_MAX_TTL_SECONDS;
  if (
    !Number.isInteger(otpLifetimeSeconds) ||
    otpLifetimeSeconds < ATUM_LAUNCH_MIN_TTL_SECONDS ||
    otpLifetimeSeconds > ATUM_LAUNCH_MAX_TTL_SECONDS
  ) {
    return null;
  }

  let publicKeys: ReadonlyMap<string, Buffer>;
  try {
    publicKeys = launchPublicKeys(env, now);
  } catch {
    return null;
  }

  if (
    !issuer ||
    !audience ||
    !UUID_PATTERN.test(appId) ||
    !UUID_PATTERN.test(appVersionId) ||
    publicKeys.size === 0
  ) {
    return null;
  }

  return {
    issuer,
    audience,
    appId,
    appVersionId,
    publicKeys,
    otpLifetimeSeconds,
  };
}

export function appLaunchConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  now: Date = new Date(),
): AppLaunchConfig | null {
  const base = launchVerificationConfig(env, now);
  const credential = env.ATUM_LAUNCH_CREDENTIAL_CURRENT?.trim() ?? "";
  const protocolVersion = env.ATUM_APP_PROTOCOL_VERSION?.trim() || "0";

  if (
    !base ||
    credential.length < 16 ||
    credential.length > 512 ||
    !/^\d{1,5}$/u.test(protocolVersion)
  ) {
    return null;
  }

  return {
    ...base,
    credential,
    protocolVersion,
    redeemUrl: `${base.issuer}/api/platform/apps/launch/redeem`,
  };
}

export function verifyEd25519WithRing(
  signingInput: Uint8Array,
  signature: string,
  keyId: string,
  publicKeys: ReadonlyMap<string, Buffer>,
): boolean {
  const rawKey = publicKeys.get(keyId);
  if (!rawKey) return false;
  try {
    const signatureBytes = Buffer.from(signature, "base64url");
    if (
      signatureBytes.length !== 64 ||
      signatureBytes.toString("base64url") !== signature
    ) {
      return false;
    }
    const publicKey = createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, rawKey]),
      format: "der",
      type: "spki",
    });
    return verifySignature(
      null,
      Buffer.from(signingInput),
      publicKey,
      signatureBytes,
    );
  } catch {
    return false;
  }
}

export interface LaunchRedeemDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Redeem a one-shot launch code server-to-server (`POST /api/platform/apps/launch/redeem`),
 * reusing one idempotency key across up to 4 retries when the platform reports 503 pending.
 */
export async function redeemLaunchCode(
  code: string,
  idempotencyKey: string,
  config: AppLaunchConfig,
  deps: LaunchRedeemDeps = {},
): Promise<AppLaunchEnvelopeWire> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 0; attempt < PENDING_RETRY_LIMIT; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      deps.timeoutMs ?? DEFAULT_REDEEM_TIMEOUT_MS,
    );
    let response: Response;
    try {
      response = await fetchImpl(config.redeemUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.credential}`,
          "content-type": "application/json",
          "atum-protocol-version": TRANSPORT_VERSION,
          "atum-app-protocol-version": config.protocolVersion,
        },
        body: JSON.stringify({
          profile: APP_LAUNCH_REDEEM_PROFILE,
          code,
          idempotency_key: idempotencyKey,
        }),
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      throw new LaunchError("temporarily_unavailable", true);
    } finally {
      clearTimeout(timeout);
    }

    if (response.status === 200) {
      const json: unknown = await response.json().catch(() => null);
      const wire = AppLaunchEnvelopeWireSchema.safeParse(json);
      if (!wire.success) {
        throw new LaunchError("temporarily_unavailable", true);
      }
      return wire.data;
    }
    if (response.status === 404) {
      throw new LaunchError("launch_invalid");
    }
    if (response.status === 401) {
      throw new LaunchError("app_credential_invalid", true);
    }
    if (response.status === 409) {
      throw new LaunchError("app_version_incompatible", true);
    }
    if (response.status === 503 && attempt + 1 < PENDING_RETRY_LIMIT) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "");
      const delayMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 2) * 1000
          : PENDING_RETRY_DELAY_MS;
      await sleep(delayMs);
      continue;
    }
    throw new LaunchError("temporarily_unavailable", true);
  }
  throw new LaunchError("temporarily_unavailable", true);
}

export interface VerifiedAppLaunch {
  payload: AppLaunchEnvelopePayload;
  keyId: string;
  payloadSha256: string;
}

/**
 * Verify a signed `atum.app-launch/1` wire envelope using `@atum/protocol`'s
 * `parseAppLaunchEnvelope` against the launch key ring, testing each declared
 * `route_id` in turn so the payload is never parsed before the Ed25519 signature verifies.
 */
export function verifyLaunchWire(
  wire: unknown,
  config: LaunchVerificationConfig,
  now: Date = new Date(),
): VerifiedAppLaunch {
  const wireParsed = AppLaunchEnvelopeWireSchema.safeParse(wire);
  if (!wireParsed.success || !config.publicKeys.has(wireParsed.data.key_id)) {
    throw new LaunchError("launch_invalid");
  }

  const verify = (
    signingInput: Uint8Array,
    signature: string,
    keyId: string,
  ): boolean =>
    verifyEd25519WithRing(signingInput, signature, keyId, config.publicKeys);

  for (const routeId of Object.keys(ATUM_LAUNCH_ROUTES)) {
    try {
      const parsed = parseAppLaunchEnvelope(wireParsed.data, {
        issuer: config.issuer,
        audience: config.audience,
        appId: config.appId,
        appVersionId: config.appVersionId,
        routeId,
        now,
        verify,
      });
      if (parsed.payload.profile !== APP_LAUNCH_PROFILE) {
        throw new LaunchError("launch_invalid");
      }
      return {
        payload: parsed.payload,
        keyId: parsed.key_id,
        payloadSha256: createHash("sha256")
          .update(parsed.payload_utf8, "utf8")
          .digest("hex"),
      };
    } catch (error) {
      if (error instanceof LaunchError) throw error;
      const msg = error instanceof Error ? error.message : "";
      if (msg.includes("route binding")) {
        continue;
      }
      throw new LaunchError("launch_invalid");
    }
  }

  throw new LaunchError("launch_invalid");
}

type ResolvedLaunchAccount =
  | { ok: true; accountId: string; linkEpoch: number }
  | { ok: false; failureClass: "not_linked" | "unlinked" };

async function resolveLinkedLaunchAccount(
  subject: AppLaunchEnvelopePayload["subject"],
  repo: NobitaxRepository,
): Promise<ResolvedLaunchAccount> {
  // 1. Primary authority: `atum_identity_links` matching (subject_id, installation_id)
  const identityLink = await findAtumIdentityLink(
    subject.pairwise_subject,
    subject.installation_id,
    repo,
  );
  if (identityLink) {
    if (identityLink.status !== "active") {
      return { ok: false, failureClass: "unlinked" };
    }
    if (
      subject.link_state === "linked" &&
      identityLink.linkEpoch !== subject.link_epoch
    ) {
      return { ok: false, failureClass: "unlinked" };
    }
    const account = await repo.findAccountById(identityLink.accountId);
    if (!account || account.status !== "active") {
      return { ok: false, failureClass: "unlinked" };
    }
    return {
      ok: true,
      accountId: identityLink.accountId,
      linkEpoch: identityLink.linkEpoch,
    };
  }

  // Shadow subjects without an active link are refused (Nobitax requires explicit linking).
  if (subject.link_state !== "linked") {
    return { ok: false, failureClass: "not_linked" };
  }

  // 2. Fallback authority: `atum_specialist_subjects` matching `subject_id`
  const specialistBinding = await repo.findSpecialistSubject(
    subject.pairwise_subject,
  );
  if (!specialistBinding) {
    return { ok: false, failureClass: "not_linked" };
  }
  if (specialistBinding.status !== "active") {
    return { ok: false, failureClass: "unlinked" };
  }
  if (specialistBinding.linkEpoch !== subject.link_epoch) {
    return { ok: false, failureClass: "unlinked" };
  }
  const account = await repo.findAccountById(specialistBinding.accountId);
  if (!account || account.status !== "active") {
    return { ok: false, failureClass: "unlinked" };
  }

  return {
    ok: true,
    accountId: specialistBinding.accountId,
    linkEpoch: specialistBinding.linkEpoch,
  };
}

export interface HandleAppLaunchDeps {
  repo?: NobitaxRepository;
  env?: Partial<NodeJS.ProcessEnv>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  idempotencyKey?: string;
  /** Test hook: runs after session minting, right before ledger activation. */
  onBeforeActivate?: (ctx: {
    launchId: string;
    accountId: string;
    sessionId: string;
  }) => Promise<void> | void;
  /** Test hook: overrides ledger activation outcome. */
  activateLaunchFn?: (input: {
    launchId: string;
    accountId: string;
    sessionId: string;
  }) => Promise<boolean>;
}

/**
 * Full App Launch v1 (`GET /atum/launch?code=<code>`) request handler.
 */
export async function handleAppLaunchRequest(
  request: Request,
  deps: HandleAppLaunchDeps = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ? deps.now() : new Date();

  if (!isAtumLaunchEnabled(env)) {
    return buildLaunchFailureResponse("launch_disabled");
  }
  if (!isTopLevelNavigation(request)) {
    return buildLaunchFailureResponse("launch_invalid");
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return buildLaunchFailureResponse("launch_invalid");
  }

  const code = parseLaunchCode(url);
  if (!code) {
    return buildLaunchFailureResponse("launch_invalid");
  }

  const config = appLaunchConfig(env, now);
  if (!config) {
    return buildLaunchFailureResponse("launch_not_configured");
  }

  let verified: VerifiedAppLaunch;
  try {
    const wire = await redeemLaunchCode(
      code,
      deps.idempotencyKey ?? randomUUID(),
      config,
      {
        fetchImpl: deps.fetchImpl,
        sleep: deps.sleep,
      },
    );
    verified = verifyLaunchWire(wire, config, now);
  } catch (error) {
    return buildLaunchFailureResponse(launchFailure(error).failureClass);
  }

  const { launch, subject } = verified.payload;
  const routePath = ATUM_LAUNCH_ROUTES[launch.route_id];
  if (!routePath) {
    return buildLaunchFailureResponse("launch_invalid");
  }

  const repo = deps.repo ?? getRepository();

  // Replay boundary check before link refusal so duplicate launch_ids always return 400 launch_replayed.
  const existingRedemption = await findLaunchRedemption(launch.launch_id, repo);
  if (existingRedemption) {
    return buildLaunchFailureResponse("launch_replayed");
  }

  const resolved = await resolveLinkedLaunchAccount(subject, repo);
  if (!resolved.ok) {
    return buildLaunchFailureResponse(resolved.failureClass);
  }

  const sessionExpiresAt = new Date(
    now.getTime() + config.otpLifetimeSeconds * 1000,
  ).toISOString();

  const reservation = await reserveLaunchRedemption(
    {
      launchId: launch.launch_id,
      launchMode: "app",
      accountId: resolved.accountId,
      subjectId: subject.pairwise_subject,
      installationId: subject.installation_id,
      routeId: launch.route_id,
      linkEpoch: resolved.linkEpoch,
      expiresAt: sessionExpiresAt,
      reservedAt: now.toISOString(),
    },
    repo,
  );
  if (reservation.outcome === "replayed") {
    return buildLaunchFailureResponse("launch_replayed");
  }

  const surface: AtumLaunchSurface = launch.route_id.endsWith("-reader")
    ? "atum_reader"
    : "atum_panel";

  let minted;
  try {
    minted = await mintAtumLaunchSession({
      accountId: resolved.accountId,
      surface,
      launchId: launch.launch_id,
      repo,
      ttlSeconds: config.otpLifetimeSeconds,
      env,
    });
  } catch {
    await failLaunchRedemption(launch.launch_id, "mint_failed", repo);
    return buildLaunchFailureResponse("temporarily_unavailable");
  }

  if (deps.onBeforeActivate) {
    await deps.onBeforeActivate({
      launchId: launch.launch_id,
      accountId: resolved.accountId,
      sessionId: minted.sessionId,
    });
  }

  // Re-verify active link immediately before activating so a concurrent unlink cannot slip through.
  const rechecked = await resolveLinkedLaunchAccount(subject, repo);
  let activated = false;
  if (rechecked.ok && rechecked.accountId === resolved.accountId) {
    try {
      activated = deps.activateLaunchFn
        ? await deps.activateLaunchFn({
            launchId: launch.launch_id,
            accountId: resolved.accountId,
            sessionId: minted.sessionId,
          })
        : await activateLaunchRedemption(
            {
              launchId: launch.launch_id,
              accountId: resolved.accountId,
              sessionId: minted.sessionId,
            },
            repo,
          );
    } catch {
      activated = false;
    }
  }

  if (!activated) {
    await revokeAtumLaunchSession(minted.sessionId, repo);
    await failLaunchRedemption(launch.launch_id, "activation_refused", repo);
    return buildLaunchFailureResponse("unlinked");
  }

  const location = new URL(routePath, config.audience).toString();
  const headers = new Headers({
    ...LAUNCH_REDIRECT_SECURITY_HEADERS,
    location,
  });
  headers.append("set-cookie", minted.cookieHeader);
  headers.append("set-cookie", minted.embeddedCookieHeader);

  return new Response(null, { status: 303, headers });
}
