import { NextResponse } from "next/server";
import { z } from "zod";
import {
  confirmPurchasePayment,
  findPurchaseByOrderCodeAsync,
  recordErrorLog,
  resolvePayosChecksumKey,
  verifyPayosWebhookSignature,
} from "@/lib/commerce";
import { admitAndExecuteDeliverableRun } from "@/lib/deliverables";

const PayosWebhookSchema = z.object({
  code: z.string(),
  desc: z.string().optional(),
  success: z.boolean().optional(),
  data: z.record(z.unknown()),
  signature: z.string().min(64),
});

const WEBHOOK_ROUTE = "/api/commerce/payos-webhook";

/**
 * GET /api/commerce/payos-webhook
 * Liveness verification probe required by PayOS dashboard during webhook registration.
 */
export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "nobitax-payos-webhook",
  });
}

/**
 * POST /api/commerce/payos-webhook
 * Delivery-first, HMAC-SHA256 verified, strictly idempotent PayOS webhook:
 * - Verifies PayOS v2 sorted-key HMAC-SHA256 signature (fail-closed 401 + `error_logs` on invalid signature)
 * - Accepts PayOS dashboard registration test probe (`orderCode === "123"` && `description === "VQRIO123"`) with 200 `{ ok: true, orphan: true }` while logging `orphan_payment:123`
 * - Logs `orphan_payment:<orderCode>` (critical) and returns 404 for unknown real orders
 * - Delivery-first on real money: once signed PayOS data shows real money (`amount > 0`) for a known order,
 *   fulfills idempotently via `@anka-ventures/expert-commerce` and records mismatch incidents to `error_logs` without blocking the user
 */
export async function POST(request: Request) {
  let rawText: string;
  let body: unknown;
  try {
    rawText = await request.text();
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = PayosWebhookSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_webhook_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const checksumKey = resolvePayosChecksumKey();
  if (!checksumKey) {
    return NextResponse.json(
      {
        ok: false,
        error: "payos_unconfigured",
        message: "PAYOS_CHECKSUM_KEY is not configured.",
      },
      { status: 503 },
    );
  }

  const sigValid = verifyPayosWebhookSignature(
    parsed.data.data,
    parsed.data.signature,
    checksumKey,
  );
  if (!sigValid) {
    await recordErrorLog({
      category: "payment_security",
      severity: "warning",
      route: WEBHOOK_ROUTE,
      message: "invalid_payos_webhook_signature",
      contextJson: {
        orderCode: String(parsed.data.data.orderCode ?? ""),
      },
    });
    return NextResponse.json(
      { ok: false, error: "invalid_signature" },
      { status: 401 },
    );
  }

  const orderCode = String(parsed.data.data.orderCode ?? "").trim();
  const receivedAmount = Number(parsed.data.data.amount ?? 0);
  const description = String(parsed.data.data.description ?? "").trim();
  const paymentLinkId =
    typeof parsed.data.data.paymentLinkId === "string"
      ? parsed.data.data.paymentLinkId
      : null;
  const dataCode =
    typeof parsed.data.data.code === "string"
      ? parsed.data.data.code
      : parsed.data.code;
  const providerMarkedSuccess =
    parsed.data.code === "00" &&
    parsed.data.success !== false &&
    dataCode === "00";

  if (!orderCode) {
    return NextResponse.json(
      { ok: false, error: "missing_order_code" },
      { status: 400 },
    );
  }

  // Non-success notification with zero money received -> safely ignore.
  if (!providerMarkedSuccess && receivedAmount <= 0) {
    return NextResponse.json({
      ok: true,
      ignored: true,
      reason: "non_success",
    });
  }

  const existing = await findPurchaseByOrderCodeAsync(orderCode);
  if (!existing) {
    const isPayosRegistrationPing =
      orderCode === "123" && description === "VQRIO123";

    await recordErrorLog({
      category: "payment",
      severity: isPayosRegistrationPing ? "warning" : "critical",
      route: WEBHOOK_ROUTE,
      message: `orphan_payment:${orderCode}`,
      contextJson: {
        orderCode,
        receivedAmount,
        description,
        paymentLinkId,
        isPayosRegistrationPing,
        manualResolutionOwner: "product_owner",
      },
    });

    if (isPayosRegistrationPing) {
      return NextResponse.json({
        ok: true,
        orphan: true,
      });
    }

    return NextResponse.json(
      { ok: false, error: "purchase_not_found" },
      { status: 404 },
    );
  }

  const effectivePaidAmount =
    receivedAmount > 0 ? receivedAmount : existing.amountVnd;
  const grantEvidence: Record<string, unknown> = {
    source: "payos_webhook",
    receivedAmountVnd: receivedAmount,
    expectedAmountVnd: existing.amountVnd,
    paymentLinkId,
    reference:
      typeof parsed.data.data.reference === "string"
        ? parsed.data.data.reference
        : null,
    transactionDateTime:
      typeof parsed.data.data.transactionDateTime === "string"
        ? parsed.data.data.transactionDateTime
        : null,
    providerCode: dataCode,
    payloadSuccess: parsed.data.success ?? null,
    verifiedAt: new Date().toISOString(),
  };

  try {
    const confirmed = await confirmPurchasePayment({
      payosOrderCode: orderCode,
      rawReceiptPayload: rawText,
      paidAmountVnd: effectivePaidAmount,
      grantEvidence,
      onAdmitDeliverable: async (entitlement) => {
        const { run } = await admitAndExecuteDeliverableRun(entitlement);
        return run.id;
      },
    });

    if (!confirmed.ok) {
      await recordErrorLog({
        category: "payment",
        severity: "critical",
        route: WEBHOOK_ROUTE,
        message: "payos_webhook_fulfillment_failed",
        accountId: existing.accountId,
        purchaseId: existing.id,
        contextJson: {
          orderCode,
          code: confirmed.code,
          error: confirmed.message,
          receivedAmount,
        },
      });
      return NextResponse.json(
        { ok: false, error: confirmed.code, message: confirmed.message },
        { status: 500 },
      );
    }

    // Delivery-first post-fulfillment incident logging (never blocks user access)
    if (receivedAmount > 0 && receivedAmount !== existing.amountVnd) {
      await recordErrorLog({
        category: "payment",
        severity: "error",
        route: WEBHOOK_ROUTE,
        message: `payment_amount_mismatch_delivered:${existing.id}`,
        accountId: existing.accountId,
        purchaseId: existing.id,
        contextJson: {
          orderCode,
          expectedAmountVnd: existing.amountVnd,
          receivedAmountVnd: receivedAmount,
          differenceVnd: receivedAmount - existing.amountVnd,
          manualResolutionOwner: "product_owner",
        },
      });
    }

    if (receivedAmount <= 0 && providerMarkedSuccess) {
      await recordErrorLog({
        category: "payment",
        severity: "error",
        route: WEBHOOK_ROUTE,
        message: `payment_amount_missing_fallback:${existing.id}`,
        accountId: existing.accountId,
        purchaseId: existing.id,
        contextJson: {
          orderCode,
          fallbackAmountVnd: effectivePaidAmount,
          manualResolutionOwner: "product_owner",
        },
      });
    }

    if (!providerMarkedSuccess && receivedAmount > 0) {
      await recordErrorLog({
        category: "payment",
        severity: "error",
        route: WEBHOOK_ROUTE,
        message: `payment_non_success_with_money_delivered:${existing.id}`,
        accountId: existing.accountId,
        purchaseId: existing.id,
        contextJson: {
          orderCode,
          providerCode: dataCode,
          payloadSuccess: parsed.data.success ?? null,
          receivedAmountVnd: receivedAmount,
          manualResolutionOwner: "product_owner",
        },
      });
    }

    if (
      paymentLinkId &&
      existing.payosPaymentLinkId &&
      paymentLinkId !== existing.payosPaymentLinkId
    ) {
      await recordErrorLog({
        category: "payment",
        severity: "warning",
        route: WEBHOOK_ROUTE,
        message: `payment_link_mismatch_delivered:${existing.id}`,
        accountId: existing.accountId,
        purchaseId: existing.id,
        contextJson: {
          orderCode,
          expectedPaymentLinkId: existing.payosPaymentLinkId,
          receivedPaymentLinkId: paymentLinkId,
          manualResolutionOwner: "product_owner",
        },
      });
    }

    return NextResponse.json({
      ok: true,
      ...confirmed.data,
    });
  } catch (err) {
    await recordErrorLog({
      category: "payment",
      severity: "critical",
      route: WEBHOOK_ROUTE,
      message: "payos_webhook_fulfillment_failed",
      accountId: existing.accountId,
      purchaseId: existing.id,
      contextJson: {
        orderCode,
        receivedAmount,
        error: String((err as Error | null)?.message ?? err).slice(0, 500),
      },
    });
    return NextResponse.json(
      { ok: false, error: "webhook_fulfillment_failed" },
      { status: 500 },
    );
  }
}
