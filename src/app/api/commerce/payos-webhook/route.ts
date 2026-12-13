import { NextResponse } from "next/server";
import { z } from "zod";
import {
  confirmPurchasePayment,
  findPurchaseByOrderCodeAsync,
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

/**
 * POST /api/commerce/payos-webhook
 * HMAC-SHA256 verified, strictly idempotent PayOS webhook:
 * - Verifies PayOS v2 sorted-key HMAC-SHA256 signature (fail-closed 401 on invalid signature)
 * - Grants pack/pass/bonus messages strictly ONCE (`F1.5-10`)
 * - Admits durable deliverable workflow run (or holds in `held_for_evidence` if evidence changed post-checkout `F1.5-12`)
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
    return NextResponse.json(
      { ok: false, error: "invalid_signature" },
      { status: 401 },
    );
  }

  const orderCode = String(parsed.data.data.orderCode ?? "");
  const amount = Number(parsed.data.data.amount ?? 0);
  if (!orderCode) {
    return NextResponse.json(
      { ok: false, error: "missing_order_code" },
      { status: 400 },
    );
  }

  const existing = await findPurchaseByOrderCodeAsync(orderCode);
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: "purchase_not_found" },
      { status: 404 },
    );
  }
  if (amount !== existing.amountVnd) {
    return NextResponse.json(
      {
        ok: false,
        error: "amount_mismatch",
        expected: existing.amountVnd,
        received: amount,
      },
      { status: 422 },
    );
  }

  const confirmed = await confirmPurchasePayment({
    payosOrderCode: orderCode,
    rawReceiptPayload: rawText,
    onAdmitDeliverable: async (entitlement) => {
      const { run } = await admitAndExecuteDeliverableRun(entitlement);
      return run.id;
    },
  });

  if (!confirmed.ok) {
    return NextResponse.json(
      { ok: false, error: confirmed.code, message: confirmed.message },
      { status: 422 },
    );
  }

  return NextResponse.json({
    ok: true,
    ...confirmed.data,
  });
}
