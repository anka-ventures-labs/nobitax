import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as logout } from "@/app/api/auth/logout/route";
import { DELETE as unlink } from "@/app/api/account/atum/link/route";
import { GET as status } from "@/app/api/account/atum/status/route";
import { GET as consent } from "@/app/api/atum/link/consent/route";
import { readNext, replaceAfterLogin } from "@/components/auth/auth-helpers";
import { devLoginWithEmail, resolveSessionByRawToken } from "@/lib/auth/session";
import { PgNobitaxRepository, resetRepository, setRepository } from "@/lib/db";
import { applyAtumLifecycleEvent, beginAtumClaimRequest, markAtumClaimRequestIssued } from "@/lib/atum/store";
import {
  activateLaunchRedemption, findAtumIdentityLink, findLaunchRedemption,
  mintAtumLaunchSession, reserveLaunchRedemption, revokeAtumLaunchSession,
} from "@/lib/atum/session-mint";
import { isAtumProviderV18Enabled, resolveAtumTurnSubject } from "@/lib/atum/turn-v18";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetRepository();
});

// Opt in only with an isolated, migrated test database.
const pgUrl = process.env.NOBITAX_ATUM_TEST_DATABASE_URL;
for (const backend of pgUrl ? ["memory", "postgres"] : ["memory"]) {
  describe(backend, () => {
    it.each(["link.unlinked", "DELETE"])("revokes both launch surfaces on %s and preserves web", async (operation) => {
      const repo = backend === "postgres" ? new PgNobitaxRepository(pgUrl!) : resetRepository();
      setRepository(repo);
      vi.stubEnv("NOBITAX_ATUM_CLAIMS_ENABLED", "true");
      try {
        const { account, session, rawToken } = await devLoginWithEmail({ email: `${randomUUID()}@nobitax.test` }, repo);
        const accountId = account.id;
        const subjectId = `ps_${randomUUID()}`;
        const installationId = randomUUID();
        const claim = await beginAtumClaimRequest({
          accountId, idempotencyKey: randomUUID(), attempt: null, claimProfile: "atum.claims/1", ttlSeconds: 600,
        }, repo);
        if (claim.state !== "pending") throw new Error("claim was not reserved");
        const platformClaimId = randomUUID();
        expect(await markAtumClaimRequestIssued({
          accountId, requestId: claim.request.id, platformClaimId, expiresAt: claim.request.expiresAt,
        }, repo)).toBe(true);
        const event = {
          subjectId, installationId, linkEpoch: 1, platformClaimId,
          externalAccountRefHash: claim.externalAccountRefHash,
          eventId: randomUUID(), payloadSha256: "a".repeat(64),
        };
        expect(await applyAtumLifecycleEvent({ ...event, eventType: "claim.redeemed" }, repo)).toMatchObject({ outcome: "applied" });
        expect(await findAtumIdentityLink(subjectId, installationId, repo)).toMatchObject({ accountId, status: "active" });
        expect(await resolveAtumTurnSubject({ subjectId, installationId, repo })).toMatchObject({ accountId, source: "identity_links" });
        expect((await resolveAtumTurnSubject({ subjectId, installationId: randomUUID(), repo })).ok).toBe(false);

        const launches = [];
        for (const launchMode of ["app", "panel"] as const) {
          const launchId = randomUUID();
          await reserveLaunchRedemption({
            accountId, launchId, launchMode, subjectId, linkEpoch: 1, routeId: "chat",
            installationId: launchMode === "app" ? installationId : null, expiresAt: claim.request.expiresAt,
          }, repo);
          const minted = await mintAtumLaunchSession({
            accountId, launchId, repo, surface: launchMode === "app" ? "atum_reader" : "atum_panel",
          });
          expect(await findLaunchRedemption(launchId, repo)).toMatchObject({
            status: "reserved", sessionId: minted.sessionId,
          });
          expect(await activateLaunchRedemption({ accountId, launchId, sessionId: minted.sessionId }, repo)).toBe(true);
          launches.push({ launchId, token: minted.rawToken });
        }

        if (operation === "DELETE") {
          const response = await unlink(new Request("https://nobitax.atumplatform.com/api/account/atum/link", {
            method: "DELETE", headers: { cookie: `nobitax_session=${rawToken}` },
          }));
          expect(await response.json()).toEqual({ ok: true, unlinked: true });
        } else {
          expect(await applyAtumLifecycleEvent({
            ...event, eventId: randomUUID(), eventType: "link.unlinked", platformClaimId: null, payloadSha256: "b".repeat(64),
          }, repo)).toMatchObject({ outcome: "applied" });
        }
        for (const launch of launches) {
          expect(await resolveSessionByRawToken(launch.token, repo)).toBeNull();
          expect((await findLaunchRedemption(launch.launchId, repo))?.status).toBe("revoked");
        }
        expect(await revokeAtumLaunchSession(session.id, repo)).toBe(false);
        expect(await resolveSessionByRawToken(rawToken, repo)).toBeTruthy();
        expect((await resolveAtumTurnSubject({ subjectId, installationId, repo })).ok).toBe(false);
      } finally {
        if (repo instanceof PgNobitaxRepository) await repo.close();
      }
    });
  });
}

it("uses document navigation for the bot return and clears embedded mode at logout", async () => {
  const replace = vi.fn();
  const router = { replace: vi.fn() };
  vi.stubGlobal("window", { location: { replace } });
  const target = readNext("/api/atum-bot/link");
  expect(target).toBe("/api/atum-bot/link");
  replaceAfterLogin(target!, router);
  expect(replace).toHaveBeenCalledWith(target);
  expect(router.replace).not.toHaveBeenCalled();
  const res = await logout(new Request("https://nobitax.atumplatform.com/api/auth/logout", {
    method: "POST", headers: { cookie: "nobitax_atum_embedded=1" },
  }));
  expect(res.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^nobitax_atum_embedded=;.*Max-Age=0/));
});

it("keeps native routes dormant without flags", async () => {
  vi.stubEnv("NOBITAX_ATUM_CLAIMS_ENABLED", undefined);
  for (const handler of [unlink, status, consent]) {
    expect((await handler(new Request("https://nobitax.atumplatform.com"))).status).toBe(404);
  }
  expect(isAtumProviderV18Enabled({ ATUM_PLATFORM_TOKEN_CURRENT: "configured" })).toBe(false);
});
