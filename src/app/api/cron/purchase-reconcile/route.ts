import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import {
  confirmPurchasePayment,
  fetchPayosPaymentStatus,
  listPurchasesForReconciliationAsync,
  recordErrorLog,
  savePurchaseAsync,
} from "@/lib/commerce";
import { admitAndExecuteDeliverableRun } from "@/lib/deliverables";

const RECONCILE_ROUTE = "/api/cron/purchase-reconcile";
const MAX_CANDIDATES_PER_RUN = 25;

function verifyCronAuthorization(
  request: Request,
): { ok: true } | { ok: false; status: 401 | 503; error: string; message: string } {
  const configuredSecret = process.env.CRON_SECRET?.trim();
  const resolvedSecret =
    configuredSecret ||
    (process.env.NODE_ENV === "test" ? "test-cron-secret" : "");

  if (!resolvedSecret) {
    return {
      ok: false,
      status: 503,
      error: "cron_unconfigured",
      message: "CRON_SECRET is not configured.",
    };
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const provided = match?.[1]?.trim() ?? "";
  if (!provided) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Missing Bearer token.",
    };
  }

  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(resolvedSecret, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Invalid cron authorization token.",
    };
  }

  return { ok: true };
}

async function handlePurchaseReconcile(request: Request) {
  const auth = verifyCronAuthorization(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error, message: auth.message },
      { status: auth.status },
    );
  }

  const candidates = await listPurchasesForReconciliationAsync({
    limit: MAX_CANDIDATES_PER_RUN,
    expiredLookbackMs: 24 * 60 * 60 * 1000,
  });

  let checked = 0;
  let confirmed = 0;
  let expired = 0;
  let errors = 0;

  for (const purchase of candidates) {
    checked += 1;
    try {
      const payosStatus = await fetchPayosPaymentStatus(
        purchase.payosOrderCode,
      );
      const hasMoneyOrPaid =
        payosStatus.status === "PAID" || payosStatus.amountPaid > 0;

      if (hasMoneyOrPaid) {
        const effectivePaidAmount =
          payosStatus.amountPaid > 0
            ? payosStatus.amountPaid
            : purchase.amountVnd;

        const res = await confirmPurchasePayment({
          purchaseId: purchase.id,
          rawReceiptPayload: JSON.stringify({
            source: "purchase_reconcile_cron",
            purchaseId: purchase.id,
            orderCode: purchase.payosOrderCode,
            payosStatus,
          }),
          paidAmountVnd: effectivePaidAmount,
          grantEvidence: {
            source: "purchase_reconcile_cron",
            previousStatus: purchase.status,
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

        if (res.ok) {
          confirmed += 1;
          if (
            payosStatus.amountPaid > 0 &&
            payosStatus.amountPaid !== purchase.amountVnd
          ) {
            await recordErrorLog({
              category: "payment",
              severity: "error",
              route: RECONCILE_ROUTE,
              message: `payment_amount_mismatch_delivered:${purchase.id}`,
              accountId: purchase.accountId,
              purchaseId: purchase.id,
              contextJson: {
                orderCode: purchase.payosOrderCode,
                expectedAmountVnd: purchase.amountVnd,
                receivedAmountVnd: payosStatus.amountPaid,
                source: "purchase_reconcile_cron",
                manualResolutionOwner: "product_owner",
              },
            });
          }
        } else {
          errors += 1;
          await recordErrorLog({
            category: "payment",
            severity: "critical",
            route: RECONCILE_ROUTE,
            message: `verified_payment_fulfillment_failed:${purchase.id}`,
            accountId: purchase.accountId,
            purchaseId: purchase.id,
            contextJson: {
              orderCode: purchase.payosOrderCode,
              code: res.code,
              error: res.message,
            },
          });
        }
        continue;
      }

      if (purchase.status === "pending") {
        const providerExpired =
          payosStatus.status === "EXPIRED" ||
          payosStatus.status === "CANCELLED";
        const locallyExpired =
          Boolean(purchase.expiresAt) &&
          Number.isFinite(Date.parse(purchase.expiresAt)) &&
          Date.parse(purchase.expiresAt) <= Date.now();

        if (providerExpired || locallyExpired) {
          await savePurchaseAsync({
            ...purchase,
            status: "expired",
          });
          expired += 1;
        }
      }
    } catch (err) {
      errors += 1;
      await recordErrorLog({
        category: "payment",
        severity: "warning",
        route: RECONCILE_ROUTE,
        message: `purchase_reconcile_failed:${purchase.id}`,
        accountId: purchase.accountId,
        purchaseId: purchase.id,
        contextJson: {
          orderCode: purchase.payosOrderCode,
          purchaseStatus: purchase.status,
          error: String((err as Error | null)?.message ?? err).slice(0, 500),
        },
      });
    }
  }

  return NextResponse.json({
    ok: true,
    checked,
    confirmed,
    expired,
    errors,
  });
}

export async function GET(request: Request) {
  return handlePurchaseReconcile(request);
}

export async function POST(request: Request) {
  return handlePurchaseReconcile(request);
}
