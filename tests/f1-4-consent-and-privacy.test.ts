import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { digestNotice } from "@anka-ventures/expert-consent";
import { POST as uploadSlotPost } from "@/app/api/vault/uploads/route";
import {
  GET as privacyRequestsGet,
  POST as privacyRequestsPost,
} from "@/app/api/privacy/requests/route";
import { devLoginWithEmail } from "@/lib/auth/session";
import {
  getConsentSnapshot,
  getLocalizedNotice,
  recordBaselineConsent,
  recordScopedDocumentConsent,
  recordSingleBaselinePurposeChange,
} from "@/lib/consent/service";
import { CONSENT_NOTICE_VERSION, TERMS_VERSION } from "@/lib/copy/nobi-copy";
import {
  ConsentFenceError,
  MemoryNobitaxRepository,
  resetRepository,
} from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import {
  ALL_PRIVACY_REQUEST_STATUSES,
  buildBoundedSelfExport,
  evaluatePrivacyRequestClock,
  executeFullErasureSweep,
  openPrivacyRequest,
  purgeOriginalVaultFiles,
  transitionPrivacyRequestStatus,
} from "@/lib/privacy/rights";
import { LocalFsStorageAdapter, setStorageAdapter } from "@/lib/storage";
import { executePrivateVerifiedTurn } from "@/lib/turn/executor";

describe("P1.4 Contract Fixtures — Consent (2026-12-v4), Memory Fence & Privacy Rights (F1.4-01..03, F1.4-08, F1.4-11)", () => {
  let repo: MemoryNobitaxRepository;
  let tempVaultDir: string;
  let storage: LocalFsStorageAdapter;

  beforeEach(() => {
    repo = resetRepository();
    tempVaultDir = mkdtempSync(path.join(os.tmpdir(), "nobitax-vault-test-"));
    storage = new LocalFsStorageAdapter({
      rootDir: tempVaultDir,
      hmacSecret: "test-hmac-secret",
    });
    setStorageAdapter(storage);
  });

  afterEach(() => {
    rmSync(tempVaultDir, { recursive: true, force: true });
  });

  it("F1.4-01: baseline consent only -> law question answered; upload slot refused with scoped sheet; granting sensitive_doc_processing unlocks upload", async () => {
    const { account, rawToken } = await devLoginWithEmail(
      { email: "baseline@example.vn", displayName: "Binh" },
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
      { accountId: account.id, entityType: "hkd", customName: "HKD Binh" },
      repo,
    );

    // General law question MUST succeed without sensitive_doc_processing
    const chatRes = await executePrivateVerifiedTurn(
      {
        accountId: account.id,
        requestKey: "req_f1_4_01_law",
        userText: "Thuế suất GTGT hộ kinh doanh bán lẻ 2026 là bao nhiêu?",
        surface: "web",
      },
      repo,
    );
    expect(chatRes.kind).toBe("completed");

    // Upload slot MUST be refused with 403 scoped_document_consent_required
    const uploadReq = new Request("http://localhost:3000/api/vault/uploads", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawToken}`,
      },
      body: JSON.stringify({
        filename: "saoke_q1_2026.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 12000,
      }),
    });
    const refusedUpload = await uploadSlotPost(uploadReq);
    expect(refusedUpload.status).toBe(403);
    const refusedBody = await refusedUpload.json();
    expect(refusedBody.error).toBe("scoped_document_consent_required");
    expect(refusedBody.offerScopedSheet).toBe(true);

    // Grant scoped sensitive_doc_processing -> upload slot succeeds & HMAC token works
    await recordScopedDocumentConsent(
      {
        accountId: account.id,
        locale: "vi",
        surface: "web",
        action: "grant",
      },
      repo,
    );

    const uploadReq2 = new Request("http://localhost:3000/api/vault/uploads", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawToken}`,
      },
      body: JSON.stringify({
        filename: "saoke_q1_2026.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 12000,
      }),
    });
    const okUpload = await uploadSlotPost(uploadReq2);
    expect(okUpload.status).toBe(201);
    const okBody = await okUpload.json();
    expect(okBody.upload.token).toBeTruthy();
    expect(storage.verifySignedToken(okBody.upload.token, "upload")).not.toBeNull();
  });

  it("F1.4-02: decline at consent screen AND expired notice version -> privacy requests, withdrawal, and export STILL work", async () => {
    // Case A: Fresh account that declined / never granted baseline consent
    const { account: declinedAcc, rawToken: declinedToken } =
      await devLoginWithEmail(
        { email: "declined@example.vn", displayName: "Declined User" },
        repo,
      );

    // Chat is blocked by consent
    const blockedTurn = await executePrivateVerifiedTurn(
      {
        accountId: declinedAcc.id,
        requestKey: "req_declined",
        userText: "Xin chào",
        surface: "web",
      },
      repo,
    );
    expect(blockedTurn.kind).toBe("refused");
    if (blockedTurn.kind === "refused") {
      expect(blockedTurn.code).toBe("consent_required");
    }

    // Privacy rights endpoint STILL reachable & creates export request
    const createRes = await privacyRequestsPost(
      new Request("http://localhost:3000/api/privacy/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${declinedToken}`,
        },
        body: JSON.stringify({ requestType: "export" }),
      }),
    );
    expect(createRes.status).toBe(201);

    const listRes = await privacyRequestsGet(
      new Request("http://localhost:3000/api/privacy/requests", {
        headers: { Authorization: `Bearer ${declinedToken}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.requests).toHaveLength(1);

    // Case B: Account with expired notice version (2026-12-v3 vs active 2026-12-v4)
    const { account: expiredAcc, rawToken: expiredToken } =
      await devLoginWithEmail(
        { email: "expired@example.vn", displayName: "Expired Notice User" },
        repo,
      );
    await recordBaselineConsent(
      {
        accountId: expiredAcc.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
        memoryOptIn: true,
        noticeVersion: "2026-12-v3",
      },
      repo,
    );

    const expiredSnap = await getConsentSnapshot(
      expiredAcc.id,
      { activeNoticeVersion: CONSENT_NOTICE_VERSION },
      repo,
    );
    expect(expiredSnap.baselineGranted).toBe(false);
    expect(expiredSnap.decisions.core.state).toBe("outdated");
    expect(expiredSnap.decisions.memory.state).toBe("outdated");

    // Privacy request STILL works under expired notice
    const expiredPriv = await privacyRequestsPost(
      new Request("http://localhost:3000/api/privacy/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${expiredToken}`,
        },
        body: JSON.stringify({ requestType: "erasure" }),
      }),
    );
    expect(expiredPriv.status).toBe(201);
  });

  it("F1.4-03: VI and EN grants reproduce exact localized digests; switching locale changes neither; terms separate; MP001 memory fence works", async () => {
    const { account: accVi } = await devLoginWithEmail(
      { email: "vi.user@example.vn", displayName: "Viet" },
      repo,
    );
    const { account: accEn } = await devLoginWithEmail(
      { email: "en.user@example.com", displayName: "Alex" },
      repo,
    );

    const viGrant = await recordBaselineConsent(
      {
        accountId: accVi.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    const enGrant = await recordBaselineConsent(
      {
        accountId: accEn.id,
        locale: "en",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );

    // Distinct localized digests, each reproducible via SDK digestNotice
    expect(viGrant.notice.digest).not.toBe(enGrant.notice.digest);
    expect(await digestNotice(viGrant.notice.payloadJson)).toBe(
      viGrant.notice.digest,
    );
    expect(await digestNotice(enGrant.notice.payloadJson)).toBe(
      enGrant.notice.digest,
    );
    const viNoticeCheck = await getLocalizedNotice("baseline", "vi");
    const enNoticeCheck = await getLocalizedNotice("baseline", "en");
    expect(viGrant.notice.digest).toBe(viNoticeCheck.digest);
    expect(enGrant.notice.digest).toBe(enNoticeCheck.digest);

    // Switching display locale afterwards MUST NOT invalidate or alter accepted digests!
    const viViewedInEn = await getConsentSnapshot(
      accVi.id,
      { displayLocale: "en" },
      repo,
    );
    const enViewedInVi = await getConsentSnapshot(
      accEn.id,
      { displayLocale: "vi" },
      repo,
    );
    expect(viViewedInEn.baselineGranted).toBe(true);
    expect(enViewedInVi.baselineGranted).toBe(true);
    expect(viViewedInEn.receipts[0]?.notice.digest).toBe(viGrant.notice.digest);
    expect(enViewedInVi.receipts[0]?.notice.digest).toBe(enGrant.notice.digest);

    // terms_version recorded strictly separate from purpose receipts
    expect(viViewedInEn.latestTermsVersion).toBe(TERMS_VERSION);
    expect(
      viViewedInEn.receipts.every((r) => (r.purpose as string) !== "terms_version"),
    ).toBe(true);

    // Memory consent fence MP001: memory is OFF by default -> write blocked!
    await expect(
      repo.insertMemoryNote({
        id: "mem_1",
        accountId: accVi.id,
        slot: "software_stack",
        content: "MISA eShop",
        provenance: {},
        invalidAt: null,
        replacedBy: null,
        createdAt: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(ConsentFenceError);

    // Grant memory -> write succeeds; withdraw memory -> atomic stop_memory intent + write blocked again!
    await recordSingleBaselinePurposeChange(
      {
        accountId: accVi.id,
        purpose: "memory",
        action: "grant",
        locale: "vi",
        surface: "web",
      },
      repo,
    );
    const savedNote = await repo.insertMemoryNote({
      id: "mem_1",
      accountId: accVi.id,
      slot: "software_stack",
      content: "MISA eShop",
      provenance: {},
      invalidAt: null,
      replacedBy: null,
      createdAt: new Date().toISOString(),
    });
    expect(savedNote.content).toBe("MISA eShop");

    await recordSingleBaselinePurposeChange(
      {
        accountId: accVi.id,
        purpose: "memory",
        action: "withdraw",
        locale: "vi",
        surface: "web",
      },
      repo,
    );
    const intents = await repo.listConsentIntents(accVi.id);
    expect(intents.some((i) => i.effect === "stop_memory")).toBe(true);

    await expect(
      repo.insertMemoryNote({
        id: "mem_2",
        accountId: accVi.id,
        slot: "tax_years",
        content: "2026",
        provenance: {},
        invalidAt: null,
        replacedBy: null,
        createdAt: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(ConsentFenceError);
  });

  it("F1.4-08: privacy request sets Decree 356 clocks from receipt, supports all 5 statuses, alerts within 25% & on overdue", async () => {
    const { account } = await devLoginWithEmail(
      { email: "rights@example.vn", displayName: "Rights User" },
      repo,
    );
    // Start on Friday 2026-12-11T09:00:00Z -> +2 working days = Tuesday 2026-12-15T09:00:00Z!
    const received = new Date("2026-12-11T09:00:00.000Z");
    const req = await openPrivacyRequest(
      {
        accountId: account.id,
        requestType: "export",
        now: received,
      },
      repo,
    );

    expect(req.status).toBe("requested");
    expect(req.respondDueAt).toBe("2026-12-15T09:00:00.000Z");
    expect(req.completeDueAt).toBe("2026-12-31T09:00:00.000Z"); // +20 days

    // Third-party sweep request gets 30 days
    const thirdPartyReq = await openPrivacyRequest(
      {
        accountId: account.id,
        requestType: "erasure",
        requiresThirdPartySweep: true,
        now: received,
      },
      repo,
    );
    expect(thirdPartyReq.completeDueAt).toBe("2027-01-10T09:00:00.000Z");

    // Verify all 5 statuses are reachable
    for (const status of ALL_PRIVACY_REQUEST_STATUSES) {
      const updated = await transitionPrivacyRequestStatus(
        {
          accountId: account.id,
          requestId: req.id,
          status,
          exceptionReason:
            status === "exception" ? "manual_storage_check" : null,
        },
        repo,
      );
      expect(updated.status).toBe(status);
    }

    // Overdue / alert check on an open request past completeDueAt
    const openPastDue = await openPrivacyRequest(
      { accountId: account.id, requestType: "erasure", now: received },
      repo,
    );
    const clockOverdue = evaluatePrivacyRequestClock(
      openPastDue,
      new Date("2027-01-05T00:00:00.000Z"),
    );
    expect(clockOverdue.overdue).toBe(true);
    expect(clockOverdue.alertTriggered).toBe(true);

    // Bounded self-only export includes only this account's allowlisted records
    const exportBundle = await buildBoundedSelfExport(account.id, req.id, repo);
    expect(exportBundle.account.id).toBe(account.id);
    expect(Array.isArray(exportBundle.entities)).toBe(true);
    expect(Array.isArray(exportBundle.consentReceipts)).toBe(true);
  });

  it("F1.4-11: raw purge removes originals while keeping frozen report markers; full erasure + backup restore replays tombstones so erased account never returns", async () => {
    const { account } = await devLoginWithEmail(
      { email: "erase.me@example.vn", displayName: "Erase Me" },
      repo,
    );
    const { entity } = await createSelfTaxEntity(
      { accountId: account.id, entityType: "hkd", customName: "HKD Erase" },
      repo,
    );

    const storageKey = `vault/${account.id}/${entity.id}/doc_raw_1`;
    await storage.putObject(storageKey, new TextEncoder().encode("bank,100000"));
    expect(await storage.objectExists(storageKey)).toBe(true);

    await repo.createVaultDocument({
      id: "doc_raw_1",
      accountId: account.id,
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      taxPeriod: "2026",
      evidenceRevision: 1,
      storageKey,
      originalFilename: "saoke.csv",
      mimeType: "text/csv",
      sizeBytes: 12,
      sha256: "deadbeef",
      status: "parsed",
      consentReceiptId: "rcpt_doc",
      extractedTextPresent: true,
      frozenInReport: true,
      purgeAfter: null,
      purgedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Outcome 1: Raw purge removes original file from storage & marks doc purged, retaining frozen report count
    const purgeRes = await purgeOriginalVaultFiles(account.id, repo, storage);
    expect(purgeRes.purgedDocumentIds).toContain("doc_raw_1");
    expect(purgeRes.deletedStorageObjects).toBe(1);
    expect(purgeRes.retainedFrozenCount).toBe(1);
    expect(await storage.objectExists(storageKey)).toBe(false);

    // Outcome 3: Full erasure sweep + tombstone
    const erasureReq = await openPrivacyRequest(
      { accountId: account.id, requestType: "erasure" },
      repo,
    );
    const completedErasure = await executeFullErasureSweep(
      account.id,
      erasureReq.id,
      repo,
      storage,
    );
    expect(completedErasure.status).toBe("completed");
    expect(completedErasure.storageSweepRemaining).toBe(0);
    expect(await repo.findAccountById(account.id)).toBeNull();

    // F1.4-11: Simulate backup restore resurrecting the erased account -> tombstone replay removes it before service resumes!
    repo.__restoreAccountForTest(account);
    expect(await repo.findAccountById(account.id)).not.toBeNull();

    const replayed = await repo.replayErasureTombstones();
    expect(replayed.replayedAccountIds).toContain(account.id);
    expect(await repo.findAccountById(account.id)).toBeNull();
  });
});
