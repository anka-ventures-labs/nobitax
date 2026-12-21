import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  confirmPurchasePayment,
  isDevPayosMockEnabled,
  findPurchaseByIdAsync,
} from "@/lib/commerce";
import { admitAndExecuteDeliverableRun } from "@/lib/deliverables";

const DevConfirmSchema = z.object({
  purchaseId: z.string().min(1),
});

/**
 * POST /api/commerce/dev-confirm
 * Dev-only instant payment confirmation simulator strictly gated behind `NOBITAX_DEV_PAYOS_MOCK=1`.
 * Executes the exact same `@anka-ventures/expert-commerce` confirmation + `@anka-ventures/expert-workflows`
 * deliverable admission pipeline as the real PayOS webhook.
 */
export async function POST(request: Request) {
  if (!isDevPayosMockEnabled() || process.env.NOBITAX_DEV_PAYOS_MOCK !== "1") {
    return NextResponse.json(
      {
        ok: false,
        error: "dev_payos_mock_disabled",
        message: "Dev PayOS confirmation is only enabled when NOBITAX_DEV_PAYOS_MOCK=1.",
      },
      { status: 403 },
    );
  }

  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = DevConfirmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const existing = await findPurchaseByIdAsync(parsed.data.purchaseId);
  if (!existing || existing.accountId !== auth.account.id) {
    return NextResponse.json({ error: "purchase_not_found" }, { status: 404 });
  }

  const confirmed = await confirmPurchasePayment({
    purchaseId: existing.id,
    rawReceiptPayload: JSON.stringify({
      source: "dev_payos_mock",
      purchaseId: existing.id,
      orderCode: existing.payosOrderCode,
      amount: existing.amountVnd,
    }),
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
