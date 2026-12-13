import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  runCommerceOperation,
  type CommerceHost,
} from "@anka-ventures/expert-commerce";
import { evaluateSkuEligibility, type SkuCode } from "@nobitax/tax-engine";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { getRepository, type NobitaxRepository, type TaxEntityRecord } from "@/lib/db";
import { evaluateEntityEvidence, getOrCreateEntityIntakeState } from "@/lib/nobi/state";
import {
  PRODUCT_CATALOG,
  resolvePurchasePrice,
  SELLABLE_CATALOG_ORDER,
  type ProductSku,
  type ResolvedPriceResult,
} from "./catalog";
import {
  getAccountPaidBalance,
  grantMessagesOnce,
  type AccountPaidBalance,
} from "./ledger";
import {
  deleteCommerceClaim,
  findEntitlementByPurchaseId,
  findPurchaseById,
  findPurchaseByOrderCode,
  getCommerceClaim,
  listAccountPaidSkus,
  nextPayosOrderCode,
  recordWebhookReceiptHash,
  saveEntitlement,
  savePurchase,
  setCommerceClaim,
  type EntitlementRecord,
  type PurchaseRecord,
} from "./store";

export const POST_PAYMENT_HOLD_COPY_TEMPLATE =
  "Phát hiện chứng từ vừa thay đổi hoặc chưa đọc được ở mục {MissingList}. Lượt tạo hồ sơ bạn đã thanh toán vẫn được giữ nguyên (chưa tính hoàn tất) cho đến khi bạn bổ sung hoặc xác nhận lại.";

export interface CatalogItemView {
  sku: ProductSku;
  name: string;
  kind: "anchor" | "pack" | "pass";
  basePriceVnd: number;
  finalPriceVnd: number;
  firstTimeApplied: boolean;
  discountBadge: string | null;
  compactPrice: string;
  bonusMessages: number;
  tagline: string;
  bullets: readonly string[];
  sellable: boolean;
  eligible: boolean;
  checkoutAllowed: boolean;
  blockReasonCode?: string;
  blockDetail?: string;
  intakeGateMessage?: string;
  evidenceSummary?: {
    entityId: string;
    entityName: string;
    done: number;
    total: number;
    complete: boolean;
    evidenceRevision: number;
    evidenceLine: string;
  };
}

export interface CatalogResponseView {
  commerceFree: boolean;
  neutralReaderCard?: string;
  firstTimeOfferAvailable: boolean;
  paidBalance: AccountPaidBalance;
  items: CatalogItemView[];
}

export async function buildCatalogForAccount(
  input: {
    accountId: string;
    entityId?: string;
    commerceFree?: boolean;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<CatalogResponseView> {
  const paidBalance = getAccountPaidBalance(input.accountId);
  if (input.commerceFree) {
    return {
      commerceFree: true,
      neutralReaderCard: CHAT_COPY.commerceFreeReaderCard,
      firstTimeOfferAvailable: false,
      paidBalance,
      items: [],
    };
  }

  let entity: TaxEntityRecord | null = null;
  if (input.entityId) {
    entity = await repo.findTaxEntityById(input.accountId, input.entityId);
  }
  if (!entity) {
    entity = await repo.getActiveTaxEntity(input.accountId);
  }

  const evaluated = entity ? await evaluateEntityEvidence(entity, repo) : null;
  const intakeState = entity ? getOrCreateEntityIntakeState(entity) : null;
  const lookupPaid = async () => listAccountPaidSkus(input.accountId);

  const items: CatalogItemView[] = [];
  let firstTimeOfferAvailable = false;

  // Notice: `tax_rescue` is deliberately excluded from SELLABLE_CATALOG_ORDER (sellable=false)!
  for (const sku of SELLABLE_CATALOG_ORDER) {
    const cfg = PRODUCT_CATALOG[sku];
    const price: ResolvedPriceResult = await resolvePurchasePrice(sku, lookupPaid);
    if (sku === "msg_pack_s" && price.firstTimeApplied) {
      firstTimeOfferAvailable = true;
    }

    if (cfg.kind !== "anchor") {
      items.push({
        sku,
        name: cfg.name,
        kind: cfg.kind,
        basePriceVnd: price.basePriceVnd,
        finalPriceVnd: price.finalPriceVnd,
        firstTimeApplied: price.firstTimeApplied,
        discountBadge: price.discountBadge,
        compactPrice: cfg.compactPrice,
        bonusMessages: cfg.bonusMessages,
        tagline: cfg.tagline,
        bullets: cfg.bullets,
        sellable: cfg.sellable,
        eligible: true,
        checkoutAllowed: true,
      });
      continue;
    }

    if (!entity || !evaluated || !intakeState) {
      items.push({
        sku,
        name: cfg.name,
        kind: cfg.kind,
        basePriceVnd: price.basePriceVnd,
        finalPriceVnd: price.finalPriceVnd,
        firstTimeApplied: false,
        discountBadge: null,
        compactPrice: cfg.compactPrice,
        bonusMessages: cfg.bonusMessages,
        tagline: cfg.tagline,
        bullets: cfg.bullets,
        sellable: cfg.sellable,
        eligible: false,
        checkoutAllowed: false,
        blockReasonCode: "no_active_entity",
        blockDetail: "Cần tạo chủ thể thuế trước khi chọn gói báo cáo.",
      });
      continue;
    }

    const elig = evaluateSkuEligibility({
      sku: sku as SkuCode,
      entityType: entity.entityType,
      hkdMethod: intakeState.hkdMethod,
      freelancerClassification: intakeState.freelancerClassification,
      evidenceComplete: evaluated.gapAnalysis.complete,
      hasRuleUnderReview: intakeState.rulesUnderReviewCount > 0,
    });

    const done = evaluated.gapAnalysis.doneCount;
    const total = evaluated.gapAnalysis.totalCount;
    const intakeGateMessage =
      elig.eligible && !elig.checkoutAllowed && elig.reasonCode === "evidence_incomplete"
        ? CHAT_COPY.intakeFirstGateWeb
            .replace("{X}", String(done))
            .replace("{Y}", String(total))
        : undefined;

    items.push({
      sku,
      name: cfg.name,
      kind: cfg.kind,
      basePriceVnd: price.basePriceVnd,
      finalPriceVnd: price.finalPriceVnd,
      firstTimeApplied: false,
      discountBadge: null,
      compactPrice: cfg.compactPrice,
      bonusMessages: cfg.bonusMessages,
      tagline: cfg.tagline,
      bullets: cfg.bullets,
      sellable: cfg.sellable,
      eligible: elig.eligible,
      checkoutAllowed: elig.checkoutAllowed,
      blockReasonCode: elig.reasonCode,
      blockDetail: elig.detail,
      intakeGateMessage,
      evidenceSummary: {
        entityId: entity.id,
        entityName: entity.customName,
        done,
        total,
        complete: evaluated.gapAnalysis.complete,
        evidenceRevision: entity.evidenceRevision,
        evidenceLine: `Hồ sơ hiện tại: đã đủ ${done}/${total} chứng từ cho ${entity.customName}`,
      },
    });
  }

  return {
    commerceFree: false,
    firstTimeOfferAvailable,
    paidBalance,
    items,
  };
}

export interface CreateCheckoutInput {
  accountId: string;
  sku: ProductSku;
  entityId?: string;
  commerceFree?: boolean;
  idempotencyKey?: string;
}

export interface CheckoutRefusal {
  code:
    | "sku_not_sellable"
    | "commerce_free_surface"
    | "no_active_entity"
    | "evidence_incomplete"
    | "unsupported_method"
    | "needs_classification"
    | "needs_business_entity"
    | "entity_type"
    | "rule_under_review"
    | "unknown_sku";
  httpStatus: number;
  message: string;
  missingSummaryList?: readonly string[];
  done?: number;
  total?: number;
}

export interface CheckoutOutput {
  purchase: PurchaseRecord;
  replayed: boolean;
}

export type CreateCheckoutResult =
  | { ok: true; purchase: PurchaseRecord; replayed: boolean }
  | { ok: false; refusal: CheckoutRefusal };

/**
 * Create a PayOS checkout intent via `@anka-ventures/expert-commerce` `runCommerceOperation`.
 * Enforces:
 * - `tax_rescue` -> `403 sku_not_sellable` (zero purchase created)
 * - Reader / commerce-free surface -> `403 commerce_free_surface`
 * - Server-side SKU eligibility (`F1.5-08`) -> `422`
 * - Server-side intake-first completeness gate (`F1.5-09`) -> `422 evidence_incomplete` (zero purchase created!)
 */
export async function createCheckout(
  input: CreateCheckoutInput,
  repo: NobitaxRepository = getRepository(),
): Promise<CreateCheckoutResult> {
  const idempKey =
    input.idempotencyKey ?? `chk_${input.accountId}_${input.sku}_${randomUUID()}`;

  interface CheckoutClaim {
    operationKey: string;
    entityId: string | null;
    taxYear: number | null;
    evidenceRevision: number | null;
    evidenceSnapshotHash: string | null;
    resolvedPrice: ResolvedPriceResult;
  }

  const host: CommerceHost<
    CreateCheckoutInput,
    CheckoutClaim,
    PurchaseRecord,
    { purchaseId: string },
    CheckoutRefusal
  > = {
    async claim({ request }) {
      const opKey = `checkout:${idempKey}`;
      const existing = getCommerceClaim(opKey);
      if (existing?.status === "settled" && existing.output && existing.receipt) {
        return {
          kind: "replay",
          saved: {
            kind: "settled",
            output: existing.output as PurchaseRecord,
            receipt: existing.receipt as { purchaseId: string },
          },
        };
      }
      if (existing?.status === "claimed") {
        return { kind: "busy" };
      }

      const cfg = PRODUCT_CATALOG[request.sku];
      if (!cfg) {
        return {
          kind: "refused",
          reason: {
            code: "unknown_sku",
            httpStatus: 400,
            message: `Unknown product SKU: ${String(request.sku)}`,
          },
        };
      }

      if (request.commerceFree) {
        return {
          kind: "refused",
          reason: {
            code: "commerce_free_surface",
            httpStatus: 403,
            message: CHAT_COPY.commerceFreeReaderCard,
          },
        };
      }

      // Hard refusal for tax_rescue (`sellable = false`)
      if (!cfg.sellable || request.sku === "tax_rescue") {
        return {
          kind: "refused",
          reason: {
            code: "sku_not_sellable",
            httpStatus: 403,
            message:
              "Gói Hồ Sơ Gỡ Rối & Giải Trình Thuế (tax_rescue) chưa mở bán (sellable = false).",
          },
        };
      }

      return repo.withAccountLock(request.accountId, async () => {
        let entityId: string | null = null;
        let taxYear: number | null = null;
        let evidenceRevision: number | null = null;
        let evidenceSnapshotHash: string | null = null;

        if (cfg.kind === "anchor") {
          const entity = request.entityId
            ? await repo.findTaxEntityById(request.accountId, request.entityId)
            : await repo.getActiveTaxEntity(request.accountId);
          if (!entity) {
            return {
              kind: "refused" as const,
              reason: {
                code: "no_active_entity" as const,
                httpStatus: 422,
                message: "Cần chọn một chủ thể thuế hợp lệ trước khi thanh toán.",
              },
            };
          }

          const evaluated = await evaluateEntityEvidence(entity, repo);
          const intake = getOrCreateEntityIntakeState(entity);
          const elig = evaluateSkuEligibility({
            sku: request.sku as SkuCode,
            entityType: entity.entityType,
            hkdMethod: intake.hkdMethod,
            freelancerClassification: intake.freelancerClassification,
            evidenceComplete: evaluated.gapAnalysis.complete,
            hasRuleUnderReview: intake.rulesUnderReviewCount > 0,
          });

          if (!elig.checkoutAllowed) {
            const code =
              elig.reasonCode === "not_yet_sold"
                ? "sku_not_sellable"
                : elig.reasonCode ?? "evidence_incomplete";
            return {
              kind: "refused" as const,
              reason: {
                code,
                httpStatus: code === "sku_not_sellable" ? 403 : 422,
                message:
                  code === "evidence_incomplete"
                    ? CHAT_COPY.intakeFirstGateWeb
                        .replace("{X}", String(evaluated.gapAnalysis.doneCount))
                        .replace("{Y}", String(evaluated.gapAnalysis.totalCount))
                    : elig.detail,
                missingSummaryList: evaluated.gapAnalysis.missingSummaryList,
                done: evaluated.gapAnalysis.doneCount,
                total: evaluated.gapAnalysis.totalCount,
              },
            };
          }

          entityId = entity.id;
          taxYear = entity.taxYear;
          evidenceRevision = entity.evidenceRevision;
          evidenceSnapshotHash = evaluated.evidenceSnapshotHash;
        }

        const resolvedPrice = await resolvePurchasePrice(request.sku, async () =>
          listAccountPaidSkus(request.accountId),
        );

        setCommerceClaim({ operationKey: opKey, status: "claimed" });
        return {
          kind: "acquired" as const,
          claim: {
            operationKey: opKey,
            entityId,
            taxYear,
            evidenceRevision,
            evidenceSnapshotHash,
            resolvedPrice,
          },
        };
      });
    },

    async execute({ request, claim }) {
      const orderCode = nextPayosOrderCode();
      const now = Date.now();
      const purchaseId = `pur_${randomUUID()}`;
      const transferNote = `NOBITAX ${orderCode}`;
      const payosQrUrl = `https://img.vietqr.io/image/970407-NOBITAX-compact2.png?amount=${claim.resolvedPrice.finalPriceVnd}&addInfo=${encodeURIComponent(transferNote)}`;

      const purchase: PurchaseRecord = {
        id: purchaseId,
        idempotencyKey: idempKey,
        accountId: request.accountId,
        entityId: claim.entityId,
        taxYear: claim.taxYear,
        sku: request.sku,
        amountVnd: claim.resolvedPrice.finalPriceVnd,
        firstTimeDiscountApplied: claim.resolvedPrice.firstTimeApplied,
        status: "pending",
        evidenceRevision: claim.evidenceRevision,
        evidenceSnapshotHash: claim.evidenceSnapshotHash,
        payosOrderCode: orderCode,
        payosQrUrl,
        payosTransferNote: transferNote,
        receiptHash: null,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 15 * 60 * 1000).toISOString(),
        paidAt: null,
      };
      return { kind: "succeeded", output: purchase };
    },

    async persist({ output }) {
      savePurchase(output);
      return { kind: "persisted" };
    },

    async settle({ claim, output }) {
      const receipt = { purchaseId: output.id };
      setCommerceClaim({
        operationKey: claim.operationKey,
        status: "settled",
        output,
        receipt,
      });
      return { kind: "settled", receipt };
    },

    async compensate({ claim }) {
      deleteCommerceClaim(claim.operationKey);
      return { kind: "compensated" };
    },
  };

  const result = await runCommerceOperation({ request: input, host });

  if (result.kind === "completed") {
    return {
      ok: true,
      purchase: result.output,
      replayed: result.source === "replayed",
    };
  }
  if (result.kind === "refused") {
    return { ok: false, refusal: result.reason };
  }
  return {
    ok: false,
    refusal: {
      code: "unknown_sku",
      httpStatus: 500,
      message: `Checkout operation halted in state: ${result.kind}`,
    },
  };
}

// ===== PayOS HMAC-SHA256 Signing & Verification =====

export function getPayosChecksumKey(): string {
  return process.env.PAYOS_CHECKSUM_KEY?.trim() || "dev-payos-checksum-key";
}

export function computePayosWebhookSignature(
  data: Record<string, unknown>,
  checksumKey: string = getPayosChecksumKey(),
): string {
  const sortedKeys = Object.keys(data).sort();
  const canonical = sortedKeys
    .map((k) => {
      const v = data[k];
      const str =
        v === null || v === undefined
          ? ""
          : typeof v === "object"
            ? JSON.stringify(v)
            : String(v);
      return `${k}=${str}`;
    })
    .join("&");
  return createHmac("sha256", checksumKey).update(canonical).digest("hex");
}

export function verifyPayosWebhookSignature(
  data: Record<string, unknown>,
  providedSignature: string,
  checksumKey: string = getPayosChecksumKey(),
): boolean {
  if (!providedSignature || !/^[0-9a-f]{64}$/i.test(providedSignature.trim())) {
    return false;
  }
  const expected = computePayosWebhookSignature(data, checksumKey);
  const a = Buffer.from(providedSignature.trim().toLowerCase(), "utf8");
  const b = Buffer.from(expected.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ConfirmPaymentInput {
  purchaseId?: string;
  payosOrderCode?: string;
  rawReceiptPayload: string;
  onAdmitDeliverable?: (entitlement: EntitlementRecord) => Promise<string>;
}

export interface ConfirmPaymentOutput {
  purchase: PurchaseRecord;
  entitlement: EntitlementRecord | null;
  bonusMessagesGranted: number;
  paidBalance: AccountPaidBalance;
  deliverableRunId: string | null;
  heldForEvidence: boolean;
  replayed: boolean;
}

export type ConfirmPaymentResult =
  | { ok: true; data: ConfirmPaymentOutput }
  | { ok: false; code: "purchase_not_found" | "amount_mismatch" | "payment_failed"; message: string };

/**
 * Idempotent payment confirmation through `@anka-ventures/expert-commerce` `runCommerceOperation`:
 * - Marks purchase `paid` strictly once
 * - Grants pack/pass/bonus messages strictly ONCE (F1.5-10)
 * - For anchor SKUs (`risk_audit`, `filing_pack`), re-checks evidence completeness at admission:
 *   - Complete -> entitlement `admitted` & admits durable deliverable run
 *   - Changed/invalidated since checkout -> entitlement `held_for_evidence` (F1.5-12) with bonus granted ONCE and ZERO run admitted!
 */
export async function confirmPurchasePayment(
  input: ConfirmPaymentInput,
  repo: NobitaxRepository = getRepository(),
): Promise<ConfirmPaymentResult> {
  const purchase = input.purchaseId
    ? findPurchaseById(input.purchaseId)
    : input.payosOrderCode
      ? findPurchaseByOrderCode(input.payosOrderCode)
      : null;

  if (!purchase) {
    return {
      ok: false,
      code: "purchase_not_found",
      message: "Purchase not found for confirmation.",
    };
  }

  const receiptHash = createHash("sha256")
    .update(input.rawReceiptPayload)
    .digest("hex");
  const opKey = `confirm_payment:${purchase.id}`;

  interface ConfirmClaim {
    operationKey: string;
    purchase: PurchaseRecord;
  }

  const host: CommerceHost<
    ConfirmPaymentInput,
    ConfirmClaim,
    ConfirmPaymentOutput,
    { purchaseId: string; receiptHash: string },
    { code: "purchase_not_found" | "payment_failed"; message: string }
  > = {
    async claim() {
      const existing = getCommerceClaim(opKey);
      if (existing?.status === "settled" && existing.output && existing.receipt) {
        const savedOut = existing.output as ConfirmPaymentOutput;
        return {
          kind: "replay",
          saved: {
            kind: "settled",
            output: { ...savedOut, replayed: true },
            receipt: existing.receipt as { purchaseId: string; receiptHash: string },
          },
        };
      }
      if (existing?.status === "claimed") {
        return { kind: "busy" };
      }

      const fresh = findPurchaseById(purchase.id);
      if (!fresh) {
        return {
          kind: "refused",
          reason: { code: "purchase_not_found", message: "Purchase missing" },
        };
      }

      setCommerceClaim({ operationKey: opKey, status: "claimed" });
      return {
        kind: "acquired",
        claim: { operationKey: opKey, purchase: fresh },
      };
    },

    async execute({ request, claim }) {
      const lockedRes = await repo.withAccountLock(
        claim.purchase.accountId,
        async () => {
          recordWebhookReceiptHash(receiptHash);
          const now = new Date().toISOString();
          const cfg = PRODUCT_CATALOG[claim.purchase.sku];

          const paidPurchase: PurchaseRecord = {
            ...claim.purchase,
            status: "paid",
            receiptHash,
            paidAt: claim.purchase.paidAt ?? now,
          };
          savePurchase(paidPurchase);

          // Grant messages strictly ONCE keyed by purchase.id (F1.5-10, F1.5-12)
          const sourceKind =
            cfg.kind === "pass" ? "pass" : cfg.kind === "pack" ? "pack" : "bonus";
          const expiresAt =
            cfg.kind === "pass" && cfg.durationDays
              ? new Date(Date.now() + cfg.durationDays * 86_400_000).toISOString()
              : null;
          const grantRes = grantMessagesOnce({
            accountId: paidPurchase.accountId,
            amount: cfg.bonusMessages,
            sourceKind,
            sourceRef: paidPurchase.id,
            expiresAt,
          });

          let entitlement: EntitlementRecord | null = null;
          let shouldAdmit = false;
          let heldForEvidence = false;

          if (cfg.kind === "anchor" && paidPurchase.entityId && paidPurchase.taxYear) {
            const existingEnt = findEntitlementByPurchaseId(paidPurchase.id);
            const entity = await repo.findTaxEntityById(
              paidPurchase.accountId,
              paidPurchase.entityId,
            );
            const evaluated = entity
              ? await evaluateEntityEvidence(entity, repo)
              : null;

            const stillComplete = Boolean(evaluated && evaluated.gapAnalysis.complete);
            const entId = existingEnt?.id ?? `entl_${randomUUID()}`;

            if (!stillComplete) {
              // F1.5-12: Rare post-payment evidence hold (outside workflow prepare checkpoint!)
              heldForEvidence = true;
              const missingStr =
                evaluated?.gapAnalysis.missingSummaryList.join("; ") ||
                "Chứng từ chưa đầy đủ";
              entitlement = saveEntitlement({
                id: entId,
                purchaseId: paidPurchase.id,
                accountId: paidPurchase.accountId,
                entityId: paidPurchase.entityId,
                taxYear: paidPurchase.taxYear,
                sku: paidPurchase.sku,
                status: "held_for_evidence",
                holdReason: "evidence_changed_after_checkout",
                holdMessage: POST_PAYMENT_HOLD_COPY_TEMPLATE.replace(
                  "{MissingList}",
                  missingStr,
                ),
                deliverableRunId: null,
                createdAt: existingEnt?.createdAt ?? now,
                updatedAt: now,
              });
            } else {
              entitlement = saveEntitlement({
                id: entId,
                purchaseId: paidPurchase.id,
                accountId: paidPurchase.accountId,
                entityId: paidPurchase.entityId,
                taxYear: paidPurchase.taxYear,
                sku: paidPurchase.sku,
                status: "admitted",
                holdReason: null,
                holdMessage: null,
                deliverableRunId: existingEnt?.deliverableRunId ?? null,
                createdAt: existingEnt?.createdAt ?? now,
                updatedAt: now,
              });
              shouldAdmit = Boolean(
                request.onAdmitDeliverable && !entitlement.deliverableRunId,
              );
            }
          }

          return {
            paidPurchase,
            entitlement,
            bonusMessagesGranted: grantRes.granted ? cfg.bonusMessages : 0,
            paidBalance: grantRes.balance,
            heldForEvidence,
            shouldAdmit,
          };
        },
      );

      // Run durable deliverable admission OUTSIDE the account lock to prevent re-entrant lock deadlock
      let finalEntitlement = lockedRes.entitlement;
      let deliverableRunId = finalEntitlement?.deliverableRunId ?? null;
      if (
        lockedRes.shouldAdmit &&
        finalEntitlement &&
        request.onAdmitDeliverable
      ) {
        deliverableRunId = await request.onAdmitDeliverable(finalEntitlement);
        const latestEnt = findEntitlementByPurchaseId(lockedRes.paidPurchase.id);
        finalEntitlement = saveEntitlement({
          ...(latestEnt ?? finalEntitlement),
          deliverableRunId,
          updatedAt: new Date().toISOString(),
        });
      }

      const output: ConfirmPaymentOutput = {
        purchase: lockedRes.paidPurchase,
        entitlement: finalEntitlement,
        bonusMessagesGranted: lockedRes.bonusMessagesGranted,
        paidBalance: lockedRes.paidBalance,
        deliverableRunId,
        heldForEvidence: lockedRes.heldForEvidence,
        replayed: false,
      };
      return { kind: "succeeded", output };
    },

    async persist() {
      return { kind: "persisted" };
    },

    async settle({ claim, output }) {
      const receipt = { purchaseId: output.purchase.id, receiptHash };
      setCommerceClaim({
        operationKey: claim.operationKey,
        status: "settled",
        output,
        receipt,
      });
      return { kind: "settled", receipt };
    },

    async compensate({ claim }) {
      deleteCommerceClaim(claim.operationKey);
      return { kind: "compensated" };
    },
  };

  const result = await runCommerceOperation({ request: input, host });

  if (result.kind === "completed") {
    return {
      ok: true,
      data: {
        ...result.output,
        replayed: result.source === "replayed",
      },
    };
  }
  if (result.kind === "refused") {
    return {
      ok: false,
      code: result.reason.code,
      message: result.reason.message,
    };
  }
  return {
    ok: false,
    code: "payment_failed",
    message: `Payment confirmation halted in state: ${result.kind}`,
  };
}

/**
 * Resume a held entitlement once the user restores missing evidence (F1.5-12).
 * Does NOT grant bonus messages a second time!
 */
export async function resumeHeldEntitlement(
  input: {
    accountId: string;
    purchaseId: string;
    onAdmitDeliverable: (entitlement: EntitlementRecord) => Promise<string>;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { ok: true; entitlement: EntitlementRecord; deliverableRunId: string }
  | { ok: false; code: "not_found" | "still_incomplete"; message: string }
> {
  const check = await repo.withAccountLock(input.accountId, async () => {
    const ent = findEntitlementByPurchaseId(input.purchaseId);
    if (!ent || ent.accountId !== input.accountId) {
      return {
        kind: "err" as const,
        code: "not_found" as const,
        message: "Entitlement not found.",
      };
    }
    if (ent.status === "admitted" || ent.status === "published") {
      return {
        kind: "already" as const,
        entitlement: ent,
        deliverableRunId: ent.deliverableRunId ?? "",
      };
    }

    const entity = await repo.findTaxEntityById(ent.accountId, ent.entityId);
    if (!entity) {
      return {
        kind: "err" as const,
        code: "not_found" as const,
        message: "Entity not found.",
      };
    }
    const evaluated = await evaluateEntityEvidence(entity, repo);
    if (!evaluated.gapAnalysis.complete) {
      return {
        kind: "err" as const,
        code: "still_incomplete" as const,
        message: POST_PAYMENT_HOLD_COPY_TEMPLATE.replace(
          "{MissingList}",
          evaluated.gapAnalysis.missingSummaryList.join("; "),
        ),
      };
    }

    const admitted = saveEntitlement({
      ...ent,
      status: "admitted",
      holdReason: null,
      holdMessage: null,
      updatedAt: new Date().toISOString(),
    });
    return { kind: "admit" as const, entitlement: admitted };
  });

  if (check.kind === "err") {
    return { ok: false, code: check.code, message: check.message };
  }
  if (check.kind === "already") {
    return {
      ok: true,
      entitlement: check.entitlement,
      deliverableRunId: check.deliverableRunId,
    };
  }

  // Admit & run workflow outside the account lock
  const runId = await input.onAdmitDeliverable(check.entitlement);
  const latest = findEntitlementByPurchaseId(input.purchaseId) ?? check.entitlement;
  const updated = saveEntitlement({
    ...latest,
    deliverableRunId: runId,
    updatedAt: new Date().toISOString(),
  });
  return { ok: true, entitlement: updated, deliverableRunId: runId };
}
