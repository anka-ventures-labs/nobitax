"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { ApiError, resetPasswordWithToken } from "../client/api";
import { AUTH_COPY_VI } from "../copy/auth-copy";
import { AuthStatusCard } from "../auth/AuthStatusCard";
import { PasswordField } from "../auth/PasswordField";
import { authErrorMessage, buildLoginHref, validateConfirm, validatePassword } from "../auth/auth-helpers";

const R = AUTH_COPY_VI.resetPassword;
const TOKEN_DEAD = new Set(["invalid_token", "token_expired", "expired_token"]);

/**
 * `/reset-password?token=…` — Better Auth lands here from the reset email (`?error=INVALID_TOKEN`
 * when the link is stale). A missing token or any error shows the expired state with a CTA back to
 * the in-card Forgot Password view.
 */
export function ResetPasswordScreen() {
  const params = useSearchParams();
  const uid = useId();
  const token = params.get("token");
  const urlError = params.get("error");

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"form" | "done" | "expired">(() => (!token || urlError ? "expired" : "form"));

  const pwErr = submitted ? validatePassword(password, true) : null;
  const confirmErr = submitted ? validateConfirm(password, confirm) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setError(null);
    if (!token || validatePassword(password, true) || validateConfirm(password, confirm)) return;
    setBusy(true);
    try {
      await resetPasswordWithToken({ newPassword: password, token });
      setPhase("done");
    } catch (err) {
      if (err instanceof ApiError && TOKEN_DEAD.has(err.code)) setPhase("expired");
      else setError(authErrorMessage(err));
    }
    setBusy(false);
  }

  if (phase === "expired") {
    return (
      <PageColumn>
        <AuthStatusCard tone="warn" icon="clock" title={R.expiredTitle} body={R.expiredBody}>
          <Link href={buildLoginHref({ view: "forgot" })} className="nx-btn nx-btn-p block" style={{ minHeight: 48 }}>
            <Icon name="mail" size="sm" />
            {R.requestNewLinkCta}
          </Link>
          <Link href="/login" className="nx-btn nx-btn-q block">
            <Icon name="chev-left" size="sm" />
            {AUTH_COPY_VI.forgotPassword.backToLogin}
          </Link>
        </AuthStatusCard>
      </PageColumn>
    );
  }

  if (phase === "done") {
    return (
      <PageColumn>
        <AuthStatusCard tone="ok" icon="check-circle" title={R.successTitle} body={R.successBody}>
          <Link href="/login" className="nx-btn nx-btn-p block" style={{ minHeight: 48 }}>
            {R.goToLoginCta}
            <Icon name="arrow-right" size="sm" />
          </Link>
        </AuthStatusCard>
      </PageColumn>
    );
  }

  return (
    <PageColumn>
      <AuthStatusCard tone="brand" title={R.title} body={R.subtitle}>
        <form className="grid gap-3.5" onSubmit={submit} noValidate>
          {error ? (
            <div className="nx-banner risk" role="alert">
              <Icon name="warning-circle" />
              <span>{error}</span>
            </div>
          ) : null}
          <PasswordField
            id={`${uid}-new`}
            label={R.newPasswordLabel}
            value={password}
            onChange={setPassword}
            placeholder={R.newPasswordPlaceholder}
            hint={R.passwordHint}
            error={pwErr}
            autoComplete="new-password"
          />
          <PasswordField
            id={`${uid}-confirm`}
            label={R.confirmPasswordLabel}
            value={confirm}
            onChange={setConfirm}
            placeholder={R.confirmPasswordPlaceholder}
            error={confirmErr}
            autoComplete="new-password"
          />
          <button type="submit" className="nx-btn nx-btn-p block mt-1" style={{ minHeight: 48 }} disabled={busy}>
            {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="lock" size="sm" />}
            {busy ? R.submitting : R.submitCta}
          </button>
        </form>
      </AuthStatusCard>
    </PageColumn>
  );
}
