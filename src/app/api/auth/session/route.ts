import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { getConsentSnapshot } from "@/lib/consent/service";
import { resolveStaffPrincipal } from "@/lib/console/service";
import { getRepository } from "@/lib/db";

export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ authenticated: false }, { status: 200 });
  }

  const repo = getRepository();
  const [consent, activeEntity, atumLink] = await Promise.all([
    getConsentSnapshot(auth.account.id, { includeHistory: false }, repo),
    repo.getActiveTaxEntity(auth.account.id),
    repo.findActiveAtumLinkByAccount(auth.account.id),
  ]);

  return NextResponse.json({
    authenticated: true,
    account: {
      id: auth.account.id,
      email: auth.account.email,
      displayName: auth.account.displayName,
      isAdmin: Boolean(resolveStaffPrincipal(auth.account)),
      emailVerified: Boolean(
        auth.emailVerified ?? auth.account.emailVerifiedAt,
      ),
      providers: auth.providers ?? auth.account.authProviders ?? [],
      authMethod: auth.authMethod ?? "session",
    },
    session: {
      id: auth.session.id,
      surface: auth.session.surface,
      commerceFree: auth.session.commerceFree,
      expiresAt: auth.session.expiresAt,
    },
    atumLink: atumLink
      ? {
          status: atumLink.status,
          linkEpoch: atumLink.linkEpoch,
          bindingRevision: atumLink.bindingRevision,
        }
      : null,
    consent: {
      noticeVersion: consent.noticeVersion,
      baselineGranted: consent.baselineGranted,
      documentGrantCurrent: consent.documentGrantCurrent,
      decisions: consent.decisions,
    },
    activeEntity,
  });
}
