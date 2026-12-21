"use client";

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Icon } from "./Icon";
import {
  changePassword,
  getAuthProviders,
  linkGoogleAccount,
  sendVerificationEmail,
  type SessionView,
} from "./client/api";
import { AUTH_COPY_VI } from "./copy/auth-copy";
import { GoogleMark } from "./auth/GoogleMark";
import { PasswordField } from "./auth/PasswordField";
import {
  VERIFY_EMAIL_CALLBACK,
  authErrorMessage,
  oauthErrorMessage,
  validateConfirm,
  validatePassword,
} from "./auth/auth-helpers";

const S = AUTH_COPY_VI.profileSecurity;

/**
 * `/profile` → "Đăng nhập & Bảo mật": verified-email badge + resend, Google link status / link CTA
 * (Better Auth `link-social`), and an expandable change-password form for credential accounts.
 * Native dev sessions (`authMethod === "session"`) see status only — no Better Auth actions.
 */
export function ProfileSecurityCard({ account }: { account: SessionView["account"] }) {
  const isBetterAuth = account.authMethod === "better_auth";
  const providers = account.providers ?? [];
  const googleLinked = providers.includes("google");
  const hasCredential = providers.includes("credential");
  const verified = Boolean(account.emailVerified);

  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [resendBusy, setResendBusy] = useState(false);
  const [resendSent, setResendSent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getAuthProviders()
      .then((p) => alive && setGoogleEnabled(p.googleEnabled))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Google link round trip failures come back as `/profile?error=…`.
  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("error");
    if (!code) return;
    setLinkError(oauthErrorMessage(code));
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, []);

  async function resend() {
    if (!account.email) return;
    setResendBusy(true);
    setResendError(null);
    try {
      await sendVerificationEmail({ email: account.email, callbackURL: VERIFY_EMAIL_CALLBACK });
      setResendSent(true);
    } catch (err) {
      setResendError(authErrorMessage(err));
    }
    setResendBusy(false);
  }

  async function linkGoogle() {
    setLinkBusy(true);
    setLinkError(null);
    try {
      await linkGoogleAccount({ callbackURL: "/profile", errorCallbackURL: "/profile" });
    } catch (err) {
      setLinkError(authErrorMessage(err));
      setLinkBusy(false);
    }
  }

  const showGoogleRow = googleLinked || (isBetterAuth && googleEnabled);
  const showPasswordRow = isBetterAuth && hasCredential;

  return (
    <section className="nx-card" aria-labelledby="security-title" data-testid="profile-security">
      <h2 id="security-title" className="nx-h3 flex items-center gap-2">
        <Icon name="shield-check" size="sm" />
        {S.sectionTitle}
      </h2>
      <p className="nx-cap mt-0.5">{S.sectionSubtitle}</p>

      <div className="mt-3">
        {/* Email */}
        <Row>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="nx-cap">{S.emailRowLabel}</p>
              <p className="truncate" style={{ fontSize: 14.5, fontWeight: 600, color: "var(--tx)" }}>
                {account.email ?? "—"}
              </p>
            </div>
            {account.email ? (
              verified ? (
                <span className="nx-bdg ok shrink-0">
                  <Icon name="check-circle" size="sm" />
                  {S.verifiedBadge}
                </span>
              ) : (
                <span className="nx-bdg warn shrink-0">
                  <Icon name="warning-circle" size="sm" />
                  {S.unverifiedBadge}
                </span>
              )
            ) : null}
          </div>
          {account.email && !verified && isBetterAuth ? (
            <div className="mt-2">
              {resendSent ? (
                <p className="nx-cap flex items-center gap-1.5" style={{ color: "var(--okT)" }} role="status">
                  <Icon name="check-circle" size="sm" />
                  {S.verificationSent}
                </p>
              ) : (
                <button
                  type="button"
                  className="nx-btn nx-btn-o sm whitespace-nowrap"
                  style={{ minHeight: 44 }}
                  disabled={resendBusy}
                  onClick={() => void resend()}
                >
                  {resendBusy ? <span className="nx-spin" aria-hidden /> : <Icon name="mail" size="sm" />}
                  {S.resendVerificationCta}
                </button>
              )}
              {resendError ? (
                <p className="nx-cap mt-1" style={{ color: "var(--rT)" }} role="alert">
                  {resendError}
                </p>
              ) : null}
            </div>
          ) : null}
        </Row>

        {/* Google */}
        {showGoogleRow ? (
          <Row>
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span
                  className="grid flex-none place-items-center"
                  style={{ width: 32, height: 32, borderRadius: 9, background: "var(--surf2)" }}
                  aria-hidden
                >
                  <GoogleMark size={18} />
                </span>
                <div className="min-w-0">
                  <p style={{ fontSize: 14.5, fontWeight: 600, color: "var(--tx)" }}>{S.googleRowLabel}</p>
                  {!googleLinked ? <p className="nx-cap">{S.googleNotLinkedHint}</p> : null}
                </div>
              </div>
              {googleLinked ? (
                <span className="nx-bdg ok shrink-0">{S.googleLinkedBadge}</span>
              ) : null}
            </div>
            {!googleLinked ? (
              <button
                type="button"
                className="nx-btn nx-btn-o sm block mt-2.5"
                style={{ minHeight: 44 }}
                disabled={linkBusy}
                onClick={() => void linkGoogle()}
              >
                {linkBusy ? <span className="nx-spin" aria-hidden /> : <Icon name="link" size="sm" />}
                {linkBusy ? S.googleLinking : S.googleLinkCta}
              </button>
            ) : null}
            {linkError ? (
              <div className="nx-banner risk mt-2.5" role="alert">
                <Icon name="warning-circle" />
                <span>{linkError}</span>
              </div>
            ) : null}
          </Row>
        ) : linkError ? (
          <Row>
            <div className="nx-banner risk" role="alert">
              <Icon name="warning-circle" />
              <span>{linkError}</span>
            </div>
          </Row>
        ) : null}

        {/* Password */}
        {showPasswordRow ? <PasswordRow /> : null}
      </div>
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return (
    <div className="py-3" style={{ borderTop: "1px solid var(--line)" }}>
      {children}
    </div>
  );
}

function PasswordRow() {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const currentErr = submitted ? validatePassword(current, false) : null;
  const nextErr = submitted ? validatePassword(next, true) : null;
  const confirmErr = submitted ? validateConfirm(next, confirm) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setError(null);
    if (validatePassword(current, false) || validatePassword(next, true) || validateConfirm(next, confirm)) return;
    setBusy(true);
    try {
      await changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true });
      setDone(true);
      setOpen(false);
      setCurrent("");
      setNext("");
      setConfirm("");
      setSubmitted(false);
    } catch (err) {
      setError(authErrorMessage(err));
    }
    setBusy(false);
  }

  return (
    <Row>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="nx-cap">{S.passwordRowLabel}</p>
          <p style={{ fontSize: 14.5, fontWeight: 600, letterSpacing: "0.12em", color: "var(--tx)" }} aria-hidden>
            ••••••••
          </p>
        </div>
        <button
          type="button"
          className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
          style={{ minHeight: 44 }}
          aria-expanded={open}
          aria-controls={`${uid}-pw-form`}
          onClick={() => {
            setOpen((v) => !v);
            setDone(false);
            setError(null);
          }}
        >
          <Icon name="lock" size="sm" />
          {S.changePasswordTitle}
        </button>
      </div>

      {done ? (
        <div className="nx-banner ok mt-2.5" role="status">
          <Icon name="check-circle" />
          <span>{S.passwordUpdated}</span>
        </div>
      ) : null}

      {open ? (
        <form id={`${uid}-pw-form`} className="mt-3 grid gap-3" onSubmit={submit} noValidate>
          {error ? (
            <div className="nx-banner risk" role="alert">
              <Icon name="warning-circle" />
              <span>{error}</span>
            </div>
          ) : null}
          <PasswordField
            id={`${uid}-cur`}
            label={S.currentPasswordLabel}
            value={current}
            onChange={setCurrent}
            error={currentErr}
            autoComplete="current-password"
          />
          <PasswordField
            id={`${uid}-new`}
            label={S.newPasswordLabel}
            value={next}
            onChange={setNext}
            hint={AUTH_COPY_VI.login.fields.passwordHint}
            error={nextErr}
            autoComplete="new-password"
          />
          <PasswordField
            id={`${uid}-confirm`}
            label={S.confirmPasswordLabel}
            value={confirm}
            onChange={setConfirm}
            error={confirmErr}
            autoComplete="new-password"
          />
          <button type="submit" className="nx-btn nx-btn-p block" disabled={busy}>
            {busy ? <span className="nx-spin" aria-hidden /> : null}
            {busy ? S.changingPassword : S.changePasswordCta}
          </button>
        </form>
      ) : null}
    </Row>
  );
}
