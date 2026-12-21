import { AUTH_COPY_VI, resolveAuthErrorMessage } from "../copy/auth-copy";
import { sanitizeNextPath } from "@/lib/auth/safe-redirect";
import { ApiError } from "../client/api";

const V = AUTH_COPY_VI.login.validation;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REF_RE = /^[A-Z0-9_-]{1,32}$/;
export const PENDING_REF_KEY = "nobitax.pending-ref";

/** Where Better Auth sends the user after clicking the verification link (success or `?error=`). */
export const VERIFY_EMAIL_CALLBACK = "/xac-nhan-email?verified=1";
/** Where the reset email lands (`?token=` on success, `?error=INVALID_TOKEN` otherwise). */
export const RESET_PASSWORD_REDIRECT = "/reset-password";

export function validateEmail(value: string): string | null {
  const v = value.trim();
  if (!v) return V.emailRequired;
  if (!EMAIL_RE.test(v)) return V.emailInvalid;
  return null;
}

/** `strict` adds the 8–128 length rule (sign-up / new password); sign-in only needs presence. */
export function validatePassword(value: string, strict = true): string | null {
  if (!value) return V.passwordRequired;
  if (!strict) return null;
  if (value.length < 8) return V.passwordTooShort;
  if (value.length > 128) return V.passwordTooLong;
  return null;
}

export function validateConfirm(password: string, confirm: string): string | null {
  if (!confirm || confirm !== password) return V.confirmPasswordMismatch;
  return null;
}

export function validateDisplayName(value: string): string | null {
  const v = value.trim();
  if (!v) return V.displayNameRequired;
  if (v.length > 120) return V.displayNameTooLong;
  return null;
}

/** Map any thrown error (ApiError from Better Auth or a fetch failure) to locked VI copy. */
export function authErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "network_error" || err.status === 0) return resolveAuthErrorMessage("network_error");
    const byCode = resolveAuthErrorMessage(err.code);
    if (byCode !== AUTH_COPY_VI.errors.unknown) return byCode;
    return resolveAuthErrorMessage(err.message);
  }
  return resolveAuthErrorMessage(err instanceof Error ? err.message : null);
}

/**
 * `?error=` on `/login` comes from the Google OAuth round trip (Better Auth `errorCallbackURL`), so an
 * unrecognised code is shown as the Google failure message rather than the generic one.
 */
export function oauthErrorMessage(code: string): string {
  const msg = resolveAuthErrorMessage(code);
  return msg === AUTH_COPY_VI.errors.unknown ? AUTH_COPY_VI.errors.google_failed : msg;
}

/** Normalise `?ref=` to the referral-code alphabet; anything else is dropped. */
export function cleanRef(raw: string | null | undefined): string | null {
  const v = raw?.trim().toUpperCase() ?? "";
  return REF_RE.test(v) ? v : null;
}

export function rememberPendingRef(ref: string | null): void {
  if (!ref) return;
  try {
    window.sessionStorage.setItem(PENDING_REF_KEY, ref);
  } catch {
    /* ignore storage errors */
  }
}

export function atumClaimHref(claim: string | null | undefined): string | null {
  return claim ? `/atum/lien-ket?claim=${encodeURIComponent(claim)}` : null;
}

/** Build `/login?…` carrying the continuity params that survive the auth round trip. */
export function buildLoginHref(input: {
  next?: string | null;
  ref?: string | null;
  claim?: string | null;
  mode?: "signup" | null;
  view?: "forgot" | null;
}): string {
  const q = new URLSearchParams();
  if (input.mode) q.set("mode", input.mode);
  if (input.view) q.set("view", input.view);
  if (input.next) q.set("next", input.next);
  if (input.ref) q.set("ref", input.ref);
  if (input.claim) q.set("claim", input.claim);
  const s = q.toString();
  return s ? `/login?${s}` : "/login";
}

/** The bot link handler consumes an HttpOnly cookie and returns HTTP redirects. */
export function replaceAfterLogin(target: string, router: { replace(path: string): void }) {
  if (target === "/api/atum-bot/link") window.location.replace(target);
  else router.replace(target);
}

/** Sanitised `?next=` or `null` when absent/unsafe (callers decide their own default). */
export function readNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = sanitizeNextPath(raw, "");
  return clean || null;
}
