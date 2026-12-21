import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  confirmPurchasePayment,
  fetchPayosPaymentStatus,
  findEntitlementByPurchaseIdAsync,
  findPurchaseByIdAsync,
  getAccountPaidBalanceAsync,
  recordErrorLog,
  expirePendingPurchaseAsync,
  type PurchaseRecord,
} from "@/lib/commerce";
import { admitAndExecuteDeliverableRun } from "@/lib/deliverables";

const ClaimRequestSchema = z.object({
  purchaseId: z.string().min(1),
  localOnly: z.boolean().optional(),
});

const CLAIM_ROUTE = "/api/commerce/claim";

/**
 * POST /api/commerce/claim
 * Explicit "Tôi đã chuyển khoản" user verification endpoint:
 * - Verifies purchase ownership (`purchase.accountId === auth.account.id`)
 * - If already `paid`, returns confirmed status immediately
 * - Otherwise checks live PayOS status via `fetchPayosPaymentStatus(orderCode)`:
 *   - PAID (or verified money received) -> confirms idempotently & returns `{ ok: true, status: "paid", ... }`
 *   - PENDING -> returns 200 `{ ok: true, status: "pending", message }`
 *   - EXPIRED / CANCELLED -> updates purchase status and returns 200 `{ ok: true, status: "expired", message }`
 *   - PayOS unreachable / timeout -> returns 503 `{ ok: false, error: "payos_unreachable", message }`
 *     (no unverified provisional grant for tax deliverables)
 */
export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400 },
    );
  }

  const parsed = ClaimRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const purchase = await findPurchaseByIdAsync(parsed.data.purchaseId);
  if (!purchase || purchase.accountId !== auth.account.id) {
    return NextResponse.json(
      { ok: false, error: "purchase_not_found" },
      { status: 404 },
    );
  }

  async function paidResponse(purchase: PurchaseRecord) {
    const [entitlement, paidBalance] = await Promise.all([
      findEntitlementByPurchaseIdAsync(purchase.id),
      getAccountPaidBalanceAsync(purchase.accountId),
    ]);
    return NextResponse.json({
      ok: true,
      status: "paid",
      purchase,
      entitlement,
      bonusMessagesGranted: 0,
      paidBalance,
      deliverableRunId: entitlement?.deliverableRunId ?? null,
      heldForEvidence: entitlement?.status === "held_for_evidence",
      replayed: true,
    });
  }

  if (purchase.status === "paid") return paidResponse(purchase);
  if (parsed.data.localOnly) {
    return NextResponse.json({ ok: true, status: purchase.status });
  }

  let payosStatus;
  try {
    payosStatus = await fetchPayosPaymentStatus(purchase.payosOrderCode, {
      paymentLinkId: purchase.payosPaymentLinkId,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "payos_unreachable",
        message:
          "Tạm thời chưa kiểm tra được trạng thái PayOS. Hệ thống sẽ tự động đối soát mỗi phút.",
      },
      { status: 503 },
    );
  }

  if (payosStatus.amountPaid > 0 &&
      (payosStatus.status === "PAID" || payosStatus.amountPaid >= purchase.amountVnd)) {
    const confirmed = await confirmPurchasePayment({
      purchaseId: purchase.id,
      rawReceiptPayload: JSON.stringify({
        source: "user_claim",
        purchaseId: purchase.id,
        orderCode: purchase.payosOrderCode,
        payosStatus,
      }),
      paidAmountVnd: payosStatus.amountPaid,
      grantEvidence: {
        source: "user_claim",
        providerStatus: payosStatus.status,
        amountPaidVnd: payosStatus.amountPaid,
        expectedAmountVnd: purchase.amountVnd,
        paymentLinkId: payosStatus.paymentLinkId,
        verifiedAt: new Date().toISOString(),
      },
      onAdmitDeliverable: async (entitlement) => {
        const { run } = await admitAndExecuteDeliverableRun(entitlement);
        return run.id;
      },
    });

    if (!confirmed.ok) {
      await recordErrorLog({
        category: "payment",
        severity: "critical",
        route: CLAIM_ROUTE,
        message: `verified_payment_fulfillment_failed:${purchase.id}`,
        accountId: auth.account.id,
        purchaseId: purchase.id,
        contextJson: {
          orderCode: purchase.payosOrderCode,
          code: confirmed.code,
          error: confirmed.message,
        },
      });
      return NextResponse.json(
        { ok: false, error: "fulfillment_failed", message: confirmed.message },
        { status: 500 },
      );
    }

    if (
      payosStatus.amountPaid > 0 &&
      payosStatus.amountPaid !== purchase.amountVnd
    ) {
      await recordErrorLog({
        category: "payment",
        severity: "error",
        route: CLAIM_ROUTE,
        message: `payment_amount_mismatch_delivered:${purchase.id}`,
        accountId: auth.account.id,
        purchaseId: purchase.id,
        contextJson: {
          orderCode: purchase.payosOrderCode,
          expectedAmountVnd: purchase.amountVnd,
          receivedAmountVnd: payosStatus.amountPaid,
          source: "user_claim",
          manualResolutionOwner: "product_owner",
        },
      });
    }

    return NextResponse.json({
      ok: true,
      status: "paid",
      ...confirmed.data,
    });
  }

  if (payosStatus.status === "EXPIRED" || payosStatus.status === "CANCELLED") {
    if (purchase.status === "pending") {
      const current = await expirePendingPurchaseAsync(purchase.id);
      if (current?.status === "paid") return paidResponse(current);
    }
    return NextResponse.json({
      ok: true,
      status: "expired",
      message:
        "Mã QR thanh toán đã hết hạn hoặc bị hủy. Vui lòng tạo mã QR mới.",
    });
  }

  return NextResponse.json({
    ok: true,
    status: "pending",
    message:
      "Chưa ghi nhận chuyển khoản trên PayOS. Hệ thống vẫn đang tự động theo dõi.",
  });
}
