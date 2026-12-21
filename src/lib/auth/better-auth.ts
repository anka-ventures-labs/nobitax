import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import {
  getRepository,
  PgNobitaxRepository,
  resolvePgExecutor,
  type NobitaxRepository,
} from "@/lib/db";
import {
  sendPasswordResetAuthEmail,
  sendVerificationAuthEmail,
} from "./mailer";

const DEV_FALLBACK_AUTH_SECRET = "nobitax-dev-better-auth-secret-32chars-min";
const PRODUCTION_APP_URL = "https://nobitax.atumplatform.com";
const DEFAULT_DEV_APP_URL = "http://localhost:3000";

const DEV_TRUSTED_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://100.70.91.72:3100",
  "http://192.168.1.21:3100",
] as const;

interface BetterAuthMemoryStore {
  [model: string]: Record<string, unknown>[];
  ba_user: Record<string, unknown>[];
  ba_session: Record<string, unknown>[];
  ba_account: Record<string, unknown>[];
  ba_verification: Record<string, unknown>[];
  ba_rate_limit: Record<string, unknown>[];
}

function createEmptyMemoryStore(): BetterAuthMemoryStore {
  return {
    ba_user: [],
    ba_session: [],
    ba_account: [],
    ba_verification: [],
    ba_rate_limit: [],
  };
}

export function resolveAppBaseUrl(): string {
  // Prefer non-NEXT_PUBLIC runtime var so Next.js build-time inlining cannot pin a stale LAN URL.
  const configured =
    process.env.NOBITAX_APP_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return process.env.NODE_ENV === "production"
    ? PRODUCTION_APP_URL
    : DEFAULT_DEV_APP_URL;
}

export function resolveAuthSecret(): string {
  const secret =
    process.env.NOBITAX_AUTH_SECRET?.trim() ||
    process.env.NOBITAX_SESSION_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === "production") {
    throw new Error(
      "NOBITAX_AUTH_SECRET or NOBITAX_SESSION_SECRET is required in production",
    );
  }
  return secret || DEV_FALLBACK_AUTH_SECRET;
}

export function isGoogleOAuthEnabled(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

export function resolveTrustedOrigins(baseURL = resolveAppBaseUrl()): string[] {
  const origins = new Set<string>([baseURL, PRODUCTION_APP_URL]);
  if (
    process.env.NOBITAX_ENV === "development" ||
    process.env.NODE_ENV !== "production"
  ) {
    for (const origin of DEV_TRUSTED_ORIGINS) {
      origins.add(origin);
    }
  }
  return [...origins];
}

export function shouldUseSecureAuthCookies(
  baseURL = resolveAppBaseUrl(),
): boolean {
  const isHttpDev =
    process.env.NOBITAX_ENV === "development" &&
    baseURL.toLowerCase().startsWith("http://");
  return process.env.NODE_ENV === "production" && !isHttpDev;
}

function buildConfigSignature(isPg: boolean): string {
  return [
    isPg ? "pg" : "memory",
    resolveAppBaseUrl(),
    process.env.NOBITAX_AUTH_SECRET?.trim() ?? "",
    process.env.NOBITAX_SESSION_SECRET?.trim() ?? "",
    process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    process.env.NOBITAX_REQUIRE_EMAIL_VERIFICATION ?? "",
    process.env.NODE_ENV ?? "",
    process.env.NOBITAX_ENV ?? "",
  ].join("|");
}

function createBetterAuthInstance(
  repo: NobitaxRepository,
  memoryStore: BetterAuthMemoryStore,
) {
  const baseURL = resolveAppBaseUrl();
  const secret = resolveAuthSecret();
  const trustedOrigins = resolveTrustedOrigins(baseURL);
  const useSecureCookies = shouldUseSecureAuthCookies(baseURL);

  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const socialProviders =
    googleClientId && googleClientSecret
      ? {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
            prompt: "select_account" as const,
          },
        }
      : undefined;

  const database =
    repo instanceof PgNobitaxRepository
      ? repo.getPool()
      : memoryAdapter(memoryStore);

  return betterAuth({
    database,
    baseURL,
    secret,
    trustedOrigins,
    advanced: {
      useSecureCookies,
      ...(process.env.NOBITAX_ENV === "production"
        ? { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } }
        : {}),
    },
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification:
        process.env.NOBITAX_REQUIRE_EMAIL_VERIFICATION === "1",
      async sendResetPassword({ user, url, token }) {
        await sendPasswordResetAuthEmail({
          to: user.email,
          name: user.name,
          url,
          token,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      async sendVerificationEmail({ user, url, token }) {
        await sendVerificationAuthEmail({
          to: user.email,
          name: user.name,
          url,
          token,
        });
      },
    },
    ...(socialProviders ? { socialProviders } : {}),
    user: {
      modelName: "ba_user",
      fields: {
        emailVerified: "email_verified",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    session: {
      modelName: "ba_session",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        userId: "user_id",
      },
    },
    account: {
      modelName: "ba_account",
      fields: {
        accountId: "account_id",
        providerId: "provider_id",
        userId: "user_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
      },
    },
    verification: {
      modelName: "ba_verification",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 30,
      storage: "database",
      modelName: "ba_rate_limit",
      fields: {
        lastRequest: "last_request",
      },
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 5 },
        "/reset-password": { window: 60, max: 5 },
        "/send-verification-email": { window: 60, max: 5 },
      },
    },
  });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuthInstance>;

interface CachedBetterAuthState {
  signature: string;
  repoRef: NobitaxRepository;
  memoryStore: BetterAuthMemoryStore;
  instance: BetterAuthInstance;
}

declare global {
  var __nobitaxBetterAuthState: CachedBetterAuthState | undefined;
}

export function getBetterAuth(
  repo: NobitaxRepository = getRepository(),
): BetterAuthInstance {
  const isPg = repo instanceof PgNobitaxRepository;
  const signature = buildConfigSignature(isPg);
  const existing = globalThis.__nobitaxBetterAuthState;

  if (existing && existing.signature === signature && existing.repoRef === repo) {
    return existing.instance;
  }

  const memoryStore =
    existing && !isPg && existing.repoRef === repo
      ? existing.memoryStore
      : createEmptyMemoryStore();

  const instance = createBetterAuthInstance(repo, memoryStore);
  globalThis.__nobitaxBetterAuthState = {
    signature,
    repoRef: repo,
    memoryStore,
    instance,
  };
  return instance;
}

export function resetBetterAuthForTest(): void {
  globalThis.__nobitaxBetterAuthState = undefined;
}

export function hasBetterAuthCookie(request: Request): boolean {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return false;
  return cookieHeader.includes("better-auth.");
}

export interface BetterAuthResolvedSession {
  session: {
    id: string;
    userId: string;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
  };
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    image?: string | null;
  };
  providers: string[];
}

export async function getBetterAuthSession(
  request: Request,
  repo: NobitaxRepository = getRepository(),
): Promise<BetterAuthResolvedSession | null> {
  if (!hasBetterAuthCookie(request)) {
    return null;
  }

  const auth = getBetterAuth(repo);
  const result = await auth.api.getSession({ headers: request.headers });
  if (!result || !result.session || !result.user) {
    return null;
  }

  let providers: string[] = [];
  try {
    const linked = await auth.api.listUserAccounts({
      headers: request.headers,
    });
    if (Array.isArray(linked)) {
      providers = [
        ...new Set(
          linked
            .map((a) => (typeof a?.providerId === "string" ? a.providerId : ""))
            .filter(Boolean),
        ),
      ].sort();
    }
  } catch {
    providers = [];
  }

  return {
    session: {
      id: result.session.id,
      userId: result.session.userId,
      expiresAt: new Date(result.session.expiresAt),
      createdAt: new Date(result.session.createdAt),
      updatedAt: new Date(result.session.updatedAt),
    },
    user: {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
      emailVerified: Boolean(result.user.emailVerified),
      image: result.user.image ?? null,
    },
    providers,
  };
}

export async function signOutBetterAuth(
  request: Request,
  repo: NobitaxRepository = getRepository(),
): Promise<string[]> {
  if (!hasBetterAuthCookie(request)) {
    return [];
  }
  try {
    const auth = getBetterAuth(repo);
    const res = await auth.api.signOut({
      headers: request.headers,
      asResponse: true,
    });
    if (typeof res.headers.getSetCookie === "function") {
      return res.headers.getSetCookie();
    }
    const single = res.headers.get("set-cookie");
    return single ? [single] : [];
  } catch {
    return [];
  }
}

/**
 * Purge all Better Auth records (`ba_session`, `ba_account`, `ba_verification`, `ba_user`)
 * for an erased Nobitax account across both PostgreSQL and in-memory test backends.
 */
export async function purgeBetterAuthUserForErasedAccount(
  input: {
    authUserId?: string | null;
    email?: string | null;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<void> {
  const authUserId = input.authUserId?.trim() || null;
  const email = input.email?.trim().toLowerCase() || null;
  if (!authUserId && !email) return;

  const pg = resolvePgExecutor(repo);
  if (pg) {
    if (authUserId) {
      await pg.query("DELETE FROM ba_session WHERE user_id = $1", [authUserId]);
      await pg.query("DELETE FROM ba_account WHERE user_id = $1", [authUserId]);
      await pg.query("DELETE FROM ba_verification WHERE value = $1", [
        authUserId,
      ]);
      await pg.query("DELETE FROM ba_user WHERE id = $1", [authUserId]);
    }
    if (email) {
      await pg.query(
        "DELETE FROM ba_verification WHERE lower(identifier) = lower($1) OR value IN (SELECT id FROM ba_user WHERE lower(email) = lower($1))",
        [email],
      );
      await pg.query(
        "DELETE FROM ba_session WHERE user_id IN (SELECT id FROM ba_user WHERE lower(email) = lower($1))",
        [email],
      );
      await pg.query(
        "DELETE FROM ba_account WHERE user_id IN (SELECT id FROM ba_user WHERE lower(email) = lower($1))",
        [email],
      );
      await pg.query("DELETE FROM ba_user WHERE lower(email) = lower($1)", [
        email,
      ]);
    }
    return;
  }

  const state = globalThis.__nobitaxBetterAuthState;
  if (!state) return;
  const store = state.memoryStore;

  const targetUserIds = new Set<string>();
  if (authUserId) targetUserIds.add(authUserId);
  if (email) {
    for (const u of store.ba_user) {
      if (
        typeof u.email === "string" &&
        u.email.toLowerCase() === email &&
        typeof u.id === "string"
      ) {
        targetUserIds.add(u.id);
      }
    }
  }

  store.ba_session = store.ba_session.filter((row) => {
    const uid =
      typeof row.user_id === "string"
        ? row.user_id
        : typeof row.userId === "string"
          ? row.userId
          : "";
    return !targetUserIds.has(uid);
  });
  store.ba_account = store.ba_account.filter((row) => {
    const uid =
      typeof row.user_id === "string"
        ? row.user_id
        : typeof row.userId === "string"
          ? row.userId
          : "";
    return !targetUserIds.has(uid);
  });
  store.ba_verification = store.ba_verification.filter((row) => {
    const val = typeof row.value === "string" ? row.value : "";
    const ident =
      typeof row.identifier === "string" ? row.identifier.toLowerCase() : "";
    if (targetUserIds.has(val)) return false;
    if (email && ident === email) return false;
    return true;
  });
  store.ba_user = store.ba_user.filter((row) => {
    const id = typeof row.id === "string" ? row.id : "";
    const rowEmail =
      typeof row.email === "string" ? row.email.toLowerCase() : "";
    if (targetUserIds.has(id)) return false;
    if (email && rowEmail === email) return false;
    return true;
  });
}

/** Test-only inspector for in-memory Better Auth store counts. */
export function __getBetterAuthMemoryCountsForTest(): {
  users: number;
  sessions: number;
  accounts: number;
  verifications: number;
  rateLimits: number;
} {
  const store = globalThis.__nobitaxBetterAuthState?.memoryStore;
  if (!store) {
    return { users: 0, sessions: 0, accounts: 0, verifications: 0, rateLimits: 0 };
  }
  return {
    users: store.ba_user.length,
    sessions: store.ba_session.length,
    accounts: store.ba_account.length,
    verifications: store.ba_verification.length,
    rateLimits: store.ba_rate_limit.length,
  };
}
