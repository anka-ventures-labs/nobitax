import { createAtumPrivateTurnRoute } from "@anka-ventures/expert-atum";
import {
  createAtumBotClient,
  readAtumChipDismiss,
  type AtumBotMessage,
} from "@anka-ventures/expert-atum/bot-api";
import type { OrdinaryPrivateScope } from "@anka-ventures/expert-runtime";
import { ATUM_LINK_COPY, type CopyLocale } from "@/lib/copy/nobi-copy";
import { NOBITAX_APP_ID } from "@/lib/consent/service";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import {
  createCompletionOnlyExecution,
  executePrivateVerifiedTurn,
  type ExecuteTurnResult,
  type TurnPipelineHooks,
} from "./executor";

/**
 * Build the Atum Specialist Private Turn POST handler using `@anka-ventures/expert-atum`
 * `createAtumPrivateTurnRoute` with completion-only execution (zero early SSE deltas — I1.2-1).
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
    deadlineMs: options?.deadlineMs ?? 60_000,
    isEnabled:
      options?.isEnabled ??
      (() => process.env.ATUM_SPECIALIST_ENABLED !== "false"),
    authenticate:
      options?.authenticate ??
      ((request) => {
        const expected = process.env.ATUM_SPECIALIST_BEARER_TOKEN;
        if (!expected) return true;
        return request.headers.get("authorization") === `Bearer ${expected}`;
      }),
    retain(settlement) {
      // Keep settlement alive without throwing unhandled rejections
      void settlement.catch(() => undefined);
    },
    async open(turnReq) {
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
    | "ignored";
  messageId?: string;
  text?: string;
  sentPayload?: AtumBotMessage;
  debited?: boolean;
  replayed?: boolean;
}

/**
 * Atum Bot Webhook processor using `@anka-ventures/expert-atum/bot-api` (`createAtumBotClient`, `readAtumChipDismiss`).
 * Always commerce-free on every device; rechecks link epoch & binding revision AFTER typing wait and BEFORE sendMessage!
 */
export async function handleAtumBotUpdate(
  update: BotWebhookUpdate,
  options?: {
    repo?: NobitaxRepository;
    hooks?: TurnPipelineHooks;
    botToken?: string;
    fetchImpl?: typeof fetch;
    skipRemoteSend?: boolean;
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

  const requestKey = `atum_bot:${msg.chat.id}:${msg.message_id}`;
  const locale: CopyLocale = msg.from.language_code?.startsWith("en")
    ? "en"
    : "vi";

  const botClient =
    !options?.skipRemoteSend && (options?.botToken || process.env.ATUM_BOT_TOKEN)
      ? createAtumBotClient({
          token: options?.botToken || process.env.ATUM_BOT_TOKEN!,
          fetch: options?.fetchImpl,
        })
      : null;

  const typing = botClient && options?.fetchImpl
    ? botClient.startTyping(msg.chat.id)
    : null;

  try {
    const result = await executePrivateVerifiedTurn(
      {
        accountId: botBinding.accountId,
        requestKey,
        userText: msg.text ?? "",
        surface: "atum_bot",
        commerceFree: true,
        locale,
        atumLinkEpoch: (
          await repo.findActiveAtumLinkByAccount(botBinding.accountId)
        )?.linkEpoch,
        atumBindingRevision: botBinding.bindingRevision,
        targetChatId: msg.chat.id,
        hooks: options?.hooks,
      },
      repo,
    );

    if (typing) {
      await typing.stop();
    }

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
      return {
        ok: true,
        action: "delivery_blocked_stale_epoch",
        messageId: result.messageId,
      };
    }

    const botPayload: AtumBotMessage = {
      text: result.text,
    };

    if (botClient && options?.fetchImpl) {
      await botClient.sendMessage(
        msg.chat.id,
        botPayload,
        `nobitax:${result.turnId}`,
      );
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
    if (typing) {
      await typing.stop();
    }
  }
}
