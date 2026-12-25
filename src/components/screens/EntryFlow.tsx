"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, type MouseEvent } from "react";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import { DRAFT_UI } from "../copy/ui-copy";
import { PENDING_REF_KEY, atumClaimHref, cleanRef, readNext, rememberPendingRef, replaceAfterLogin } from "../auth/auth-helpers";
import { LandingPageView } from "./LandingPageView";

const SignInCard = dynamic(() => import("../SignInCard").then((m) => m.SignInCard));
const ConsentGate = dynamic(() => import("../ConsentGate").then((m) => m.ConsentGate));
const EntityOnboarding = dynamic(() => import("../EntityOnboarding").then((m) => m.EntityOnboarding));

/**
 * `/` entry:
 * - anonymous → public landing page; `?auth=1`, `?signin=1`, `?claim=`, `?mode=signup`, `?view=forgot`,
 *   `?error=` or any landing CTA opens the sign-in view (`?ref=`, `?next=` and the Atum claim are
 *   carried through; `?error=` from the Google round trip is shown via the locked auth copy).
 * - signed in with `?claim=` → `/atum/lien-ket?claim=…`; with `?next=` → that sanitised path once
 *   consent + onboarding are done (otherwise `/chat`).
 * - signed in → hard consent gate → 3-step self-only onboarding → `/chat`, derived from live server
 *   state, never from local flags. `?landing=1` shows the landing page to anyone (owner preview).
 *
 * CTAs switch views with `history.pushState`, which Next keeps in sync with `useSearchParams`, so
 * Back returns to the landing page without a reload.
 */
export function EntryFlow({ hasSessionCookie = true }: { hasSessionCookie?: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const { status, session, entities, activeEntity, refresh, switchEntity } = useShell();

  const claim = params.get("claim") ?? params.get("claimToken");
  const atumHref = atumClaimHref(claim);
  const ref = cleanRef(params.get("ref"));
  const next = readNext(params.get("next"));
  const signUpMode = params.get("mode") === "signup";
  const forgotView = params.get("view") === "forgot";
  const authError = params.get("error");
  const forceLanding = params.get("landing") === "1";
  const wantsSignIn =
    params.get("auth") === "1" ||
    params.get("signin") === "1" ||
    Boolean(claim) ||
    signUpMode ||
    forgotView ||
    Boolean(authError);
  const refQuery = ref ? `ref=${encodeURIComponent(ref)}` : "";
  const signInHref = `/?auth=1${refQuery ? `&${refQuery}` : ""}`;
  const landingHref = refQuery ? `/?${refQuery}` : "/";

  useEffect(() => {
    rememberPendingRef(ref);
  }, [ref]);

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

  // Without a session cookie the visitor is anonymous for display purposes while the session
  // check is in flight — that is what lets the server render the landing page directly.
  const anonymousView = stage === "signin" || (stage === "loading" && !hasSessionCookie);
  const view = forceLanding
    ? "landing"
    : anonymousView
      ? wantsSignIn
        ? "signin"
        : "landing"
      : stage;

  // Claim pending referral code once the invited user has finished onboarding
  useEffect(() => {
    if (stage !== "ready" || typeof window === "undefined") return;
    let pendingRef: string | null = null;
    try {
      pendingRef = window.sessionStorage.getItem(PENDING_REF_KEY);
    } catch {
      pendingRef = null;
    }
    if (!pendingRef) return;
    try {
      window.sessionStorage.removeItem(PENDING_REF_KEY);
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

  // Always land at the top of the screen when the view changes (landing ↔ sign-in → consent →
  // onboarding). iOS Safari/Chrome otherwise keep the previous scroll offset after keyboard dismissal.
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
  }, [view]);

  // A signed-in visitor carrying an Atum claim finishes the link flow before anything else.
  const signedIn = status === "ready" && Boolean(session);
  useEffect(() => {
    if (forceLanding || !signedIn || !atumHref) return;
    router.replace(atumHref);
  }, [forceLanding, signedIn, atumHref, router]);

  const target = next ?? "/chat";
  useEffect(() => {
    if (stage !== "ready" || forceLanding || atumHref) return;
    if (activeEntity) {
      replaceAfterLogin(target, router);
      return;
    }
    // Entities exist but none is active — activate the first one, then continue.
    const first = entities[0];
    if (first) {
      void switchEntity(first.id).then(() => replaceAfterLogin(target, router));
    }
  }, [stage, forceLanding, atumHref, activeEntity, entities, switchEntity, router, target]);

  /** Same-tab plain clicks switch view in place; modified clicks fall through to the real href. */
  const go = useCallback((event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    window.history.pushState(null, "", href);
  }, []);
  const openSignIn = useCallback((event: MouseEvent<HTMLAnchorElement>) => go(event, signInHref), [go, signInHref]);
  const backToLanding = useCallback((event: MouseEvent<HTMLAnchorElement>) => go(event, landingHref), [go, landingHref]);

  if (view === "landing") {
    return (
      <LandingPageView
        isAuthed={status === "ready" && Boolean(session)}
        signInHref={signInHref}
        onStart={openSignIn}
      />
    );
  }

  const coreState = session?.consent.decisions?.core?.state;
  const reconsent = coreState === "outdated" || coreState === "paused" || coreState === "withdrawn";

  return (
    <PageColumn>
      {view === "loading" || view === "ready" ? (
        <div className="grid min-h-[50dvh] place-items-center" aria-live="polite">
          <span className="nx-cap flex items-center gap-2">
            <span className="nx-spin" aria-hidden />
            {DRAFT_UI.loading}
          </span>
        </div>
      ) : null}

      {view === "signin" ? (
        <div className="pt-6">
          <SignInCard
            key={signUpMode ? "signup" : forgotView ? "forgot" : "signin"}
            atumHref={atumHref}
            claim={claim}
            next={next}
            refCode={ref}
            initialMode={signUpMode ? "signUp" : "signIn"}
            initialView={forgotView ? "forgot" : null}
            initialError={authError}
            onSignedIn={refresh}
          />
          <p className="mt-2 text-center">
            <a href={landingHref} onClick={backToLanding} className="nx-btn nx-btn-q">
              <Icon name="chev-left" size="sm" />
              Tìm hiểu thêm về Nobitax
            </a>
          </p>
        </div>
      ) : null}

      {view === "consent" ? <ConsentGate reconsent={reconsent} onGranted={() => void refresh()} /> : null}

      {view === "onboarding" ? (
        <EntityOnboarding
          mode="first"
          onCreated={async () => {
            await refresh();
            router.push(atumHref ?? target);
          }}
        />
      ) : null}
    </PageColumn>
  );
}
