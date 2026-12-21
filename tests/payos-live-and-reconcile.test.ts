import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as checkoutPost } from "@/app/api/commerce/checkout/route";
import { POST as claimPost } from "@/app/api/commerce/claim/route";
import {
  GET as payosWebhookGet,
  POST as payosWebhookPost,
} from "@/app/api/commerce/payos-webhook/route";
import {
  GET as reconcileGet,
  POST as reconcilePost,
} from "@/app/api/cron/purchase-reconcile/route";
import { devLoginWithEmail } from "@/lib/auth/session";
import {
  computePayosWebhookSignature,
  createPayosPaymentLink,
  findPurchaseById,
  expirePendingPurchaseAsync,
  listPurchasesForReconciliationAsync,
  getAccountPaidBalance,
  isDevPayosMockEnabled,
  isPayosLiveConfigured,
  listAllErrorLogs,
  PayosUnconfiguredError,
  resetCommerceStore,
  resetErrorLogsStore,
  resetMessageLedger,
  resetPayosClientForTesting,
  savePurchase,
  setPayosClientForTesting,
  type PayosClientLike,
} from "@/lib/commerce";
import { getNobitaxMissionControl } from "@/lib/console/service";
import { recordBaselineConsent } from "@/lib/consent/service";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { resetDeliverablesStore } from "@/lib/deliverables";
import { resetNobiState } from "@/lib/nobi";

function authedRequest(
  url: string,
  token: string,
  body?: unknown,
  method = "POST",
) {
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Slice L2 — Real PayOS (@payos/node), Delivery-First Webhook, Claim, Reconciler & Mission Control", () => {
  let repo: MemoryNobitaxRepository;
  let accountId: string;
  let rawToken: string;
  let otherToken: string;

  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "NODE_ENV",
    "PAYOS_CLIENT_ID",
    "PAYOS_API_KEY",
    "PAYOS_CHECKSUM_KEY",
    "NOBITAX_DEV_PAYOS_MOCK",
    "CRON_SECRET",
    "NEXT_PUBLIC_APP_URL",
  ] as const;

  function setEnv(key: (typeof envKeys)[number], value: string | undefined) {
    const env = process.env as Record<string, string | undefined>;
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  beforeEach(async () => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
    }
    setEnv("NODE_ENV", "test");
    setEnv("NOBITAX_DEV_PAYOS_MOCK", "1");
    setEnv("PAYOS_CLIENT_ID", undefined);
    setEnv("PAYOS_API_KEY", undefined);
    setEnv("PAYOS_CHECKSUM_KEY", undefined);
    setEnv("CRON_SECRET", "cron-secret-test-123");
    setEnv("NEXT_PUBLIC_APP_URL", "https://nobitax.atumplatform.com");

    repo = resetRepository();
    resetNobiState();
    resetCommerceStore();
    resetMessageLedger();
    resetDeliverablesStore();
    resetErrorLogsStore();
    resetPayosClientForTesting();

    const userA = await devLoginWithEmail(
      { email: "payos.usera@nobitax.test", displayName: "Minh Anh" },
      repo,
    );
    accountId = userA.account.id;
    rawToken = userA.rawToken;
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

    const userB = await devLoginWithEmail(
      { email: "payos.userb@nobitax.test", displayName: "Hoang Nam" },
      repo,
    );
    otherToken = userB.rawToken;
    await recordBaselineConsent(
      {
        accountId: userB.account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
  });

  afterEach(() => {
    resetPayosClientForTesting();
    for (const k of envKeys) {
      setEnv(k, savedEnv[k]);
    }
  });

  it("ships idempotent migration 010_payos_live_and_error_logs.sql with required purchases columns and error_logs table", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "database/migrations/010_payos_live_and_error_logs.sql",
    );
    const sql = readFileSync(sqlPath, "utf8");

    expect(sql).toContain("ADD COLUMN IF NOT EXISTS payos_payment_link_id TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS payos_checkout_url TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS payos_qr_code TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS payos_account_number TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS payos_account_name TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS payos_bin TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS paid_amount_vnd BIGINT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS grant_evidence JSONB");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS error_logs");
    expect(sql).toContain("CHECK (severity IN ('info', 'warning', 'error', 'critical'))");
    expect(sql).toContain("CHECK (status IN ('open', 'resolved', 'dismissed'))");
    expect(sql).toContain("idx_error_logs_status_created");
    expect(sql).toContain("idx_error_logs_category_created");
  });

  it("creates real PayOS payment link via injectable SDK client, generates PNG QR data URL, and recovers cleanly from PayOS code 231 duplicate order", async () => {
    setEnv("PAYOS_CLIENT_ID", "cid_live");
    setEnv("PAYOS_API_KEY", "key_live");
    setEnv("PAYOS_CHECKSUM_KEY", "chk_live");
    expect(isPayosLiveConfigured()).toBe(true);

    const createSpy = vi.fn().mockResolvedValue({
      bin: "970422",
      accountNumber: "0987654321",
      accountName: "CONG TY NOBITAX",
      amount: 70_000,
      description: "NOBITAX 100001",
      orderCode: 100001,
      currency: "VND",
      paymentLinkId: "plink_live_001",
      status: "PENDING",
      checkoutUrl: "https://pay.payos.vn/web/plink_live_001",
      qrCode: "00020101021238570010A00000072701270006970422011009876543210208QRIBFTTA53037045405700005802VN6304ABCD",
    });
    const getSpy = vi.fn();

    const mockClient: PayosClientLike = {
      paymentRequests: {
        create: createSpy,
        get: getSpy,
      },
    };

    const liveRes = await createPayosPaymentLink({
      orderCode: "100001",
      amountVnd: 70_000,
      client: mockClient,
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    const reqArg = createSpy.mock.calls[0]?.[0];
    expect(reqArg.orderCode).toBe(100001);
    expect(reqArg.amount).toBe(70_000);
    expect(reqArg.description.length).toBeLessThanOrEqual(25);
    expect(reqArg.description).toBe("NOBITAX 100001");
    expect(liveRes.paymentLinkId).toBe("plink_live_001");
    expect(liveRes.checkoutUrl).toBe("https://pay.payos.vn/web/plink_live_001");
    expect(liveRes.accountNumber).toBe("0987654321");
    expect(liveRes.accountName).toBe("CONG TY NOBITAX");
    expect(liveRes.bin).toBe("970422");
    expect(liveRes.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(liveRes.mode).toBe("live");

    // Moon code 231 duplicate-order recovery when amount matches
    const dupErr = Object.assign(new Error("APIError code: 231 Đơn thanh toán đã tồn tại"), {
      code: "231",
    });
    const dupClient: PayosClientLike = {
      paymentRequests: {
        create: vi.fn().mockRejectedValue(dupErr),
        get: vi.fn().mockResolvedValue({
          id: "plink_dup_231",
          orderCode: 100002,
          amount: 150_000,
          amountPaid: 0,
          amountRemaining: 150_000,
          status: "PENDING",
          createdAt: new Date().toISOString(),
          transactions: [],
          cancellationReason: null,
          canceledAt: null,
        }),
      },
    };

    const recovered = await createPayosPaymentLink({
      orderCode: "100002",
      amountVnd: 150_000,
      client: dupClient,
    });
    expect(recovered.recoveredFromDuplicate).toBe(true);
    expect(recovered.paymentLinkId).toBe("plink_dup_231");
    expect(recovered.checkoutUrl).toBe("https://pay.payos.vn/web/plink_dup_231");
    expect(recovered.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const pending = await dupClient.paymentRequests.get(100002);
    for (const invalid of [{ status: "PAID" }, { orderCode: 100004 }, { amountPaid: 1 }]) {
      const client = { paymentRequests: {
        create: vi.fn().mockRejectedValue(dupErr),
        get: vi.fn().mockResolvedValue({ ...pending, ...invalid }),
      } };
      await expect(createPayosPaymentLink({ orderCode: 100002, amountVnd: 150_000, client }))
        .rejects.toMatchObject({ code: "payos_link_creation_failed" });
    }

    // Code 231 with MISMATCHED amount -> fails & logs purchase_link_creation_failed
    const badDupClient: PayosClientLike = {
      paymentRequests: {
        create: vi.fn().mockRejectedValue(dupErr),
        get: vi.fn().mockResolvedValue({
          id: "plink_wrong_amount",
          orderCode: 100003,
          amount: 999_000,
          amountPaid: 0,
          amountRemaining: 999_000,
          status: "PENDING",
          createdAt: new Date().toISOString(),
          transactions: [],
          cancellationReason: null,
          canceledAt: null,
        }),
      },
    };
    await expect(
      createPayosPaymentLink({
        orderCode: "100003",
        amountVnd: 150_000,
        accountId,
        client: badDupClient,
      }),
    ).rejects.toThrow();
    expect(
      listAllErrorLogs().some((e) => e.message === "purchase_link_creation_failed"),
    ).toBe(true);
  });

  it("generates local PNG data URL QR in dev/test mock mode (no img.vietqr.io hotlink) and fails closed (503 payos_unconfigured + error_logs) in production without keys", async () => {
    // 1. Mock mode produces PNG data URL and persists PayOS metadata on PurchaseRecord
    const mockChk = await checkoutPost(
      authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
        sku: "msg_pack_s",
      }),
    );
    expect(mockChk.status).toBe(200);
    const mockJson = (await mockChk.json()) as {
      ok: boolean;
      payosMode: string;
      payosBankName: string | null;
      purchase: {
        payosQrUrl: string;
        payosQrCode: string;
        payosPaymentLinkId: string;
        payosCheckoutUrl: string;
        payosAccountNumber: string;
        payosAccountName: string;
        payosBin: string;
      };
    };
    expect(mockJson.ok).toBe(true);
    expect(mockJson.payosMode).toBe("mock");
    expect(mockJson.payosBankName).toBe("Techcombank");
    expect(mockJson.purchase.payosQrUrl).toMatch(/^data:image\/png;base64,/);
    expect(mockJson.purchase.payosQrUrl).not.toContain("img.vietqr.io");
    expect(mockJson.purchase.payosPaymentLinkId).toMatch(/^mock_link_/);
    expect(mockJson.purchase.payosCheckoutUrl).toContain("nobitax.atumplatform.com");
    expect(mockJson.purchase.payosQrCode.length).toBeGreaterThan(20);
    expect(mockJson.purchase.payosAccountNumber).toBeTruthy();

    // 2. Production without keys -> fail-closed 503 payos_unconfigured + error_logs!
    setEnv("NODE_ENV", "production");
    setEnv("NOBITAX_DEV_PAYOS_MOCK", undefined);
    setEnv("PAYOS_CLIENT_ID", undefined);
    setEnv("PAYOS_API_KEY", undefined);
    setEnv("PAYOS_CHECKSUM_KEY", undefined);
    expect(isPayosLiveConfigured()).toBe(false);
    expect(isDevPayosMockEnabled()).toBe(false);

    await expect(
      createPayosPaymentLink({
        orderCode: "100099",
        amountVnd: 70_000,
        accountId,
      }),
    ).rejects.toThrow(PayosUnconfiguredError);

    const failLogs = listAllErrorLogs().filter(
      (l) => l.message === "purchase_link_creation_failed",
    );
    expect(failLogs.length).toBeGreaterThanOrEqual(1);
    expect(failLogs[0]?.severity).toBe("critical");
  });

  it("supports GET webhook liveness, PayOS registration ping (123/VQRIO123), orphan critical logging, invalid signature logging, and delivery-first fulfillment on amount mismatch", async () => {
    // 1. GET liveness
    const liveRes = await payosWebhookGet();
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toEqual({
      ok: true,
      service: "nobitax-payos-webhook",
    });

    // 2. Invalid signature -> 401 + error_logs
    const badSigRes = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          data: { orderCode: 555555, amount: 70_000 },
          signature: "a".repeat(64),
        }),
      }),
    );
    expect(badSigRes.status).toBe(401);
    expect(
      listAllErrorLogs().some(
        (e) => e.message === "invalid_payos_webhook_signature",
      ),
    ).toBe(true);

    // 3. PayOS dashboard webhook registration probe (orderCode 123 + VQRIO123) -> 200 { ok: true, orphan: true }
    const pingData = {
      orderCode: 123,
      amount: 3000,
      description: "VQRIO123",
      code: "00",
    };
    const pingSig = computePayosWebhookSignature(pingData);
    const pingRes = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          success: true,
          data: pingData,
          signature: pingSig,
        }),
      }),
    );
    expect(pingRes.status).toBe(200);
    expect(await pingRes.json()).toEqual({ ok: true, orphan: true });
    expect(
      listAllErrorLogs().some(
        (e) => e.message === "orphan_payment:123" && e.severity === "warning",
      ),
    ).toBe(true);

    // 4. Unknown real order -> 404 + critical orphan_payment:<orderCode>
    const orphanData = {
      orderCode: 999888,
      amount: 190_000,
      description: "NOBITAX 999888",
      code: "00",
    };
    const orphanSig = computePayosWebhookSignature(orphanData);
    const orphanRes = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          success: true,
          data: orphanData,
          signature: orphanSig,
        }),
      }),
    );
    expect(orphanRes.status).toBe(404);
    expect(
      listAllErrorLogs().some(
        (e) =>
          e.message === "orphan_payment:999888" && e.severity === "critical",
      ),
    ).toBe(true);

    // 5. Delivery-first on real money with amount mismatch (under/overpayment still fulfills + logs incident!)
    const chkJson = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "msg_pack_s",
        }),
      )
    ).json();
    const purchaseId = chkJson.purchase.id as string;
    const orderCode = chkJson.purchase.payosOrderCode as string;

    const mismatchData = {
      orderCode: Number(orderCode),
      amount: 65_000, // expected 70,000 first-time price
      description: `NOBITAX ${orderCode}`,
      paymentLinkId: chkJson.purchase.payosPaymentLinkId,
      code: "00",
    };
    for (const data of [{ ...mismatchData, amount: 0 }, { ...mismatchData, paymentLinkId: "unrelated" }]) {
      await payosWebhookPost(authedRequest("http://localhost/api/commerce/payos-webhook", rawToken, {
        code: "00", success: true, data, signature: computePayosWebhookSignature(data),
      }));
      expect(findPurchaseById(purchaseId)?.status).toBe("pending");
    }
    const mismatchSig = computePayosWebhookSignature(mismatchData);
    const mismatchRes = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          success: true,
          data: mismatchData,
          signature: mismatchSig,
        }),
      }),
    );
    expect(mismatchRes.status).toBe(200);
    const mismatchJson = (await mismatchRes.json()) as {
      ok: boolean;
      bonusMessagesGranted: number;
      purchase: { status: string; paidAmountVnd: number; grantEvidence: Record<string, unknown> };
    };
    expect(mismatchJson.ok).toBe(true);
    expect(mismatchJson.bonusMessagesGranted).toBe(40);
    expect(mismatchJson.purchase.status).toBe("paid");
    expect(mismatchJson.purchase.paidAmountVnd).toBe(65_000);
    expect(mismatchJson.purchase.grantEvidence?.source).toBe("payos_webhook");
    expect(getAccountPaidBalance(accountId).packAndBonusRemaining).toBe(40);
    expect(
      listAllErrorLogs().some(
        (e) =>
          e.message === `payment_amount_mismatch_delivered:${purchaseId}` &&
          e.severity === "error",
      ),
    ).toBe(true);
  });

  it("handles POST /api/commerce/claim across ownership check, pending, PayOS unreachable (503 honest), and verified PAID idempotently", async () => {
    const chk = await (
      await checkoutPost(
        authedRequest("http://localhost:3000/api/commerce/checkout", rawToken, {
          sku: "msg_pack_unlock_mini",
        }),
      )
    ).json();
    const purchaseId = chk.purchase.id as string;
    const orderCode = Number(chk.purchase.payosOrderCode);

    // Unauthenticated -> 401
    const unauth = await claimPost(
      new Request("http://localhost:3000/api/commerce/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purchaseId }),
      }),
    );
    expect(unauth.status).toBe(401);

    // Different user -> 404 ownership isolation
    const wrongOwner = await claimPost(
      authedRequest("http://localhost:3000/api/commerce/claim", otherToken, {
        purchaseId,
      }),
    );
    expect(wrongOwner.status).toBe(404);

    // PayOS unreachable / timeout -> 503 payos_unreachable (NO unverified grant!)
    setPayosClientForTesting({
      paymentRequests: {
        create: vi.fn(),
        get: vi.fn().mockRejectedValue(new Error("Request timed out")),
      },
    });
    const unreachRes = await claimPost(
      authedRequest("http://localhost:3000/api/commerce/claim", rawToken, {
        purchaseId,
      }),
    );
    expect(unreachRes.status).toBe(503);
    const unreachJson = (await unreachRes.json()) as { ok: boolean; error: string };
    expect(unreachJson.ok).toBe(false);
    expect(unreachJson.error).toBe("payos_unreachable");
    expect(getAccountPaidBalance(accountId).totalPaidRemaining).toBe(0);

    const poll = await claimPost(authedRequest("http://localhost/api/commerce/claim", rawToken, {
      purchaseId, localOnly: true,
    }));
    expect((await poll.json()).status).toBe("pending");

    // PayOS reports PENDING -> 200 status: "pending"
    setPayosClientForTesting({
      paymentRequests: {
        create: vi.fn(),
        get: vi.fn().mockResolvedValue({
          id: chk.purchase.payosPaymentLinkId,
          orderCode,
          amount: 70_000,
          amountPaid: 0,
          amountRemaining: 70_000,
          status: "PENDING",
          createdAt: new Date().toISOString(),
          transactions: [],
          cancellationReason: null,
          canceledAt: null,
        }),
      },
    });
    const pendingRes = await claimPost(
      authedRequest("http://localhost:3000/api/commerce/claim", rawToken, {
        purchaseId,
      }),
    );
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { ok: boolean; status: string };
    expect(pendingJson.ok).toBe(true);
    expect(pendingJson.status).toBe("pending");

    for (const invalid of [{ id: "wrong_link", amountPaid: 70_000 }, { id: chk.purchase.payosPaymentLinkId, amountPaid: 0 }]) {
      setPayosClientForTesting({ paymentRequests: {
        create: vi.fn(),
        get: vi.fn().mockResolvedValue({ ...invalid, orderCode, amount: 70_000, status: "PAID" }),
      } });
      const invalidRes = await claimPost(authedRequest("http://localhost/api/commerce/claim", rawToken, { purchaseId }));
      expect(invalidRes.status).toBe(503);
      expect(findPurchaseById(purchaseId)?.status).toBe("pending");
    }

    // PayOS reports PAID -> confirms idempotently & grants +20 messages ONCE
    setPayosClientForTesting({
      paymentRequests: {
        create: vi.fn(),
        get: vi.fn().mockResolvedValue({
          id: chk.purchase.payosPaymentLinkId,
          orderCode,
          amount: 70_000,
          amountPaid: 70_000,
          amountRemaining: 0,
          status: "PAID",
          createdAt: new Date().toISOString(),
          transactions: [],
          cancellationReason: null,
          canceledAt: null,
        }),
      },
    });
    const paidRes = await claimPost(
      authedRequest("http://localhost:3000/api/commerce/claim", rawToken, {
        purchaseId,
      }),
    );
    expect(paidRes.status).toBe(200);
    expect((await expirePendingPurchaseAsync(purchaseId))?.status).toBe("paid");
    const paidJson = (await paidRes.json()) as {
      ok: boolean;
      status: string;
      bonusMessagesGranted: number;
    };
    expect(paidJson.ok).toBe(true);
    expect(paidJson.status).toBe("paid");
    expect(paidJson.bonusMessagesGranted).toBe(20);
    expect(getAccountPaidBalance(accountId).packAndBonusRemaining).toBe(20);

    // Second claim -> returns already paid immediately without double grant!
    const paidAgain = await claimPost(
      authedRequest("http://localhost:3000/api/commerce/claim", rawToken, {
        purchaseId,
      }),
    );
    expect(paidAgain.status).toBe(200);
    const paidAgainJson = (await paidAgain.json()) as {
      status: string;
      replayed: boolean;
      bonusMessagesGranted: number;
    };
    expect(paidAgainJson.status).toBe("paid");
    expect(paidAgainJson.replayed).toBe(true);
    expect(paidAgainJson.bonusMessagesGranted).toBe(0);
    expect(getAccountPaidBalance(accountId).packAndBonusRemaining).toBe(20);
  });

  it("enforces CRON_SECRET auth on /api/cron/purchase-reconcile and reconciles pending, late-settlement expired, and genuinely expired purchases", async () => {
    // 1. Fail-closed 503 outside test when CRON_SECRET unset
    setEnv("NODE_ENV", "production");
    setEnv("CRON_SECRET", undefined);
    const unconfigRes = await reconcileGet(
      new Request("http://localhost:3000/api/cron/purchase-reconcile", {
        method: "GET",
        headers: { Authorization: "Bearer anything" },
      }),
    );
    expect(unconfigRes.status).toBe(503);
    expect((await unconfigRes.json()).error).toBe("cron_unconfigured");

    // 2. Wrong bearer token -> 401
    setEnv("NODE_ENV", "test");
    setEnv("CRON_SECRET", "super-secret-cron-token");
    const badAuth = await reconcilePost(
      new Request("http://localhost:3000/api/cron/purchase-reconcile", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    expect(badAuth.status).toBe(401);

    // 3. Seed 3 purchases:
    //    - p1: pending -> PAID on PayOS
    //    - p2: recently expired -> late bank settlement PAID on PayOS!
    //    - p3: pending -> EXPIRED on PayOS
    const nowIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const futureIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    savePurchase({
      id: "pur_rec_paid",
      idempotencyKey: "idem_rec_1",
      accountId,
      entityId: null,
      taxYear: null,
      sku: "msg_pack_unlock_mini",
      amountVnd: 70_000,
      firstTimeDiscountApplied: false,
      status: "pending",
      evidenceRevision: null,
      evidenceSnapshotHash: null,
      payosOrderCode: "200001",
      payosQrUrl: "data:image/png;base64,AAA",
      payosTransferNote: "NOBITAX 200001",
      receiptHash: null,
      createdAt: nowIso,
      expiresAt: futureIso,
      paidAt: null,
    });

    savePurchase({
      id: "pur_rec_late",
      idempotencyKey: "idem_rec_2",
      accountId,
      entityId: null,
      taxYear: null,
      sku: "msg_pack_s",
      amountVnd: 70_000,
      firstTimeDiscountApplied: true,
      status: "expired",
      evidenceRevision: null,
      evidenceSnapshotHash: null,
      payosOrderCode: "200002",
      payosQrUrl: "data:image/png;base64,BBB",
      payosTransferNote: "NOBITAX 200002",
      receiptHash: null,
      createdAt: nowIso,
      expiresAt: pastIso,
      paidAt: null,
    });

    savePurchase({
      id: "pur_rec_expired",
      idempotencyKey: "idem_rec_3",
      accountId,
      entityId: null,
      taxYear: null,
      sku: "monthly_pass",
      amountVnd: 350_000,
      firstTimeDiscountApplied: false,
      status: "pending",
      evidenceRevision: null,
      evidenceSnapshotHash: null,
      payosOrderCode: "200003",
      payosQrUrl: "data:image/png;base64,CCC",
      payosTransferNote: "NOBITAX 200003",
      receiptHash: null,
      createdAt: nowIso,
      expiresAt: pastIso,
      paidAt: null,
    });

    setPayosClientForTesting({
      paymentRequests: {
        create: vi.fn(),
        get: vi.fn(async (id: number | string) => {
          const code = String(id);
          if (code === "200001") {
            return {
              id: "plink_200001",
              orderCode: 200001,
              amount: 70_000,
              amountPaid: 70_000,
              amountRemaining: 0,
              status: "PAID" as const,
              createdAt: nowIso,
              transactions: [],
              cancellationReason: null,
              canceledAt: null,
            };
          }
          if (code === "200002") {
            return {
              id: "plink_200002",
              orderCode: 200002,
              amount: 70_000,
              amountPaid: 70_000,
              amountRemaining: 0,
              status: "PAID" as const,
              createdAt: nowIso,
              transactions: [],
              cancellationReason: null,
              canceledAt: null,
            };
          }
          return {
            id: "plink_200003",
            orderCode: 200003,
            amount: 350_000,
            amountPaid: 0,
            amountRemaining: 350_000,
            status: "EXPIRED" as const,
            createdAt: nowIso,
            transactions: [],
            cancellationReason: null,
            canceledAt: null,
          };
        }),
      },
    });

    const cronRes = await reconcileGet(
      new Request("http://localhost:3000/api/cron/purchase-reconcile", {
        method: "GET",
        headers: { Authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(cronRes.status).toBe(200);
    const telemetry = (await cronRes.json()) as {
      ok: boolean;
      checked: number;
      confirmed: number;
      expired: number;
      errors: number;
    };
    expect(telemetry).toEqual({
      ok: true,
      checked: 3,
      confirmed: 2,
      expired: 1,
      errors: 0,
    });

    expect(findPurchaseById("pur_rec_paid")?.status).toBe("paid");
    expect(findPurchaseById("pur_rec_late")?.status).toBe("paid");
    expect(findPurchaseById("pur_rec_expired")?.status).toBe("expired");
    // 20 from unlock mini + 40 from msg_pack_s = 60 messages!
    expect(getAccountPaidBalance(accountId).packAndBonusRemaining).toBe(60);
  });

  it("rotates the reconciliation window past old unpaid links", async () => {
    const { purchase } = await (await checkoutPost(authedRequest(
      "http://localhost/api/commerce/checkout", rawToken, { sku: "msg_pack_s" },
    ))).json();
    for (let i = 0; i < 25; i++) {
      savePurchase({ ...purchase, id: "expired_" + i, payosOrderCode: String(i + 200000),
        status: "expired", createdAt: new Date(Date.now() - 60_000).toISOString() });
    }
    expect(await listPurchasesForReconciliationAsync()).toHaveLength(25);
    expect((await listPurchasesForReconciliationAsync())[0]?.id).toBe(purchase.id);
  });

  it("surfaces open payment error_logs into Mission Control attention items", async () => {
    // Trigger an orphan payment webhook incident
    const orphanData = {
      orderCode: 777666,
      amount: 190_000,
      description: "NOBITAX 777666",
      code: "00",
    };
    const orphanSig = computePayosWebhookSignature(orphanData);
    await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          success: true,
          data: orphanData,
          signature: orphanSig,
        }),
      }),
    );

    const consolePayload = await getNobitaxMissionControl("7d", {
      bypassCache: true,
    });
    const orphanAttention = consolePayload.attention.find((item) =>
      item.title.includes("orphan_payment:777666"),
    );
    expect(orphanAttention).toBeDefined();
    expect(orphanAttention?.severity).toBe("critical");
    expect(orphanAttention?.category).toBe("payment_uncertain");
    expect(consolePayload.snapshot.attentionCount).toBe(
      consolePayload.attention.length,
    );
  });
});
