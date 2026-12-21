"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import { sendVerificationEmail, verifyEmailWithToken } from "../client/api";
import { AUTH_COPY_VI } from "../copy/auth-copy";
import { AuthStatusCard } from "../auth/AuthStatusCard";
import { FieldError } from "../auth/FieldError";
import { VERIFY_EMAIL_CALLBACK, authErrorMessage, readNext, validateEmail } from "../auth/auth-helpers";

const VE = AUTH_COPY_VI.verifyEmail;
type Phase = "verifying" | "success" | "expired";

/**
 * `/xac-nhan-email` — email verification landing.
 * - `?token=` → verifies via `GET /api/auth/verify-email` (JSON mode), then refreshes the shell.
 * - `?verified=1` → Better Auth already verified (and auto-signed-in) via its callback redirect.
 * - `?error=` (or no params) → expired state with a resend action (signed-in email or typed email).
 */
export function VerifyEmailScreen() {
  const params = useSearchParams();
  const uid = useId();
  const { session, refresh } = useShell();
  const token = params.get("token");
  const verified = params.get("verified") === "1";
  const urlError = params.get("error");
  const continueHref = readNext(params.get("next")) ?? "/";

  const [phase, setPhase] = useState<Phase>(() => (urlError || (!token && !verified) ? "expired" : token ? "verifying" : "success"));
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (urlError) return;
    if (token) {
      verifyEmailWithToken({ token })
        .then(async () => {
          await refresh();
          setPhase("success");
        })
        .catch(() => setPhase("expired"));
      return;
    }
    if (verified) void refresh();
  }, [token, verified, urlError, refresh]);

  if (phase === "verifying") {
    return (
      <PageColumn>
        <AuthStatusCard tone="busy" title={VE.verifyingTitle} body={VE.verifyingBody} />
      </PageColumn>
    );
  }

  if (phase === "success") {
    return (
      <PageColumn>
        <AuthStatusCard tone="ok" icon="check-circle" title={VE.successTitle} body={VE.successBody}>
          <Link href={continueHref} className="nx-btn nx-btn-p block" style={{ minHeight: 48 }}>
            {VE.continueCta}
            <Icon name="arrow-right" size="sm" />
          </Link>
        </AuthStatusCard>
      </PageColumn>
    );
  }

  return (
    <PageColumn>
      <AuthStatusCard tone="warn" icon="mail" title={VE.expiredTitle} body={VE.expiredBody}>
        <ResendForm uid={uid} knownEmail={session?.account.email ?? null} />
        <Link href="/login" className="nx-btn nx-btn-q block">
          <Icon name="chev-left" size="sm" />
          {VE.backToLogin}
        </Link>
      </AuthStatusCard>
    </PageColumn>
  );
}

function ResendForm({ uid, knownEmail }: { uid: string; knownEmail: string | null }) {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = knownEmail ?? email.trim();
  const emailErr = !knownEmail && submitted ? validateEmail(email) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setError(null);
    if (!knownEmail && validateEmail(email)) return;
    setBusy(true);
    try {
      await sendVerificationEmail({ email: target, callbackURL: VERIFY_EMAIL_CALLBACK });
      setSent(true);
    } catch (err) {
      setError(authErrorMessage(err));
    }
    setBusy(false);
  }

  return (
    <form className="grid gap-3" onSubmit={submit} noValidate>
      {sent ? (
        <div className="nx-banner ok" role="status">
          <Icon name="check-circle" />
          <span>{VE.resentNotice}</span>
        </div>
      ) : null}
      {error ? (
        <div className="nx-banner risk" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}
      {!knownEmail ? (
        <div>
          <label className="nx-lbl" htmlFor={`${uid}-ve-email`}>
            {AUTH_COPY_VI.login.fields.emailLabel}
          </label>
          <input
            id={`${uid}-ve-email`}
            className="nx-inp"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={AUTH_COPY_VI.login.fields.emailPlaceholder}
            value={email}
            aria-invalid={emailErr ? true : undefined}
            aria-describedby={emailErr ? `${uid}-ve-err` : undefined}
            onChange={(e) => setEmail(e.target.value)}
            style={{ borderColor: emailErr ? "var(--rT)" : undefined }}
          />
          <FieldError id={`${uid}-ve-err`} message={emailErr} />
        </div>
      ) : null}
      <button type="submit" className="nx-btn nx-btn-p block" style={{ minHeight: 48 }} disabled={busy}>
        {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="mail" size="sm" />}
        {busy ? VE.resending : VE.resendCta}
      </button>
    </form>
  );
}
