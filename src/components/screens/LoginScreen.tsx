"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { SignInCard } from "../SignInCard";
import { useShell } from "../ShellContext";
import { DRAFT_UI } from "../copy/ui-copy";
import { atumClaimHref, cleanRef, readNext, rememberPendingRef, replaceAfterLogin } from "../auth/auth-helpers";

/**
 * `/login` — dedicated public sign-in route (Moon parity). Supports `?mode=signup`, `?view=forgot`,
 * `?next=`, `?ref=`, `?claim=` and `?error=` (Google round-trip failures). It is also the Google
 * OAuth `callbackURL`, so an authenticated visitor is routed onward immediately:
 * Atum claim → `/atum/lien-ket`, else sanitised `next` once consent + onboarding are complete,
 * else `/` (consent → onboarding → `/chat`, still carrying `next`).
 */
export function LoginScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const { status, session, entities, refresh } = useShell();

  const claim = params.get("claim") ?? params.get("claimToken");
  const ref = cleanRef(params.get("ref"));
  const next = readNext(params.get("next"));
  const signUpMode = params.get("mode") === "signup";
  const forgotView = params.get("view") === "forgot";
  // Capture the OAuth error once, then drop it from the URL so a reload doesn't repeat it.
  const [oauthError] = useState(() => params.get("error"));

  useEffect(() => {
    rememberPendingRef(ref);
  }, [ref]);

  useEffect(() => {
    if (!oauthError || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [oauthError]);

  const authed = status === "ready" && Boolean(session);
  const setupDone = Boolean(session?.consent.baselineGranted) && entities.length > 0;
  const claimHref = atumClaimHref(claim);
  const target = claimHref ?? (setupDone ? (next ?? "/chat") : next ? `/?next=${encodeURIComponent(next)}` : "/");

  useEffect(() => {
    if (authed) replaceAfterLogin(target, router);
  }, [authed, target, router]);

  if (status === "loading" || authed) {
    return (
      <PageColumn>
        <div className="grid min-h-[50dvh] place-items-center" aria-live="polite">
          <span className="nx-cap flex items-center gap-2">
            <span className="nx-spin" aria-hidden />
            {DRAFT_UI.loading}
          </span>
        </div>
      </PageColumn>
    );
  }

  const landingHref = ref ? `/?ref=${encodeURIComponent(ref)}` : "/";

  return (
    <PageColumn>
      <div className="pb-6 pt-6">
        <SignInCard
          claim={claim}
          next={next}
          refCode={ref}
          initialMode={signUpMode ? "signUp" : "signIn"}
          initialView={forgotView ? "forgot" : null}
          initialError={oauthError}
          onSignedIn={refresh}
        />
        <p className="mt-2 text-center">
          <a href={landingHref} className="nx-btn nx-btn-q">
            <Icon name="chev-left" size="sm" />
            Tìm hiểu thêm về Nobitax
          </a>
        </p>
      </div>
    </PageColumn>
  );
}
