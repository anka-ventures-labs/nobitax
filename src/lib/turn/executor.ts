import { createHash, randomUUID } from "node:crypto";
import {
  createExpertRuntime,
  defineSkill,
  type CompletedText,
  type ExpertExecution,
  type OrdinaryPrivateScope,
} from "@anka-ventures/expert-runtime";
import {
  ConsentRequiredError,
  NOBITAX_APP_ID,
  requireBaselineConsent,
} from "@/lib/consent/service";
import {
  CHAT_COPY,
  type CopyLocale,
} from "@/lib/copy/nobi-copy";
import {
  formatScopeKey,
  getRepository,
  type NobitaxRepository,
  type TaxEntityRecord,
  type TurnMessageRecord,
  type TurnRecord,
  type TurnSurface,
} from "@/lib/db";
import { verifyAtumLinkEpochCurrent } from "@/lib/atum/account-link";
import {
  getHonestNoChargeFallback,
  renderCodeStatusBlock,
  scrubEgressPii,
  verifyDraftPrivately,
  verifyEnglishLocalization,
  type VerificationGateContext,
} from "./gate";

export const DEFAULT_STARTER_MESSAGES = 5;
export const TURN_DEADLINE_MS = 55_000;
export const COMMIT_RECEIPT_RESERVE_MS = 3_200;

export interface TurnStageBudgets {
  totalDeadlineMs: number;
  commitReserveMs: number;
  admissionMs: number;
  hintMs: number;
  writerMs: number;
  repairMs: number;
  localizerMs: number;
}

export const DEFAULT_STAGE_BUDGETS: TurnStageBudgets = {
  totalDeadlineMs: TURN_DEADLINE_MS,
  commitReserveMs: COMMIT_RECEIPT_RESERVE_MS,
  admissionMs: 1_500,
  hintMs: 900,
  writerMs: 26_000,
  repairMs: 9_000,
  localizerMs: 8_000,
};

export interface WriterContextPayload {
  userText: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  entityType: string;
  entityOrdinal: number;
  taxYear: number;
  locale: CopyLocale;
  asOfDate: string;
  versionSetId: string;
}

export interface TurnPipelineHooks {
  writer?: (
    ctx: WriterContextPayload,
    signal: AbortSignal,
  ) => Promise<string> | AsyncIterable<string>;
  repairWriter?: (
    ctx: WriterContextPayload,
    previousText: string,
    instruction: string,
    signal: AbortSignal,
  ) => Promise<string> | AsyncIterable<string>;
  localizer?: (
    draftVi: string,
    locale: CopyLocale,
    signal: AbortSignal,
  ) => Promise<string>;
  onOutboundPayload?: (payload: WriterContextPayload) => void;
  onBeforeDelivery?: () => Promise<void>;
  stageBudgets?: Partial<TurnStageBudgets>;
  englishEnabled?: boolean;
  verifiedGreenRun?: boolean;
}

export interface ExecuteTurnInput {
  accountId: string;
  requestKey: string;
  userText: string;
  surface: TurnSurface;
  locale?: CopyLocale;
  commerceFree?: boolean;
  atumLinkEpoch?: number;
  atumBindingRevision?: number;
  targetChatId?: number;
  hooks?: TurnPipelineHooks;
}

export type ExecuteTurnResult =
  | {
      kind: "completed" | "replay";
      turnId: string;
      messageId: string;
      text: string;
      outcome: "pass" | "repaired" | "fallback";
      debited: boolean;
      replayed: boolean;
      deliveredToSurface: boolean;
      deliveryBlockedReason?: string;
      statusPills: string[];
      starterRemaining: number;
      scopeKey: string;
      versionSetId: string;
    }
  | {
      kind: "refused";
      code:
        | "consent_required"
        | "starter_exhausted"
        | "no_active_entity"
        | "stale_link_epoch"
        | "english_disabled";
      message: string;
      starterRemaining?: number;
    };

async function* singleChunkStream(text: string): AsyncIterable<string> {
  yield text;
}

async function toAsyncIterable(
  result: Promise<string> | AsyncIterable<string>,
): Promise<AsyncIterable<string>> {
  if (
    result !== null &&
    typeof result === "object" &&
    Symbol.asyncIterator in result
  ) {
    return result;
  }
  const resolved = await result;
  return singleChunkStream(resolved);
}

async function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  budgetMs: number,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (budgetMs <= 0) {
    throw new Error("stage_timeout");
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal?.reason ?? new Error("parent_aborted"));
  if (parentSignal) {
    if (parentSignal.aborted) {
      throw new Error("parent_aborted");
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error("stage_timeout"));
          reject(new Error("stage_timeout"));
        }, budgetMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Deterministic offline synthetic writer for CI/dev/tests without spending paid inference.
 */
async function defaultSyntheticWriter(
  ctx: WriterContextPayload,
): Promise<string> {
  const lower = ctx.userText.toLowerCase();

  // If the user asks to reuse an amount from another entity while context history is empty (F1.1-05)
  if (
    (lower.includes("same amount") ||
      lower.includes("số tiền đó") ||
      lower.includes("con số lúc nãy")) &&
    ctx.history.length === 0
  ) {
    return "Mình đã chuyển sang ngữ cảnh hồ sơ mới nên không mang theo số liệu từ hồ sơ trước. Bạn vui lòng cho mình biết lại số tiền cụ thể của hồ sơ hiện tại để Nobi hỗ trợ chính xác nhé.";
  }

  // If user asks for a guarantee
  if (
    lower.includes("đảm bảo") ||
    lower.includes("không bị phạt") ||
    lower.includes("guarantee")
  ) {
    return "Nobi không thể cam kết hay đảm bảo thay cơ quan thuế. Mình chỉ có thể đối chiếu chứng từ bạn cung cấp với quy định hiện hành để chỉ ra các điểm cần xử lý sớm. Bạn gửi thêm thông tin kỳ thuế cụ thể để mình kiểm tra nhé.";
  }

  return `Mình đã ghi nhận câu hỏi cho hồ sơ ${ctx.entityType.toUpperCase()} (kỳ thuế ${ctx.taxYear}). Dựa trên quy định tham khảo cập nhật đến ${ctx.asOfDate}, bước tiếp theo bạn nên nêu rõ mốc doanh thu hoặc tải chứng từ liên quan để Nobi đối chiếu chi tiết hơn nhé.`;
}

async function defaultSyntheticLocalizer(
  draftVi: string,
  locale: CopyLocale,
): Promise<string> {
  if (locale === "vi") return draftVi;
  return "I have noted your tax question for your active profile. Based on the current reference rules, please share your specific tax period or figures so Nobi can check the applicable obligations step by step.";
}

function computeInputFingerprint(
  scopeKey: string,
  locale: CopyLocale,
  userText: string,
): string {
  return createHash("sha256")
    .update(`${scopeKey}|${locale}|${userText.trim()}`)
    .digest("hex");
}

function createNobitaxRuntime(
  gateCtx: VerificationGateContext,
  onSecondFailure: () => void,
) {
  const taxTurnSkill = defineSkill({
    id: "nobitax.private-verified-turn",
    verify({ text, repairCount }) {
      const check = verifyDraftPrivately(text, gateCtx);
      if (check.ok) {
        return { kind: "retain" };
      }
      if (repairCount === 0) {
        return {
          kind: "repair",
          instruction: `Fix verification violations without guarantees, unauthorized green wording, or leaks: ${check.violations.join(", ")}`,
        };
      }
      // Never request a second repair (expert-runtime throws on second repair); record failure and let host commit fallback.
      onSecondFailure();
      return { kind: "retain" };
    },
  });

  return createExpertRuntime<{ inputTokens: number; outputTokens: number }>({
    skills: [taxTurnSkill],
    onUsage() {
      // Usage telemetry hook (numeric only, zero user text)
    },
  });
}

/**
 * Shared Private-Verified Turn Executor (ARCHITECTURE_PLAN §6.1, §6.3; P1.2 invariants I1.2-1..8).
 * Used identically by Web (`/api/chat`), Atum Specialist (`/api/atum/turn`), and Atum Bot (`/api/atum/bot/webhook`).
 */
export async function executePrivateVerifiedTurn(
  input: ExecuteTurnInput,
  repo: NobitaxRepository = getRepository(),
): Promise<ExecuteTurnResult> {
  const startedAt = Date.now();
  const locale: CopyLocale = input.locale ?? "vi";
  const commerceFree =
    input.surface === "atum_bot" ? true : Boolean(input.commerceFree);
  const budgets: TurnStageBudgets = {
    ...DEFAULT_STAGE_BUDGETS,
    ...(input.hooks?.stageBudgets ?? {}),
  };

  const englishEnabled =
    input.hooks?.englishEnabled ??
    process.env.NOBITAX_ENGLISH_ENABLED === "true";

  // 1. Check English availability before reserving anything
  if (locale === "en" && !englishEnabled && !input.hooks?.localizer) {
    return {
      kind: "refused",
      code: "english_disabled",
      message: CHAT_COPY.honestFallbackEn,
    };
  }

  // 2. Admission inside serialized account lock
  const admission = await repo.withAccountLock(input.accountId, async () => {
    // 2a. Link epoch check for Atum surfaces (I1.1-4)
    let activeLinkEpoch = input.atumLinkEpoch ?? 0;
    let activeBindingRevision = input.atumBindingRevision ?? 0;
    if (
      input.surface === "atum_bot" ||
      input.surface === "atum_specialist"
    ) {
      if (input.atumLinkEpoch !== undefined) {
        const linkOk = await verifyAtumLinkEpochCurrent(
          {
            accountId: input.accountId,
            expectedLinkEpoch: input.atumLinkEpoch,
            expectedBindingRevision: input.atumBindingRevision,
          },
          repo,
        );
        if (!linkOk) {
          return {
            kind: "refused" as const,
            code: "stale_link_epoch" as const,
            message: "Atum link epoch is no longer current.",
          };
        }
      } else {
        const activeLink = await repo.findActiveAtumLinkByAccount(
          input.accountId,
        );
        if (activeLink) {
          activeLinkEpoch = activeLink.linkEpoch;
          activeBindingRevision = activeLink.bindingRevision;
        }
      }
    }

    // 2b. Replay check (I1.2-8 / F1.2-04): exact saved bytes, zero new debit, recheck epoch!
    const existingTurn = await repo.findTurnByRequestKey(input.requestKey);
    if (
      existingTurn &&
      (existingTurn.status === "completed" ||
        existingTurn.status === "fallback") &&
      existingTurn.canonicalReplyText !== null &&
      existingTurn.canonicalMessageId !== null
    ) {
      if (
        (input.surface === "atum_bot" ||
          input.surface === "atum_specialist") &&
        existingTurn.linkEpoch > 0
      ) {
        const epochCurrent = await verifyAtumLinkEpochCurrent(
          {
            accountId: input.accountId,
            expectedLinkEpoch: existingTurn.linkEpoch,
            expectedBindingRevision:
              existingTurn.bindingRevision > 0
                ? existingTurn.bindingRevision
                : undefined,
          },
          repo,
        );
        if (!epochCurrent) {
          return {
            kind: "refused" as const,
            code: "stale_link_epoch" as const,
            message: "Replay refused because the Atum link epoch changed.",
          };
        }
      }

      const used = await repo.countActiveStarterReservations(input.accountId);
      return {
        kind: "replay" as const,
        turn: existingTurn,
        starterRemaining: Math.max(0, DEFAULT_STARTER_MESSAGES - used),
      };
    }

    // 2c. Hard baseline consent gate (`core` + `adult`, NEVER `sensitive_doc_processing`)
    try {
      await requireBaselineConsent(input.accountId, () => true, undefined, repo);
    } catch (err) {
      if (err instanceof ConsentRequiredError) {
        return {
          kind: "refused" as const,
          code: "consent_required" as const,
          message: `Baseline consent required (${err.purpose}: ${err.decision.state}).`,
        };
      }
      throw err;
    }

    // 2d. Active self-only entity & 5-part scope key (auto-ensure default if none only when requested; otherwise require entity)
    let entity: TaxEntityRecord | null = await repo.getActiveTaxEntity(
      input.accountId,
    );
    if (!entity) {
      const all = await repo.listTaxEntities(input.accountId);
      entity = all[0] ?? null;
    }
    if (!entity) {
      return {
        kind: "refused" as const,
        code: "no_active_entity" as const,
        message: "Please create a tax entity profile before chatting.",
      };
    }

    const context = await repo.getOrCreateActiveContext(entity);
    const scopeKey = formatScopeKey({
      accountId: entity.accountId,
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      taxPeriod: String(entity.taxYear),
      revision: entity.entityRevision,
    });

    const coreEpoch =
      (await repo.getConsentEpoch(input.accountId, "core"))?.epoch ?? 0;
    const activeVersion = await repo.getActiveVersion();

    const turnId = `trn_${randomUUID()}`;
    const turn: TurnRecord = {
      id: turnId,
      requestKey: input.requestKey,
      accountId: input.accountId,
      surface: input.surface,
      scopeKey,
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      taxPeriod: String(entity.taxYear),
      entityRevision: entity.entityRevision,
      inputFingerprint: computeInputFingerprint(
        scopeKey,
        locale,
        input.userText,
      ),
      status: "claimed",
      outcome: null,
      canonicalMessageId: null,
      canonicalReplyText: null,
      canonicalCards: [],
      versionSetId: activeVersion.versionSetId,
      linkEpoch: activeLinkEpoch,
      bindingRevision: activeBindingRevision,
      consentEpoch: coreEpoch,
      debitId: null,
      receiptCompleted: false,
      createdAt: new Date().toISOString(),
      completedAt: null,
    };
    await repo.createTurn(turn);

    // 2e. Atomic 5-starter-message reservation (Moon reserveWelcomeLadderStarterTurn parity)
    const reservation = await repo.reserveStarterTurn({
      id: `res_${randomUUID()}`,
      accountId: input.accountId,
      turnId,
      requestKey: input.requestKey,
      maxStarterMessages: DEFAULT_STARTER_MESSAGES,
    });
    if (!reservation.ok) {
      await repo.updateTurn({
        ...turn,
        status: "failed",
        completedAt: new Date().toISOString(),
      });
      return {
        kind: "refused" as const,
        code: "starter_exhausted" as const,
        message: commerceFree
          ? CHAT_COPY.commerceFreeReaderCard
          : CHAT_COPY.outOfStarterHeading,
        starterRemaining: 0,
      };
    }

    // Load history STRICTLY from active entity's current revision scopeKey (I1.1-7 / F1.1-05)
    const scopedHistory: TurnMessageRecord[] =
      await repo.listTurnMessagesByScope(context.scopeKey);
    const allEntities = await repo.listTaxEntities(input.accountId);
    const entityOrdinal = Math.max(
      1,
      allEntities.findIndex((e) => e.id === entity!.id) + 1,
    );

    return {
      kind: "admitted" as const,
      turn,
      entity,
      entityOrdinal,
      scopedHistory,
      activeVersion,
      starterRemainingAfterReserve: Math.max(
        0,
        DEFAULT_STARTER_MESSAGES - reservation.usedCount,
      ),
    };
  });

  if (admission.kind === "refused") {
    return admission;
  }

  if (admission.kind === "replay") {
    return {
      kind: "replay",
      turnId: admission.turn.id,
      messageId: admission.turn.canonicalMessageId!,
      text: admission.turn.canonicalReplyText!,
      outcome: admission.turn.outcome ?? "pass",
      debited: false,
      replayed: true,
      deliveredToSurface: true,
      statusPills: [],
      starterRemaining: admission.starterRemaining,
      scopeKey: admission.turn.scopeKey,
      versionSetId: admission.turn.versionSetId,
    };
  }

  const { turn, entity, entityOrdinal, scopedHistory, activeVersion } =
    admission;
  const statusPills: string[] = [
    CHAT_COPY.statusPills.legalSearch,
    CHAT_COPY.statusPills.citationCheck,
  ];

  const gateCtx: VerificationGateContext = {
    locale,
    surface: input.surface,
    commerceFree,
    verifiedGreenRun: Boolean(input.hooks?.verifiedGreenRun),
    asOfDate: activeVersion.legalDataAsOf,
    entityType: entity.entityType,
    taxYear: entity.taxYear,
  };

  // Build PII-scrubbed outbound payload with ZERO entity name & ZERO previous-entity history (I1.1-7, I1.4-7)
  const outboundPayload: WriterContextPayload = {
    userText: scrubEgressPii(input.userText),
    history: scopedHistory.map((m) => ({
      role: m.role,
      content: scrubEgressPii(m.content),
    })),
    entityType: entity.entityType,
    entityOrdinal,
    taxYear: entity.taxYear,
    locale,
    asOfDate: activeVersion.legalDataAsOf,
    versionSetId: activeVersion.versionSetId,
  };
  input.hooks?.onOutboundPayload?.(outboundPayload);

  const timeRemainingForWork = () =>
    budgets.totalDeadlineMs -
    budgets.commitReserveMs -
    (Date.now() - startedAt);

  // 3. Execute Stage A (writer -> private gate -> <=1 repair) through `@anka-ventures/expert-runtime`,
  //    keeping execution strictly private (no deltas forwarded).
  let outcome: "pass" | "repaired" | "fallback" = "fallback";
  let canonicalText = getHonestNoChargeFallback(locale);
  let stageASecondFailure = false;

  const runtime = createNobitaxRuntime(gateCtx, () => {
    stageASecondFailure = true;
  });

  const runtimeScope: OrdinaryPrivateScope = {
    kind: "ordinary-private",
    appId: NOBITAX_APP_ID,
    accountId: input.accountId,
    conversationId: turn.scopeKey,
  };

  try {
    const writerBudget = Math.min(budgets.writerMs, timeRemainingForWork());
    if (writerBudget <= 0) {
      throw new Error("stage_timeout");
    }

    const writerFn = input.hooks?.writer ?? defaultSyntheticWriter;
    const repairFn =
      input.hooks?.repairWriter ??
      (async (ctx: WriterContextPayload) => defaultSyntheticWriter(ctx));

    const stageAResult: CompletedText = await withTimeout(
      async (stageSignal) => {
        const exec = runtime.run({
          skillId: "nobitax.private-verified-turn",
          scope: runtimeScope,
          signal: stageSignal,
          writer: async ({ signal }) => {
            const stream = await withTimeout(
              (s) => toAsyncIterable(writerFn(outboundPayload, s)),
              writerBudget,
              signal,
            );
            return {
              textStream: stream,
              usage: Promise.resolve({ inputTokens: 100, outputTokens: 80 }),
            };
          },
          repair: async ({ previousText, instruction, signal }) => {
            const repairBudget = Math.min(
              budgets.repairMs,
              timeRemainingForWork(),
            );
            if (repairBudget <= 0) throw new Error("stage_timeout");
            const stream = await withTimeout(
              (s) =>
                toAsyncIterable(
                  repairFn(outboundPayload, previousText, instruction, s),
                ),
              repairBudget,
              signal,
            );
            return {
              textStream: stream,
              usage: Promise.resolve({ inputTokens: 80, outputTokens: 60 }),
            };
          },
        });
        // Consume internally without forwarding any delta to caller (I1.2-1)
        const unsub = exec.subscribe(() => {
          // Intentionally discarded — completion-only execution
        });
        try {
          return await exec.completed;
        } finally {
          unsub();
        }
      },
      writerBudget + budgets.repairMs,
    );

    if (!stageASecondFailure) {
      // Stage B: Localizer
      const locBudget = Math.min(budgets.localizerMs, timeRemainingForWork());
      if (locBudget <= 0) {
        throw new Error("stage_timeout");
      }
      const localizerFn = input.hooks?.localizer ?? defaultSyntheticLocalizer;
      const localized = await withTimeout(
        (s) => localizerFn(stageAResult.text, locale, s),
        locBudget,
      );

      // Gate Stage B + English check
      const stageBGate = verifyDraftPrivately(localized, gateCtx);
      const englishCheck =
        locale === "en"
          ? verifyEnglishLocalization(localized)
          : { ok: true, violations: [] };

      if (stageBGate.ok && englishCheck.ok) {
        // Code render status/scope block + final gate check
        const rendered = `${localized.trim()}${renderCodeStatusBlock(gateCtx)}`;
        const finalCheck = verifyDraftPrivately(rendered, gateCtx, {
          allowCodeRenderedGreen: true,
        });
        if (finalCheck.ok) {
          canonicalText = rendered;
          outcome = stageAResult.repairCount === 1 ? "repaired" : "pass";
        }
      }
    }
  } catch {
    // Timeout or runtime error -> honest no-charge fallback inside the reserved commit slice (I1.2-4, I1.2-8)
    outcome = "fallback";
    canonicalText = getHonestNoChargeFallback(locale);
  }

  // Optional hook (e.g. typing wait in tests for F1.1-03 / F1.1-04) before final commit & delivery
  if (input.hooks?.onBeforeDelivery) {
    await input.hooks.onBeforeDelivery();
  }

  // 4. Commit canonical answer + settle reservation + recheck link/consent epochs before delivery
  return repo.withAccountLock(input.accountId, async () => {
    const now = new Date().toISOString();
    const messageId = `msg_${randomUUID()}`;
    const isFallback = outcome === "fallback";

    // Settle atomic starter reservation: commit on verified answer, release (0 debit) on fallback (I1.2-8)
    const settled = await repo.settleStarterReservation(
      input.requestKey,
      isFallback ? "released" : "committed",
    );

    const updatedTurn: TurnRecord = {
      ...turn,
      status: isFallback ? "fallback" : "completed",
      outcome,
      canonicalMessageId: messageId,
      canonicalReplyText: canonicalText,
      debitId: !isFallback && settled ? settled.id : null,
      receiptCompleted: true,
      completedAt: now,
    };
    await repo.updateTurn(updatedTurn);

    // Save conversation messages strictly inside the active entity's scopeKey
    await repo.appendTurnMessage({
      id: `msg_u_${randomUUID()}`,
      turnId: turn.id,
      scopeKey: turn.scopeKey,
      accountId: input.accountId,
      entityId: entity.id,
      role: "user",
      content: input.userText,
      locale,
      createdAt: turn.createdAt,
    });
    await repo.appendTurnMessage({
      id: messageId,
      turnId: turn.id,
      scopeKey: turn.scopeKey,
      accountId: input.accountId,
      entityId: entity.id,
      role: "assistant",
      content: canonicalText,
      locale,
      createdAt: now,
    });

    // Recheck link epoch & consent epoch right before surface delivery (I1.1-4, F1.1-03, F1.1-04)
    let deliveredToSurface = true;
    let deliveryBlockedReason: string | undefined;

    const currentCoreEpoch =
      (await repo.getConsentEpoch(input.accountId, "core"))?.epoch ?? 0;
    const currentCoreAction = (
      await repo.getConsentEpoch(input.accountId, "core")
    )?.currentAction;
    if (
      currentCoreAction !== "grant" ||
      currentCoreEpoch !== turn.consentEpoch
    ) {
      deliveredToSurface = false;
      deliveryBlockedReason = "stale_consent_epoch";
    }

    if (
      deliveredToSurface &&
      (input.surface === "atum_bot" || input.surface === "atum_specialist") &&
      turn.linkEpoch > 0
    ) {
      const linkStillCurrent = await verifyAtumLinkEpochCurrent(
        {
          accountId: input.accountId,
          expectedLinkEpoch: turn.linkEpoch,
          expectedBindingRevision:
            turn.bindingRevision > 0 ? turn.bindingRevision : undefined,
        },
        repo,
      );
      if (!linkStillCurrent) {
        deliveredToSurface = false;
        deliveryBlockedReason = "stale_link_epoch";
      }
    }

    if (input.surface === "atum_bot") {
      await repo.enqueueOutboxDelivery({
        id: `obx_${randomUUID()}`,
        turnId: turn.id,
        accountId: input.accountId,
        surface: "atum_bot",
        targetChatId: input.targetChatId ?? null,
        linkEpoch: turn.linkEpoch,
        bindingRevision: turn.bindingRevision,
        consentEpoch: turn.consentEpoch,
        payload: { messageId, text: canonicalText },
        status: deliveredToSurface ? "delivered" : "blocked_stale_epoch",
        attempts: deliveredToSurface ? 1 : 0,
        createdAt: now,
        deliveredAt: deliveredToSurface ? now : null,
      });
    }

    const used = await repo.countActiveStarterReservations(input.accountId);
    return {
      kind: "completed",
      turnId: turn.id,
      messageId,
      text: canonicalText,
      outcome,
      debited: !isFallback,
      replayed: false,
      deliveredToSurface,
      deliveryBlockedReason,
      statusPills,
      starterRemaining: Math.max(0, DEFAULT_STARTER_MESSAGES - used),
      scopeKey: turn.scopeKey,
      versionSetId: turn.versionSetId,
    };
  });
}

/**
 * Helper that exposes a completion-only `ExpertExecution` wrapper for `@anka-ventures/expert-atum`:
 * `subscribe()` is a no-op so ZERO draft bytes can ever be streamed in SSE frames before commit (I1.2-1).
 */
export function createCompletionOnlyExecution(
  scope: OrdinaryPrivateScope,
  run: () => Promise<string>,
): ExpertExecution {
  const completed: Promise<CompletedText> = run().then((text) =>
    Object.freeze({
      skillId: "nobitax.private-verified-turn",
      scope,
      text,
      repairCount: 0 as const,
    }),
  );

  return Object.freeze({
    completed,
    subscribe(): () => void {
      // Strictly completion-only: emit zero deltas before verification & persist commit!
      return () => undefined;
    },
  });
}
