import { randomBytes, randomUUID } from "node:crypto";
import { ATUM_LINK_COPY } from "@/lib/copy/nobi-copy";
import {
  getRepository,
  type AtumAccountLinkRecord,
  type AtumLinkClaimRecord,
  type NobitaxRepository,
} from "@/lib/db";

const CLAIM_TTL_MS = 10 * 60 * 1000;

export interface AtumMatchResult {
  matched: boolean;
  linked: boolean;
  connectCard: {
    title: string;
    body: string;
    primaryCta: string;
    connectPath: string;
  };
  claimToken: string;
}

/**
 * Moon `ATUM_ACCOUNT_LINK.md` invariant I1.1-1:
 * A match is discovery only. It NEVER creates a link, NEVER opens a session,
 * and NEVER leaks vault data, entity names, or account details.
 */
export async function matchAtumMember(
  input: {
    atumMemberId: string;
    candidateEmail?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumMatchResult> {
  const memberId = input.atumMemberId.trim();
  if (!memberId) {
    throw new Error("atumMemberId is required");
  }

  const existingLink = await repo.findActiveAtumLinkByMember(memberId);
  const matchedAccount =
    !existingLink && input.candidateEmail
      ? await repo.findAccountByEmail(input.candidateEmail)
      : null;

  const now = Date.now();
  const claimToken = `clm_${randomBytes(20).toString("base64url")}`;
  const claim: AtumLinkClaimRecord = {
    id: `alc_${randomUUID()}`,
    claimToken,
    atumMemberId: memberId,
    accountId: null, // NEVER pre-bound during match!
    localAccountConfirmed: false,
    lifecycleAcknowledged: false,
    status: "issued",
    expiresAt: new Date(now + CLAIM_TTL_MS).toISOString(),
    redeemedAt: null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  await repo.createAtumLinkClaim(claim);
  await repo.appendAtumLinkEvent({
    eventId: `evt_match_${claim.id}`,
    atumMemberId: memberId,
    accountId: null,
    eventType: "match_discovery",
    linkEpoch: existingLink?.linkEpoch ?? 0,
    bindingRevision: existingLink?.bindingRevision ?? 0,
    payload: { matched: Boolean(existingLink || matchedAccount) },
    createdAt: claim.createdAt,
  });

  return {
    matched: Boolean(existingLink || matchedAccount),
    linked: Boolean(existingLink),
    connectCard: {
      title: ATUM_LINK_COPY.bannerTitle,
      body: ATUM_LINK_COPY.bannerBody,
      primaryCta: ATUM_LINK_COPY.primaryCta,
      connectPath: `/atum/lien-ket?claim=${encodeURIComponent(claimToken)}`,
    },
    claimToken,
  };
}

/**
 * Moon `ATUM_ACCOUNT_LINK.md` invariant I1.1-2:
 * First link requires authenticated Nobitax session + explicit local-account choice.
 * This authorizes the claim for the chosen account; link is NOT live until Atum redeems & acknowledges.
 */
export async function authorizeAtumLink(
  input: {
    claimToken: string;
    accountId: string;
    confirmLocalAccount: boolean;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { ok: true; claim: AtumLinkClaimRecord }
  | { ok: false; code: string; message: string }
> {
  if (!input.confirmLocalAccount) {
    return {
      ok: false,
      code: "local_account_choice_required",
      message: "Explicit local-account confirmation is required before linking.",
    };
  }

  return repo.withAccountLock(input.accountId, async () => {
    const claim = await repo.findAtumLinkClaimByToken(input.claimToken);
    if (!claim) {
      return { ok: false, code: "claim_not_found", message: "Claim not found." };
    }
    if (claim.status === "cancelled" || claim.status === "redeemed") {
      return {
        ok: false,
        code: `claim_${claim.status}`,
        message: `Claim is already ${claim.status}.`,
      };
    }
    if (Date.parse(claim.expiresAt) <= Date.now()) {
      claim.status = "expired";
      claim.updatedAt = new Date().toISOString();
      await repo.updateAtumLinkClaim(claim);
      return { ok: false, code: "claim_expired", message: "Claim expired." };
    }

    const now = new Date().toISOString();
    const updated: AtumLinkClaimRecord = {
      ...claim,
      accountId: input.accountId,
      localAccountConfirmed: true,
      status: "authorized",
      updatedAt: now,
    };
    await repo.updateAtumLinkClaim(updated);
    await repo.appendAtumLinkEvent({
      eventId: `evt_auth_${claim.id}_${input.accountId}`,
      atumMemberId: claim.atumMemberId,
      accountId: input.accountId,
      eventType: "claim_authorized",
      linkEpoch: 0,
      bindingRevision: 0,
      payload: { localAccountConfirmed: true },
      createdAt: now,
    });

    return { ok: true, claim: updated };
  });
}

export async function cancelAtumLinkClaim(
  input: {
    claimToken: string;
    accountId?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<{ ok: boolean; status: string }> {
  const claim = await repo.findAtumLinkClaimByToken(input.claimToken);
  if (!claim) return { ok: false, status: "not_found" };
  if (claim.status === "redeemed") {
    return { ok: false, status: "already_redeemed" };
  }
  const now = new Date().toISOString();
  claim.status = "cancelled";
  claim.updatedAt = now;
  await repo.updateAtumLinkClaim(claim);
  await repo.appendAtumLinkEvent({
    eventId: `evt_cancel_${claim.id}`,
    atumMemberId: claim.atumMemberId,
    accountId: input.accountId ?? claim.accountId,
    eventType: "claim_cancelled",
    linkEpoch: 0,
    bindingRevision: 0,
    payload: {},
    createdAt: now,
  });
  return { ok: true, status: "cancelled" };
}

/**
 * Moon `ATUM_ACCOUNT_LINK.md` invariants I1.1-2 & I1.1-3:
 * Server-side claim redemption + lifecycle binding acknowledgement activates the link,
 * increments monotonic link_epoch & binding_revision, and creates distinct surface bindings.
 */
export async function redeemAtumLinkClaim(
  input: {
    claimToken: string;
    eventId: string;
    lifecycleAcknowledged: boolean;
    botPersonId?: number;
    specialistSubject?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { ok: true; link: AtumAccountLinkRecord; replayed: boolean }
  | { ok: false; code: string; message: string }
> {
  if (!input.lifecycleAcknowledged) {
    return {
      ok: false,
      code: "lifecycle_acknowledgement_required",
      message: "Lifecycle binding acknowledgement is required to activate the link.",
    };
  }

  const claim = await repo.findAtumLinkClaimByToken(input.claimToken);
  if (!claim) {
    return { ok: false, code: "claim_not_found", message: "Claim not found." };
  }
  if (!claim.accountId || !claim.localAccountConfirmed) {
    return {
      ok: false,
      code: "local_account_not_confirmed",
      message:
        "Claim cannot be redeemed without authenticated local-account confirmation.",
    };
  }

  return repo.withAccountLock(claim.accountId, async () => {
    const freshClaim = await repo.findAtumLinkClaimByToken(input.claimToken);
    if (!freshClaim || !freshClaim.accountId || !freshClaim.localAccountConfirmed) {
      return {
        ok: false,
        code: "local_account_not_confirmed",
        message: "Claim is not confirmed.",
      };
    }

    // If claim was already redeemed, handle idempotent replay or conflicting duplicate event_id
    // BEFORE mutating any bindings.
    if (freshClaim.status === "redeemed") {
      const existingEvent = await repo.findAtumLinkEventByEventId(input.eventId);
      if (existingEvent) {
        if (
          existingEvent.eventType === "claim_redeemed" &&
          existingEvent.accountId === freshClaim.accountId &&
          existingEvent.atumMemberId === freshClaim.atumMemberId &&
          existingEvent.payload?.claimId === freshClaim.id
        ) {
          const existingLink = await repo.findActiveAtumLinkByMember(
            freshClaim.atumMemberId,
          );
          if (existingLink && existingLink.accountId === freshClaim.accountId) {
            return { ok: true, link: existingLink, replayed: true };
          }
        }
        return {
          ok: false,
          code: "duplicate_event_id",
          message: "Lifecycle event_id was already processed.",
        };
      }

      const existing = await repo.findActiveAtumLinkByMember(
        freshClaim.atumMemberId,
      );
      if (existing && existing.accountId === freshClaim.accountId) {
        return { ok: true, link: existing, replayed: true };
      }
      return {
        ok: false,
        code: "claim_already_redeemed",
        message: "Claim was already redeemed.",
      };
    }

    if (freshClaim.status !== "authorized") {
      return {
        ok: false,
        code: `invalid_claim_status_${freshClaim.status}`,
        message: `Claim status is ${freshClaim.status}.`,
      };
    }

    if (Date.parse(freshClaim.expiresAt) <= Date.now()) {
      freshClaim.status = "expired";
      freshClaim.updatedAt = new Date().toISOString();
      await repo.updateAtumLinkClaim(freshClaim);
      return { ok: false, code: "claim_expired", message: "Claim expired." };
    }

    const now = new Date().toISOString();
    const prevEpochs = await repo.getLatestAtumLinkEpoch(freshClaim.accountId);
    const nextLinkEpoch = prevEpochs.linkEpoch + 1;
    const nextBindingRevision = prevEpochs.bindingRevision + 1;

    // P0.2: Claim atum_link_events(event_id) FIRST via atomic INSERT ... ON CONFLICT DO NOTHING RETURNING
    // BEFORE mutating any link or surface bindings! If 0 rows returned, return immediately without applying changes twice.
    const eventClaim = await repo.claimAtumLinkEvent({
      eventId: input.eventId,
      atumMemberId: freshClaim.atumMemberId,
      accountId: freshClaim.accountId,
      eventType: "claim_redeemed",
      linkEpoch: nextLinkEpoch,
      bindingRevision: nextBindingRevision,
      payload: {
        claimId: freshClaim.id,
        hasBotBinding: typeof input.botPersonId === "number",
        hasSpecialistSubject: Boolean(input.specialistSubject),
      },
      createdAt: now,
    });

    if (!eventClaim.claimed) {
      const existingEvent = eventClaim.event;
      if (
        existingEvent.eventType === "claim_redeemed" &&
        existingEvent.accountId === freshClaim.accountId &&
        existingEvent.atumMemberId === freshClaim.atumMemberId &&
        existingEvent.payload?.claimId === freshClaim.id
      ) {
        const existingLink = await repo.findActiveAtumLinkByMember(
          freshClaim.atumMemberId,
        );
        if (existingLink && existingLink.accountId === freshClaim.accountId) {
          return { ok: true, link: existingLink, replayed: true };
        }
      }
      return {
        ok: false,
        code: "duplicate_event_id",
        message: "Lifecycle event_id was already processed.",
      };
    }

    const link = await repo.upsertAtumLink({
      id: `lnk_${randomUUID()}`,
      accountId: freshClaim.accountId,
      atumMemberId: freshClaim.atumMemberId,
      status: "active",
      linkEpoch: nextLinkEpoch,
      bindingRevision: nextBindingRevision,
      acknowledgedAt: now,
      withdrawnAt: null,
      createdAt: now,
      updatedAt: now,
    });

    // Separate surface bindings (I1.1-3: Bot person id, specialist subject, Nobitax account are distinct)
    if (typeof input.botPersonId === "number" && input.botPersonId > 0) {
      await repo.upsertBotBinding({
        botPersonId: input.botPersonId,
        accountId: freshClaim.accountId,
        bindingRevision: nextBindingRevision,
        chipRevision: 0,
        status: "active",
        updatedAt: now,
      });
    }
    if (input.specialistSubject?.trim()) {
      await repo.upsertSpecialistSubject({
        specialistSubject: input.specialistSubject.trim(),
        accountId: freshClaim.accountId,
        linkEpoch: nextLinkEpoch,
        status: "active",
        updatedAt: now,
      });
    }

    await repo.updateAtumLinkClaim({
      ...freshClaim,
      lifecycleAcknowledged: true,
      status: "redeemed",
      redeemedAt: now,
      updatedAt: now,
    });

    return { ok: true, link, replayed: false };
  });
}

/**
 * Invariant I1.1-4: Recheck link epoch / binding revision before access, delivery, and replay.
 */
export async function verifyAtumLinkEpochCurrent(
  input: {
    accountId: string;
    expectedLinkEpoch: number;
    expectedBindingRevision?: number;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<boolean> {
  const active = await repo.findActiveAtumLinkByAccount(input.accountId);
  if (!active || active.status !== "active") return false;
  if (active.linkEpoch !== input.expectedLinkEpoch) return false;
  if (
    input.expectedBindingRevision !== undefined &&
    active.bindingRevision !== input.expectedBindingRevision
  ) {
    return false;
  }
  return true;
}

export async function withdrawAtumAccountLink(
  input: {
    accountId: string;
    atumMemberId?: string;
    reason?: string;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<AtumAccountLinkRecord | null> {
  return repo.withAccountLock(input.accountId, async () => {
    const withdrawn = await repo.withdrawAtumLink(
      input.accountId,
      input.atumMemberId,
    );
    if (withdrawn) {
      await repo.appendAtumLinkEvent({
        eventId: `evt_withdraw_${randomUUID()}`,
        atumMemberId: withdrawn.atumMemberId,
        accountId: input.accountId,
        eventType: "link_withdrawn",
        linkEpoch: withdrawn.linkEpoch,
        bindingRevision: withdrawn.bindingRevision,
        payload: { reason: input.reason ?? "user_or_platform_withdrawal" },
        createdAt: new Date().toISOString(),
      });
    }
    return withdrawn;
  });
}
