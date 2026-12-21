/**
 * Configuration and fail-closed gates for Nobitax's Atum Bot API DM channel.
 *
 * Dormant by default until `NOBITAX_ATUM_BOT_ENABLED === "true"`.
 * Never exposes tokens, secrets, or credentials to public variables or logs.
 */

export const DEFAULT_ATUM_BOT_API_BASE_URL = "https://api.atumplatform.com";
export const DEFAULT_NOBITAX_APP_ORIGIN = "https://nobitax.atumplatform.com";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface AtumBotConfig {
  enabled: true;
  token: string;
  botId: string;
  registrationId: string | null;
  apiBaseUrl: string;
  fileBaseUrl: string;
  appOrigin: string;
}

function configError(message: string): Error & { deliveryNotDispatched: true } {
  return Object.assign(new Error(message), {
    deliveryNotDispatched: true as const,
  });
}

/**
 * Validates that a URL is an exact credential-free HTTPS origin (no path, query, hash, or auth).
 */
export function assertExactHttpsOrigin(name: string, rawValue: string): string {
  let url: URL;
  try {
    url = new URL(rawValue);
  } catch {
    throw configError(`${name} must be a credential-free HTTPS origin`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw configError(`${name} must be a credential-free HTTPS origin`);
  }
  return url.origin;
}

/**
 * Dormant by default: only active when explicitly enabled with `"true"`.
 */
export function isAtumBotEnabled(): boolean {
  return process.env.NOBITAX_ATUM_BOT_ENABLED === "true";
}

export function getAtumWebhookSecret(): string | null {
  const value = process.env.ATUM_WEBHOOK_SECRET?.trim();
  return value ? value : null;
}

export function getAtumLoginLinkSecret(): string {
  const value = process.env.ATUM_LOGIN_LINK_SECRET?.trim();
  if (!value || Buffer.byteLength(value, "utf8") < 32) {
    throw configError(
      "ATUM_LOGIN_LINK_SECRET must be configured with at least 32 bytes",
    );
  }
  return value;
}

/**
 * Registered bot UUID used for platform panel envelopes and binding receipts.
 * Falls back to `ATUM_BOT_ID` only if it is already a UUID.
 */
export function getAtumBotRegistrationId(): string | null {
  const value =
    process.env.ATUM_BOT_REGISTRATION_ID?.trim() ||
    process.env.ATUM_BOT_ID?.trim();
  if (!value || !UUID_PATTERN.test(value)) {
    return null;
  }
  return value.toLowerCase();
}

export function getNobitaxAppOrigin(): string {
  const raw =
    process.env.NOBITAX_APP_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    DEFAULT_NOBITAX_APP_ORIGIN;
  return assertExactHttpsOrigin("NOBITAX_APP_URL", raw);
}

/**
 * Loads and validates the complete Atum Bot configuration.
 * Fails closed whenever the channel is disabled or required credentials are missing/invalid.
 */
export function getAtumBotConfig(): AtumBotConfig {
  if (!isAtumBotEnabled()) {
    throw configError("NOBITAX_ATUM_BOT_ENABLED is not enabled");
  }

  const token = process.env.ATUM_BOT_TOKEN?.trim();
  if (!token) {
    throw configError("ATUM_BOT_TOKEN is not configured");
  }

  const botId = process.env.ATUM_BOT_ID?.trim();
  if (!botId || botId.length > 200 || /[^A-Za-z0-9._-]/u.test(botId)) {
    throw configError("ATUM_BOT_ID is not configured or invalid");
  }

  const apiBaseUrl = assertExactHttpsOrigin(
    "ATUM_BOT_API_BASE_URL",
    process.env.ATUM_BOT_API_BASE_URL?.trim() || DEFAULT_ATUM_BOT_API_BASE_URL,
  );
  const fileBaseUrl = assertExactHttpsOrigin(
    "ATUM_BOT_FILE_BASE_URL",
    process.env.ATUM_BOT_FILE_BASE_URL?.trim() || apiBaseUrl,
  );
  const appOrigin = getNobitaxAppOrigin();

  return {
    enabled: true,
    token,
    botId,
    registrationId: getAtumBotRegistrationId(),
    apiBaseUrl,
    fileBaseUrl,
    appOrigin,
  };
}
