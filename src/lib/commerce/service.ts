import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  runCommerceOperation,
  type CommerceHost,
} from "@anka-ventures/expert-commerce";
import { evaluateSkuEligibility, type SkuCode } from "@nobitax/tax-engine";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { getRepository, type NobitaxRepository, type TaxEntityRecord } from "@/lib/db";
import {
  evaluateEntityEvidence,
  evaluateFilingProfileGate,
  getEntityFilingProfileAsync,
  getOrCreateEntityIntakeState,
} from "@/lib/nobi/state";
import {
  isSkuSellableNow,
  PRODUCT_CATALOG,
  resolvePurchasePrice,
  SELLABLE_CATALOG_ORDER,
  type ProductSku,
  type ResolvedPriceResult,
} from "./catalog";
import {
  getAccountPaidBalanceAsync,
  grantMessagesOnceAsync,
  type AccountPaidBalance,
} from "./ledger";
import {
  createPayosPaymentLink,
  PayosLinkCreationError,
  PayosUnconfiguredError,
} from "./payos";
import {
  deleteCommerceClaimAsync,
  findEntitlementByPurchaseIdAsync,
  findPurchaseByIdAsync,
  findPurchaseByOrderCodeAsync,
  listAccountPaidSkusAsync,
  nextPayosOrderCodeAsync,
  recordWebhookReceiptHashAsync,
  saveEntitlementAsync,
  savePurchaseAsync,
  setCommerceClaimAsync,
  tryAcquireCommerceClaimAsync,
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
  profileGate?: {
    complete: boolean;
    missing: string[];
    filledCount: number;
    totalCount: number;
  };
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
  /** True only while user has never purchased any paid SKU yet (Moon unlock gate parity). */
  unlockGateActive: boolean;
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
  const paidBalance = await getAccountPaidBalanceAsync(input.accountId, Date.now(), repo);
  if (input.commerceFree) {
    return {
      commerceFree: true,
      neutralReaderCard: CHAT_COPY.commerceFreeReaderCard,
      unlockGateActive: false,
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
  const filingProfile = entity ? await getEntityFilingProfileAsync(entity) : null;
  const paidSkus = await listAccountPaidSkusAsync(input.accountId, repo);
  const unlockGateActive = paidSkus.length === 0;
  const lookupPaid = async () => paidSkus;

  const items: CatalogItemView[] = [];
  let firstTimeOfferAvailable = false;

  for (const sku of SELLABLE_CATALOG_ORDER) {
    const cfg = PRODUCT_CATALOG[sku];
    const skuSellable = isSkuSellableNow(sku);
    const price: ResolvedPriceResult = await resolvePurchasePrice(sku, lookupPaid);
    if (sku === "msg_pack_s" && price.firstTimeApplied) {
      firstTimeOfferAvailable = true;
    }

    if (cfg.kind !== "anchor") {
      // Moon parity: msg_pack_unlock_mini is strictly one-time for first-time (un-unlocked) users only.
      const unlockEligible = !cfg.unlockGateOnly || unlockGateActive;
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
        eligible: unlockEligible,
        checkoutAllowed: unlockEligible,
        ...(unlockEligible
          ? {}
          : {
              blockReasonCode: "unlock_pack_already_used",
              blockDetail: "Gói mở khóa nhanh chỉ áp dụng một lần cho người dùng mới.",
            }),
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

    const profileGate = evaluateFilingProfileGate(
      entity,
      filingProfile,
      sku as "risk_audit" | "filing_pack" | "tax_rescue",
    );

    const effectiveEligible = skuSellable && elig.eligible;
    const effectiveCheckoutAllowed =
      skuSellable && elig.checkoutAllowed && profileGate.complete;
    const effectiveBlockCode = !skuSellable
      ? "sku_not_sellable"
      : !elig.checkoutAllowed
        ? elig.reasonCode
        : !profileGate.complete
          ? "filing_profile_incomplete"
          : undefined;
    const effectiveBlockDetail = !skuSellable
      ? `Gói ${cfg.name} hiện chưa mở bán trên môi trường này.`
      : !elig.checkoutAllowed
        ? elig.detail
        : !profileGate.complete
          ? `Cần hoàn thiện đủ ${profileGate.filledCount}/${profileGate.totalCount} thông tin tờ khai trước khi thanh toán để hồ sơ điền sẵn 100%.`
          : undefined;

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
      sellable: skuSellable,
      eligible: effectiveEligible,
      checkoutAllowed: effectiveCheckoutAllowed,
      blockReasonCode: effectiveBlockCode,
      blockDetail: effectiveBlockDetail,
      intakeGateMessage,
      profileGate,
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
    unlockGateActive,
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
    | "filing_profile_incomplete"
    | "unsupported_method"
    | "needs_classification"
    | "needs_business_entity"
    | "entity_type"
    | "rule_under_review"
    | "idempotency_key_conflict"
    | "payos_unconfigured"
    | "payos_link_creation_failed"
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
 * - Unsellable / feature-gated SKU (e.g. `tax_rescue` when disabled in production) -> `403 sku_not_sellable`
 * - Reader / commerce-free surface -> `403 commerce_free_surface`
 * - Server-side SKU eligibility (`F1.5-08`) -> `422`
 * - Server-side intake-first completeness gate (`F1.5-09`) -> `422 evidence_incomplete`
 * - Server-side filing profile gate (`C5 / TA-7`) -> `422 filing_profile_incomplete`
 * - Sol R2: Idempotency key strictly scoped to `(account_id, idempotency_key)` with full ownership,
 *   commerce-free, SKU, eligibility, and current evidence completeness verification BEFORE replay!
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

      if (!isSkuSellableNow(request.sku)) {
        return {
          kind: "refused",
          reason: {
            code: "sku_not_sellable",
            httpStatus: 403,
            message: `Gói ${cfg.name} hiện chưa mở bán.`,
          },
        };
      }

      // Scope checkout idempotency strictly to (account_id, idempotency_key)
      const opKey = `checkout:${request.accountId}:${idempKey}`;

      return repo.withAccountLock(request.accountId, async () => {
        let entityId: string | null = null;
        let taxYear: number | null = null;
        let evidenceRevision: number | null = null;
        let evidenceSnapshotHash: string | null = null;

        // Moon parity: msg_pack_unlock_mini is strictly one-time for first-time (un-unlocked) users only.
        if (cfg.unlockGateOnly) {
          const existingPaid = await listAccountPaidSkusAsync(request.accountId, repo);
          if (existingPaid.length > 0) {
            return {
              kind: "refused" as const,
              reason: {
                code: "sku_not_sellable" as const,
                httpStatus: 403,
                message: "Gói mở khóa nhanh chỉ áp dụng một lần cho người dùng mới.",
              },
            };
          }
        }

        // Verify current commerce eligibility & evidence completeness BEFORE replaying or creating!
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

          const profile = await getEntityFilingProfileAsync(entity);
          const profileGate = evaluateFilingProfileGate(
            entity,
            profile,
            request.sku as "risk_audit" | "filing_pack" | "tax_rescue",
          );
          if (!profileGate.complete) {
            return {
              kind: "refused" as const,
              reason: {
                code: "filing_profile_incomplete" as const,
                httpStatus: 422,
                message: `Cần hoàn thiện đủ thông tin tờ khai (${profileGate.filledCount}/${profileGate.totalCount}) trước khi thanh toán để hồ sơ được điền sẵn 100%.`,
                missingSummaryList: profileGate.missing,
                done: profileGate.filledCount,
                total: profileGate.totalCount,
              },
            };
          }

          entityId = entity.id;
          taxYear = entity.taxYear;
          evidenceRevision = entity.evidenceRevision;
          evidenceSnapshotHash = evaluated.evidenceSnapshotHash;
        }

        const acquired = await tryAcquireCommerceClaimAsync(
          opKey,
          request.accountId,
          repo,
        );
        if (acquired.kind === "settled" && acquired.record.output && acquired.record.receipt) {
          const savedPurchase = acquired.record.output as PurchaseRecord;
          if (
            savedPurchase.accountId !== request.accountId ||
            savedPurchase.sku !== request.sku ||
            savedPurchase.entityId !== entityId
          ) {
            return {
              kind: "refused" as const,
              reason: {
                code: "idempotency_key_conflict" as const,
                httpStatus: 409,
                message:
                  "Idempotency key was already used for a different SKU or entity.",
              },
            };
          }
          return {
            kind: "replay" as const,
            saved: {
              kind: "settled" as const,
              output: savedPurchase,
              receipt: acquired.record.receipt as { purchaseId: string },
            },
          };
        }
        if (acquired.kind === "busy" || acquired.kind === "settled") {
          return { kind: "busy" as const };
        }

        const resolvedPrice = await resolvePurchasePrice(request.sku, async () =>
          listAccountPaidSkusAsync(request.accountId, repo),
        );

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
      const orderCode = await nextPayosOrderCodeAsync(repo);
      const now = Date.now();
      const expiresAtMs = now + 15 * 60 * 1000;
      const purchaseId = `pur_${randomUUID()}`;

      try {
        const payosLink = await createPayosPaymentLink({
          orderCode,
          amountVnd: claim.resolvedPrice.finalPriceVnd,
          expiresAtMs,
          accountId: request.accountId,
          purchaseId,
          repo,
        });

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
          payosQrUrl: payosLink.qrDataUrl,
          payosTransferNote: payosLink.transferNote,
          payosPaymentLinkId: payosLink.paymentLinkId,
          payosCheckoutUrl: payosLink.checkoutUrl,
          payosQrCode: payosLink.qrCode,
          payosAccountNumber: payosLink.accountNumber,
          payosAccountName: payosLink.accountName,
          payosBin: payosLink.bin,
          paidAmountVnd: null,
          grantEvidence: null,
          receiptHash: null,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(expiresAtMs).toISOString(),
          paidAt: null,
        };
        return { kind: "succeeded", output: purchase };
      } catch (err) {
        return { kind: "failed", reason: err };
      }
    },

    async persist({ output }) {
      await savePurchaseAsync(output, repo);
      return { kind: "persisted" };
    },

    async settle({ claim, output }) {
      const receipt = { purchaseId: output.id };
      await setCommerceClaimAsync(
        {
          operationKey: claim.operationKey,
          accountId: output.accountId,
          status: "settled",
          output,
          receipt,
        },
        repo,
      );
      return { kind: "settled", receipt };
    },

    async compensate({ claim }) {
      await deleteCommerceClaimAsync(claim.operationKey, repo);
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
  if (result.kind === "failed" && result.phase === "execute") {
    const err = result.failure.reason;
    if (err instanceof PayosUnconfiguredError) {
      return {
        ok: false,
        refusal: {
          code: "payos_unconfigured",
          httpStatus: 503,
          message: err.message,
        },
      };
    }
    if (err instanceof PayosLinkCreationError) {
      return {
        ok: false,
        refusal: {
          code: "payos_link_creation_failed",
          httpStatus: 502,
          message:
            "Tạm thời chưa tạo được liên kết thanh toán PayOS. Vui lòng thử lại sau ít giây.",
        },
      };
    }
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

// ===== PayOS HMAC-SHA256 Signing & Verification (Fail-Closed outside tests!) =====

export { PayosUnconfiguredError };

export function resolvePayosChecksumKey(): string | null {
  const configured = process.env.PAYOS_CHECKSUM_KEY?.trim();
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === "test") {
    return "dev-payos-checksum-key";
  }
  return null;
}

export function getPayosChecksumKey(): string {
  const key = resolvePayosChecksumKey();
  if (!key) {
    throw new PayosUnconfiguredError();
  }
  return key;
}

export function computePayosWebhookSignature(
  data: Record<string, unknown>,
  checksumKey?: string,
): string {
  const resolvedKey = checksumKey?.trim() || getPayosChecksumKey();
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
  return createHmac("sha256", resolvedKey).update(canonical).digest("hex");
}

export function verifyPayosWebhookSignature(
  data: Record<string, unknown>,
  providedSignature: string,
  checksumKey?: string,
): boolean {
  const resolvedKey = checksumKey?.trim() || resolvePayosChecksumKey();
  if (!resolvedKey) {
    return false;
  }
  if (!providedSignature || !/^[0-9a-f]{64}$/i.test(providedSignature.trim())) {
    return false;
  }
  const expected = computePayosWebhookSignature(data, resolvedKey);
  const a = Buffer.from(providedSignature.trim().toLowerCase(), "utf8");
  const b = Buffer.from(expected.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ConfirmPaymentInput {
  purchaseId?: string;
  payosOrderCode?: string;
  rawReceiptPayload: string;
  paidAmountVnd?: number;
  grantEvidence?: Record<string, unknown> | null;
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
    ? await findPurchaseByIdAsync(input.purchaseId, repo)
    : input.payosOrderCode
      ? await findPurchaseByOrderCodeAsync(input.payosOrderCode, repo)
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
      const fresh = await findPurchaseByIdAsync(purchase.id, repo);
      if (!fresh) {
        return {
          kind: "refused",
          reason: { code: "purchase_not_found", message: "Purchase missing" },
        };
      }

      const acquired = await tryAcquireCommerceClaimAsync(
        opKey,
        fresh.accountId,
        repo,
      );
      if (acquired.kind === "settled" && acquired.record.output && acquired.record.receipt) {
        const savedOut = acquired.record.output as ConfirmPaymentOutput;
        return {
          kind: "replay",
          saved: {
            kind: "settled",
            output: { ...savedOut, replayed: true },
            receipt: acquired.record.receipt as { purchaseId: string; receiptHash: string },
          },
        };
      }
      if (acquired.kind === "busy" || acquired.kind === "settled") {
        return { kind: "busy" };
      }

      return {
        kind: "acquired",
        claim: { operationKey: opKey, purchase: fresh },
      };
    },

    async execute({ request, claim }) {
      const lockedRes = await repo.withAccountLock(
        claim.purchase.accountId,
        async () => {
          await recordWebhookReceiptHashAsync(
            receiptHash,
            {
              purchaseId: claim.purchase.id,
              payosOrderCode: claim.purchase.payosOrderCode,
            },
            repo,
          );
          const now = new Date().toISOString();
          const cfg = PRODUCT_CATALOG[claim.purchase.sku];

          const paidPurchase: PurchaseRecord = {
            ...claim.purchase,
            status: "paid",
            receiptHash,
            paidAt: claim.purchase.paidAt ?? now,
            paidAmountVnd:
              request.paidAmountVnd !== undefined
                ? request.paidAmountVnd
                : (claim.purchase.paidAmountVnd ?? claim.purchase.amountVnd),
            grantEvidence:
              request.grantEvidence !== undefined
                ? request.grantEvidence
                : (claim.purchase.grantEvidence ?? null),
          };
          await savePurchaseAsync(paidPurchase, repo);

          // Grant messages strictly ONCE keyed by purchase.id (F1.5-10, F1.5-12)
          const sourceKind =
            cfg.kind === "pass" ? "pass" : cfg.kind === "pack" ? "pack" : "bonus";
          const expiresAt =
            cfg.kind === "pass" && cfg.durationDays
              ? new Date(Date.now() + cfg.durationDays * 86_400_000).toISOString()
              : null;
          const grantRes = await grantMessagesOnceAsync(
            {
              accountId: paidPurchase.accountId,
              amount: cfg.bonusMessages,
              sourceKind,
              sourceRef: paidPurchase.id,
              expiresAt,
            },
            repo,
          );

          let entitlement: EntitlementRecord | null = null;
          let shouldAdmit = false;
          let heldForEvidence = false;

          if (cfg.kind === "anchor" && paidPurchase.entityId && paidPurchase.taxYear) {
            const existingEnt = await findEntitlementByPurchaseIdAsync(
              paidPurchase.id,
              repo,
            );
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
              entitlement = await saveEntitlementAsync(
                {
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
                },
                repo,
              );
            } else {
              // Persist a single deterministic runId on the entitlement BEFORE executing the workflow
              // so crash recovery / concurrent retries always target the exact same deliverable run.
              const persistentRunId =
                existingEnt?.deliverableRunId ?? `run_${randomUUID()}`;
              entitlement = await saveEntitlementAsync(
                {
                  id: entId,
                  purchaseId: paidPurchase.id,
                  accountId: paidPurchase.accountId,
                  entityId: paidPurchase.entityId,
                  taxYear: paidPurchase.taxYear,
                  sku: paidPurchase.sku,
                  status: existingEnt?.status === "published" ? "published" : "admitted",
                  holdReason: null,
                  holdMessage: null,
                  deliverableRunId: persistentRunId,
                  createdAt: existingEnt?.createdAt ?? now,
                  updatedAt: now,
                },
                repo,
              );
              shouldAdmit = Boolean(
                request.onAdmitDeliverable && entitlement.status !== "published",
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
        const latestEnt = await findEntitlementByPurchaseIdAsync(
          lockedRes.paidPurchase.id,
          repo,
        );
        finalEntitlement = await saveEntitlementAsync(
          {
            ...(latestEnt ?? finalEntitlement),
            deliverableRunId,
            updatedAt: new Date().toISOString(),
          },
          repo,
        );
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
      await setCommerceClaimAsync(
        {
          operationKey: claim.operationKey,
          accountId: output.purchase.accountId,
          status: "settled",
          output,
          receipt,
        },
        repo,
      );
      return { kind: "settled", receipt };
    },

    async compensate({ claim }) {
      await deleteCommerceClaimAsync(claim.operationKey, repo);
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
    const ent = await findEntitlementByPurchaseIdAsync(input.purchaseId, repo);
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

    const admitted = await saveEntitlementAsync(
      {
        ...ent,
        status: "admitted",
        holdReason: null,
        holdMessage: null,
        updatedAt: new Date().toISOString(),
      },
      repo,
    );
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
  const latest =
    (await findEntitlementByPurchaseIdAsync(input.purchaseId, repo)) ??
    check.entitlement;
  const updated = await saveEntitlementAsync(
    {
      ...latest,
      deliverableRunId: runId,
      updatedAt: new Date().toISOString(),
    },
    repo,
  );
  return { ok: true, entitlement: updated, deliverableRunId: runId };
}
