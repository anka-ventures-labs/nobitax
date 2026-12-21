"use client";

import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { sendVerificationEmail } from "./client/api";
import { AUTH_COPY_VI } from "./copy/auth-copy";
import { VERIFY_EMAIL_CALLBACK, authErrorMessage } from "./auth/auth-helpers";

const U = AUTH_COPY_VI.unverifiedBanner;
const DISMISS_KEY = "nobitax.unverified-banner-dismissed";

/**
 * Calm amber reminder for Better Auth accounts whose email is not verified yet. "Để sau" hides it
 * for this browser tab session only (per-viewer convenience; the Security card keeps the CTA).
 */
export function UnverifiedEmailBanner({ email }: { email: string }) {
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(DISMISS_KEY) === email) setDismissed(true);
    } catch {
      /* storage unavailable — keep showing */
    }
  }, [email]);

  if (dismissed) return null;

  async function resend() {
    setBusy(true);
    setError(null);
    try {
      await sendVerificationEmail({ email, callbackURL: VERIFY_EMAIL_CALLBACK });
      setSent(true);
    } catch (err) {
      setError(authErrorMessage(err));
    }
    setBusy(false);
  }

  function dismiss() {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, email);
    } catch {
      /* ignore */
    }
  }

  return (
    <div
      className="nx-banner warn mb-4"
      role="status"
      style={{ border: "1px solid rgba(242, 176, 30, 0.45)", padding: "14px 14px 12px" }}
      data-testid="unverified-email-banner"
    >
      <Icon name="mail" />
      <div className="min-w-0 flex-1">
        <b className="block" style={{ fontSize: 14.5, color: "var(--wT)" }}>
          {U.title}
        </b>
        <p className="mt-0.5" style={{ fontSize: 13.5, lineHeight: "20px", color: "var(--tx)" }}>
          {sent ? U.resentSuccess : U.body}
        </p>
        {error ? (
          <p className="mt-1" style={{ fontSize: 13, color: "var(--rT)" }} role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {!sent ? (
            <button
              type="button"
              className="nx-btn nx-btn-s sm whitespace-nowrap"
              style={{ minHeight: 44 }}
              disabled={busy}
              onClick={() => void resend()}
            >
              {busy ? <span className="nx-spin" aria-hidden /> : null}
              {busy ? U.resending : U.resendCta}
            </button>
          ) : null}
          <button
            type="button"
            className="nx-btn nx-btn-q sm whitespace-nowrap"
            style={{ minHeight: 44, color: "var(--tx2)" }}
            onClick={dismiss}
          >
            {U.dismiss}
          </button>
        </div>
      </div>
    </div>
  );
}
