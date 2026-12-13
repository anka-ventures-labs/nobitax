"use client";

import { useState, type FormEvent } from "react";
import { ATUM_LINK_COPY } from "@/lib/copy/nobi-copy";
import { BrandTile } from "./GlassesMark";
import { Icon } from "./Icon";
import { ApiError, devLogin } from "./client/api";
import { DRAFT_UI } from "./copy/ui-copy";

/**
 * Sign-in card (M01): Atum banner + email sign-in wired to `POST /api/auth/dev-login`.
 * When an Atum claim is present, the primary CTA continues the Atum link flow instead.
 */
export function SignInCard({
  onSignedIn,
  atumHref,
  title = ATUM_LINK_COPY.bannerTitle,
  body = ATUM_LINK_COPY.bannerBody,
}: {
  onSignedIn: () => void | Promise<void>;
  atumHref?: string | null;
  title?: string;
  body?: string;
}) {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await devLogin({
        email: email.trim(),
        displayName: displayName.trim() || undefined,
      });
      await onSignedIn();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "invalid_payload"
          ? `${DRAFT_UI.signInEmailLabel}: ${DRAFT_UI.signInEmailPlaceholder}`
          : DRAFT_UI.genericError,
      );
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full" style={{ maxWidth: 440 }}>
      <BrandTile />
      <div className="nx-card lift mt-5">
        <h1 className="nx-h2" style={{ fontSize: 22, lineHeight: "30px" }}>
          {title}
        </h1>
        <p className="nx-sub mt-1.5">{body}</p>

        {atumHref ? (
          <a href={atumHref} className="nx-btn nx-btn-p block mt-4">
            <Icon name="link" />
            {ATUM_LINK_COPY.primaryCta}
          </a>
        ) : null}

        <form className="mt-4 grid gap-3" onSubmit={submit}>
          <div>
            <label className="nx-lbl" htmlFor="si-email">
              {DRAFT_UI.signInEmailLabel}
            </label>
            <input
              id="si-email"
              className="nx-inp"
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              placeholder={DRAFT_UI.signInEmailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label className="nx-lbl" htmlFor="si-name">
              {DRAFT_UI.signInNameLabel}
            </label>
            <input
              id="si-name"
              className="nx-inp"
              autoComplete="name"
              maxLength={120}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
          {error ? (
            <div className="nx-banner risk" role="alert">
              <Icon name="warning-circle" />
              <span>{error}</span>
            </div>
          ) : null}
          <button
            type="submit"
            className={`nx-btn block ${atumHref ? "nx-btn-o" : "nx-btn-p"}`}
            disabled={busy || !email.trim()}
          >
            {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="mail" />}
            {ATUM_LINK_COPY.secondaryCta}
          </button>
        </form>
      </div>
      <p className="nx-cap mt-4 text-center" style={{ color: "var(--tx2)" }}>
        {DRAFT_UI.signInNote}
      </p>
    </div>
  );
}
