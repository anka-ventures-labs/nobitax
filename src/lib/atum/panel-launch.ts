import { createHash, randomUUID } from "node:crypto";
import {
  APP_LAUNCH_ISSUED_AT_SKEW_MS,
  APP_LAUNCH_MAX_PAYLOAD_BYTES,
  APP_LAUNCH_MAX_TTL_MS,
  isCanonicalAppLaunchOrigin,
  parsePreservedJsonFrame,
} from "@atum/protocol";
import { z } from "zod";
import { ATUM_PANEL_ORIGINS } from "./panel-origins";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import {
  ATUM_LAUNCH_ROUTES,
  buildLaunchFailureResponse,
  isTopLevelNavigation,
  LAUNCH_REDIRECT_SECURITY_HEADERS,
  LaunchError,
  launchFailure,
  launchVerificationConfig,
  parseLaunchCode,
  verifyEd25519WithRing,
  type LaunchRedeemDeps,
  type LaunchVerificationConfig,
} from "./app-launch";
import {
  activateLaunchRedemption,
  failLaunchRedemption,
  findLaunchRedemption,
  mintAtumLaunchSession,
  reserveLaunchRedemption,
  revokeAtumLaunchSession,
} from "./session-mint";

export const PANEL_LAUNCH_PROFILE = "atum.app-launch/2" as const;
export const PANEL_LAUNCH_REDEEM_PROFILE = "atum.app-launch-redeem/2" as const;
export const PANEL_LAUNCH_SIGNING_DOMAIN = "atum.app-launch.v2\0" as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const BOT_TOKEN_PATTERN = /^[A-Za-z0-9_:-]{12,256}$/u;
const DEFAULT_PANEL_REDEEM_TIMEOUT_MS = 4_000;
const PANEL_RETRY_LIMIT = 2;
const PANEL_RETRY_DELAY_MS = 750;

const utcMillisSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)
  .refine((value) => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
  }, "invalid UTC millisecond timestamp");

const canonicalOriginSchema = z
  .string()
  .max(2_048)
  .refine(isCanonicalAppLaunchOrigin, "must be a canonical HTTPS origin");

const keyIdSchema = z.string().regex(/^[!-~]{1,128}$/u);
const routeIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/u);

const PanelLaunchWireSchema = z
  .object({
    profile: z.literal(PANEL_LAUNCH_PROFILE),
    launch_id: z.string().uuid(),
    key_id: keyIdSchema,
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/u),
    payload_base64url: z
      .string()
      .min(2)
      .max(5_462)
      .regex(/^[A-Za-z0-9_-]+$/u),
  })
  .strict();

const PanelLaunchPayloadSchema = z
  .object({
    profile: z.literal(PANEL_LAUNCH_PROFILE),
    issuer: canonicalOriginSchema,
    audience: canonicalOriginSchema,
    purpose: z.literal("app_launch"),
    operation: z.literal("session.create"),
    app_id: z.string().uuid(),
    app_version_id: z.string().uuid(),
    protocol_version: z.literal(0),
    key_id: keyIdSchema,
    issued_at: utcMillisSchema,
    expires_at: utcMillisSchema,
    launch: z
      .object({
        launch_id: z.string().uuid(),
        route_id: routeIdSchema,
      })
      .strict(),
    surface: z.literal("panel"),
    embed: z
      .object({
        profile: z.literal("atum.panel/1"),
        chrome: z.literal("host"),
      })
      .strict()
      .nullable(),
    subject: z
      .object({
        kind: z.literal("bot_api"),
        bot_id: z.string().uuid(),
        user_id: z.number().int().positive().max(2 ** 52 - 1),
        binding_revision: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER),
      })
      .strict(),
  })
  .strict();

export type PanelLaunchPayload = z.infer<typeof PanelLaunchPayloadSchema>;

export interface VerifiedPanelLaunch {
  payload: PanelLaunchPayload;
  keyId: string;
  payloadSha256: string;
}

export interface PanelLaunchConfig extends LaunchVerificationConfig {
  botToken: string;
  botRegistrationId: string;
  apiBase: string;
}

export function isAtumPanelLaunchEnabled(
  env: Partial<NodeJS.ProcessEnv> = process.env,
): boolean {
  return env.NOBITAX_ATUM_PANEL_ENABLED === "true";
}

export function panelLaunchConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  now: Date = new Date(),
): PanelLaunchConfig | null {
  const base = launchVerificationConfig(env, now);
  const botToken = env.ATUM_BOT_TOKEN?.trim() ?? "";
  const botRegistrationId = env.ATUM_BOT_REGISTRATION_ID?.trim() ?? "";
  const rawApiBase = env.ATUM_BOT_API_BASE_URL?.trim() || env.ATUM_BOT_API_BASE?.trim();

  if (
    !base ||
    !BOT_TOKEN_PATTERN.test(botToken) ||
    !UUID_PATTERN.test(botRegistrationId)
  ) {
    return null;
  }

  let apiBase = base.issuer;
  if (rawApiBase) {
    try {
      const parsed = new URL(rawApiBase);
      if (parsed.protocol !== "https:" || parsed.origin !== rawApiBase.replace(/\/$/u, "")) {
        return null;
      }
      apiBase = rawApiBase.replace(/\/+$/u, "");
    } catch {
      return null;
    }
  }

  return {
    ...base,
    botToken,
    botRegistrationId,
    apiBase,
  };
}

export function panelLaunchSigningInput(payloadBytes: Uint8Array): Uint8Array {
  const domain = Buffer.from(PANEL_LAUNCH_SIGNING_DOMAIN, "ascii");
  return Buffer.concat([domain, Buffer.from(payloadBytes)]);
}

function decodeCanonicalBase64url(value: string): Uint8Array {
  const bytes = Buffer.from(value, "base64url");
  if (
    bytes.length < 1 ||
    bytes.length > APP_LAUNCH_MAX_PAYLOAD_BYTES ||
    bytes.toString("base64url") !== value
  ) {
    throw new LaunchError("launch_invalid");
  }
  return bytes;
}

/**
 * Verify a signed `atum.app-launch/2` Side Panel Launch envelope against the
 * launch Ed25519 key ring BEFORE parsing payload JSON.
 */
export function verifyPanelLaunchEnvelope(
  input: unknown,
  config: Pick<
    PanelLaunchConfig,
    | "issuer"
    | "audience"
    | "appId"
    | "appVersionId"
    | "botRegistrationId"
    | "publicKeys"
  >,
  now: Date = new Date(),
): VerifiedPanelLaunch {
  try {
    const wire = PanelLaunchWireSchema.parse(input);
    const payloadBytes = decodeCanonicalBase64url(wire.payload_base64url);
    const signingInput = panelLaunchSigningInput(payloadBytes);

    if (
      !verifyEd25519WithRing(
        signingInput,
        wire.signature,
        wire.key_id,
        config.publicKeys,
      )
    ) {
      throw new LaunchError("launch_invalid");
    }

    const payload = PanelLaunchPayloadSchema.parse(
      parsePreservedJsonFrame(payloadBytes),
    );
    const nowMs = now.getTime();
    const issuedMs = Date.parse(payload.issued_at);
    const expiresMs = Date.parse(payload.expires_at);

    if (
      payload.launch.launch_id !== wire.launch_id ||
      payload.key_id !== wire.key_id ||
      payload.issuer !== config.issuer ||
      payload.audience !== config.audience ||
      payload.app_id !== config.appId ||
      payload.app_version_id !== config.appVersionId ||
      payload.subject.bot_id !== config.botRegistrationId ||
      !Object.hasOwn(ATUM_LAUNCH_ROUTES, payload.launch.route_id) ||
      issuedMs > nowMs + APP_LAUNCH_ISSUED_AT_SKEW_MS ||
      expiresMs <= nowMs ||
      expiresMs <= issuedMs ||
      expiresMs - issuedMs > APP_LAUNCH_MAX_TTL_MS
    ) {
      throw new LaunchError("launch_invalid");
    }

    return {
      payload,
      keyId: wire.key_id,
      payloadSha256: createHash("sha256").update(payloadBytes).digest("hex"),
    };
  } catch (error) {
    if (error instanceof LaunchError) throw error;
    throw new LaunchError("launch_invalid");
  }
}

export async function redeemPanelLaunchCode(
  code: string,
  idempotencyKey: string,
  config: PanelLaunchConfig,
  deps: LaunchRedeemDeps = {},
  now: Date = new Date(),
): Promise<VerifiedPanelLaunch> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const body = JSON.stringify({
    profile: PANEL_LAUNCH_REDEEM_PROFILE,
    code,
    idempotency_key: idempotencyKey,
    app_version_id: config.appVersionId,
    audience: config.audience,
  });

  for (let attempt = 0; attempt < PANEL_RETRY_LIMIT; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(
        `${config.apiBase}/bot${config.botToken}/redeemLaunch`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body,
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_PANEL_REDEEM_TIMEOUT_MS),
        },
      );
    } catch {
      throw new LaunchError("temporarily_unavailable", true);
    }

    if (response.status === 401) {
      throw new LaunchError("app_credential_invalid", true);
    }
    if (response.status === 503 && attempt + 1 < PANEL_RETRY_LIMIT) {
      await sleep(PANEL_RETRY_DELAY_MS);
      continue;
    }
    if (response.status !== 200) {
      throw new LaunchError("temporarily_unavailable", true);
    }

    const envelope = (await response.json().catch(() => null)) as {
      ok?: unknown;
      result?: { outcome?: unknown; wire?: unknown } | null;
    } | null;

    if (envelope?.ok !== true || !envelope.result) {
      throw new LaunchError("temporarily_unavailable", true);
    }
    if (envelope.result.outcome === "invalid") {
      throw new LaunchError("launch_invalid");
    }
    if (envelope.result.outcome !== "redeemed") {
      throw new LaunchError("temporarily_unavailable", true);
    }

    return verifyPanelLaunchEnvelope(envelope.result.wire, config, now);
  }

  throw new LaunchError("temporarily_unavailable", true);
}

/**
 * Confirm with Atum Platform (`POST /bot<token>/authorizeLaunch`) that a
 * redeemed `launch_id` is still authorized AFTER reserving/minting the
 * provisional session and BEFORE activating/returning the session cookie.
 */
export async function authorizePanelLaunch(
  launchId: string,
  config: PanelLaunchConfig,
  deps: Pick<LaunchRedeemDeps, "fetchImpl" | "timeoutMs"> = {},
): Promise<boolean> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.apiBase}/bot${config.botToken}/authorizeLaunch`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({ launch_id: launchId }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_PANEL_REDEEM_TIMEOUT_MS),
      },
    );
  } catch {
    throw new LaunchError("temporarily_unavailable", true);
  }

  if (response.status === 401) {
    throw new LaunchError("app_credential_invalid", true);
  }
  if (response.status !== 200) {
    throw new LaunchError("temporarily_unavailable", true);
  }

  const envelope = (await response.json().catch(() => null)) as {
    ok?: unknown;
    result?: unknown;
  } | null;

  if (envelope?.ok !== true || typeof envelope.result !== "boolean") {
    throw new LaunchError("temporarily_unavailable", true);
  }
  return envelope.result;
}

type ResolvedPanelAccount =
  | { ok: true; accountId: string; bindingRevision: number }
  | { ok: false; failureClass: "not_linked" | "unlinked" };

async function resolveBotPanelAccount(
  subject: PanelLaunchPayload["subject"],
  repo: NobitaxRepository,
): Promise<ResolvedPanelAccount> {
  const binding = await repo.findBotBinding(subject.user_id);
  if (!binding) {
    return { ok: false, failureClass: "not_linked" };
  }
  if (binding.status !== "active") {
    return { ok: false, failureClass: "unlinked" };
  }
  // Per spec/app-launch/v2/README.md: binding_revision === 0 means no platform
  // receipt yet, allowing an existing active local binding to resolve while
  // still refusing missing/withdrawn bindings (never creating a shadow account).
  if (
    subject.binding_revision === 0
      ? binding.platformBindingRevision !== undefined
      : (binding.platformBindingRevision ?? binding.bindingRevision) !== subject.binding_revision
  ) {
    return { ok: false, failureClass: "unlinked" };
  }
  const account = await repo.findAccountById(binding.accountId);
  if (!account || account.status !== "active") {
    return { ok: false, failureClass: "unlinked" };
  }

  return {
    ok: true,
    accountId: binding.accountId,
    bindingRevision: binding.bindingRevision,
  };
}

export interface HandlePanelLaunchDeps {
  repo?: NobitaxRepository;
  env?: Partial<NodeJS.ProcessEnv>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  idempotencyKey?: string;
  onBeforeActivate?: (ctx: {
    launchId: string;
    accountId: string;
    sessionId: string;
  }) => Promise<void> | void;
  activateLaunchFn?: (input: {
    launchId: string;
    accountId: string;
    sessionId: string;
  }) => Promise<boolean>;
}

/**
 * Full Side Panel Launch v2 (`GET /atum/launch/panel?code=<code>`) request handler.
 */
export async function handlePanelLaunchRequest(
  request: Request,
  deps: HandlePanelLaunchDeps = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ? deps.now() : new Date();

  if (!isAtumPanelLaunchEnabled(env)) {
    return buildLaunchFailureResponse("launch_disabled");
  }
  if (!isTopLevelNavigation(request)) {
    // Only the panel endpoint accepts iframe navigations. Reject untrusted
    // parents before consuming a launch code or setting a cross-site cookie.
    try {
      const parent = new URL(request.headers.get("referer") ?? "");
      if (request.headers.get("sec-fetch-mode") !== "navigate" ||
          request.headers.get("sec-fetch-dest") !== "iframe" ||
          !ATUM_PANEL_ORIGINS.includes(parent.origin)) {
        return buildLaunchFailureResponse("launch_invalid");
      }
    } catch {
      return buildLaunchFailureResponse("launch_invalid");
    }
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

  const config = panelLaunchConfig(env, now);
  if (!config) {
    return buildLaunchFailureResponse("launch_not_configured");
  }

  let verified: VerifiedPanelLaunch;
  try {
    verified = await redeemPanelLaunchCode(
      code,
      deps.idempotencyKey ?? randomUUID(),
      config,
      {
        fetchImpl: deps.fetchImpl,
        sleep: deps.sleep,
      },
      now,
    );
  } catch (error) {
    return buildLaunchFailureResponse(launchFailure(error).failureClass);
  }

  const { launch, subject } = verified.payload;
  const routePath = ATUM_LAUNCH_ROUTES[launch.route_id];
  if (!routePath) {
    return buildLaunchFailureResponse("launch_invalid");
  }

  const repo = deps.repo ?? getRepository();

  const existing = await findLaunchRedemption(launch.launch_id, repo);
  if (existing) {
    return buildLaunchFailureResponse("launch_replayed");
  }

  const resolved = await resolveBotPanelAccount(subject, repo);
  if (!resolved.ok) {
    return buildLaunchFailureResponse(resolved.failureClass);
  }

  const sessionExpiresAt = new Date(
    now.getTime() + config.otpLifetimeSeconds * 1000,
  ).toISOString();

  const reservation = await reserveLaunchRedemption(
    {
      launchId: launch.launch_id,
      launchMode: "panel",
      accountId: resolved.accountId,
      subjectId: `bot_user:${subject.user_id}`,
      botRegistrationId: config.botRegistrationId,
      routeId: launch.route_id,
      linkEpoch: resolved.bindingRevision,
      expiresAt: sessionExpiresAt,
      reservedAt: now.toISOString(),
    },
    repo,
  );
  if (reservation.outcome === "replayed") {
    return buildLaunchFailureResponse("launch_replayed");
  }

  let minted;
  try {
    minted = await mintAtumLaunchSession({
      accountId: resolved.accountId,
      surface: "atum_panel",
      launchId: launch.launch_id,
      repo,
      ttlSeconds: config.otpLifetimeSeconds,
      env,
    });
  } catch {
    await failLaunchRedemption(launch.launch_id, "mint_failed", repo);
    return buildLaunchFailureResponse("temporarily_unavailable");
  }

  const activation = {
    launchId: launch.launch_id,
    accountId: resolved.accountId,
    sessionId: minted.sessionId,
  };

  try {
    await deps.onBeforeActivate?.(activation);
  } catch {
    await revokeAtumLaunchSession(minted.sessionId, repo);
    await failLaunchRedemption(launch.launch_id, "activation_refused", repo);
    return buildLaunchFailureResponse("unlinked");
  }

  let platformAuthorized = false;
  try {
    platformAuthorized = await authorizePanelLaunch(launch.launch_id, config, {
      fetchImpl: deps.fetchImpl,
    });
  } catch (error) {
    const failureClass = launchFailure(error).failureClass;
    await revokeAtumLaunchSession(minted.sessionId, repo);
    await failLaunchRedemption(launch.launch_id, failureClass, repo);
    return buildLaunchFailureResponse(failureClass);
  }

  if (!platformAuthorized) {
    await revokeAtumLaunchSession(minted.sessionId, repo);
    await failLaunchRedemption(launch.launch_id, "authorize_refused", repo);
    return buildLaunchFailureResponse("unlinked");
  }

  let activated = false;
  try {
    activated = await repo.withAccountLock(resolved.accountId, async () => {
      const rechecked = await resolveBotPanelAccount(subject, repo);
      if (!rechecked.ok || rechecked.accountId !== resolved.accountId ||
          rechecked.bindingRevision !== resolved.bindingRevision) return false;
      return deps.activateLaunchFn
        ? deps.activateLaunchFn(activation)
        : activateLaunchRedemption(activation, repo);
    });
  } catch {
    // A failed link lookup must take the same cleanup path as a refused activation.
    activated = false;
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
