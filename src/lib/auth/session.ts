import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  buildClearSessionCookieHeader as buildSdkClearSessionCookieHeader,
  buildSessionCookieHeader as buildSdkSessionCookieHeader,
  extractBearerToken,
  extractCookieValue,
  resolveClientIp,
} from "@anka-ventures/expert-runtime/proxy";
import {
  getRepository,
  type AccountRecord,
  type NobitaxRepository,
  type SessionRecord,
  type SessionSurface,
} from "@/lib/db";
import { requestIsSameOrigin } from "@/lib/atum/auth";
import { ensureNobitaxAccountForAuthUser } from "./account-bridge";
import { getBetterAuthSession } from "./better-auth";

export function resolveRequestClientIp(
  headers: Pick<Headers, "get">,
  fallback?: string | null,
): string | null {
  return resolveClientIp(headers, {
    trustCloudflare: process.env.NOBITAX_ENV === "production",
    fallback,
  });
}

export const SESSION_COOKIE_NAME = "nobitax_session";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function isDevAuthEnabled(): boolean {
  if (
    process.env.NOBITAX_ENV === "production" ||
    (process.env.NODE_ENV === "production" && process.env.NOBITAX_ENV !== "development") ||
    process.env.NOBITAX_DEV_AUTH === "0" ||
    process.env.NOBITAX_DEV_AUTH_ENABLED === "false"
  ) {
    return false;
  }
  if (process.env.NOBITAX_DEV_AUTH === "1") {
    return true;
  }
  return process.env.NODE_ENV === "test";
}

export function isSyntheticDevEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  return (
    normalized.endsWith("@nobitax.test") ||
    normalized.endsWith("@example.com") ||
    /\+dev@[^@]+$/.test(normalized)
  );
}

export function hashSessionToken(rawToken: string): string {
  const secret = process.env.NOBITAX_SESSION_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === "production") {
    throw new Error("NOBITAX_SESSION_SECRET is required in production");
  }
  return createHash("sha256")
    .update(`${secret || "dev-session-secret"}:${rawToken}`)
    .digest("hex");
}

export type AuthMethod = "better_auth" | "session";

export interface AuthenticatedSession {
  session: SessionRecord;
  account: AccountRecord;
  authMethod?: AuthMethod;
  emailVerified?: boolean;
  providers?: string[];
}

export async function devLoginWithEmail(
  input: {
    email: string;
    displayName?: string;
    magicCode?: string;
    surface?: SessionSurface;
    commerceFree?: boolean;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<{
  rawToken: string;
  session: SessionRecord;
  account: AccountRecord;
}> {
  const email = input.email.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    throw new Error("Invalid email address");
  }

  let account = await repo.findAccountByEmail(email);
  if (!account) {
    account = await repo.createAccount({
      id: `acc_${randomUUID()}`,
      email,
      displayName: input.displayName?.trim() || email.split("@")[0] || "Người dùng",
    });
  }
  if (account.status === "erased") {
    throw new Error("Account has been erased");
  }

  const rawToken = randomBytes(32).toString("base64url");
  const now = Date.now();
  const surface: SessionSurface = input.surface ?? "web";
  const commerceFree = surface === "atum_reader" ? true : Boolean(input.commerceFree);

  const session = await repo.createSession({
    id: `ses_${randomUUID()}`,
    tokenHash: hashSessionToken(rawToken),
    accountId: account.id,
    surface,
    commerceFree,
    expiresAt: new Date(now + DEFAULT_SESSION_TTL_MS).toISOString(),
    revokedAt: null,
    createdAt: new Date(now).toISOString(),
  });

  return { rawToken, session, account };
}

export function extractRawSessionToken(request: Request): string | null {
  return (
    extractBearerToken(request.headers) ??
    extractCookieValue(request.headers.get("cookie"), SESSION_COOKIE_NAME)
  );
}

export async function resolveAuthenticatedSession(
  request: Request,
  repo: NobitaxRepository = getRepository(),
): Promise<AuthenticatedSession | null> {
  // Fast path: native nobitax_session cookie or Bearer token (Atum panel/reader & tests)
  const rawToken = extractRawSessionToken(request);
  if (rawToken) {
    const nativeAuth = await resolveSessionByRawToken(rawToken, repo);
    if (nativeAuth) {
      // Embedded cookies are SameSite=None. Browser mutations (including
      // bodyless POSTs such as purge-originals) require the app's own origin.
      if (
        (nativeAuth.session.surface === "atum_panel" || nativeAuth.session.surface === "atum_reader") &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
        !/^Bearer +\S/i.test(request.headers.get("authorization") ?? "") &&
        !requestIsSameOrigin(request)
      ) {
        return null;
      }
      return {
        ...nativeAuth,
        authMethod: "session",
        emailVerified: Boolean(nativeAuth.account.emailVerifiedAt),
        providers: [...(nativeAuth.account.authProviders ?? [])],
      };
    }
  }

  // Public web auth path: Better Auth session bridged to Nobitax account
  const ba = await getBetterAuthSession(request, repo);
  if (!ba) return null;

  const account = await ensureNobitaxAccountForAuthUser(
    {
      authUserId: ba.user.id,
      email: ba.user.email,
      displayName: ba.user.name,
      emailVerified: ba.user.emailVerified,
      providers: ba.providers,
    },
    repo,
  );
  if (!account) return null;

  const providers =
    ba.providers.length > 0
      ? ba.providers
      : [...(account.authProviders ?? [])];

  return {
    session: {
      id: `ba_${ba.session.id}`,
      tokenHash: "better_auth",
      accountId: account.id,
      surface: "web",
      commerceFree: false,
      expiresAt: ba.session.expiresAt.toISOString(),
      revokedAt: null,
      createdAt: ba.session.createdAt.toISOString(),
    },
    account,
    authMethod: "better_auth",
    emailVerified: Boolean(ba.user.emailVerified || account.emailVerifiedAt),
    providers,
  };
}

export async function resolveSessionByRawToken(
  rawToken: string,
  repo: NobitaxRepository = getRepository(),
): Promise<AuthenticatedSession | null> {
  const tokenHash = hashSessionToken(rawToken);
  const session = await repo.findSessionByTokenHash(tokenHash);
  if (!session) return null;
  if (session.revokedAt) return null;
  if (Date.parse(session.expiresAt) <= Date.now()) return null;

  const account = await repo.findAccountById(session.accountId);
  if (!account || account.status !== "active") return null;

  return { session, account };
}

export async function logoutSession(
  rawToken: string,
  repo: NobitaxRepository = getRepository(),
): Promise<void> {
  await repo.revokeSession(hashSessionToken(rawToken));
}

function isSecureSessionCookieEnv(): boolean {
  const appUrl = (
    process.env.NOBITAX_APP_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    ""
  )
    .trim()
    .toLowerCase();
  const isHttpDev =
    process.env.NOBITAX_ENV === "development" && appUrl.startsWith("http://");
  return process.env.NODE_ENV === "production" && !isHttpDev;
}

export function buildSessionCookieHeader(rawToken: string): string {
  return buildSdkSessionCookieHeader({
    name: SESSION_COOKIE_NAME,
    value: rawToken,
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    maxAgeSeconds: Math.floor(DEFAULT_SESSION_TTL_MS / 1000),
    secure: isSecureSessionCookieEnv(),
  });
}

export function buildClearSessionCookieHeader(): string {
  return buildSdkClearSessionCookieHeader({
    name: SESSION_COOKIE_NAME,
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureSessionCookieEnv(),
  });
}
