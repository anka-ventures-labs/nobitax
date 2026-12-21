import { createAtumPrivateTurnRoute } from "@anka-ventures/expert-atum";
import {
  createAtumBotClient,
  readAtumChipDismiss,
  type AtumBotMessage,
} from "@anka-ventures/expert-atum/bot-api";
import type { OrdinaryPrivateScope } from "@anka-ventures/expert-runtime";
import { verifyAtumLinkEpochCurrent } from "@/lib/atum/account-link";
import {
  authenticateAtumTurnRequest,
  createAtumTurnV18Route,
  isAtumProviderV18Enabled,
  resolveAtumTurnSubject,
} from "@/lib/atum/turn-v18";
import {
  NOBITAX_APP_ID,
  requireBaselineConsent,
} from "@/lib/consent/service";
import { ATUM_LINK_COPY, type CopyLocale } from "@/lib/copy/nobi-copy";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import {
  createCompletionOnlyExecution,
  executePrivateVerifiedTurn,
  TURN_DEADLINE_MS,
  type ExecuteTurnResult,
  type TurnPipelineHooks,
} from "./executor";

/**
 * Build the Atum Specialist Private Turn POST handler using `@anka-ventures/expert-atum`
 * `createAtumPrivateTurnRoute` with completion-only execution (zero early SSE deltas — I1.2-1).
 * P0.2: Default authenticator fails closed (401) unless `ATUM_PLATFORM_TOKEN_CURRENT`,
 * `ATUM_PLATFORM_TOKEN_PREVIOUS`, `ATUM_SPECIALIST_BEARER_TOKEN`, or `ATUM_PLATFORM_TOKEN`
 * is set and matches in constant time.
 * P1.9: Propagates SDK `signal` and single 55-second deadline cleanly into `executePrivateVerifiedTurn`.
 */
export function buildAtumSpecialistTurnHandler(options?: {
  repo?: NobitaxRepository;
  hooks?: TurnPipelineHooks;
  authenticate?: (request: Request) => boolean | Promise<boolean>;
  isEnabled?: () => boolean | Promise<boolean>;
  deadlineMs?: number;
}) {
  const repo = options?.repo ?? getRepository();

  return createAtumPrivateTurnRoute({
    deadlineMs: options?.deadlineMs ?? TURN_DEADLINE_MS,
    isEnabled: options?.isEnabled ?? (() => process.env.ATUM_SPECIALIST_ENABLED !== "false"),
    authenticate:
      options?.authenticate ??
      ((request) => authenticateAtumTurnRequest(request) !== null),
    retain(settlement) {
      // Keep settlement alive without throwing unhandled rejections
      void settlement.catch(() => undefined);
    },
    async open(turnReq, signal) {
      // Resolve specialist subject from BOTH `atum_identity_links` and `atum_specialist_subjects`
      const resolvedSubject = await resolveAtumTurnSubject({
        subjectId: turnReq.subject.subject_id,
        installationId: turnReq.subject.installation_id,
        repo,
      });
      if (!resolvedSubject.ok) {
        return {
          kind: "error",
          error: { code: "atum_link_required", retryable: false },
        };
      }

      const accountId = resolvedSubject.accountId;
      let executorLinkEpoch: number | undefined;
      if (resolvedSubject.source === "specialist_subjects") {
        executorLinkEpoch = resolvedSubject.linkEpoch;
      } else {
        const legacyLink = await repo.findActiveAtumLinkByAccount(accountId);
        executorLinkEpoch = legacyLink ? legacyLink.linkEpoch : undefined;
      }

      const requestKey = `atum_spec:${turnReq.turn_id}`;
      const locale: CopyLocale = turnReq.subject.locale?.startsWith("en")
        ? "en"
        : "vi";

      const result: ExecuteTurnResult = await executePrivateVerifiedTurn(
        {
          accountId,
          requestKey,
          userText: turnReq.message.text,
          commerceFree: true,
          surface: "atum_specialist",
          locale,
          atumLinkEpoch: executorLinkEpoch,
          signal,
          hooks: options?.hooks,
        },
        repo,
      );

      if (result.kind === "refused") {
        return {
          kind: "error",
          error: { code: result.code, retryable: false },
        };
      }

      if (!result.deliveredToSurface) {
        return {
          kind: "error",
          error: {
            code: result.deliveryBlockedReason ?? "delivery_blocked",
            retryable: false,
          },
        };
      }

      if (resolvedSubject.source === "identity_links") {
        const recheck = await resolveAtumTurnSubject({
          subjectId: turnReq.subject.subject_id,
          installationId: turnReq.subject.installation_id,
          expectedLinkEpoch: resolvedSubject.linkEpoch,
          repo,
        });
        if (!recheck.ok || recheck.accountId !== accountId) {
          return {
            kind: "error",
            error: { code: "stale_link_epoch", retryable: false },
          };
        }
      }

      if (result.kind === "replay") {
        return {
          kind: "replay",
          messageId: result.messageId,
          text: result.text,
          completeReceipt: () => true,
        };
      }

      const scope: OrdinaryPrivateScope = {
        kind: "ordinary-private",
        appId: NOBITAX_APP_ID,
        accountId,
        conversationId: result.scopeKey,
      };

      return {
        kind: "ready",
        // Completion-only execution: emits ZERO SSE deltas before persist commits!
        startExecution: () =>
          createCompletionOnlyExecution(scope, async () => result.text),
        persist: () => ({
          messageId: result.messageId,
          text: result.text,
        }),
        completeReceipt: () => true,
        fail: () => ({ code: "turn_failed", retryable: true }),
      };
    },
  });
}

/**
 * Full `@atum/protocol@0.7.18` Specialist Turn handler for `POST /api/atum/turn`:
 * - Delegates `atum.turn-memory/1` to `buildAtumSpecialistTurnHandler`
 * - Handles `atum.turn-advisory/1`, `atum.turn-room/1`, and `atum.turn-room/2`
 */
export function buildAtumProtocolV18TurnHandler(options?: {
  repo?: NobitaxRepository;
  hooks?: TurnPipelineHooks;
  env?: Partial<NodeJS.ProcessEnv>;
  authenticate?: (request: Request) => boolean | Promise<boolean>;
  isEnabled?: () => boolean | Promise<boolean>;
  deadlineMs?: number;
  nowMs?: () => number;
}) {
  const memoryTurnHandler = buildAtumSpecialistTurnHandler({
    repo: options?.repo,
    hooks: options?.hooks,
    authenticate:
      options?.authenticate ??
      ((request) => authenticateAtumTurnRequest(request, options?.env) !== null),
    isEnabled:
      options?.isEnabled ?? (() => isAtumProviderV18Enabled(options?.env)),
    deadlineMs: options?.deadlineMs,
  });

  return createAtumTurnV18Route({
    repo: options?.repo,
    hooks: options?.hooks,
    env: options?.env,
    authenticate: options?.authenticate,
    isEnabled: options?.isEnabled,
    deadlineMs: options?.deadlineMs,
    nowMs: options?.nowMs,
    memoryTurnHandler,
  });
}

export interface BotWebhookUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from: { id: number; is_bot?: boolean; language_code?: string };
    chat: { id: number; type: "private" };
    text?: string;
    photo?: unknown[];
  };
  chip_dismiss?: unknown;
}

export interface BotWebhookResult {
  ok: boolean;
  action:
    | "chip_dismissed"
    | "connect_card_offered"
    | "consent_card_offered"
    | "replied"
    | "delivery_blocked_stale_epoch"
    | "delivery_failed"
    | "ignored";
  blocked?: boolean;
  messageId?: string;
  text?: string;
  sentPayload?: AtumBotMessage;
  debited?: boolean;
  replayed?: boolean;
}

/**
 * Atum Bot Webhook processor using `@anka-ventures/expert-atum/bot-api` (`createAtumBotClient`, `readAtumChipDismiss`).
 * Always commerce-free on every device; uses global `fetch` by default when `fetchImpl` is omitted (P1.6);
 * rechecks exact `binding_revision`, `linkEpoch`, and baseline consent (`core` + `adult`) immediately before `sendMessage`,
 * and marks outbox `delivered` ONLY after provider acknowledgement!
 */
export async function handleAtumBotUpdate(
  update: BotWebhookUpdate,
  options?: {
    repo?: NobitaxRepository;
    hooks?: TurnPipelineHooks;
    botToken?: string;
    fetchImpl?: typeof fetch;
    skipRemoteSend?: boolean;
    signal?: AbortSignal;
    onBeforeSendMessage?: () => Promise<void>;
  },
): Promise<BotWebhookResult> {
  const repo = options?.repo ?? getRepository();

  const dismissed = readAtumChipDismiss(update);
  if (dismissed) {
    await repo.appendAuditLog({
      accountId: null,
      eventType: "atum_chip_dismissed",
      detail: {
        chatId: dismissed.chatId,
        chipId: dismissed.chipId,
        revision: dismissed.revision,
      },
    });
    return { ok: true, action: "chip_dismissed" };
  }

  const msg = update.message;
  if (!msg || msg.chat.type !== "private" || msg.from.is_bot) {
    return { ok: true, action: "ignored" };
  }

  // Resolve Bot person id through its own distinct binding table (I1.1-3)
  const botBinding = await repo.findBotBinding(msg.from.id);
  if (!botBinding || botBinding.status !== "active") {
    const connectPayload: AtumBotMessage = {
      text: `${ATUM_LINK_COPY.bannerTitle}\n${ATUM_LINK_COPY.bannerBody}`,
      atum: {
        cards: [
          {
            title: ATUM_LINK_COPY.bannerTitle,
            subtitle: ATUM_LINK_COPY.bannerBody,
            buttons: [
              {
                text: ATUM_LINK_COPY.primaryCta,
                url: "https://nobitax.local/atum/lien-ket",
              },
            ],
          },
        ],
      },
    };
    return {
      ok: true,
      action: "connect_card_offered",
      sentPayload: connectPayload,
    };
  }

  const activeLinkAtOpen = await repo.findActiveAtumLinkByAccount(
    botBinding.accountId,
  );
  const expectedLinkEpoch = activeLinkAtOpen?.linkEpoch;
  const expectedBindingRevision = botBinding.bindingRevision;

  const requestKey = `atum_bot:${msg.chat.id}:${msg.message_id}`;
  const locale: CopyLocale = msg.from.language_code?.startsWith("en")
    ? "en"
    : "vi";

  const resolvedBotToken = options?.botToken || process.env.ATUM_BOT_TOKEN;
  const botClient =
    !options?.skipRemoteSend && resolvedBotToken
      ? createAtumBotClient({
          token: resolvedBotToken,
          fetch: options?.fetchImpl ?? globalThis.fetch,
        })
      : null;

  const typing = botClient ? botClient.startTyping(msg.chat.id) : null;
  let typingStopped = false;
  const stopTypingOnce = async () => {
    if (typing && !typingStopped) {
      typingStopped = true;
      await typing.stop().catch(() => undefined);
    }
  };

  try {
    const result = await executePrivateVerifiedTurn(
      {
        accountId: botBinding.accountId,
        requestKey,
        userText: msg.text ?? "",
        surface: "atum_bot",
        commerceFree: true,
        locale,
        atumLinkEpoch: expectedLinkEpoch,
        atumBindingRevision: expectedBindingRevision,
        targetChatId: msg.chat.id,
        signal: options?.signal,
        hooks: options?.hooks,
      },
      repo,
    );

    await stopTypingOnce();

    if (result.kind === "refused") {
      if (result.code === "consent_required") {
        await repo.recordPreconsentDedup(
          `bot:${msg.chat.id}:${msg.message_id}`,
          "atum_bot",
          String(msg.from.id),
        );
        return {
          ok: true,
          action: "consent_card_offered",
          text: result.message,
        };
      }
      if (result.code === "stale_link_epoch") {
        return {
          ok: true,
          action: "delivery_blocked_stale_epoch",
          blocked: true,
        };
      }
      return {
        ok: true,
        action: "replied",
        text: result.message,
        debited: false,
      };
    }

    if (!result.deliveredToSurface) {
      // P0.1: Omit text completely whenever delivery is blocked
      return {
        ok: true,
        action: "delivery_blocked_stale_epoch",
        blocked: true,
        messageId: result.messageId,
      };
    }

    // Optional hook right before sendMessage (e.g., to test mid-delivery withdrawal/rebind)
    if (options?.onBeforeSendMessage) {
      await options.onBeforeSendMessage();
    }

    const botPayload: AtumBotMessage = {
      text: result.text,
    };

    // P1.6: Atomically claim/recheck outbox under account lock:
    // Verify exact binding_revision, linkEpoch, AND exact baseline consent epochs (core + adult),
    // and transition outbox row `pending` (or stale `sending` after crash lease timeout) -> `sending`
    // under the SAME lock before calling sendMessage with deterministic idempotency key `nobitax:${turnId}`!
    const OUTBOX_SENDING_LEASE_MS = 30_000;
    const claimResult = await repo.withAccountLock(
      botBinding.accountId,
      async () => {
        const outboxRow = await repo.findOutboxDeliveryByTurnId(result.turnId);
        if (outboxRow?.status === "delivered") {
          return { state: "already_delivered" as const, outboxRow };
        }
        if (outboxRow?.status === "sending") {
          const updatedMs = Date.parse(outboxRow.updatedAt ?? outboxRow.createdAt);
          const isStaleSending =
            Number.isFinite(updatedMs) &&
            Date.now() - updatedMs >= OUTBOX_SENDING_LEASE_MS;
          if (!isStaleSending) {
            return { state: "busy" as const, outboxRow };
          }
          // Crash recovery: stale `sending` row is reclaimable and will retry with the same provider idempotency key.
        }
        if (
          outboxRow &&
          (outboxRow.status === "blocked_stale_epoch" ||
            outboxRow.status === "cancelled")
        ) {
          return { state: "blocked" as const, outboxRow };
        }

        const freshBot = await repo.findBotBinding(msg.from.id);
        let allowed =
          Boolean(freshBot) &&
          freshBot!.status === "active" &&
          freshBot!.accountId === botBinding.accountId &&
          freshBot!.bindingRevision === expectedBindingRevision;

        if (allowed && expectedLinkEpoch !== undefined) {
          allowed = await verifyAtumLinkEpochCurrent(
            {
              accountId: botBinding.accountId,
              expectedLinkEpoch,
              expectedBindingRevision,
            },
            repo,
          );
        }

        if (allowed) {
          try {
            await requireBaselineConsent(
              botBinding.accountId,
              () => true,
              undefined,
              repo,
            );
            const [curCore, curAdult, savedTurn] = await Promise.all([
              repo.getConsentEpoch(botBinding.accountId, "core"),
              repo.getConsentEpoch(botBinding.accountId, "adult"),
              repo.findTurnById(result.turnId),
            ]);
            const expectedCoreEpoch =
              outboxRow?.consentEpoch ?? savedTurn?.consentEpoch ?? 0;
            const expectedAdultEpoch =
              outboxRow?.adultConsentEpoch ?? savedTurn?.adultConsentEpoch ?? 0;
            if (
              curCore?.currentAction !== "grant" ||
              curAdult?.currentAction !== "grant" ||
              (expectedCoreEpoch > 0 && curCore.epoch !== expectedCoreEpoch) ||
              (expectedAdultEpoch > 0 && curAdult.epoch !== expectedAdultEpoch)
            ) {
              allowed = false;
            }
          } catch {
            allowed = false;
          }
        }

        if (!allowed) {
          if (
            outboxRow &&
            (outboxRow.status === "pending" || outboxRow.status === "sending")
          ) {
            const blockedRow = await repo.updateOutboxDelivery({
              ...outboxRow,
              status: "blocked_stale_epoch",
            });
            return { state: "blocked" as const, outboxRow: blockedRow };
          }
          return { state: "blocked" as const, outboxRow };
        }

        if (!botClient) {
          return { state: "local_only" as const, outboxRow };
        }

        const claimedRow = outboxRow
          ? await repo.updateOutboxDelivery({
              ...outboxRow,
              status: "sending",
            })
          : null;
        return { state: "claimed" as const, outboxRow: claimedRow };
      },
    );

    if (claimResult.state === "blocked") {
      return {
        ok: true,
        action: "delivery_blocked_stale_epoch",
        blocked: true,
        messageId: result.messageId,
      };
    }

    if (claimResult.state === "busy") {
      return {
        ok: false,
        action: "delivery_failed",
        messageId: result.messageId,
        debited: result.debited,
        replayed: result.replayed,
      };
    }

    if (claimResult.state === "already_delivered") {
      return {
        ok: true,
        action: "replied",
        messageId: result.messageId,
        text: result.text,
        sentPayload: botPayload,
        debited: result.debited,
        replayed: true,
      };
    }

    if (claimResult.state === "claimed" && botClient) {
      let accepted = false;
      try {
        const sendRes = await botClient.sendMessage(
          msg.chat.id,
          botPayload,
          `nobitax:${result.turnId}`,
        );
        accepted = sendRes.status === "accepted";
      } catch {
        accepted = false;
      }

      if (!accepted) {
        if (claimResult.outboxRow) {
          await repo.withAccountLock(botBinding.accountId, async () => {
            await repo.updateOutboxDelivery({
              ...claimResult.outboxRow!,
              attempts: claimResult.outboxRow!.attempts + 1,
              status: "pending",
              deliveredAt: null,
            });
          });
        }
        return {
          ok: false,
          action: "delivery_failed",
          messageId: result.messageId,
          debited: result.debited,
          replayed: result.replayed,
        };
      }

      // Mark outbox row `delivered` ONLY after provider acknowledgement!
      if (claimResult.outboxRow) {
        await repo.withAccountLock(botBinding.accountId, async () => {
          await repo.updateOutboxDelivery({
            ...claimResult.outboxRow!,
            attempts: claimResult.outboxRow!.attempts + 1,
            status: "delivered",
            deliveredAt: new Date().toISOString(),
          });
        });
      }
    }

    return {
      ok: true,
      action: "replied",
      messageId: result.messageId,
      text: result.text,
      sentPayload: botPayload,
      debited: result.debited,
      replayed: result.replayed,
    };
  } finally {
    await stopTypingOnce();
  }
}
