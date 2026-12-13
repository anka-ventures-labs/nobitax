"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ATUM_LINK_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { BrandTile } from "../GlassesMark";
import { Icon } from "../Icon";
import { SignInCard } from "../SignInCard";
import { useShell } from "../ShellContext";
import { ApiError, authorizeAtumLink, cancelAtumLink, switchAtumAccount } from "../client/api";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI, fill } from "../copy/ui-copy";
import { entityPillParts, maskEmail } from "../format";

type Phase = "confirm" | "linking" | "done" | "cancelled" | "failed";

/**
 * `/atum/lien-ket` — explicit local-account confirmation before Nobitax authorizes the one-time
 * Atum link claim. Signed-out users sign in (or switch account) and return to the same claim.
 */
export function AtumLinkScreen() {
  const { status, session, activeEntity, refresh } = useShell();
  const [claim, setClaim] = useState<string | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>("confirm");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setClaim(readQueryParam("claim") ?? readQueryParam("claimToken") ?? readQueryParam("claim_token"));
  }, []);

  if (status === "loading" || claim === undefined) {
    return (
      <PageColumn>
        <div className="nx-cap flex items-center gap-2 pt-10" aria-live="polite">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.loading}
        </div>
      </PageColumn>
    );
  }

  if (!session) {
    return (
      <PageColumn>
        <div className="pt-6">
          <SignInCard onSignedIn={refresh} />
        </div>
      </PageColumn>
    );
  }

  const accountLabel = session.account.email ? maskEmail(session.account.email) : session.account.displayName;
  const pill = activeEntity ? entityPillParts(activeEntity) : null;

  async function confirm() {
    if (!claim) return;
    setPhase("linking");
    setError(null);
    try {
      await authorizeAtumLink(claim);
      setPhase("done");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : null);
      setPhase("failed");
    }
  }

  async function switchAccount() {
    await switchAtumAccount().catch(() => undefined);
    await refresh();
  }

  async function cancel() {
    if (claim) await cancelAtumLink(claim).catch(() => undefined);
    setPhase("cancelled");
  }

  return (
    <PageColumn>
      <div className="mx-auto pt-4" style={{ maxWidth: 480 }}>
        <BrandTile size={64} />
        <section className="nx-card lift mt-5" aria-live="polite">
          {phase === "done" ? (
            <>
              <div className="nx-banner ok">
                <Icon name="check-circle" />
                <b>{ATUM_LINK_COPY.completedTitle}</b>
              </div>
              <p className="nx-sub mt-3">{ATUM_LINK_COPY.completedBody}</p>
              {pill ? (
                <div className="nx-ent-pill mt-3" style={{ background: "var(--surf2)", color: "var(--tx)", whiteSpace: "normal" }}>
                  <span className="lead">{pill.lead}</span>
                  <span className="nm">{pill.name}</span>
                  <span className="rest tabular-nums">{pill.rest}</span>
                </div>
              ) : null}
              <Link href="/chat" className="nx-btn nx-btn-s block mt-4">
                {DRAFT_UI.atumBackToChat}
              </Link>
            </>
          ) : phase === "cancelled" ? (
            <>
              <p className="nx-sub">{DRAFT_UI.atumCancelled}</p>
              <Link href="/chat" className="nx-btn nx-btn-o block mt-4">
                {DRAFT_UI.atumBackToChat}
              </Link>
            </>
          ) : (
            <>
              <h1 className="nx-h2" style={{ fontSize: 22, lineHeight: "30px" }}>
                {ATUM_LINK_COPY.confirmTitle}
              </h1>
              <p className="nx-sub mt-2">
                {fill(ATUM_LINK_COPY.confirmBody, { AccountLabel: accountLabel })}
              </p>
              <div
                className="mt-3 flex items-center gap-2 rounded-xl p-3"
                style={{ background: "var(--surf2)", fontSize: 14 }}
              >
                <Icon name="user" size="sm" />
                <span className="truncate">
                  <b style={{ fontWeight: 600 }}>{session.account.displayName}</b>
                  {session.account.email ? ` · ${maskEmail(session.account.email)}` : ""}
                </span>
              </div>

              {!claim ? (
                <div className="nx-banner risk mt-4" role="alert">
                  <Icon name="warning-circle" />
                  <span>{DRAFT_UI.atumNoClaim}</span>
                </div>
              ) : null}
              {phase === "linking" ? (
                <div className="nx-banner info mt-4">
                  <span className="nx-spin" aria-hidden />
                  <span>{ATUM_LINK_COPY.linkingState}</span>
                </div>
              ) : null}
              {phase === "failed" ? (
                <div className="nx-banner risk mt-4" role="alert">
                  <Icon name="warning-circle" />
                  <span>
                    {ATUM_LINK_COPY.linkFailed}
                    {error ? <span className="nx-cap block tabular-nums">{error}</span> : null}
                  </span>
                </div>
              ) : null}

              <div className="mt-5 grid gap-2">
                <button
                  type="button"
                  className="nx-btn nx-btn-p block"
                  disabled={!claim || phase === "linking"}
                  onClick={confirm}
                >
                  {phase === "failed" ? <Icon name="refresh" /> : <Icon name="link" />}
                  {phase === "failed" ? ATUM_LINK_COPY.retryCta : ATUM_LINK_COPY.confirmPrimaryCta}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn-o block"
                  disabled={phase === "linking"}
                  onClick={switchAccount}
                >
                  {ATUM_LINK_COPY.confirmSwitchAccountCta}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn-q block"
                  disabled={phase === "linking"}
                  onClick={cancel}
                >
                  {ATUM_LINK_COPY.confirmCancelCta}
                </button>
              </div>
            </>
          )}
        </section>
      </div>
    </PageColumn>
  );
}
