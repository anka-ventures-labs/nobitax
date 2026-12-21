import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  bankNameFromBin,
  createCheckout,
  isDevPayosMockEnabled,
  isPayosLiveConfigured,
  type ProductSku,
} from "@/lib/commerce";

const CheckoutRequestSchema = z.object({
  sku: z.enum([
    "risk_audit",
    "filing_pack",
    "tax_rescue",
    "msg_pack_unlock_mini",
    "msg_pack_s",
    "monthly_pass",
  ]),
  entityId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).max(160).optional(),
});

/**
 * POST /api/commerce/checkout
 * - Refuses `tax_rescue` with `403 sku_not_sellable` (zero purchase row created).
 * - Refuses reader / commerce-free sessions with `403 commerce_free_surface`.
 * - Refuses incomplete anchor intake with `422 evidence_incomplete` (`F1.5-09`).
 * - Refuses ineligible entity/method combinations with `422` (`F1.5-08`).
 * - Creates PayOS VietQR checkout via `@anka-ventures/expert-commerce` `runCommerceOperation`.
 */
export async function POST(request: Request) {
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

  const parsed = CheckoutRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await createCheckout({
    accountId: auth.account.id,
    sku: parsed.data.sku as ProductSku,
    entityId: parsed.data.entityId,
    commerceFree: auth.session.commerceFree,
    idempotencyKey: parsed.data.idempotencyKey,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.refusal.code,
        message: result.refusal.message,
        missingSummaryList: result.refusal.missingSummaryList,
        done: result.refusal.done,
        total: result.refusal.total,
      },
      { status: result.refusal.httpStatus },
    );
  }

  return NextResponse.json({
    ok: true,
    replayed: result.replayed,
    purchase: result.purchase,
    payosMode:
      isPayosLiveConfigured() && !isDevPayosMockEnabled() ? "live" : "mock",
    payosBankName: bankNameFromBin(result.purchase.payosBin),
    devMockEnabled: isDevPayosMockEnabled() && process.env.NOBITAX_DEV_PAYOS_MOCK === "1",
  });
}
