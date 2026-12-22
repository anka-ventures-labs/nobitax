import { createHash, randomUUID } from "node:crypto";
import {
  createExpertRuntime,
  defineSkill,
  type CompletedText,
  type ExpertExecution,
  type InlineActionChip,
  type OrdinaryPrivateScope,
} from "@anka-ventures/expert-runtime";
import type { VisualWalkthroughSpec } from "@anka-ventures/expert-react";
import type { LedgerClaim, RenderedCitation } from "@nobitax/legal-core";
import {
  getAccountPaidBalanceAsync,
  reservePaidMessageTurnAsync,
  settlePaidMessageReservationAsync,
} from "@/lib/commerce/ledger";
import {
  captureBaselineConsentCheckpoints,
  ConsentRequiredError,
  NOBITAX_APP_ID,
  recheckBaselineConsentCheckpoints,
  requireBaselineConsent,
  type BaselineConsentCheckpoints,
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
import type { AtumPanelContext } from "@anka-ventures/expert-atum/bot-api";
import { verifyAtumLinkEpochCurrent } from "@/lib/atum/account-link";
import { describeAtumPanelItem } from "@/lib/atum-bot/panel-context";
import {
  actionBindingOf,
  actionCardPayload,
  actionChips,
  actionPart,
  buildSalesOfferChip,
  ConsentWithdrawnMidTurnError,
  evaluateNobitaxSalesOpportunity,
  EXPERT_ACTION_CARD_KIND,
  filterInlineActions,
  getEntityFilingProfileAsync,
  guardActionClaims,
  hydrateActionReceipts,
  MAX_INLINE_ACTIONS,
  receiptText,
  resolveNobitaxView,
  resolvePersistedWalkthroughCard,
  runLc2Localizer,
  runLc2RepairWriter,
  runLc2WriterPipeline,
  selectPersistedWalkthroughForTurn,
  startTurnActions,
  type ActionReceiptView,
  type CacheTelemetry,
  type NobiToolName,
  type PersistedWalkthroughCard,
  type TurnActionBinding,
} from "@/lib/nobi";
import {
  getHonestNoChargeFallback,
  hasCommerceText,
  scrubEgressPii,
  scrubTurnPii,
  verifyDraftPrivately,
  verifyTurnOutput,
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
  writerMs: 34_000,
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
  /** The item open in the Atum panel, resolved from the user's own records. */
  openItem?: string;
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
  /** The DM queue is itself the durable outbox and owns retries. */
  botDelivery?: "dm_queue";
  /** Never mix group input or replies with the private taxpayer conversation. */
  sharedRoom?: boolean;
  /** The authenticated session or chat that may use app actions. Without it: guidance only. */
  actions?: TurnActionBinding;
  /** Untrusted hint about what the Atum panel shows. Resolved again before use. */
  panelContext?: AtumPanelContext | null;
  signal?: AbortSignal;
  claimLeaseMs?: number;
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
      outboxDeliveryId?: string;
      statusPills: string[];
      starterRemaining: number;
      paidRemaining: number;
      scopeKey: string;
      versionSetId: string;
      cards: unknown[];
      toolsUsed: NobiToolName[];
      citations: readonly RenderedCitation[];
      inlineActions?: readonly InlineActionChip[];
      /** Server-written receipts and confirmations of this turn. */
      actionPart: ReturnType<typeof actionPart>;
      visualWalkthrough?: VisualWalkthroughSpec | null;
      claims: readonly LedgerClaim[];
      telemetry?: CacheTelemetry;
    }
  | {
      kind: "refused";
      code:
        | "consent_required"
        | "starter_exhausted"
        | "no_active_entity"
        | "stale_link_epoch"
        | "english_disabled"
        | "input_fingerprint_mismatch"
        | "turn_in_progress"
        | "aborted";
      message: string;
      starterRemaining?: number;
      paidRemaining?: number;
    };

/** Cards the result already carries in a field of its own. */
const DEDICATED_CARD_KINDS = new Set([
  "verified_citations",
  "bot_delivery_scope",
  "inline_actions",
  "visual_walkthrough",
  EXPERT_ACTION_CARD_KIND,
]);

function isPublicCard(card: unknown): boolean {
  const kind = card && typeof card === "object" ? (card as { kind?: string }).kind : undefined;
  return kind === undefined || !DEDICATED_CARD_KINDS.has(kind);
}

export function storedActionReceipts(cards: readonly unknown[]): readonly ActionReceiptView[] {
  const card = cards.find(
    (candidate): candidate is { payload?: { receipts?: ActionReceiptView[] } } =>
      (candidate as { kind?: string } | null)?.kind === EXPERT_ACTION_CARD_KIND,
  );
  return card?.payload?.receipts ?? [];
}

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
  const onParentAbort = () =>
    controller.abort(parentSignal?.reason ?? new Error("parent_aborted"));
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
  getGateCtx: () => VerificationGateContext,
  onSecondFailure: () => void,
) {
  const taxTurnSkill = defineSkill({
    id: "nobitax.private-verified-turn",
    verify({ text, repairCount }) {
      const check = verifyDraftPrivately(text, getGateCtx());
      if (check.ok) {
        return { kind: "retain" };
      }
      if (repairCount === 0) {
        return {
          kind: "repair",
          instruction: `Fix verification violations without guarantees, unauthorized green wording, unbound figures, or leaks: ${check.violations.join(", ")}`,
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
 * Wired to `src/lib/nobi` (15 native tools + app actions, 12 skills, LC2 pipeline) + `@nobitax/tax-engine` + `@nobitax/legal-core` `verifyTurnOutput`.
 * Used identically by Web (`/api/chat`), Atum Specialist (`/api/atum/turn`), and Atum Bot (`/api/atum/bot/webhook`).
 */
export async function executePrivateVerifiedTurn(
  input: ExecuteTurnInput,
  repo: NobitaxRepository = getRepository(),
): Promise<ExecuteTurnResult> {
  const startedAt = Date.now();
  const locale: CopyLocale = input.locale ?? "vi";
  const actionBinding = input.sharedRoom ? undefined : input.actions;
  const commerceFree =
    input.surface === "atum_bot" || (actionBinding && actionBinding.channel !== "web")
      ? true
      : Boolean(input.commerceFree);
  const guidanceView = resolveNobitaxView({
    shared: actionBinding === undefined,
    channel: actionBinding?.channel ?? (input.surface === "web" ? "web" : "atum_bot"),
    commerceFree,
    locale,
  });
  let turnActions: ReturnType<typeof startTurnActions> | undefined;
  const budgets: TurnStageBudgets = {
    ...DEFAULT_STAGE_BUDGETS,
    ...(input.hooks?.stageBudgets ?? {}),
  };

  const englishEnabled =
    input.hooks?.englishEnabled ??
    process.env.NOBITAX_ENGLISH_ENABLED === "true";

  // 0. Run deterministic PII screen BEFORE persistence or model egress (P1.9)
  const { sanitizedText: sanitizedUserText } = scrubTurnPii(input.userText);

  if (input.signal?.aborted) {
    return {
      kind: "refused",
      code: "aborted",
      message: "Turn request was aborted before execution.",
    };
  }

  // Single root deadline + caller AbortSignal controller for the entire turn (P1.9)
  const rootAbortController = new AbortController();
  const onCallerAbort = () => {
    rootAbortController.abort(input.signal?.reason ?? new Error("caller_aborted"));
  };
  if (input.signal) {
    input.signal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const rootDeadlineTimer = setTimeout(() => {
    rootAbortController.abort(new Error("turn_deadline_exceeded"));
  }, Math.max(1, budgets.totalDeadlineMs));

  try {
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

    // 2b. Hard baseline consent gate (`core` + `adult`, NEVER `sensitive_doc_processing`)
    // Checked BEFORE returning any saved replay bytes (P0.1 + P1.8)!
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

    const baselineCheckpoints = await captureBaselineConsentCheckpoints(
      input.accountId,
      repo,
    );
    if (!baselineCheckpoints) {
      return {
        kind: "refused" as const,
        code: "consent_required" as const,
        message: "Baseline consent checkpoints (core and adult) are not current.",
      };
    }

    const coreEpochRec = await repo.getConsentEpoch(input.accountId, "core");
    const adultEpochRec = await repo.getConsentEpoch(input.accountId, "adult");
    const coreEpoch = coreEpochRec?.epoch ?? 0;
    const adultEpoch = adultEpochRec?.epoch ?? 0;

    // 2c. Active self-only entity & 5-part scope key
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
    const inputFingerprint = computeInputFingerprint(
      scopeKey,
      locale,
      sanitizedUserText,
    );

    // 2d. Scoped replay & claim-lease check (P0.1 + P1.5):
    // Keyed by (account_id, surface, request_key); verifies entity_id, entity_revision,
    // input_fingerprint, current baseline consent (core + adult), and Atum link epoch!
    const existingTurn = await repo.findTurnByRequestKey(
      input.accountId,
      input.surface,
      input.requestKey,
    );
    let reclaimedTurn: TurnRecord | null = null;

    if (existingTurn) {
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

      if (
        existingTurn.accountId !== input.accountId ||
        existingTurn.surface !== input.surface ||
        existingTurn.entityId !== entity.id ||
        existingTurn.entityRevision !== entity.entityRevision ||
        existingTurn.inputFingerprint !== inputFingerprint
      ) {
        return {
          kind: "refused" as const,
          code: "input_fingerprint_mismatch" as const,
          message:
            "Request key was already used with a different input, entity, or revision.",
        };
      }

      const adultMismatch =
        existingTurn.status === "claimed"
          ? existingTurn.adultConsentEpoch !== undefined &&
            existingTurn.adultConsentEpoch !== adultEpoch
          : (existingTurn.adultConsentEpoch ?? 0) !== adultEpoch;

      if (existingTurn.consentEpoch !== coreEpoch || adultMismatch) {
        return {
          kind: "refused" as const,
          code: "consent_required" as const,
          message:
            "Replay refused because baseline consent (core or adult) changed since turn creation.",
        };
      }

      if (
        (existingTurn.status === "completed" ||
          existingTurn.status === "fallback") &&
        existingTurn.canonicalReplyText !== null &&
        existingTurn.canonicalMessageId !== null
      ) {
        if (!existingTurn.receiptCompleted) {
          return {
            kind: "refused" as const,
            code: "consent_required" as const,
            message:
              "Replay refused because original turn delivery was blocked and cannot be revived.",
          };
        }
        const used = await repo.countActiveStarterReservations(input.accountId);
        const paidBal = await getAccountPaidBalanceAsync(
          input.accountId,
          Date.now(),
          repo,
        );
        const existingOutbox =
          input.surface === "atum_bot"
            ? await repo.findOutboxDeliveryByTurnId(existingTurn.id)
            : null;
        return {
          kind: "replay" as const,
          turn: existingTurn,
          entity,
          outboxDeliveryId: existingOutbox?.id,
          starterRemaining: Math.max(0, DEFAULT_STARTER_MESSAGES - used),
          paidRemaining: paidBal.totalPaidRemaining,
        };
      }

      if (input.sharedRoom && (existingTurn.status === "completed" || existingTurn.status === "fallback")) {
        // Expired room replies must not be regenerated or charged again.
        return { kind: "refused" as const, code: "stale_link_epoch" as const,
          message: "The room replay window has closed." };
      }
      if (existingTurn.status === "claimed") {
        const leaseMs =
          input.claimLeaseMs ?? Math.max(budgets.totalDeadlineMs + 10_000, 65_000);
        const claimAgeMs = Date.now() - Date.parse(existingTurn.createdAt);
        if (Number.isFinite(claimAgeMs) && claimAgeMs < leaseMs) {
          return {
            kind: "refused" as const,
            code: "turn_in_progress" as const,
            message: "A turn with this request key is currently in progress.",
          };
        }
      }

      // Recoverable stale claimed or previously failed turn with matching fingerprint
      reclaimedTurn = existingTurn;
    }

    const activeVersion = await repo.getActiveVersion();
    const nowIso = new Date().toISOString();
    const turnId = reclaimedTurn ? reclaimedTurn.id : `trn_${randomUUID()}`;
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
      inputFingerprint,
      status: "claimed",
      outcome: null,
      canonicalMessageId: null,
      canonicalReplyText: null,
      canonicalCards: [],
      versionSetId: activeVersion.versionSetId,
      linkEpoch: activeLinkEpoch,
      bindingRevision: activeBindingRevision,
      consentEpoch: coreEpoch,
      adultConsentEpoch: adultEpoch,
      debitId: null,
      receiptCompleted: false,
      createdAt: nowIso,
      completedAt: null,
    };
    if (reclaimedTurn) {
      await repo.updateTurn(turn);
    } else {
      await repo.createTurn(turn);
    }

    // 2e. Atomic message reservation in exact spec order: 5 starter -> paid pass -> pack/bonus
    // Scoped to (account_id, surface, request_key) so separate surfaces never share one debit (P1.5).
    let reservationSource: "starter" | "paid" = "starter";
    const starterReservation = await repo.reserveStarterTurn({
      id: `res_${randomUUID()}`,
      accountId: input.accountId,
      surface: input.surface,
      turnId,
      requestKey: input.requestKey,
      maxStarterMessages: DEFAULT_STARTER_MESSAGES,
    });

    if (!starterReservation.ok) {
      const paidReservation = await reservePaidMessageTurnAsync(
        {
          accountId: input.accountId,
          surface: input.surface,
          requestKey: input.requestKey,
        },
        repo,
      );
      if (!paidReservation.ok) {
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
          paidRemaining: 0,
        };
      }
      reservationSource = "paid";
    }

    // Load history STRICTLY from active entity's current revision scopeKey (I1.1-7 / F1.1-05)
    const scopedHistory: TurnMessageRecord[] = input.sharedRoom ? [] :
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
      reservationSource,
      baselineCheckpoints,
      coreEpoch,
      adultEpoch,
    };
  });

  if (admission.kind === "refused") {
    return admission;
  }

  if (admission.kind === "replay") {
    const replayCards = Array.isArray(admission.turn.canonicalCards)
      ? admission.turn.canonicalCards
      : [];
    const citationCard = replayCards.find(
      (c): c is { kind: string; payload?: { citations?: RenderedCitation[] } } =>
        Boolean(c && typeof c === "object" && (c as { kind?: string }).kind === "verified_citations"),
    );
    const actionsCard = replayCards.find(
      (c): c is { kind: string; payload?: { actions?: InlineActionChip[] } } =>
        Boolean(c && typeof c === "object" && (c as { kind?: string }).kind === "inline_actions"),
    );
    const filteredActions = filterInlineActions(
      actionsCard?.payload?.actions ?? [],
      guidanceView,
    );
    const actionReceipts = await hydrateActionReceipts({
      repo,
      accountId: input.accountId,
      receipts: storedActionReceipts(replayCards),
      view: guidanceView,
      binding: actionBinding ? actionBindingOf(admission.entity, actionBinding) : null,
    });

    const vwCard = replayCards.find(
      (c): c is { kind: string; payload?: PersistedWalkthroughCard } =>
        Boolean(c && typeof c === "object" && (c as { kind?: string }).kind === "visual_walkthrough"),
    );
    let resolvedReplayWalkthrough: VisualWalkthroughSpec | null = null;
    if (vwCard?.payload && vwCard.payload.kind === "visual_walkthrough") {
      const replayEntity = await repo.findTaxEntityById(
        input.accountId,
        admission.turn.entityId,
      );
      const replayProfile =
        !commerceFree && replayEntity
          ? await getEntityFilingProfileAsync(replayEntity)
          : null;
      resolvedReplayWalkthrough = resolvePersistedWalkthroughCard(vwCard.payload, {
        profile: replayProfile,
        commerceFree,
      });
    }

    return {
      kind: "replay",
      turnId: admission.turn.id,
      messageId: admission.turn.canonicalMessageId!,
      text: commerceFree && hasCommerceText(admission.turn.canonicalReplyText!)
        ? CHAT_COPY.commerceFreeReaderCard
        : admission.turn.canonicalReplyText!,
      outcome: admission.turn.outcome ?? "pass",
      debited: false,
      replayed: true,
      deliveredToSurface: true,
      outboxDeliveryId: admission.outboxDeliveryId,
      statusPills: [],
      starterRemaining: admission.starterRemaining,
      paidRemaining: admission.paidRemaining,
      scopeKey: admission.turn.scopeKey,
      versionSetId: admission.turn.versionSetId,
      cards: replayCards.filter(isPublicCard),
      toolsUsed: [],
      citations: citationCard?.payload?.citations ?? [],
      inlineActions: filteredActions,
      actionPart: actionPart(actionReceipts),
      visualWalkthrough: resolvedReplayWalkthrough,
      claims: [],
    };
  }

  const {
    turn,
    entity,
    entityOrdinal,
    scopedHistory,
    activeVersion,
    reservationSource,
    baselineCheckpoints,
    coreEpoch,
    adultEpoch,
  } = admission;

  const statusPills: string[] = [
    CHAT_COPY.statusPills.legalSearch,
    CHAT_COPY.statusPills.citationCheck,
  ];
  let collectedClaims: LedgerClaim[] = [];
  let collectedCards: unknown[] = [];
  let collectedToolsUsed: NobiToolName[] = [];
  let collectedCitations: readonly RenderedCitation[] = [];
  let collectedTelemetry: CacheTelemetry | undefined;

  const getGateCtx = (): VerificationGateContext => ({
    locale,
    surface: input.surface,
    commerceFree,
    verifiedGreenRun: Boolean(input.hooks?.verifiedGreenRun),
    asOfDate: activeVersion.legalDataAsOf,
    entityType: entity.entityType,
    taxYear: entity.taxYear,
    claims: collectedClaims,
  });

  if (actionBinding) {
    turnActions = startTurnActions({
      repo,
      entity,
      binding: actionBinding,
      turnId: turn.id,
      commerceFree,
      locale,
      legalDataAsOf: activeVersion.legalDataAsOf,
      userText: input.userText,
      signal: rootAbortController.signal,
    });
  }
  const openItem =
    input.panelContext && actionBinding?.channel === "atum_bot"
      ? await describeAtumPanelItem(repo, entity, input.panelContext)
      : null;

  // Build PII-scrubbed outbound payload with ZERO entity name & ZERO previous-entity history (I1.1-7, I1.4-7)
  const outboundPayload: WriterContextPayload = {
    userText: sanitizedUserText,
    history: scopedHistory
      .filter((m) => !commerceFree || m.role !== "assistant" || !hasCommerceText(m.content))
      .map((m) => ({ role: m.role, content: scrubEgressPii(m.content) })),
    entityType: entity.entityType,
    entityOrdinal,
    taxYear: entity.taxYear,
    locale,
    asOfDate: activeVersion.legalDataAsOf,
    versionSetId: activeVersion.versionSetId,
    ...(openItem ? { openItem } : {}),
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

  const runtime = createNobitaxRuntime(getGateCtx, () => {
    stageASecondFailure = true;
  });

  const runtimeScope: OrdinaryPrivateScope = {
    kind: "ordinary-private",
    appId: NOBITAX_APP_ID,
    accountId: input.accountId,
    conversationId: turn.scopeKey,
  };

  // P1.8: Live baseline consent fence invoked right before EVERY outbound model dispatch round
  // (Stage A, repair, and Stage B localizer).
  const checkConsentStillCurrent = async (): Promise<boolean> => {
    if (actionBinding?.isCurrent && !(await actionBinding.isCurrent())) return false;
    if (openItem && input.panelContext &&
        await describeAtumPanelItem(repo, entity, input.panelContext) !== openItem) return false;
    const checkpointsOk = await recheckBaselineConsentCheckpoints(
      input.accountId,
      baselineCheckpoints as BaselineConsentCheckpoints,
      repo,
    );
    if (!checkpointsOk) return false;
    const [curCore, curAdult] = await Promise.all([
      repo.getConsentEpoch(input.accountId, "core"),
      repo.getConsentEpoch(input.accountId, "adult"),
    ]);
    return (
      curCore?.currentAction === "grant" &&
      curCore.epoch === coreEpoch &&
      curAdult?.currentAction === "grant" &&
      curAdult.epoch === adultEpoch
    );
  };

  let consentWithdrawnDuringDispatch = false;

  const defaultLc2Writer = async (
    ctxPayload: WriterContextPayload,
    signal: AbortSignal,
  ): Promise<string> => {
    const lc2 = await runLc2WriterPipeline({
      userText: ctxPayload.userText,
      history: ctxPayload.history,
      sharedRoom: input.sharedRoom,
      entity,
      asOfDate: ctxPayload.asOfDate,
      versionSetId: ctxPayload.versionSetId,
      locale: ctxPayload.locale,
      repo,
      commerceFree,
      view: guidanceView,
      actions: turnActions,
      openItem: ctxPayload.openItem,
      signal,
      checkConsentStillCurrent,
    });
    collectedClaims = lc2.claims;
    collectedCards = lc2.cards;
    collectedToolsUsed = lc2.toolsUsed;
    collectedTelemetry = lc2.telemetry;
    for (const pill of lc2.statusPills) {
      if (!statusPills.includes(pill)) statusPills.push(pill);
    }
    return lc2.draftVi;
  };

  try {
    const writerBudget = Math.min(budgets.writerMs, timeRemainingForWork());
    if (writerBudget <= 0) {
      throw new Error("stage_timeout");
    }

    const writerFn = input.hooks?.writer ?? defaultLc2Writer;
    const repairFn =
      input.hooks?.repairWriter ??
      (async (
        _ctxPayload: WriterContextPayload,
        previousText: string,
        instruction: string,
        sig: AbortSignal,
      ) =>
        runLc2RepairWriter({
          accountId: input.accountId,
          previousText,
          instruction,
          claims: collectedClaims,
          signal: sig,
        }));

    const stageAResult: CompletedText = await withTimeout(
      async (stageSignal) => {
        const exec = runtime.run({
          skillId: "nobitax.private-verified-turn",
          scope: runtimeScope,
          signal: stageSignal,
          writer: async ({ signal }) => {
            if (!(await checkConsentStillCurrent())) {
              throw new ConsentWithdrawnMidTurnError();
            }
            const stream = await withTimeout(
              (s) => toAsyncIterable(writerFn(outboundPayload, s)),
              writerBudget,
              signal,
            );
            return {
              textStream: stream,
              usage: Promise.resolve({
                inputTokens: collectedTelemetry?.promptTokens ?? 100,
                outputTokens: collectedTelemetry?.completionTokens ?? 80,
              }),
            };
          },
          repair: async ({ previousText, instruction, signal }) => {
            if (!(await checkConsentStillCurrent())) {
              throw new ConsentWithdrawnMidTurnError();
            }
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
      rootAbortController.signal,
    );

    if (!stageASecondFailure && !input.signal?.aborted) {
      // Stage B: Localizer (Gemini 3.8 Flash / deterministic offline / test hook)
      if (!(await checkConsentStillCurrent())) {
        throw new ConsentWithdrawnMidTurnError();
      }
      const locBudget = Math.min(budgets.localizerMs, timeRemainingForWork());
      if (locBudget <= 0) {
        throw new Error("stage_timeout");
      }
      const localizerFn =
        input.hooks?.localizer ??
        ((draftVi: string, loc: CopyLocale, signal: AbortSignal) =>
          runLc2Localizer({
            draftVi,
            locale: loc,
            signal,
            checkConsentStillCurrent,
          }));
      const localized = await withTimeout(
        (s) => localizerFn(stageAResult.text, locale, s),
        locBudget,
        rootAbortController.signal,
      );

      if (input.signal?.aborted) {
        throw new Error("caller_aborted");
      }

      // Zero-LLM `verifyTurnOutput` (`@nobitax/legal-core` `runAfterWriterGate` + code claim/citation/scope render)
      const verified = verifyTurnOutput(localized, getGateCtx());
      if (verified.ok) {
        canonicalText = verified.renderedText;
        collectedCitations = verified.citations;
        outcome = stageAResult.repairCount === 1 ? "repaired" : "pass";
      }
    }
  } catch (err) {
    if (err instanceof ConsentWithdrawnMidTurnError) {
      consentWithdrawnDuringDispatch = true;
    }
    // If caller explicitly aborted, release reservation and mark turn failed instead of committing a fallback
    if (input.signal?.aborted) {
      await repo.withAccountLock(input.accountId, async () => {
        if (reservationSource === "starter") {
          await repo.settleStarterReservation(
            input.accountId,
            input.surface,
            input.requestKey,
            "released",
          );
        } else {
          await settlePaidMessageReservationAsync(
            input.accountId,
            input.surface,
            input.requestKey,
            "released",
            repo,
          );
        }
        await repo.updateTurn({
          ...turn,
          status: "failed",
          completedAt: new Date().toISOString(),
        });
      });
      return {
        kind: "refused",
        code: "aborted",
        message: "Turn request was aborted by caller.",
      };
    }
    // Timeout or runtime error -> honest no-charge fallback inside the reserved commit slice (I1.2-4, I1.2-8)
    outcome = "fallback";
    canonicalText = getHonestNoChargeFallback(locale);
  }

  // Nothing may take effect after this point, or the reply could not mention it.
  await turnActions?.close();
  const receipts = turnActions?.receipts ?? [];
  if (outcome !== "fallback") {
    // Last text pass: what the model says it did must match a receipt.
    canonicalText = await guardActionClaims(canonicalText, receipts);
    if (!canonicalText) outcome = "fallback";
  }
  if (outcome === "fallback") {
    canonicalText = receiptText(receipts) || getHonestNoChargeFallback(locale);
  }

  // Optional hook (e.g. typing wait in tests for F1.1-03 / F1.1-04) before final commit & delivery
  if (!consentWithdrawnDuringDispatch && input.hooks?.onBeforeDelivery) {
    await input.hooks.onBeforeDelivery();
  }

  if (input.signal?.aborted) {
    await repo.withAccountLock(input.accountId, async () => {
      if (reservationSource === "starter") {
        await repo.settleStarterReservation(
          input.accountId,
          input.surface,
          input.requestKey,
          "released",
        );
      } else {
        await settlePaidMessageReservationAsync(
          input.accountId,
          input.surface,
          input.requestKey,
          "released",
          repo,
        );
      }
      await repo.updateTurn({
        ...turn,
        status: "failed",
        completedAt: new Date().toISOString(),
      });
    });
    return {
      kind: "refused",
      code: "aborted",
      message: "Turn request was aborted before commit.",
    };
  }

  // 4. Commit canonical answer + settle reservation + recheck link/consent checkpoints atomically in ONE transaction
  return await repo.withAccountLock(input.accountId, async () => {
    // P1.9: Re-check signal?.aborted AFTER acquiring withAccountLock before persisting/debiting!
    if (input.signal?.aborted) {
      if (reservationSource === "starter") {
        await repo.settleStarterReservation(
          input.accountId,
          input.surface,
          input.requestKey,
          "released",
        );
      } else {
        await settlePaidMessageReservationAsync(
          input.accountId,
          input.surface,
          input.requestKey,
          "released",
          repo,
        );
      }
      await repo.updateTurn({
        ...turn,
        status: "failed",
        completedAt: new Date().toISOString(),
      });
      return {
        kind: "refused" as const,
        code: "aborted" as const,
        message: "Turn request was aborted before commit.",
      };
    }

    const now = new Date().toISOString();
    const messageId = `msg_${randomUUID()}`;
    const isFallback = outcome === "fallback";

    // Recheck BOTH required baseline purposes (core AND adult) via exact checkpoint + epoch comparison (P1.8)
    let deliveredToSurface = true;
    let deliveryBlockedReason: string | undefined;

    const checkpointsCurrent = await recheckBaselineConsentCheckpoints(
      input.accountId,
      baselineCheckpoints as BaselineConsentCheckpoints,
      repo,
    );
    const currentCoreRec = await repo.getConsentEpoch(input.accountId, "core");
    const currentAdultRec = await repo.getConsentEpoch(input.accountId, "adult");

    if (
      consentWithdrawnDuringDispatch ||
      !checkpointsCurrent ||
      currentCoreRec?.currentAction !== "grant" ||
      currentCoreRec.epoch !== coreEpoch ||
      currentAdultRec?.currentAction !== "grant" ||
      currentAdultRec.epoch !== adultEpoch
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

    if (deliveredToSurface && actionBinding?.isCurrent && !(await actionBinding.isCurrent())) {
      deliveredToSurface = false;
      deliveryBlockedReason = "stale_link_epoch";
    }

    const shouldReleaseReservation =
      isFallback || deliveryBlockedReason === "stale_consent_epoch" || (!!actionBinding && !deliveredToSurface);

    let debitId: string | null = null;
    if (reservationSource === "starter") {
      const settled = await repo.settleStarterReservation(
        input.accountId,
        input.surface,
        input.requestKey,
        shouldReleaseReservation ? "released" : "committed",
      );
      if (!shouldReleaseReservation && settled) debitId = settled.id;
    } else {
      const settledPaid = await settlePaidMessageReservationAsync(
        input.accountId,
        input.surface,
        input.requestKey,
        shouldReleaseReservation ? "released" : "committed",
        repo,
      );
      if (!shouldReleaseReservation && settledPaid) debitId = settledPaid.id;
    }

    const salesOpportunity = isFallback || input.sharedRoom
      ? null
      : evaluateNobitaxSalesOpportunity({
          userText: sanitizedUserText,
          history: scopedHistory.map((m) => ({ role: m.role, content: m.content })),
          commerceFree,
        });
    const chips = turnActions ? actionChips(receipts, turnActions.view) : [];
    const offer = buildSalesOfferChip(salesOpportunity, {
      commerceFree,
      primary: chips.length === 0,
    });
    const inlineActions = filterInlineActions(
      offer && !chips.some((chip) => chip.href === offer.href) ? [...chips, offer] : chips,
      guidanceView,
    ).slice(0, MAX_INLINE_ACTIONS);
    const actionCard = actionCardPayload(receipts);

    // Deterministic walkthrough card selection (TA-10: reads ONLY tool calls, claims, & sanitized userText — NEVER model reply!)
    const boundClaimsMap: Record<string, { value: string; claimId: string }> = {};
    for (const c of collectedClaims) {
      const fmtClaimVnd = (n: number) => `${Math.round(n).toLocaleString("vi-VN")}đ`;
      if (c.field === "hkd.person_year.total_revenue" && typeof c.value === "number") {
        boundClaimsMap.totalRevenue = { value: fmtClaimVnd(c.value), claimId: c.claimId };
      } else if (c.field === "hkd.vat.due" && typeof c.value === "number") {
        boundClaimsMap.vatDue = { value: fmtClaimVnd(c.value), claimId: c.claimId };
      } else if (c.field === "hkd.pit.due" && typeof c.value === "number") {
        boundClaimsMap.pitDue = { value: fmtClaimVnd(c.value), claimId: c.claimId };
      } else if (c.field === "hkd.filing.form" && typeof c.value === "string") {
        boundClaimsMap.formCode = { value: c.value, claimId: c.claimId };
      } else if (c.field === "pit.finalization.tax_withheld" && typeof c.value === "number") {
        boundClaimsMap.taxWithheld = { value: fmtClaimVnd(c.value), claimId: c.claimId };
      } else if (c.field === "pit.finalization.balance" && typeof c.value === "number") {
        boundClaimsMap.pitBalance = { value: fmtClaimVnd(c.value), claimId: c.claimId };
        if (c.polarity === "refund" || c.polarity === "due") {
          boundClaimsMap.balanceDirection = { value: c.polarity, claimId: c.claimId };
        }
      } else if (c.field === "penalty.late_payment_interest" && typeof c.value === "number") {
        boundClaimsMap.lateInterest = { value: fmtClaimVnd(c.value), claimId: c.claimId };
      }
    }

    const persistedWalkthrough = selectPersistedWalkthroughForTurn({
      userText: sanitizedUserText,
      entity,
      toolCallsUsed: collectedToolsUsed,
      boundClaims: boundClaimsMap,
      isFallbackTurn: isFallback,
    });
    const walkthroughWithinBudget =
      persistedWalkthrough !== null &&
      Buffer.byteLength(JSON.stringify(persistedWalkthrough), "utf8") <= 8192
        ? persistedWalkthrough
        : null;

    const activeProfile =
      !commerceFree && walkthroughWithinBudget
        ? await getEntityFilingProfileAsync(entity)
        : null;
    const resolvedWalkthrough = walkthroughWithinBudget
      ? resolvePersistedWalkthroughCard(walkthroughWithinBudget, {
          profile: activeProfile,
          commerceFree,
        })
      : null;

    // Action cards are kept on a fallback turn too: they show what the server did.
    const actionCards = [
      // Server-only retry fence, including a crash between commit and queue freeze.
      // No panel id, path, label or resolved item goes into the turn record.
      ...(actionBinding?.channel === "atum_bot"
        ? [{ kind: "bot_delivery_scope", revision: actionBinding.bindingRevision, usedPanel: !!openItem }]
        : []),
      ...(actionCard
        ? [{ kind: EXPERT_ACTION_CARD_KIND, ref: "app_actions", payload: actionCard }]
        : []),
      ...(inlineActions.length > 0
        ? [{ kind: "inline_actions", ref: "actions", payload: { actions: inlineActions } }]
        : []),
    ];
    const finalCards = isFallback
      ? actionCards
      : [
          ...collectedCards,
          ...(collectedCitations.length > 0
            ? [
                {
                  kind: "verified_citations",
                  ref: "citations",
                  payload: { citations: collectedCitations },
                },
              ]
            : []),
          ...actionCards,
          ...(walkthroughWithinBudget
            ? [
                {
                  kind: "visual_walkthrough",
                  ref: walkthroughWithinBudget.guideId,
                  payload: walkthroughWithinBudget,
                },
              ]
            : []),
        ];
    const updatedTurn: TurnRecord = {
      ...turn,
      status: isFallback ? "fallback" : "completed",
      outcome,
      canonicalMessageId: messageId,
      // The room cache is the sole copy of shared reply content (24h TTL).
      canonicalReplyText: input.sharedRoom ? null : canonicalText,
      canonicalCards: input.sharedRoom ? [] : finalCards,
      adultConsentEpoch: adultEpoch,
      debitId,
      receiptCompleted: deliveredToSurface,
      completedAt: now,
    };
    await repo.updateTurn(updatedTurn);

    // Save PII-scrubbed user message & assistant reply strictly inside the active entity's scopeKey (P1.9)
    if (!input.sharedRoom && deliveredToSurface) {
      await repo.appendTurnMessage({
        id: `msg_u_${randomUUID()}`,
        turnId: turn.id,
        scopeKey: turn.scopeKey,
        accountId: input.accountId,
        entityId: entity.id,
        role: "user",
        content: sanitizedUserText,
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
    }

    // Persist a PENDING outbox row on turn commit for Bot surface (NEVER pre-mark delivered! — P1.6)
    let outboxDeliveryId: string | undefined;
    if (input.surface === "atum_bot" && input.botDelivery !== "dm_queue") {
      outboxDeliveryId = `obx_${randomUUID()}`;
      await repo.enqueueOutboxDelivery({
        id: outboxDeliveryId,
        turnId: turn.id,
        accountId: input.accountId,
        surface: "atum_bot",
        targetChatId: input.targetChatId ?? null,
        linkEpoch: turn.linkEpoch,
        bindingRevision: turn.bindingRevision,
        consentEpoch: turn.consentEpoch,
        adultConsentEpoch: adultEpoch,
        payload: { messageId, text: canonicalText },
        status: deliveredToSurface ? "pending" : "blocked_stale_epoch",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        deliveredAt: null,
      });
    }

    const used = await repo.countActiveStarterReservations(input.accountId);
    const paidBal = await getAccountPaidBalanceAsync(
      input.accountId,
      Date.now(),
      repo,
    );
    return {
      kind: "completed",
      turnId: turn.id,
      messageId,
      text: canonicalText,
      outcome,
      debited: !shouldReleaseReservation,
      replayed: false,
      deliveredToSurface,
      deliveryBlockedReason,
      outboxDeliveryId,
      statusPills,
      starterRemaining: Math.max(0, DEFAULT_STARTER_MESSAGES - used),
      paidRemaining: paidBal.totalPaidRemaining,
      scopeKey: turn.scopeKey,
      versionSetId: turn.versionSetId,
      cards: finalCards.filter(isPublicCard),
      toolsUsed: collectedToolsUsed,
      citations: isFallback ? [] : collectedCitations,
      inlineActions,
      actionPart: actionPart(actionCard?.receipts ?? []),
      visualWalkthrough: resolvedWalkthrough,
      claims: isFallback ? [] : collectedClaims,
      telemetry: collectedTelemetry,
    };
  });
  } finally {
    await turnActions?.close();
    clearTimeout(rootDeadlineTimer);
    if (input.signal) {
      input.signal.removeEventListener("abort", onCallerAbort);
    }
  }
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
