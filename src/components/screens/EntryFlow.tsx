"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ConsentGate } from "../ConsentGate";
import { EntityOnboarding } from "../EntityOnboarding";
import { PageColumn } from "../AppShell";
import { SignInCard } from "../SignInCard";
import { useShell } from "../ShellContext";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI } from "../copy/ui-copy";

/**
 * Progressive entry: unauthenticated → sign-in → hard consent gate → 3-step self-only
 * onboarding → `/chat`. Each stage is derived from live server state, never from local flags.
 */
export function EntryFlow() {
  const router = useRouter();
  const { status, session, entities, activeEntity, refresh, switchEntity } = useShell();
  const [atumHref, setAtumHref] = useState<string | null>(null);

  useEffect(() => {
    const claim = readQueryParam("claim") ?? readQueryParam("claimToken");
    setAtumHref(claim ? `/atum/lien-ket?claim=${encodeURIComponent(claim)}` : null);
    const ref = readQueryParam("ref");
    if (ref && typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("nobitax.pending-ref", ref.trim().toUpperCase());
      } catch {
        /* ignore storage errors */
      }
    }
  }, []);

  const consentOk = Boolean(session?.consent.baselineGranted);
  const stage =
    status === "loading"
      ? "loading"
      : status === "anonymous" || !session
        ? "signin"
        : !consentOk
          ? "consent"
          : entities.length === 0
            ? "onboarding"
            : "ready";

  // Claim pending referral code once the invited user has finished onboarding
  useEffect(() => {
    if (stage !== "ready" || typeof window === "undefined") return;
    let pendingRef: string | null = null;
    try {
      pendingRef = window.sessionStorage.getItem("nobitax.pending-ref");
    } catch {
      pendingRef = null;
    }
    if (!pendingRef) return;
    try {
      window.sessionStorage.removeItem("nobitax.pending-ref");
    } catch {
      /* ignore */
    }
    void fetch("/api/referral", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pendingRef }),
    }).catch(() => {});
  }, [stage]);

  // Always land at the top of the screen on mobile when advancing signin -> consent -> onboarding
  // (iOS Safari/Chrome otherwise keep the previous scroll offset after keyboard dismissal).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const scrollTop = () => {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    };
    scrollTop();
    const raf = requestAnimationFrame(scrollTop);
    const timer = setTimeout(scrollTop, 120);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [stage]);

  useEffect(() => {
    if (stage !== "ready") return;
    if (activeEntity) {
      router.replace("/chat");
      return;
    }
    // Entities exist but none is active — activate the first one, then enter chat.
    const first = entities[0];
    if (first) {
      void switchEntity(first.id).then(() => router.replace("/chat"));
    }
  }, [stage, activeEntity, entities, switchEntity, router]);

  const coreState = session?.consent.decisions?.core?.state;
  const reconsent = coreState === "outdated" || coreState === "paused" || coreState === "withdrawn";

  return (
    <PageColumn>
      {stage === "loading" || stage === "ready" ? (
        <div className="grid min-h-[50dvh] place-items-center" aria-live="polite">
          <span className="nx-cap flex items-center gap-2">
            <span className="nx-spin" aria-hidden />
            {DRAFT_UI.loading}
          </span>
        </div>
      ) : null}

      {stage === "signin" ? (
        <div className="pt-6">
          <SignInCard atumHref={atumHref} onSignedIn={refresh} />
        </div>
      ) : null}

      {stage === "consent" ? <ConsentGate reconsent={reconsent} onGranted={() => void refresh()} /> : null}

      {stage === "onboarding" ? (
        <EntityOnboarding
          mode="first"
          onCreated={async () => {
            await refresh();
            router.push("/chat");
          }}
        />
      ) : null}
    </PageColumn>
  );
}
