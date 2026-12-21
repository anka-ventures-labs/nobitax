"use client";

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { ATUM_LINK_COPY } from "@/lib/copy/nobi-copy";
import { BrandTile } from "./GlassesMark";
import { Icon } from "./Icon";
import {
  devLogin,
  getAuthProviders,
  getSession,
  requestPasswordReset,
  sendVerificationEmail,
  signInWithEmail,
  signUpWithEmail,
  startGoogleSignIn,
  ApiError,
  type AuthProvidersView,
} from "./client/api";
import { AUTH_COPY_VI } from "./copy/auth-copy";
import { DRAFT_UI } from "./copy/ui-copy";
import { FieldError } from "./auth/FieldError";
import { GoogleMark } from "./auth/GoogleMark";
import { PasswordField } from "./auth/PasswordField";
import {
  RESET_PASSWORD_REDIRECT,
  VERIFY_EMAIL_CALLBACK,
  atumClaimHref,
  authErrorMessage,
  buildLoginHref,
  oauthErrorMessage,
  readNext,
  validateConfirm,
  validateDisplayName,
  validateEmail,
  validatePassword,
} from "./auth/auth-helpers";

const L = AUTH_COPY_VI.login;
const F = AUTH_COPY_VI.forgotPassword;
const VE = AUTH_COPY_VI.verifyEmail;

export type SignInMode = "signIn" | "signUp";
type View = "auth" | "forgot" | "forgotSent" | "verifyPending";

/**
 * Public sign-in card (Moon parity): brand tile → heading → optional Atum CTA → Google →
 * "hoặc dùng email" → Đăng nhập | Tạo tài khoản segmented switch → email/password form, with an
 * in-card Forgot Password view and a dev-only quick sign-in disclosure (rendered only when the
 * server reports `devAuthEnabled`). All wording comes from `AUTH_COPY_VI` verbatim.
 *
 * Continuity: `next` / `refCode` / `claim` ride through Google's `callbackURL` as a `/login?…` URL
 * that finishes the redirect once the session exists. Email flows call `onSignedIn` (the shell
 * refresh) and let the host screen route.
 */
export function SignInCard({
  onSignedIn,
  atumHref,
  claim,
  next,
  nextPath,
  refCode,
  initialMode = "signIn",
  initialView,
  initialError,
  title,
  body,
}: {
  onSignedIn: () => void | Promise<void>;
  atumHref?: string | null;
  /** Raw Atum claim token; also derives `atumHref` when that isn't passed. */
  claim?: string | null;
  /** Sanitised post-auth path to return to after Google. */
  next?: string | null;
  /**
   * Exact in-app page to come back to after Google (e.g. `/atum/lien-ket?attempt=…&claim_profile=…`).
   * Unlike `next`, Google returns straight here instead of via `/login`'s onboarding hop, and
   * failures come back as `nextPath?error=…`. The host page is already the Atum surface, so the
   * in-card Atum CTA is suppressed.
   */
  nextPath?: string | null;
  refCode?: string | null;
  initialMode?: SignInMode;
  initialView?: "forgot" | null;
  /** Raw `?error=` code from the OAuth round trip. */
  initialError?: string | null;
  /** Optional sign-in heading override (sign-up always uses the locked sign-up title). */
  title?: string;
  body?: string;
}) {
  const uid = useId();
  const [providers, setProviders] = useState<AuthProvidersView | null>(null);
  const [mode, setMode] = useState<SignInMode>(initialMode);
  const [view, setView] = useState<View>(initialView === "forgot" ? "forgot" : "auth");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const [busy, setBusy] = useState<null | "email" | "google" | "forgot" | "resend" | "dev">(null);
  const [error, setError] = useState<string | null>(initialError ? oauthErrorMessage(initialError) : null);
  const [needsVerify, setNeedsVerify] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const directPath = readNext(nextPath);
  const claimHref = directPath ? null : (atumHref ?? atumClaimHref(claim));

  useEffect(() => {
    let alive = true;
    getAuthProviders()
      .then((p) => alive && setProviders(p))
      .catch(() => alive && setProviders({ googleEnabled: false, emailPasswordEnabled: true, devAuthEnabled: false, appUrl: "" }));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (initialError) setError(oauthErrorMessage(initialError));
  }, [initialError]);

  const isSignUp = mode === "signUp";
  const errs = submitted
    ? {
        displayName: isSignUp ? validateDisplayName(displayName) : null,
        email: validateEmail(email),
        password: validatePassword(password, isSignUp),
        confirm: isSignUp ? validateConfirm(password, confirm) : null,
      }
    : { displayName: null, email: null, password: null, confirm: null };

  function switchMode(nextMode: SignInMode) {
    if (nextMode === mode) return;
    setMode(nextMode);
    setSubmitted(false);
    setError(null);
    setNeedsVerify(false);
    setNotice(null);
  }

  function openView(nextView: View) {
    setView(nextView);
    setError(null);
    setNotice(null);
    setSubmitted(false);
  }

  /** Return target after Google: explicit props, else the current page (e.g. `/atum/lien-ket?claim=`). */
  function googleTargets() {
    if (directPath) return { callbackURL: directPath, errorCallbackURL: directPath };
    let target = next ?? null;
    if (!target && !claim && typeof window !== "undefined") {
      const here = window.location.pathname;
      if (here !== "/" && here !== "/login") target = readNext(here + window.location.search);
    }
    const base = { next: target, ref: refCode ?? null, claim: claim ?? null };
    return {
      callbackURL: buildLoginHref(base),
      errorCallbackURL: buildLoginHref({ ...base, mode: isSignUp ? "signup" : null }),
    };
  }

  async function google() {
    setBusy("google");
    setError(null);
    try {
      const { callbackURL, errorCallbackURL } = googleTargets();
      await startGoogleSignIn({ callbackURL, errorCallbackURL, newUserCallbackURL: callbackURL });
      // Navigation is in flight; keep the loading state until the page unloads.
    } catch (err) {
      setError(err instanceof ApiError && err.code === "google_failed" ? AUTH_COPY_VI.errors.google_failed : authErrorMessage(err));
      setBusy(null);
    }
  }

  async function submitEmail(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setError(null);
    setNeedsVerify(false);
    setNotice(null);
    const invalid = isSignUp
      ? validateDisplayName(displayName) ||
        validateEmail(email) ||
        validatePassword(password, true) ||
        validateConfirm(password, confirm)
      : validateEmail(email) || validatePassword(password, false);
    if (invalid) return;

    setBusy("email");
    try {
      const res = isSignUp
        ? await signUpWithEmail({
          email: email.trim(),
          password,
          name: displayName.trim(),
          callbackURL: VERIFY_EMAIL_CALLBACK,
        })
        : await signInWithEmail({ email: email.trim(), password, callbackURL: VERIFY_EMAIL_CALLBACK });
      // A Better Auth cookie alone cannot claim a pre-existing local account.
      if (!res.token || (!res.user.emailVerified && !(await getSession()).authenticated)) {
        setView("verifyPending");
        setBusy(null);
        return;
      }
      await onSignedIn();
    } catch (err) {
      setError(authErrorMessage(err));
      setNeedsVerify(err instanceof ApiError && err.code === "email_not_verified");
    }
    setBusy(null);
  }

  async function resendVerification() {
    if (validateEmail(email)) return;
    setBusy("resend");
    setError(null);
    try {
      await sendVerificationEmail({ email: email.trim(), callbackURL: VERIFY_EMAIL_CALLBACK });
      setNotice(VE.resentNotice);
      setNeedsVerify(false);
    } catch (err) {
      setError(authErrorMessage(err));
    }
    setBusy(null);
  }

  async function submitForgot(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setError(null);
    if (validateEmail(email)) return;
    setBusy("forgot");
    try {
      await requestPasswordReset({ email: email.trim(), redirectTo: RESET_PASSWORD_REDIRECT });
      setView("forgotSent");
      setSubmitted(false);
    } catch (err) {
      setError(authErrorMessage(err));
    }
    setBusy(null);
  }

  const headTitle = isSignUp ? L.signUpTitle : (title ?? L.title);
  const headBody = isSignUp ? L.signUpSubtitle : (body ?? L.subtitle);

  return (
    <div className="mx-auto w-full" style={{ maxWidth: 440 }}>
      <BrandTile size={68} />
      <div className="nx-card lift mt-5" style={{ padding: "22px 20px" }}>
        {view === "forgot" ? (
          <ForgotView
            uid={uid}
            email={email}
            setEmail={setEmail}
            emailError={submitted ? validateEmail(email) : null}
            busy={busy === "forgot"}
            error={error}
            onSubmit={submitForgot}
            onBack={() => openView("auth")}
          />
        ) : view === "forgotSent" ? (
          <StatusBlock icon="mail" tone="ok" title={F.successTitle} body={F.successBody}>
            <button type="button" className="nx-btn nx-btn-o block mt-4" onClick={() => openView("auth")}>
              <Icon name="chev-left" size="sm" />
              {F.backToLogin}
            </button>
          </StatusBlock>
        ) : view === "verifyPending" ? (
          <StatusBlock icon="mail" tone="warn" title={AUTH_COPY_VI.unverifiedBanner.title} body={AUTH_COPY_VI.errors.email_not_verified}>
            {notice ? <Banner tone="ok" icon="check-circle">{notice}</Banner> : null}
            {error ? <Banner tone="risk" icon="warning-circle">{error}</Banner> : null}
            <button
              type="button"
              className="nx-btn nx-btn-s block mt-4"
              disabled={busy === "resend"}
              onClick={() => void resendVerification()}
            >
              {busy === "resend" ? <span className="nx-spin" aria-hidden /> : <Icon name="mail" size="sm" />}
              {busy === "resend" ? VE.resending : VE.resendCta}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn-q block mt-1"
              onClick={() => {
                openView("auth");
                switchMode("signIn");
              }}
            >
              {VE.backToLogin}
            </button>
          </StatusBlock>
        ) : (
          <>
            <h1 className="nx-h2 text-center" style={{ fontSize: 23, lineHeight: "31px" }}>
              {headTitle}
            </h1>
            <p className="nx-sub mt-1.5 text-center" style={{ fontSize: 14.5, lineHeight: "22px" }}>
              {headBody}
            </p>

            {claimHref ? (
              <div
                className="mt-4 rounded-2xl p-3.5"
                style={{ background: "var(--qB)", border: "1px solid rgba(246, 196, 69, 0.55)" }}
              >
                <p className="flex items-center gap-2" style={{ fontWeight: 600, fontSize: 14.5, color: "var(--on-soft)" }}>
                  <Icon name="link" size="sm" />
                  {ATUM_LINK_COPY.bannerTitle}
                </p>
                <p className="nx-cap mt-1">{ATUM_LINK_COPY.bannerBody}</p>
                <a href={claimHref} className="nx-btn nx-btn-p block mt-3">
                  {ATUM_LINK_COPY.primaryCta}
                  <Icon name="arrow-right" size="sm" />
                </a>
              </div>
            ) : null}

            {error ? (
              <div className="mt-4">
                <Banner tone="risk" icon="warning-circle">
                  {error}
                </Banner>
                {needsVerify ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn-o sm block mt-2"
                    disabled={busy === "resend"}
                    onClick={() => void resendVerification()}
                  >
                    {busy === "resend" ? <span className="nx-spin" aria-hidden /> : <Icon name="mail" size="sm" />}
                    {busy === "resend" ? VE.resending : VE.resendCta}
                  </button>
                ) : null}
              </div>
            ) : null}
            {notice ? (
              <div className="mt-4">
                <Banner tone="ok" icon="check-circle">
                  {notice}
                </Banner>
              </div>
            ) : null}

            {providers?.googleEnabled ? (
              <>
                <button
                  type="button"
                  className="nx-btn block mt-4"
                  style={{
                    minHeight: 48,
                    background: "var(--surf)",
                    color: "var(--tx)",
                    borderColor: "var(--ctl)",
                    boxShadow: "0 1px 2px rgba(22, 34, 74, 0.06)",
                  }}
                  disabled={busy !== null}
                  onClick={() => void google()}
                  data-testid="auth-google"
                >
                  {busy === "google" ? <span className="nx-spin" aria-hidden /> : <GoogleMark />}
                  {busy === "google" ? L.googleLoading : L.googleCta}
                </button>
                <div className="my-4 flex items-center gap-3" aria-hidden>
                  <span className="h-px flex-1" style={{ background: "var(--line)" }} />
                  <span className="nx-cap whitespace-nowrap" style={{ color: "var(--tx3)" }}>
                    {L.divider}
                  </span>
                  <span className="h-px flex-1" style={{ background: "var(--line)" }} />
                </div>
              </>
            ) : (
              <div className="mt-4" />
            )}

            <div className="nx-seg fill" role="radiogroup" aria-label={`${L.tabs.signIn} / ${L.tabs.signUp}`}>
              {(["signIn", "signUp"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => switchMode(m)}
                  style={{ minHeight: 44, fontWeight: 600, fontSize: 14, whiteSpace: "nowrap" }}
                >
                  {m === "signIn" ? L.tabs.signIn : L.tabs.signUp}
                </button>
              ))}
            </div>

            <form className="mt-4 grid gap-3.5" onSubmit={submitEmail} noValidate>
              {isSignUp ? (
                <div>
                  <label className="nx-lbl" htmlFor={`${uid}-name`}>
                    {L.fields.displayNameLabel}
                  </label>
                  <input
                    id={`${uid}-name`}
                    className="nx-inp"
                    autoComplete="name"
                    maxLength={120}
                    placeholder={L.fields.displayNamePlaceholder}
                    value={displayName}
                    aria-invalid={errs.displayName ? true : undefined}
                    aria-describedby={errs.displayName ? `${uid}-name-err` : undefined}
                    onChange={(e) => setDisplayName(e.target.value)}
                    style={{ borderColor: errs.displayName ? "var(--rT)" : undefined }}
                  />
                  <FieldError id={`${uid}-name-err`} message={errs.displayName} />
                </div>
              ) : null}

              <div>
                <label className="nx-lbl" htmlFor={`${uid}-email`}>
                  {L.fields.emailLabel}
                </label>
                <input
                  id={`${uid}-email`}
                  className="nx-inp"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={L.fields.emailPlaceholder}
                  value={email}
                  aria-invalid={errs.email ? true : undefined}
                  aria-describedby={errs.email ? `${uid}-email-err` : undefined}
                  onChange={(e) => setEmail(e.target.value)}
                  style={{ borderColor: errs.email ? "var(--rT)" : undefined }}
                />
                <FieldError id={`${uid}-email-err`} message={errs.email} />
              </div>

              <div>
                <PasswordField
                  id={`${uid}-pw`}
                  label={L.fields.passwordLabel}
                  value={password}
                  onChange={setPassword}
                  placeholder={L.fields.passwordPlaceholder}
                  hint={isSignUp ? L.fields.passwordHint : undefined}
                  error={errs.password}
                  autoComplete={isSignUp ? "new-password" : "current-password"}
                />
                {!isSignUp ? (
                  <div className="mt-1 flex justify-end">
                    <button
                      type="button"
                      className="nx-btn nx-btn-q"
                      style={{ minHeight: 44, paddingRight: 2, fontSize: 14 }}
                      onClick={() => openView("forgot")}
                    >
                      {L.actions.forgotPasswordLink}
                    </button>
                  </div>
                ) : null}
              </div>

              {isSignUp ? (
                <PasswordField
                  id={`${uid}-pw2`}
                  label={L.fields.confirmPasswordLabel}
                  value={confirm}
                  onChange={setConfirm}
                  placeholder={L.fields.confirmPasswordPlaceholder}
                  error={errs.confirm}
                  autoComplete="new-password"
                />
              ) : null}

              <button
                type="submit"
                className={`nx-btn block ${claimHref ? "nx-btn-s" : "nx-btn-p"}`}
                style={{ minHeight: 48, marginTop: isSignUp ? 4 : 0 }}
                disabled={busy !== null}
                data-testid="auth-submit"
              >
                {busy === "email" ? <span className="nx-spin" aria-hidden /> : null}
                {isSignUp
                  ? busy === "email"
                    ? L.actions.signUpLoading
                    : L.actions.signUpSubmit
                  : busy === "email"
                    ? L.actions.signInLoading
                    : L.actions.signInSubmit}
              </button>
            </form>

            <p className="nx-cap mt-3 text-center">
              {isSignUp ? L.actions.switchToSignInPrompt : L.actions.switchToSignUpPrompt}{" "}
              <button
                type="button"
                className="font-semibold"
                style={{ color: "var(--link)", minHeight: 44, padding: "0 4px" }}
                onClick={() => switchMode(isSignUp ? "signIn" : "signUp")}
              >
                {isSignUp ? L.actions.switchToSignInAction : L.actions.switchToSignUpAction}
              </button>
            </p>

            {providers?.devAuthEnabled ? <DevFallback uid={uid} onSignedIn={onSignedIn} /> : null}
          </>
        )}
      </div>
      <p className="nx-cap mx-auto mt-4 flex items-start justify-center gap-1.5 text-center" style={{ color: "var(--tx2)", maxWidth: 380 }}>
        <Icon name="lock" size="sm" />
        <span>{L.trustNote}</span>
      </p>
    </div>
  );
}

function Banner({ tone, icon, children }: { tone: "risk" | "ok" | "warn" | "info"; icon: string; children: ReactNode }) {
  return (
    <div className={`nx-banner ${tone}`} role={tone === "risk" ? "alert" : "status"}>
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

function StatusBlock({
  icon,
  tone,
  title,
  body,
  children,
}: {
  icon: string;
  tone: "ok" | "warn";
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <div className="text-center" aria-live="polite">
      <div
        className="mx-auto grid place-items-center"
        style={{
          width: 56,
          height: 56,
          borderRadius: "50%",
          background: tone === "ok" ? "var(--okB)" : "var(--wB)",
          color: tone === "ok" ? "var(--okT)" : "var(--wI)",
        }}
      >
        <Icon name={icon} size="lg" />
      </div>
      <h1 className="nx-h2 mt-3" style={{ fontSize: 21, lineHeight: "29px" }}>
        {title}
      </h1>
      <p className="nx-sub mt-1.5" style={{ fontSize: 14.5, lineHeight: "22px" }}>
        {body}
      </p>
      <div className="mt-3 grid gap-2 text-left">{children}</div>
    </div>
  );
}

function ForgotView({
  uid,
  email,
  setEmail,
  emailError,
  busy,
  error,
  onSubmit,
  onBack,
}: {
  uid: string;
  email: string;
  setEmail: (v: string) => void;
  emailError: string | null;
  busy: boolean;
  error: string | null;
  onSubmit: (e: FormEvent) => void;
  onBack: () => void;
}) {
  return (
    <>
      <h1 className="nx-h2 text-center" style={{ fontSize: 23, lineHeight: "31px" }}>
        {F.title}
      </h1>
      <p className="nx-sub mt-1.5 text-center" style={{ fontSize: 14.5, lineHeight: "22px" }}>
        {F.subtitle}
      </p>
      <form className="mt-4 grid gap-3.5" onSubmit={onSubmit} noValidate>
        {error ? <Banner tone="risk" icon="warning-circle">{error}</Banner> : null}
        <div>
          <label className="nx-lbl" htmlFor={`${uid}-fp-email`}>
            {F.emailLabel}
          </label>
          <input
            id={`${uid}-fp-email`}
            className="nx-inp"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={F.emailPlaceholder}
            value={email}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? `${uid}-fp-err` : undefined}
            onChange={(e) => setEmail(e.target.value)}
            style={{ borderColor: emailError ? "var(--rT)" : undefined }}
          />
          <FieldError id={`${uid}-fp-err`} message={emailError} />
        </div>
        <button type="submit" className="nx-btn nx-btn-p block" style={{ minHeight: 48 }} disabled={busy}>
          {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="mail" size="sm" />}
          {busy ? F.submitting : F.submitCta}
        </button>
      </form>
      <button type="button" className="nx-btn nx-btn-q block mt-2" onClick={onBack}>
        <Icon name="chev-left" size="sm" />
        {F.backToLogin}
      </button>
    </>
  );
}

/** Dev/test-only quick sign-in (`POST /api/auth/dev-login`); never rendered unless the server opts in. */
function DevFallback({ uid, onSignedIn }: { uid: string; onSignedIn: () => void | Promise<void> }) {
  const D = L.devFallback;
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (validateEmail(email)) {
      setError(validateEmail(email));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await devLogin({ email: email.trim(), displayName: name.trim() || undefined });
      await onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? authErrorMessage(err) : DRAFT_UI.genericError);
    }
    setBusy(false);
  }

  return (
    <details className="mt-3 rounded-2xl" style={{ border: "1.5px dashed var(--line)" }} data-testid="auth-dev-fallback">
      <summary
        className="nx-cap flex cursor-pointer list-none items-center gap-2 px-3.5 [&::-webkit-details-marker]:hidden"
        style={{ minHeight: 44, fontWeight: 600, fontSize: 12.5, color: "var(--tx2)" }}
      >
        <span className="min-w-0 flex-1 truncate">{D.toggleLabel}</span>
        <Icon name="chev-down" size="sm" />
      </summary>
      <form className="grid gap-3 px-3.5 pb-3.5" onSubmit={submit} noValidate>
        <p className="nx-cap">{D.helper}</p>
        <div>
          <label className="nx-lbl" htmlFor={`${uid}-dev-email`}>
            {DRAFT_UI.signInEmailLabel}
          </label>
          <input
            id={`${uid}-dev-email`}
            className="nx-inp"
            type="email"
            autoComplete="off"
            inputMode="email"
            autoCapitalize="none"
            placeholder={DRAFT_UI.signInEmailPlaceholder}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="auth-dev-email"
          />
        </div>
        <div>
          <label className="nx-lbl" htmlFor={`${uid}-dev-name`}>
            {DRAFT_UI.signInNameLabel}
          </label>
          <input
            id={`${uid}-dev-name`}
            className="nx-inp"
            autoComplete="off"
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <FieldError id={`${uid}-dev-err`} message={error} />
        <button type="submit" className="nx-btn nx-btn-o block" disabled={busy} data-testid="auth-dev-submit">
          {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="check" size="sm" />}
          {D.submitCta}
        </button>
      </form>
    </details>
  );
}
