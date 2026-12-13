import { beforeEach, describe, expect, it } from "vitest";
import {
  authorizeAtumLink,
  matchAtumMember,
  redeemAtumLinkClaim,
  withdrawAtumAccountLink,
} from "@/lib/atum/account-link";
import { devLoginWithEmail } from "@/lib/auth/session";
import { recordBaselineConsent } from "@/lib/consent/service";
import {
  CheckConstraintError,
  MemoryNobitaxRepository,
  resetRepository,
} from "@/lib/db";
import {
  confirmChecklistItemAction,
  createSelfTaxEntity,
  resolveDocumentInActiveScope,
  SelfOnlyVaultError,
  switchActiveEntity,
} from "@/lib/entities/vault";
import {
  executePrivateVerifiedTurn,
  type WriterContextPayload,
} from "@/lib/turn/executor";
import { handleAtumBotUpdate } from "@/lib/turn/atum-adapters";

describe("P1.1 Contract Fixtures — Link Authority & Self-Only Entity Isolation (F1.1-01..08)", () => {
  let repo: MemoryNobitaxRepository;

  beforeEach(() => {
    repo = resetRepository();
  });

  it("F1.1-01: first match for an unlinked Atum member is discovery only — no vault data, no entity names, no session, no link", async () => {
    const { account } = await devLoginWithEmail(
      { email: "cafe.owner@example.vn", displayName: "Minh" },
      repo,
    );
    await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "hkd",
        customName: "HKD Tiệm Cà Phê Mây",
        taxYear: 2026,
      },
      repo,
    );

    const match = await matchAtumMember(
      {
        atumMemberId: "atum_member_9001",
        candidateEmail: "cafe.owner@example.vn",
      },
      repo,
    );

    expect(match.matched).toBe(true);
    expect(match.linked).toBe(false);
    expect(match.connectCard.title).toBe("Kết nối Nobitax với Atum");
    expect(match.connectCard.connectPath).toContain("/atum/lien-ket?claim=");

    // Must leak ZERO entity names or vault info
    const serialized = JSON.stringify(match);
    expect(serialized).not.toContain("Tiệm Cà Phê Mây");
    expect(serialized).not.toContain(account.id);

    // Must NOT create any active link
    expect(await repo.findActiveAtumLinkByMember("atum_member_9001")).toBeNull();
    expect(await repo.findActiveAtumLinkByAccount(account.id)).toBeNull();
  });

  it("F1.1-02: link attempt without local-account choice OR without lifecycle acknowledgement creates no live link", async () => {
    const { account } = await devLoginWithEmail(
      { email: "an@example.vn", displayName: "An" },
      repo,
    );
    const match = await matchAtumMember({ atumMemberId: "atum_mem_2" }, repo);

    // 1. Refuse explicit choice = false
    const refusedAuth = await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: account.id,
        confirmLocalAccount: false,
      },
      repo,
    );
    expect(refusedAuth.ok).toBe(false);
    expect(await repo.findActiveAtumLinkByAccount(account.id)).toBeNull();

    // 2. Redeem before authorization fails
    const prematureRedeem = await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_premature",
        lifecycleAcknowledged: true,
      },
      repo,
    );
    expect(prematureRedeem.ok).toBe(false);
    expect(await repo.findActiveAtumLinkByAccount(account.id)).toBeNull();

    // 3. Authorize explicitly, but redeem WITHOUT lifecycle acknowledgement -> fails
    const okAuth = await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    expect(okAuth.ok).toBe(true);

    const unackedRedeem = await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_unacked",
        lifecycleAcknowledged: false,
      },
      repo,
    );
    expect(unackedRedeem.ok).toBe(false);
    expect(await repo.findActiveAtumLinkByAccount(account.id)).toBeNull();

    // 4. Redeem WITH lifecycle acknowledgement activates the link and distinct bindings
    const finalRedeem = await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_acked",
        lifecycleAcknowledged: true,
        botPersonId: 888101,
        specialistSubject: "spec_sub_888101",
      },
      repo,
    );
    expect(finalRedeem.ok).toBe(true);
    if (finalRedeem.ok) {
      expect(finalRedeem.link.status).toBe("active");
      expect(finalRedeem.link.linkEpoch).toBe(1);
      expect(finalRedeem.link.bindingRevision).toBe(1);
    }
    expect((await repo.findBotBinding(888101))?.accountId).toBe(account.id);
    expect((await repo.findSpecialistSubject("spec_sub_888101"))?.accountId).toBe(
      account.id,
    );
  });

  it("F1.1-03: reply saved, then Atum link withdrawn before delivery -> nothing delivered; reply stays with account", async () => {
    const { account } = await devLoginWithEmail(
      { email: "withdraw@example.vn", displayName: "Linh" },
      repo,
    );
    await recordBaselineConsent(
      {
        accountId: account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await createSelfTaxEntity(
      { accountId: account.id, entityType: "hkd", customName: "HKD Linh" },
      repo,
    );

    const match = await matchAtumMember({ atumMemberId: "atum_mem_3" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    const redeemed = await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_3",
        lifecycleAcknowledged: true,
        botPersonId: 777003,
      },
      repo,
    );
    expect(redeemed.ok).toBe(true);

    const turnResult = await executePrivateVerifiedTurn(
      {
        accountId: account.id,
        requestKey: "req_f1_1_03",
        userText: "Mức doanh thu miễn thuế HKD 2026 là bao nhiêu?",
        surface: "atum_bot",
        atumLinkEpoch: 1,
        atumBindingRevision: 1,
        targetChatId: 777003,
        hooks: {
          // Withdraw link right before delivery commit!
          onBeforeDelivery: async () => {
            await withdrawAtumAccountLink(
              { accountId: account.id, reason: "user_unlinked_mid_turn" },
              repo,
            );
          },
        },
      },
      repo,
    );

    expect(turnResult.kind).toBe("completed");
    if (turnResult.kind === "completed") {
      expect(turnResult.deliveredToSurface).toBe(false);
      expect(turnResult.deliveryBlockedReason).toBe("stale_link_epoch");
      // Reply still persisted safely with the account
      const saved = await repo.findTurnById(turnResult.turnId);
      expect(saved?.canonicalReplyText).toBe(turnResult.text);
      const outbox = await repo.listOutboxDeliveries(account.id);
      expect(outbox[0]?.status).toBe("blocked_stale_epoch");
    }
  });

  it("F1.1-04: queued Bot answer waits on typing while link epoch changes -> not delivered; replay under new epoch refused", async () => {
    const { account } = await devLoginWithEmail(
      { email: "epoch@example.vn", displayName: "Huy" },
      repo,
    );
    await recordBaselineConsent(
      {
        accountId: account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await createSelfTaxEntity(
      { accountId: account.id, entityType: "hkd", customName: "HKD Huy" },
      repo,
    );

    const match = await matchAtumMember({ atumMemberId: "atum_mem_4" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_4a",
        lifecycleAcknowledged: true,
        botPersonId: 555004,
      },
      repo,
    );

    let sentMessageCalled = false;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/sendMessage")) {
        sentMessageCalled = true;
      }
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const botResult = await handleAtumBotUpdate(
      {
        update_id: 101,
        message: {
          message_id: 4001,
          from: { id: 555004, is_bot: false },
          chat: { id: 555004, type: "private" },
          text: "Kiểm tra hạn nộp tờ khai HKD",
        },
      },
      {
        repo,
        botToken: "test_token_4",
        fetchImpl: mockFetch,
        hooks: {
          // Simulate link epoch changing while typing / waiting
          onBeforeDelivery: async () => {
            await withdrawAtumAccountLink({ accountId: account.id }, repo);
            const m2 = await matchAtumMember(
              { atumMemberId: "atum_mem_4" },
              repo,
            );
            await authorizeAtumLink(
              {
                claimToken: m2.claimToken,
                accountId: account.id,
                confirmLocalAccount: true,
              },
              repo,
            );
            await redeemAtumLinkClaim(
              {
                claimToken: m2.claimToken,
                eventId: "evt_4b",
                lifecycleAcknowledged: true,
                botPersonId: 555004,
              },
              repo,
            );
          },
        },
      },
    );

    expect(botResult.action).toBe("delivery_blocked_stale_epoch");
    expect(sentMessageCalled).toBe(false);

    // Attempt replay of the same requestKey under the new link epoch -> MUST be refused!
    const replayAttempt = await executePrivateVerifiedTurn(
      {
        accountId: account.id,
        requestKey: "atum_bot:555004:4001",
        userText: "Kiểm tra hạn nộp tờ khai HKD",
        surface: "atum_bot",
        atumLinkEpoch: 3, // new epoch after withdraw (2) + relink (3)
      },
      repo,
    );
    expect(replayAttempt.kind).toBe("refused");
    if (replayAttempt.kind === "refused") {
      expect(replayAttempt.code).toBe("stale_link_epoch");
    }
  });

  it("F1.1-05: HKD context with discussed amount -> switch to salary entity -> 'use that same amount' -> Nobi asks again; outbound request has zero HKD figure", async () => {
    const { account } = await devLoginWithEmail(
      { email: "switch@example.vn", displayName: "Mai" },
      repo,
    );
    await recordBaselineConsent(
      {
        accountId: account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );

    const { entity: hkdEntity } = await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "hkd",
        customName: "HKD Tiệm Cà Phê Mây",
        activate: true,
      },
      repo,
    );
    const { entity: salaryEntity } = await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "salaried",
        customName: "Cá nhân — Lương công ty",
        activate: false,
      },
      repo,
    );

    // Discuss HKD revenue in HKD context
    const turn1 = await executePrivateVerifiedTurn(
      {
        accountId: account.id,
        requestKey: "req_hkd_1",
        userText: "Doanh thu HKD của mình năm nay là 1.850.000.000đ",
        surface: "web",
      },
      repo,
    );
    expect(turn1.kind).toBe("completed");
    expect(hkdEntity.isActive).toBe(true);

    // Switch active entity via authenticated host picker -> starts fresh context!
    const switched = await switchActiveEntity(account.id, salaryEntity.id, repo);
    expect(switched.entity.id).toBe(salaryEntity.id);
    expect(switched.entity.isActive).toBe(true);

    let capturedOutbound: WriterContextPayload | undefined;
    const turn2 = await executePrivateVerifiedTurn(
      {
        accountId: account.id,
        requestKey: "req_sal_1",
        userText: "Tính thuế lương dùng số tiền đó (use that same amount)",
        surface: "web",
        hooks: {
          onOutboundPayload(payload) {
            capturedOutbound = payload;
          },
        },
      },
      repo,
    );

    expect(turn2.kind).toBe("completed");
    expect(capturedOutbound).toBeDefined();
    expect(capturedOutbound!.history).toHaveLength(0);
    expect(JSON.stringify(capturedOutbound)).not.toContain("1.850.000.000");
    expect(JSON.stringify(capturedOutbound)).not.toContain("Tiệm Cà Phê Mây");
    if (turn2.kind === "completed") {
      expect(turn2.text).toContain("không mang theo số liệu từ hồ sơ trước");
    }
  });

  it("F1.1-06: confirm button issued under entity A or older evidence revision is refused after switch or upload", async () => {
    const { account } = await devLoginWithEmail(
      { email: "stalebtn@example.vn", displayName: "Khanh" },
      repo,
    );
    const { entity: entityA } = await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "hkd",
        customName: "HKD Shop A",
        activate: true,
      },
      repo,
    );
    const { entity: entityB } = await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "salaried",
        customName: "Lương B",
        activate: false,
      },
      repo,
    );

    const item = await repo.upsertChecklistItem({
      id: "chk_1",
      accountId: account.id,
      taxpayerKey: entityA.taxpayerKey,
      entityId: entityA.id,
      taxPeriod: "2026",
      sku: "risk_audit",
      obligation: "R06",
      sourceKey: "shopee",
      periodKey: "2026-Q1",
      state: "needs_confirmation",
      zeroEligible: false,
      detail: "Cần xác nhận tổng tiền [?]",
      guideId: "shopee",
      evidenceRevision: 1,
      confirmedValue: null,
      updatedAt: new Date().toISOString(),
    });

    // 1. Newer upload bumps evidence_revision from 1 -> 2
    await repo.bumpEntityEvidenceRevision(account.id, entityA.id);
    const staleRevRes = await confirmChecklistItemAction(
      {
        accountId: account.id,
        expectedEntityId: entityA.id,
        expectedEvidenceRevision: 1,
        itemId: item.id,
        confirmedValue: { amount: 1250000 },
      },
      repo,
    );
    expect(staleRevRes.ok).toBe(false);
    if (!staleRevRes.ok) {
      expect(staleRevRes.code).toBe("stale_scope_or_revision");
    }

    // 2. Switch to entity B -> button issued under entity A (even at rev 2) is refused
    await switchActiveEntity(account.id, entityB.id, repo);
    const staleEntityRes = await confirmChecklistItemAction(
      {
        accountId: account.id,
        expectedEntityId: entityA.id,
        expectedEvidenceRevision: 2,
        itemId: item.id,
        confirmedValue: { amount: 1250000 },
      },
      repo,
    );
    expect(staleEntityRes.ok).toBe(false);
    if (!staleEntityRes.ok) {
      expect(staleEntityRes.code).toBe("stale_scope_or_revision");
    }

    // Confirm nothing was mutated
    const unchanged = (await repo.listChecklistItems(account.id, entityA.id))[0];
    expect(unchanged.state).toBe("needs_confirmation");
    expect(unchanged.confirmedValue).toBeNull();
  });

  it("F1.1-07: document_id of entity B referenced inside entity A's scope returns not_found + audit event", async () => {
    const { account } = await devLoginWithEmail(
      { email: "cross@example.vn", displayName: "Tuan" },
      repo,
    );
    const { entity: entityA } = await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "hkd",
        customName: "HKD A",
        activate: true,
      },
      repo,
    );
    const { entity: entityB } = await createSelfTaxEntity(
      {
        accountId: account.id,
        entityType: "rental",
        customName: "Nhà cho thuê B",
        activate: false,
      },
      repo,
    );

    const docB = await repo.createVaultDocument({
      id: "doc_entity_b_secret",
      accountId: account.id,
      taxpayerKey: entityB.taxpayerKey,
      entityId: entityB.id,
      taxPeriod: "2026",
      evidenceRevision: 1,
      storageKey: `vault/${account.id}/${entityB.id}/doc_entity_b_secret`,
      originalFilename: "hop_dong_thue_nha.pdf",
      mimeType: "application/pdf",
      sizeBytes: 4096,
      sha256: "abc",
      status: "uploaded",
      consentReceiptId: "rcpt_1",
      extractedTextPresent: false,
      frozenInReport: false,
      purgeAfter: null,
      purgedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const crossLookup = await resolveDocumentInActiveScope(
      entityA,
      docB.id,
      repo,
    );
    expect(crossLookup).toBeNull();

    const audits = await repo.listAuditLogs(account.id);
    expect(
      audits.some((a) => a.eventType === "cross_scope_reference_blocked"),
    ).toBe(true);
  });

  it("F1.1-08: creating a spouse/relative entity is refused in v1; schema constraint enforces self-only and taxpayer keys never blend", async () => {
    const { account } = await devLoginWithEmail(
      { email: "selfonly@example.vn", displayName: "Nam" },
      repo,
    );

    await expect(
      createSelfTaxEntity(
        {
          accountId: account.id,
          relationship: "spouse",
          entityType: "hkd",
          customName: "HKD của vợ",
        },
        repo,
      ),
    ).rejects.toBeInstanceOf(SelfOnlyVaultError);

    await expect(
      createSelfTaxEntity(
        {
          accountId: account.id,
          relationship: "relative",
          entityType: "salaried",
          customName: "Lương người thân",
        },
        repo,
      ),
    ).rejects.toBeInstanceOf(SelfOnlyVaultError);

    // Direct schema-level check constraint rejects non-self relationship with SQLSTATE 23514
    await expect(
      repo.createTaxPersonRaw({
        taxpayerKey: "tp_spouse_999",
        accountId: account.id,
        relationship: "spouse",
        displayLabel: "Spouse",
      }),
    ).rejects.toBeInstanceOf(CheckConstraintError);

    // Two different accounts have distinct taxpayer keys even though both have relationship="self"
    const { account: account2 } = await devLoginWithEmail(
      { email: "other@example.vn", displayName: "Hoa" },
      repo,
    );
    const { entity: e1 } = await createSelfTaxEntity(
      { accountId: account.id, entityType: "hkd", customName: "Shop Nam" },
      repo,
    );
    const { entity: e2 } = await createSelfTaxEntity(
      { accountId: account2.id, entityType: "hkd", customName: "Shop Hoa" },
      repo,
    );
    expect(e1.taxpayerKey).not.toBe(e2.taxpayerKey);
  });
});
