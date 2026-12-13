import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as chatPost } from "@/app/api/chat/route";
import { POST as checklistPost } from "@/app/api/checklist/route";
import { GET as catalogGet } from "@/app/api/commerce/catalog/route";
import { POST as checkoutPost } from "@/app/api/commerce/checkout/route";
import { POST as devConfirmPost } from "@/app/api/commerce/dev-confirm/route";
import { POST as payosWebhookPost } from "@/app/api/commerce/payos-webhook/route";
import { GET as deliverableDetailGet } from "@/app/api/deliverables/[id]/route";
import { POST as deliverableDownloadPost } from "@/app/api/deliverables/[id]/download/route";
import { GET as deliverablesListGet, POST as deliverablesResumePost } from "@/app/api/deliverables/route";
import { GET as riskAuditGet } from "@/app/api/risk/audit/route";
import { devLoginWithEmail } from "@/lib/auth/session";
import {
  computePayosWebhookSignature,
  findEntitlementByPurchaseId,
  getAccountPaidBalance,
  listAccountPurchases,
  resetCommerceStore,
  resetMessageLedger,
} from "@/lib/commerce";
import {
  recordBaselineConsent,
  recordScopedDocumentConsent,
} from "@/lib/consent/service";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import {
  admitAndExecuteDeliverableRun,
  getExternalCallIntent,
  renderDeliverableWithWorker,
  resetDeliverablesStore,
  WORKER_SIGNATURE_HEADER,
  WORKER_TIMESTAMP_HEADER,
} from "@/lib/deliverables";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import { resetNobiState } from "@/lib/nobi";
import { LocalFsStorageAdapter, setStorageAdapter } from "@/lib/storage";

function authedRequest(url: string, token: string, body?: unknown, method = "POST") {
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Slices B3.1 + B4.1 — Commerce (`@anka-ventures/expert-commerce`), PayOS, Pre-Pay Intake Gate & Durable Deliverables (`@anka-ventures/expert-workflows`) [F1.5-06..12]", () => {
  let repo: MemoryNobitaxRepository;
  let accountId: string;
  let rawToken: string;
  let hkdEntityId: string;
  let tempVaultDir: string;

  beforeEach(async () => {
    repo = resetRepository();
    resetNobiState();
    resetCommerceStore();
    resetMessageLedger();
    resetDeliverablesStore();
    process.env.NOBITAX_OFFLINE_MODE = "1";
    process.env.NOBITAX_DEV_PAYOS_MOCK = "1";
    delete process.env.NOBITAX_WORKER_URL;

    tempVaultDir = mkdtempSync(path.join(tmpdir(), "nobitax-deliverables-test-"));
    setStorageAdapter(
      new LocalFsStorageAdapter({
        rootDir: tempVaultDir,
        hmacSecret: "test-storage-secret",
      }),
    );

    const login = await devLoginWithEmail(
      { email: "commerce.tester@example.vn", displayName: "Thu Ha" },
      repo,
    );
    accountId = login.account.id;
    rawToken = login.rawToken;

    await recordBaselineConsent(
      {
        accountId,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await recordScopedDocumentConsent(
      {
        accountId,
        locale: "vi",
        surface: "web",
        action: "grant",
      },
      repo,
    );

    const { entity } = await createSelfTaxEntity(
      {
        accountId,
        entityType: "hkd",
        customName: "HKD Shop Thu Ha",
        softwareStack: ["bank"],
        taxYear: 2026,
        activate: true,
      },
      repo,
    );
    hkdEntityId = entity.id;
  });

  afterEach(() => {
    rmSync(tempVaultDir, { recursive: true, force: true });
  });

  async function completeBankCsvForEntity(entityId: string, perQuarterAmount = 250_000_000) {
    const csvText = [
      "Ngay giao dich,Noi dung chuyen khoan,Phat sinh Co",
      `2026-02-10,THANH TOAN DON HANG POS,${perQuarterAmount}`,
      `2026-05-12,THANH TOAN DON HANG POS,${perQuarterAmount}`,
      `2026-08-15,THANH TOAN DON HANG POS,${perQuarterAmount}`,
      `2026-11-18,THANH TOAN DON HANG POS,${perQuarterAmount}`,
    ].join("\n");
    const res = await checklistPost(
      authedRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "parse_uploaded_doc",
        entityId,
        sourceKind: "bank_statement",
        csvText,
      }),
    );
    expect(res.status).toBe(200);
    return res.json();
  }

  it("exposes `tax_rescue` (590k) in /api/commerce/catalog and enforces pre-pay evidence completeness gate before checkout", async () => {
    const catRes = await catalogGet(
      authedRequest("http://localhost:3000/api/commerce/catalog", rawToken, undefined, "GET"),
    );
    expect(catRes.status).toBe(200);
    const catJson = (await catRes.json()) as {
      items: Array<{ sku: string; eligible: boolean; checkoutAllowed: boolean; basePriceVnd: number }>;
    };
    const rescueItem = catJson.items.find((i) => i.sku === "tax_rescue");
    expect(rescueItem).toBeDefined();
    expect(rescueItem?.basePriceVnd).toBe(590_000);
    expect(rescueItem?.eligible).toBe(true);
    expect(rescueItem?.checkoutAllowed).toBe(false);

    const chkRes = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "tax_rescue",
        entityId: hkdEntityId,
      }),
    );
    expect(chkRes.status).toBe(422);
    const chkJson = (await chkRes.json()) as { error: string };
    expect(chkJson.error).toBe("evidence_incomplete");
    expect(listAccountPurchases(accountId)).toHaveLength(0);
  });

  it("F1.5-09: incomplete intake blocks risk_audit checkout with 422 evidence_incomplete (zero purchase row); completing intake enables checkout", async () => {
    // 1. Catalog shows eligible=true, checkoutAllowed=false + locked intake-gate text
    const catBefore = await (
      await catalogGet(
        authedRequest("http://localhost:3000/api/commerce/catalog", rawToken, undefined, "GET"),
      )
    ).json();
    const riskItem = catBefore.items.find((i: { sku: string }) => i.sku === "risk_audit");
    expect(riskItem.eligible).toBe(true);
    expect(riskItem.checkoutAllowed).toBe(false);
    expect(riskItem.blockReasonCode).toBe("evidence_incomplete");
    expect(riskItem.intakeGateMessage).toContain("chưa ra được bộ hồ sơ hoàn chỉnh");

    // 2. Direct/forged checkout attempt refused with 422 evidence_incomplete & ZERO purchase created
    const forged = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "risk_audit",
        entityId: hkdEntityId,
      }),
    );
    expect(forged.status).toBe(422);
    const forgedJson = (await forged.json()) as { error: string };
    expect(forgedJson.error).toBe("evidence_incomplete");
    expect(listAccountPurchases(accountId)).toHaveLength(0);

    // 3. Complete all 4 quarters -> checkout succeeds!
    await completeBankCsvForEntity(hkdEntityId, 300_000_000);
    const okCheckout = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "risk_audit",
        entityId: hkdEntityId,
      }),
    );
    expect(okCheckout.status).toBe(200);
    const okJson = (await okCheckout.json()) as { purchase: { amountVnd: number; sku: string } };
    expect(okJson.purchase.sku).toBe("risk_audit");
    expect(okJson.purchase.amountVnd).toBe(190_000);
  });

  it("F1.5-08: refuses filing_pack for profit-method HKD and unclassified freelancer with reason codes", async () => {
    await completeBankCsvForEntity(hkdEntityId, 300_000_000);

    // Switch HKD to profit method -> filing_pack refused with unsupported_method
    await checklistPost(
      authedRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "set_classification",
        entityId: hkdEntityId,
        hkdMethod: "profit",
      }),
    );
    const profitRes = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "filing_pack",
        entityId: hkdEntityId,
      }),
    );
    expect(profitRes.status).toBe(422);
    expect((await profitRes.json()).error).toBe("unsupported_method");

    // Create unclassified freelancer -> filing_pack refused with needs_classification
    const { entity: fl } = await createSelfTaxEntity(
      {
        accountId,
        entityType: "freelancer",
        customName: "Freelancer Design",
        softwareStack: ["bank"],
        taxYear: 2026,
      },
      repo,
    );
    await completeBankCsvForEntity(fl.id, 100_000_000);
    const flRes = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "filing_pack",
        entityId: fl.id,
      }),
    );
    expect(flRes.status).toBe(422);
    expect((await flRes.json()).error).toBe("needs_classification");
    expect(listAccountPurchases(accountId)).toHaveLength(0);
  });

  it("F1.5-06: two self-owned HKD shops aggregate person-year revenue; a gap in shop 2 blocks shop 1 completeness & checkout", async () => {
    await completeBankCsvForEntity(hkdEntityId, 150_000_000); // Shop 1 = 600M

    // Create Shop 2 (incomplete!)
    const { entity: shop2 } = await createSelfTaxEntity(
      {
        accountId,
        entityType: "hkd",
        customName: "HKD Shop 2 Online",
        softwareStack: ["bank"],
        taxYear: 2026,
      },
      repo,
    );

    // Shop 1 is now blocked by incomplete sibling Shop 2!
    const blockedRes = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "risk_audit",
        entityId: hkdEntityId,
      }),
    );
    expect(blockedRes.status).toBe(422);
    const blockedJson = (await blockedRes.json()) as {
      error: string;
      missingSummaryList: string[];
    };
    expect(blockedJson.error).toBe("evidence_incomplete");
    expect(blockedJson.missingSummaryList.join(" ")).toContain("HKD Shop 2 Online");

    // Complete Shop 2 (600M; total person-year = 1.2B > 1B) -> Shop 1 checkout now succeeds!
    await completeBankCsvForEntity(shop2.id, 150_000_000);
    const unblockedRes = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "risk_audit",
        entityId: hkdEntityId,
      }),
    );
    expect(unblockedRes.status).toBe(200);
  });

  it("Moon pricing-v2 first-time discount: msg_pack_unlock_mini (70k) does NOT burn 70k first-time offer on msg_pack_s; buying msg_pack_s moves repeat price to 150k and unlocks /api/chat", async () => {
    // Exhaust all 5 free starter messages first
    for (let i = 1; i <= 5; i += 1) {
      const r = await chatPost(
        authedRequest("http://localhost:3000/api/chat", rawToken, {
          message: `Hỏi thuế hộ kinh doanh câu ${i}`,
          requestKey: `exhaust_starter_${i}`,
        }),
      );
      expect(r.status).toBe(200);
    }
    const sixthRefused = await chatPost(
      authedRequest("http://localhost:3000/api/chat", rawToken, {
        message: "Câu thứ 6 khi hết lượt khởi đầu",
        requestKey: "exhaust_starter_6",
      }),
    );
    expect(sixthRefused.status).toBe(402);

    // 1. Buy msg_pack_unlock_mini (70k -> 20 msgs)
    const miniChk = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "msg_pack_unlock_mini",
        }),
      )
    ).json();
    expect(miniChk.purchase.amountVnd).toBe(70_000);

    const miniPaid = await (
      await devConfirmPost(
        authedRequest("http://localhost:3000/api/commerce/dev-confirm", rawToken, {
          purchaseId: miniChk.purchase.id,
        }),
      )
    ).json();
    expect(miniPaid.bonusMessagesGranted).toBe(20);

    // Chat is immediately unlocked with paid messages!
    const unlockedChat = await chatPost(
      authedRequest("http://localhost:3000/api/chat", rawToken, {
        message: "Câu thứ 6 sau khi mở khóa gói mini",
        requestKey: "after_mini_unlock_6",
      }),
    );
    expect(unlockedChat.status).toBe(200);
    const unlockedJson = (await unlockedChat.json()) as { paidRemaining: number };
    expect(unlockedJson.paidRemaining).toBe(19);

    // 2. First-time discount on msg_pack_s (70k, -53% Lần đầu) MUST still be intact!
    const catAfterMini = await (
      await catalogGet(
        authedRequest("http://localhost:3000/api/commerce/catalog", rawToken, undefined, "GET"),
      )
    ).json();
    const packSBefore = catAfterMini.items.find((i: { sku: string }) => i.sku === "msg_pack_s");
    expect(packSBefore.finalPriceVnd).toBe(70_000);
    expect(packSBefore.firstTimeApplied).toBe(true);
    expect(packSBefore.discountBadge).toBe("-53% Lần đầu");

    // 3. Buy msg_pack_s at 70k -> repeat price becomes 150k!
    const sChk = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "msg_pack_s",
        }),
      )
    ).json();
    expect(sChk.purchase.amountVnd).toBe(70_000);
    await devConfirmPost(
      authedRequest("http://localhost:3000/api/commerce/dev-confirm", rawToken, {
        purchaseId: sChk.purchase.id,
      }),
    );

    const catAfterPackS = await (
      await catalogGet(
        authedRequest("http://localhost:3000/api/commerce/catalog", rawToken, undefined, "GET"),
      )
    ).json();
    const packSAfter = catAfterPackS.items.find((i: { sku: string }) => i.sku === "msg_pack_s");
    expect(packSAfter.finalPriceVnd).toBe(150_000);
    expect(packSAfter.firstTimeApplied).toBe(false);
  });

  it("F1.5-10 + Durable Workflow + LocalFsStorageAdapter + Pre-Export Confirmation + /api/risk/audit end-to-end", async () => {
    await completeBankCsvForEntity(hkdEntityId, 300_000_000);

    const chk = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "risk_audit",
          entityId: hkdEntityId,
        }),
      )
    ).json();
    expect(chk.ok).toBe(true);

    // Invalid HMAC webhook -> 401
    const badWebhook = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          data: { orderCode: chk.purchase.payosOrderCode, amount: chk.purchase.amountVnd },
          signature: "0".repeat(64),
        }),
      }),
    );
    expect(badWebhook.status).toBe(401);

    // Valid HMAC webhook -> pays purchase, grants +20 bonus messages ONCE, executes 4-stage durable workflow!
    const webhookData = {
      orderCode: chk.purchase.payosOrderCode,
      amount: chk.purchase.amountVnd,
      description: chk.purchase.payosTransferNote,
    };
    const validSig = computePayosWebhookSignature(webhookData);

    const hook1 = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "00", data: webhookData, signature: validSig }),
      }),
    );
    expect(hook1.status).toBe(200);
    const hook1Json = (await hook1.json()) as {
      bonusMessagesGranted: number;
      deliverableRunId: string;
      replayed: boolean;
    };
    expect(hook1Json.bonusMessagesGranted).toBe(20);
    expect(hook1Json.deliverableRunId).toMatch(/^run_/);
    expect(hook1Json.replayed).toBe(false);

    // Duplicated webhook (F1.5-10) -> replayed, ZERO double bonus grant!
    const hook2 = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "00", data: webhookData, signature: validSig }),
      }),
    );
    expect(hook2.status).toBe(200);
    const hook2Json = (await hook2.json()) as { replayed: boolean };
    expect(hook2Json.replayed).toBe(true);
    expect(getAccountPaidBalance(accountId).packAndBonusRemaining).toBe(20);

    // Deliverable run is ready with 4 stages completed & artifacts stored in LocalFsStorageAdapter
    const detailRes = await deliverableDetailGet(
      authedRequest(
        `http://localhost:3000/api/deliverables/${hook1Json.deliverableRunId}`,
        rawToken,
        undefined,
        "GET",
      ),
      { params: Promise.resolve({ id: hook1Json.deliverableRunId }) },
    );
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      run: {
        status: string;
        stageLabelsCompleted: string[];
        artifacts: Array<{ kind: string; filename: string }>;
      };
    };
    expect(detailJson.run.status).toBe("ready");
    expect(detailJson.run.stageLabelsCompleted).toHaveLength(4);
    expect(detailJson.run.artifacts.some((a) => a.kind === "risk_audit_html")).toBe(true);
    expect(detailJson.run.artifacts.some((a) => a.kind === "tax_calendar_ics")).toBe(true);

    // /api/risk/audit now serves the frozen 14-rule scorecard!
    const auditRes = await riskAuditGet(
      authedRequest("http://localhost:3000/api/risk/audit", rawToken, undefined, "GET"),
    );
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as {
      hasAudit: boolean;
      audit: { categories: Array<{ id: string }> };
    };
    expect(auditJson.hasAudit).toBe(true);
    expect(auditJson.audit.categories).toHaveLength(14);

    // Pre-export confirmation gate: unticked checkbox -> 422 pre_export_confirmation_required
    const deniedDl = await deliverableDownloadPost(
      authedRequest(
        `http://localhost:3000/api/deliverables/${hook1Json.deliverableRunId}/download`,
        rawToken,
        { kind: "risk_audit_html", confirmedDraftDisclaimer: false },
      ),
      { params: Promise.resolve({ id: hook1Json.deliverableRunId }) },
    );
    expect(deniedDl.status).toBe(422);
    expect((await deniedDl.json()).error).toBe("pre_export_confirmation_required");

    // Pre-export confirmation ticked -> streams watermarked HTML bytes + pre-export receipt!
    const okDl = await deliverableDownloadPost(
      authedRequest(
        `http://localhost:3000/api/deliverables/${hook1Json.deliverableRunId}/download`,
        rawToken,
        { kind: "risk_audit_html", confirmedDraftDisclaimer: true },
      ),
      { params: Promise.resolve({ id: hook1Json.deliverableRunId }) },
    );
    expect(okDl.status).toBe(200);
    expect(okDl.headers.get("X-Nobitax-PreExport-Receipt")).toMatch(/^exp_/);
    const htmlBody = await okDl.text();
    expect(htmlBody).toContain("BẢN NHÁP THAM KHẢO — NOBITAX");
    expect(htmlBody).toContain("R01");
    expect(htmlBody).toContain("R14");

    // Also download .ics calendar
    const icsDl = await deliverableDownloadPost(
      authedRequest(
        `http://localhost:3000/api/deliverables/${hook1Json.deliverableRunId}/download`,
        rawToken,
        { kind: "tax_calendar_ics", confirmedDraftDisclaimer: true },
      ),
      { params: Promise.resolve({ id: hook1Json.deliverableRunId }) },
    );
    expect(icsDl.status).toBe(200);
    expect(await icsDl.text()).toContain("BEGIN:VCALENDAR");
  });

  it("F1.5-12: evidence invalidated after checkout before webhook -> entitlement held_for_evidence, bonus granted ONCE, restoring evidence admits run without double bonus", async () => {
    await completeBankCsvForEntity(hkdEntityId, 300_000_000);

    const chk = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "risk_audit",
          entityId: hkdEntityId,
        }),
      )
    ).json();

    // Evidence changes between checkout and payment webhook: an unconfirmed blurry [?] field arrives!
    const ocr = await (
      await checklistPost(
        authedRequest("http://localhost:3000/api/checklist", rawToken, {
          action: "parse_uploaded_doc",
          entityId: hkdEntityId,
          sourceKind: "ocr_photo",
          blurryFieldCandidates: [
            {
              fieldId: "bf_post_checkout",
              label: "Số tiền hóa đơn mới",
              candidateValues: [5_000_000, 5_500_000],
            },
          ],
        }),
      )
    ).json();
    expect(ocr.complete).toBe(false);

    // Payment webhook arrives -> entitlement held_for_evidence, bonus granted ONCE, NO run admitted yet!
    const webhookData = {
      orderCode: chk.purchase.payosOrderCode,
      amount: chk.purchase.amountVnd,
    };
    const sig = computePayosWebhookSignature(webhookData);
    const paidRes = await (
      await payosWebhookPost(
        new Request("http://localhost:3000/api/commerce/payos-webhook", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: "00", data: webhookData, signature: sig }),
        }),
      )
    ).json();

    expect(paidRes.heldForEvidence).toBe(true);
    expect(paidRes.deliverableRunId).toBeNull();
    expect(paidRes.bonusMessagesGranted).toBe(20);
    expect(paidRes.entitlement.status).toBe("held_for_evidence");
    expect(paidRes.entitlement.holdMessage).toContain("vẫn được giữ nguyên");

    // Restore completeness by confirming the blurry field
    await checklistPost(
      authedRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "confirm_blurry_field",
        entityId: hkdEntityId,
        expectedEvidenceRevision: ocr.evidenceRevision,
        fieldId: "bf_post_checkout",
        confirmedValue: 5_000_000,
      }),
    );

    // Resume held entitlement -> admits & completes durable run WITHOUT granting bonus messages twice!
    const resumed = await deliverablesResumePost(
      authedRequest("http://localhost:3000/api/deliverables", rawToken, {
        action: "resume_held",
        purchaseId: chk.purchase.id,
      }),
    );
    expect(resumed.status).toBe(200);
    const resumedJson = (await resumed.json()) as { deliverableRunId: string };
    expect(resumedJson.deliverableRunId).toMatch(/^run_/);
    expect(getAccountPaidBalance(accountId).packAndBonusRemaining).toBe(20);

    const listRes = await (
      await deliverablesListGet(
        authedRequest("http://localhost:3000/api/deliverables", rawToken, undefined, "GET"),
      )
    ).json();
    expect(listRes.runs.some((r: { id: string; status: string }) => r.id === resumedJson.deliverableRunId && r.status === "ready")).toBe(true);
  });

  it("F1.5-11 + Worker HMAC signing: crash during interpret without acknowledgement reconciles to operator queue (no auto-retry) & worker client sends HMAC-SHA256 headers", async () => {
    await completeBankCsvForEntity(hkdEntityId, 300_000_000);

    const chk = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "risk_audit",
          entityId: hkdEntityId,
        }),
      )
    ).json();

    // Mark paid manually via dev-confirm without running deliverable by using direct workflow test
    await devConfirmPost(
      authedRequest("http://localhost:3000/api/commerce/dev-confirm", rawToken, {
        purchaseId: chk.purchase.id,
      }),
    );
    const ent = findEntitlementByPurchaseId(chk.purchase.id)!;

    // Simulate a fresh run crashing during `interpret` without acknowledgement
    const crashedEnt = { ...ent, id: "entl_crash_test", deliverableRunId: "run_crash_f15_11" };
    const firstAttempt = await admitAndExecuteDeliverableRun(crashedEnt, {
      repo,
      simulateUncertainPhase: "interpret",
    });
    expect(firstAttempt.workflowResult.status).toBe("uncertain");
    expect(firstAttempt.run.status).toBe("needs_operator");

    const intent = getExternalCallIntent("intent:run_crash_f15_11:interpret");
    expect(intent?.status).toBe("started");

    // Second attempt sees unacknowledged checkpoint/intent and halts cleanly instead of blindly retrying!
    const secondAttempt = await admitAndExecuteDeliverableRun(crashedEnt, { repo });
    expect(secondAttempt.workflowResult.status).toBe("uncertain");

    // Verify worker client sends proper HMAC-SHA256 headers matching `worker/security.py`
    let capturedHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          status: "ok",
          kind: "risk_audit",
          watermark: "BẢN NHÁP THAM KHẢO — NOBITAX",
          pdf_available: false,
          pdf_backend: null,
          artifacts: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const renderRes = await renderDeliverableWithWorker(
      { kind: "risk_audit", snapshot: { entity_name: "Test" } },
      {
        workerUrl: "http://127.0.0.1:3101",
        hmacSecret: "unit-test-hmac-secret",
        fetchImpl: mockFetch,
        allowOfflineFallback: false,
      },
    );
    expect(renderRes.renderedBy).toBe("python_worker");
    expect(capturedHeaders[WORKER_SIGNATURE_HEADER]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(capturedHeaders[WORKER_TIMESTAMP_HEADER]).toMatch(/^\d+$/);
  });
});
