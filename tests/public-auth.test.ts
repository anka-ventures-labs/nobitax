import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool, QueryResult } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GET as authAllGet,
  POST as authAllPost,
} from "@/app/api/auth/[...all]/route";
import { POST as devLoginPost } from "@/app/api/auth/dev-login/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as providersGet } from "@/app/api/auth/providers/route";
import { GET as sessionGet } from "@/app/api/auth/session/route";
import {
  AUTH_COPY_EN,
  AUTH_COPY_VI,
  getAuthCopy,
  resolveAuthErrorMessage,
} from "@/components/copy/auth-copy";
import { ensureNobitaxAccountForAuthUser } from "@/lib/auth/account-bridge";
import {
  __getBetterAuthMemoryCountsForTest,
  resetBetterAuthForTest,
  resolveAuthSecret,
  resolveTrustedOrigins,
  shouldUseSecureAuthCookies,
} from "@/lib/auth/better-auth";
import {
  clearCapturedAuthEmails,
  getCapturedAuthEmails,
} from "@/lib/auth/mailer";
import { sanitizeNextPath } from "@/lib/auth/safe-redirect";
import {
  devLoginWithEmail,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/session";
import {
  MemoryNobitaxRepository,
  PgNobitaxRepository,
  resetRepository,
} from "@/lib/db";
import {
  executeFullErasureSweep,
  openPrivacyRequest,
} from "@/lib/privacy/rights";
import {
  LocalFsStorageAdapter,
  resetStorageAdapter,
  setStorageAdapter,
} from "@/lib/storage";

function extractCookiePairs(response: Response): string {
  const raw =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")!]
        : [];
  return raw
    .map((entry) => entry.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

describe("Slice L1 — Self-Hosted Public Auth Backend (better-auth) + Locked Auth Copy", () => {
  let repo: MemoryNobitaxRepository;
  let tempVaultDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined) {
    if (!(key in savedEnv)) {
      savedEnv[key] = process.env[key];
    }
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  beforeEach(() => {
    repo = resetRepository();
    resetBetterAuthForTest();
    clearCapturedAuthEmails();
    setEnv("RESEND_API_KEY", undefined);
    setEnv("GOOGLE_CLIENT_ID", undefined);
    setEnv("GOOGLE_CLIENT_SECRET", undefined);
    setEnv("NOBITAX_REQUIRE_EMAIL_VERIFICATION", undefined);
    setEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");

    tempVaultDir = mkdtempSync(path.join(os.tmpdir(), "nobitax-auth-test-"));
    setStorageAdapter(
      new LocalFsStorageAdapter({
        rootDir: tempVaultDir,
        hmacSecret: "public-auth-test-hmac",
      }),
    );
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    for (const key of Object.keys(savedEnv)) {
      delete savedEnv[key];
    }
    resetBetterAuthForTest();
    clearCapturedAuthEmails();
    resetStorageAdapter();
    rmSync(tempVaultDir, { recursive: true, force: true });
  });

  it("ships idempotent migration 009 with prefixed ba_* tables, rate limits, and accounts auth columns", () => {
    const sql = readFileSync(
      path.join(
        process.cwd(),
        "database/migrations/009_public_auth_and_rate_limits.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ba_user");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ba_session");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ba_account");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ba_verification");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ba_rate_limit");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS auth_user_id TEXT UNIQUE");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ");
    expect(sql).toContain(
      "ADD COLUMN IF NOT EXISTS auth_providers JSONB NOT NULL DEFAULT '[]'::jsonb",
    );
    expect(sql).toContain("idx_accounts_auth_user_id");
  });

  it("exposes GET /api/auth/providers accurately without leaking secrets", async () => {
    const res1 = await providersGet();
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1).toEqual({
      googleEnabled: false,
      emailPasswordEnabled: true,
      devAuthEnabled: true,
      appUrl: "http://localhost:3000",
    });

    setEnv("GOOGLE_CLIENT_ID", "google-client-id-secret-test");
    setEnv("GOOGLE_CLIENT_SECRET", "google-client-secret-test");
    setEnv("NOBITAX_DEV_AUTH", "0");

    const res2 = await providersGet();
    const rawText = await res2.text();
    expect(rawText).not.toContain("google-client-id-secret-test");
    expect(rawText).not.toContain("google-client-secret-test");
    const body2 = JSON.parse(rawText);
    expect(body2.googleEnabled).toBe(true);
    expect(body2.emailPasswordEnabled).toBe(true);
    expect(body2.devAuthEnabled).toBe(false);
  });

  it("supports email+password signup, min-length validation, verification email capture, verify link, and session bridge", async () => {
    // Reject password shorter than 8 characters
    const shortPwRes = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.1",
        },
        body: JSON.stringify({
          email: "short@nobitax.test",
          password: "1234567",
          name: "Short Pw",
        }),
      }),
    );
    expect(shortPwRes.status).toBe(400);

    setEnv("NOBITAX_ADMIN_EMAILS", "lan@nobitax.test");
    // Sign up with valid password
    const signUpRes = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.2",
        },
        body: JSON.stringify({
          email: "lan@nobitax.test",
          password: "SecurePassword123!",
          name: "Lan Nguyen",
        }),
      }),
    );
    expect(signUpRes.status).toBe(200);
    const cookie = extractCookiePairs(signUpRes);
    expect(cookie).toContain("better-auth.session_token=");

    // Verification email captured without network calls
    const captured = getCapturedAuthEmails();
    expect(captured).toHaveLength(1);
    expect(captured[0].kind).toBe("verification");
    expect(captured[0].to).toBe("lan@nobitax.test");
    expect(captured[0].subject).toContain("Xác nhận email");
    expect(captured[0].url).toContain("/api/auth/verify-email");

    // GET /api/auth/session bridges Better Auth user -> Nobitax account
    const sessionRes1 = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: { cookie },
      }),
    );
    expect(sessionRes1.status).toBe(200);
    const sessionBody1 = await sessionRes1.json();
    expect(sessionBody1.authenticated).toBe(true);
    expect(sessionBody1.account.email).toBe("lan@nobitax.test");
    expect(sessionBody1.account.displayName).toBe("Lan Nguyen");
    expect(sessionBody1.account.authMethod).toBe("better_auth");
    expect(sessionBody1.account.emailVerified).toBe(false);
    expect(sessionBody1.account.isAdmin).toBe(false);
    expect(sessionBody1.account.providers).toContain("credential");
    expect(sessionBody1.session.id).toMatch(/^ba_/);

    // Follow captured verification link
    const verifyRes = await authAllGet(
      new Request(captured[0].url, {
        method: "GET",
        headers: { cookie },
      }),
    );
    expect([200, 302]).toContain(verifyRes.status);
    const refreshedCookie = extractCookiePairs(verifyRes) || cookie;

    // Session now reflects emailVerified: true and Nobitax account persisted emailVerifiedAt
    const sessionRes2 = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: { cookie: refreshedCookie },
      }),
    );
    const sessionBody2 = await sessionRes2.json();
    expect(sessionBody2.authenticated).toBe(true);
    expect(sessionBody2.account.emailVerified).toBe(true);
    expect(sessionBody2.account.isAdmin).toBe(true);

    const persistedAccount = await repo.findAccountByEmail("lan@nobitax.test");
    expect(persistedAccount?.authUserId).toBeTruthy();
    expect(persistedAccount?.emailVerifiedAt).toBeTruthy();
    expect(persistedAccount?.authProviders).toContain("credential");
  });

  it("supports forgot-password and single-use reset-password flow end-to-end", async () => {
    await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.1.1",
        },
        body: JSON.stringify({
          email: "resetme@nobitax.test",
          password: "OldPassword123!",
          name: "Reset User",
        }),
      }),
    );
    clearCapturedAuthEmails();

    const reqResetRes = await authAllPost(
      new Request("http://localhost:3000/api/auth/request-password-reset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.1.2",
        },
        body: JSON.stringify({
          email: "resetme@nobitax.test",
          redirectTo: "http://localhost:3000/reset-password",
        }),
      }),
    );
    expect(reqResetRes.status).toBe(200);

    const resetEmail = getCapturedAuthEmails().find(
      (e) => e.kind === "password_reset",
    );
    expect(resetEmail).toBeDefined();
    expect(resetEmail?.subject).toBe("Đặt lại mật khẩu Nobitax");
    expect(resetEmail?.token).toBeTruthy();

    const resetRes = await authAllPost(
      new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.1.3",
        },
        body: JSON.stringify({
          token: resetEmail!.token,
          newPassword: "NewStrongPassword456!",
        }),
      }),
    );
    expect(resetRes.status).toBe(200);
    expect(__getBetterAuthMemoryCountsForTest().sessions).toBe(0);

    // Reusing reset token must fail
    const replayResetRes = await authAllPost(
      new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.1.4",
        },
        body: JSON.stringify({
          token: resetEmail!.token,
          newPassword: "AnotherPassword789!",
        }),
      }),
    );
    expect(replayResetRes.status).toBeGreaterThanOrEqual(400);

    // Old password rejected, new password accepted
    const oldLogin = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.1.5",
        },
        body: JSON.stringify({
          email: "resetme@nobitax.test",
          password: "OldPassword123!",
        }),
      }),
    );
    expect(oldLogin.status).toBe(401);

    const newLogin = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.1.6",
        },
        body: JSON.stringify({
          email: "resetme@nobitax.test",
          password: "NewStrongPassword456!",
        }),
      }),
    );
    expect(newLogin.status).toBe(200);
  });

  it("initiates Google OAuth PKCE with prompt=select_account when Google env vars are configured", async () => {
    setEnv("GOOGLE_CLIENT_ID", "test-google-client-id");
    setEnv("GOOGLE_CLIENT_SECRET", "test-google-client-secret");
    resetBetterAuthForTest();

    const res = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-in/social", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "x-forwarded-for": "10.0.2.1",
        },
        body: JSON.stringify({
          provider: "google",
          callbackURL: "/chat",
        }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.redirect).toBe(true);
    const authUrl = new URL(body.url);
    expect(authUrl.origin).toBe("https://accounts.google.com");
    expect(authUrl.searchParams.get("client_id")).toBe("test-google-client-id");
    expect(authUrl.searchParams.get("prompt")).toBe("select_account");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("code_challenge")).toBeTruthy();
    expect(authUrl.searchParams.get("state")).toBeTruthy();
  });

  it("bridges existing unlinked Nobitax accounts atomically, blocks hijacks & erased accounts, and coexists with nobitax_session", async () => {
    // 1. Existing native nobitax_session account
    const nativeLogin = await devLoginWithEmail(
      { email: "existing@nobitax.test", displayName: "Existing User" },
      repo,
    );

    const nativeSessionRes = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(nativeLogin.rawToken)}`,
        },
      }),
    );
    const nativeSessionBody = await nativeSessionRes.json();
    expect(nativeSessionBody.authenticated).toBe(true);
    expect(nativeSessionBody.account.id).toBe(nativeLogin.account.id);
    expect(nativeSessionBody.account.authMethod).toBe("session");

    const unverified = await ensureNobitaxAccountForAuthUser({
      authUserId: "unverified",
      email: "EXISTING@nobitax.test",
      emailVerified: false,
      providers: ["credential"],
    }, repo);
    expect(unverified).toBeNull();
    expect((await repo.findAccountById(nativeLogin.account.id))?.authUserId).toBeNull();

    // 2. Better Auth user with same email binds to existing Nobitax account (no duplicate)
    const bridged = await ensureNobitaxAccountForAuthUser(
      {
        authUserId: "ba_user_existing_1",
        email: "EXISTING@nobitax.test",
        displayName: "Existing User",
        emailVerified: true,
        providers: ["google"],
      },
      repo,
    );
    expect(bridged?.id).toBe(nativeLogin.account.id);
    expect(bridged?.authUserId).toBe("ba_user_existing_1");
    expect(bridged?.emailVerifiedAt).toBeTruthy();
    expect(bridged?.authProviders).toEqual(["google"]);

    // 3. Another Better Auth user attempting to bind same email is rejected (fail closed)
    const hijackAttempt = await ensureNobitaxAccountForAuthUser(
      {
        authUserId: "ba_user_hijacker_2",
        email: "existing@nobitax.test",
        displayName: "Hijacker",
        emailVerified: true,
        providers: ["credential"],
      },
      repo,
    );
    expect(hijackAttempt).toBeNull();

    // 4. Erased account is refused access
    repo.__restoreAccountForTest({
      id: "acc_erased_1",
      email: "erased@nobitax.test",
      displayName: "Erased",
      status: "erased",
      erasedAt: new Date().toISOString(),
      authUserId: "ba_user_erased_1",
      emailVerifiedAt: null,
      authProviders: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const erasedBridge = await ensureNobitaxAccountForAuthUser(
      {
        authUserId: "ba_user_erased_1",
        email: "erased@nobitax.test",
        displayName: "Erased",
        emailVerified: true,
        providers: ["credential"],
      },
      repo,
    );
    expect(erasedBridge).toBeNull();
  });

  it("revokes both nobitax_session and Better Auth session on POST /api/auth/logout with multiple Set-Cookie headers", async () => {
    const native = await devLoginWithEmail(
      { email: "dual@nobitax.test", displayName: "Dual" },
      repo,
    );
    const baSignUp = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.3.1",
        },
        body: JSON.stringify({
          email: "dual-ba@nobitax.test",
          password: "DualPassword123!",
          name: "Dual BA",
        }),
      }),
    );
    const baCookie = extractCookiePairs(baSignUp);
    const nativeCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(native.rawToken)}`;

    const logoutRes = await logoutPost(
      new Request("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { cookie: `${nativeCookie}; ${baCookie}` },
      }),
    );
    expect(logoutRes.status).toBe(200);
    const setCookies = logoutRes.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`))).toBe(
      true,
    );
    expect(
      setCookies.some((c) => c.startsWith("better-auth.session_token=;")),
    ).toBe(true);

    // Neither old cookie authenticates anymore
    const afterNative = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: { cookie: nativeCookie },
      }),
    );
    expect((await afterNative.json()).authenticated).toBe(false);

    const afterBa = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: { cookie: baCookie },
      }),
    );
    expect((await afterBa.json()).authenticated).toBe(false);
  });

  it("enforces fail-closed production secret, secure cookie LAN dev exception, trusted origins, and dev-login gate", async () => {
    setEnv("NODE_ENV", "production");
    setEnv("NOBITAX_AUTH_SECRET", undefined);
    setEnv("NOBITAX_SESSION_SECRET", undefined);
    expect(() => resolveAuthSecret()).toThrow(/required in production/i);

    setEnv("NOBITAX_AUTH_SECRET", "prod-secret-0123456789abcdef0123456789");
    expect(resolveAuthSecret()).toBe("prod-secret-0123456789abcdef0123456789");

    // Production HTTPS -> secure cookies true, no dev origins
    setEnv("NOBITAX_ENV", "production");
    setEnv("NEXT_PUBLIC_APP_URL", "https://nobitax.atumplatform.com");
    expect(shouldUseSecureAuthCookies()).toBe(true);
    const prodOrigins = resolveTrustedOrigins();
    expect(prodOrigins).toContain("https://nobitax.atumplatform.com");
    expect(prodOrigins).not.toContain("http://100.70.91.72:3100");

    // Production build running on LAN HTTP dev box -> secure cookies false, dev origins included
    setEnv("NOBITAX_ENV", "development");
    setEnv("NEXT_PUBLIC_APP_URL", "http://100.70.91.72:3100");
    expect(shouldUseSecureAuthCookies()).toBe(false);
    const devOrigins = resolveTrustedOrigins();
    expect(devOrigins).toContain("http://100.70.91.72:3100");
    expect(devOrigins).toContain("http://192.168.1.21:3100");

    // Production cannot opt in by accidentally retaining the development flag.
    setEnv("NOBITAX_ENV", "production");
    setEnv("NOBITAX_DEV_AUTH", "1");
    const blockedDevLogin = await devLoginPost(
      new Request("http://localhost:3000/api/auth/dev-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "dev@nobitax.test" }),
      }),
    );
    expect(blockedDevLogin.status).toBe(403);
    expect((await blockedDevLogin.json()).error).toBe("dev_auth_disabled");
  });

  it("rate limits repeated email sign-in attempts with HTTP 429", async () => {
    let saw429 = false;
    for (let i = 0; i < 14; i += 1) {
      const res = await authAllPost(
        new Request("http://localhost:3000/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.99",
          },
          body: JSON.stringify({
            email: "nobody@nobitax.test",
            password: "WrongPassword123!",
          }),
        }),
      );
      if (res.status === 429) {
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });

  it("sanitizes next redirect paths (Andy parity)", () => {
    expect(sanitizeNextPath("/chat")).toBe("/chat");
    expect(sanitizeNextPath("/kho-ho-so?tab=active")).toBe(
      "/kho-ho-so?tab=active",
    );
    expect(sanitizeNextPath("/profile/privacy#security")).toBe(
      "/profile/privacy#security",
    );
    expect(sanitizeNextPath(null)).toBe("/chat");
    expect(sanitizeNextPath("")).toBe("/chat");
    expect(sanitizeNextPath("//evil.com")).toBe("/chat");
    expect(sanitizeNextPath("/a/..//example.org")).toBe("/chat");
    expect(sanitizeNextPath("/\\evil.com")).toBe("/chat");
    expect(sanitizeNextPath("/%2f/evil.com")).toBe("/chat");
    expect(sanitizeNextPath("https://evil.com/phish")).toBe("/chat");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/chat");
  });

  it("purges Better Auth rows during executeFullErasureSweep (memory) and PgNobitaxRepository.eraseAccountData (PG)", async () => {
    // 1. Memory mode full erasure sweep
    const signUpRes = await authAllPost(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.4.1",
        },
        body: JSON.stringify({
          email: "erase-me@nobitax.test",
          password: "ErasePassword123!",
          name: "Erase User",
        }),
      }),
    );
    const cookie = extractCookiePairs(signUpRes);
    const sessRes = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: { cookie },
      }),
    );
    const sessBody = await sessRes.json();
    expect(sessBody.authenticated).toBe(true);
    const accountId: string = sessBody.account.id;
    expect(__getBetterAuthMemoryCountsForTest().users).toBe(1);
    expect(__getBetterAuthMemoryCountsForTest().sessions).toBe(1);
    expect(__getBetterAuthMemoryCountsForTest().accounts).toBe(1);

    const prq = await openPrivacyRequest(
      { accountId, requestType: "erasure", surface: "web" },
      repo,
    );
    const completed = await executeFullErasureSweep(accountId, prq.id, repo);
    expect(completed.status).toBe("completed");

    // Better Auth tables must be completely purged and old cookie must fail
    const countsAfter = __getBetterAuthMemoryCountsForTest();
    expect(countsAfter.users).toBe(0);
    expect(countsAfter.sessions).toBe(0);
    expect(countsAfter.accounts).toBe(0);
    expect(countsAfter.verifications).toBe(0);

    const afterEraseSession = await sessionGet(
      new Request("http://localhost:3000/api/auth/session", {
        headers: { cookie },
      }),
    );
    expect((await afterEraseSession.json()).authenticated).toBe(false);

    // 2. PostgreSQL eraseAccountData SQL assertions
    const executedSql: Array<{ text: string; params?: unknown[] }> = [];
    const mockPool = {
      async query(text: string, params?: unknown[]): Promise<QueryResult> {
        executedSql.push({ text, params });
        if (text.includes("SELECT auth_user_id, email FROM accounts")) {
          return {
            rows: [
              {
                auth_user_id: "ba_pg_user_1",
                email: "pg-erase@nobitax.test",
              },
            ],
            rowCount: 1,
          } as unknown as QueryResult;
        }
        return { rows: [], rowCount: 0 } as unknown as QueryResult;
      },
      async connect() {
        throw new Error("not used");
      },
      async end() {
        return undefined;
      },
    } as unknown as Pool;

    const pgRepo = new PgNobitaxRepository(mockPool);
    await pgRepo.eraseAccountData("acc_pg_erase_1");

    expect(
      executedSql.some((q) => q.text.includes("DELETE FROM ba_session")),
    ).toBe(true);
    expect(
      executedSql.some((q) => q.text.includes("DELETE FROM ba_account")),
    ).toBe(true);
    expect(
      executedSql.some((q) => q.text.includes("DELETE FROM ba_verification")),
    ).toBe(true);
    expect(
      executedSql.some((q) => q.text.includes("DELETE FROM ba_user")),
    ).toBe(true);
    const deleteUserIdx = executedSql.findIndex((q) =>
      q.text.includes("DELETE FROM ba_user"),
    );
    const deleteAccountIdx = executedSql.findIndex((q) =>
      q.text.includes("DELETE FROM accounts WHERE id = $1"),
    );
    expect(deleteUserIdx).toBeGreaterThan(-1);
    expect(deleteAccountIdx).toBeGreaterThan(deleteUserIdx);
  });

  it("exports locked VI/EN auth copy and maps Better Auth error codes safely", () => {
    expect(AUTH_COPY_VI.login.googleCta).toBe("Tiếp tục với Google");
    expect(AUTH_COPY_VI.login.divider).toBe("hoặc dùng email");
    expect(AUTH_COPY_VI.login.tabs.signIn).toBe("Đăng nhập");
    expect(AUTH_COPY_VI.login.tabs.signUp).toBe("Tạo tài khoản");
    expect(AUTH_COPY_EN.login.googleCta).toBe("Continue with Google");
    expect(getAuthCopy("vi")).toBe(AUTH_COPY_VI);
    expect(getAuthCopy("en")).toBe(AUTH_COPY_EN);

    expect(resolveAuthErrorMessage("INVALID_EMAIL_OR_PASSWORD", "vi")).toBe(
      AUTH_COPY_VI.errors.invalid_credentials,
    );
    expect(resolveAuthErrorMessage("USER_ALREADY_EXISTS", "vi")).toBe(
      AUTH_COPY_VI.errors.email_already_exists,
    );
    expect(resolveAuthErrorMessage("TOO_MANY_REQUESTS", "vi")).toBe(
      AUTH_COPY_VI.errors.rate_limited,
    );
    expect(resolveAuthErrorMessage("access_denied", "vi")).toBe(
      AUTH_COPY_VI.errors.google_cancelled,
    );
    expect(resolveAuthErrorMessage("EXPIRED_TOKEN", "en")).toBe(
      AUTH_COPY_EN.errors.expired_token,
    );
  });
});
