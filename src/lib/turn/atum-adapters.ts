import { createAtumPrivateTurnRoute } from "@anka-ventures/expert-atum";
import {
  createAtumBotClient,
  readAtumChipDismiss,
  type AtumBotMessage,
} from "@anka-ventures/expert-atum/bot-api";
import type { OrdinaryPrivateScope } from "@anka-ventures/expert-runtime";
import { verifyBearerToken } from "@/lib/auth/verify";
import { verifyAtumLinkEpochCurrent } from "@/lib/atum/account-link";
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
 * P0.2: Default authenticator fails closed (401) unless ATUM_SPECIALIST_BEARER_TOKEN or ATUM_PLATFORM_TOKEN is set and matches.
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
    isEnabled:
      options?.isEnabled ??
      (() => process.env.ATUM_SPECIALIST_ENABLED !== "false"),
    authenticate:
      options?.authenticate ??
      ((request) => {
        const expected =
          process.env.ATUM_SPECIALIST_BEARER_TOKEN ||
          process.env.ATUM_PLATFORM_TOKEN;
        return verifyBearerToken(request, expected);
      }),
    retain(settlement) {
      // Keep settlement alive without throwing unhandled rejections
      void settlement.catch(() => undefined);
    },
    async open(turnReq, signal) {
      // Resolve specialist subject through its own distinct binding table (I1.1-3)
      const subjectBinding = await repo.findSpecialistSubject(
        turnReq.subject.subject_id,
      );
      if (!subjectBinding || subjectBinding.status !== "active") {
        return {
          kind: "error",
          error: { code: "atum_link_required", retryable: false },
        };
      }

      const accountId = subjectBinding.accountId;
      const requestKey = `atum_spec:${turnReq.turn_id}`;
      const locale: CopyLocale = turnReq.subject.locale?.startsWith("en")
        ? "en"
        : "vi";

      const result: ExecuteTurnResult = await executePrivateVerifiedTurn(
        {
          accountId,
          requestKey,
          userText: turnReq.message.text,
          surface: "atum_specialist",
          locale,
          atumLinkEpoch: subjectBinding.linkEpoch,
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

    // P1.6: Recheck exact binding_revision, linkEpoch, AND current baseline consent (core + adult)
    // immediately before calling sendMessage!
    const preSendAllowed = await repo.withAccountLock(
      botBinding.accountId,
      async () => {
        const freshBot = await repo.findBotBinding(msg.from.id);
        if (
          !freshBot ||
          freshBot.status !== "active" ||
          freshBot.accountId !== botBinding.accountId ||
          freshBot.bindingRevision !== expectedBindingRevision
        ) {
          return false;
        }
        if (expectedLinkEpoch !== undefined) {
          const linkOk = await verifyAtumLinkEpochCurrent(
            {
              accountId: botBinding.accountId,
              expectedLinkEpoch,
              expectedBindingRevision,
            },
            repo,
          );
          if (!linkOk) return false;
        }
        try {
          await requireBaselineConsent(
            botBinding.accountId,
            () => true,
            undefined,
            repo,
          );
        } catch {
          return false;
        }
        return true;
      },
    );

    const outboxRow = await repo.findOutboxDeliveryByTurnId(result.turnId);

    if (!preSendAllowed) {
      if (outboxRow && outboxRow.status === "pending") {
        await repo.updateOutboxDelivery({
          ...outboxRow,
          status: "blocked_stale_epoch",
        });
      }
      return {
        ok: true,
        action: "delivery_blocked_stale_epoch",
        blocked: true,
        messageId: result.messageId,
      };
    }

    const botPayload: AtumBotMessage = {
      text: result.text,
    };

    if (botClient) {
      const sendRes = await botClient.sendMessage(
        msg.chat.id,
        botPayload,
        `nobitax:${result.turnId}`,
      );
      if (sendRes.status !== "accepted") {
        if (outboxRow) {
          await repo.updateOutboxDelivery({
            ...outboxRow,
            attempts: outboxRow.attempts + 1,
            status: "pending",
            deliveredAt: null,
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
      if (outboxRow) {
        await repo.updateOutboxDelivery({
          ...outboxRow,
          attempts: outboxRow.attempts + 1,
          status: "delivered",
          deliveredAt: new Date().toISOString(),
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
