/**
 * Atum Bot API DM queue worker.
 *
 * - Uses `@anka-ventures/expert-atum/bot-api` (`createAtumBotClient`) for typing,
 *   chunked delivery with `X-Atum-Idempotency-Key: <botId>:<updateId>:<chunk>`,
 *   and `429 retry_after` rescheduling.
 * - Unlinked pairwise users receive a throttled pre-account welcome with a native
 *   in-chat `Đăng nhập Nobitax` URL button backed by a durable one-use login nonce.
 *   Never creates synthetic accounts or invokes the LLM for unlinked users.
 * - Linked pairwise users execute `executePrivateVerifiedTurn` with `surface: "atum_bot"`
 *   and `commerceFree: true`, freezing reply JSON before first send so retries never
 *   re-run the LLM.
 * - Supports inbound photo `getFile` metadata/validation (<= 4 MB JPG/PNG/WebP, 10s timeout,
 *   never logging file_id or raw bytes).
 * - Runs `pruneAtumBotData()` on every authorized tick.
 */

import { createHash } from "node:crypto";
import {
  createAtumBotClient,
  readAtumActionReply,
  toAtumReplyMarkup,
  type AtumBotMessage,
} from "@anka-ventures/expert-atum/bot-api";
import {
  ConsentRequiredError,
  requireBaselineConsent,
} from "@/lib/consent/service";
import {
  getRepository,
  type AtumBotBindingRecord,
  type NobitaxRepository,
} from "@/lib/db";
import {
  botActionReply,
  createNobitaxActionTurn,
  decideNobitaxAction,
  entityScopeKey,
  resolveNobitaxView,
  type TurnActionBinding,
} from "@/lib/nobi";
import {
  executePrivateVerifiedTurn,
  type TurnPipelineHooks,
} from "@/lib/turn/executor";
import {
  DEFAULT_ATUM_BOT_API_BASE_URL,
  getAtumBotConfig,
  type AtumBotConfig,
} from "./config";
import {
  ATUM_BOT_LOGIN_TTL_MS,
  buildAtumBotLoginUrl,
} from "./link-token";
import { describeAtumPanelItem } from "./panel-context";
import {
  buildAtumUrlButtonMarkup,
  chunkAtumBotReply,
  isBrokenActionReply,
  MAX_ATUM_BOT_CHUNK_CHARS,
  type AtumBotReplyMarkup,
} from "./protocol";
import {
  claimRunnableAtumBotUpdates,
  completeAtumBotQueueItem,
  createAtumBotLoginNonce,
  failAtumBotQueueItem,
  freezeAtumBotQueueReply,
  pruneAtumBotData,
  reserveAtumBotWelcome,
  type AtumBotFrozenReply,
  type AtumBotQueueRow,
} from "./store";

export const MAX_ATUM_BOT_PHOTO_BYTES = 4 * 1024 * 1024;
export const ATUM_BOT_PHOTO_TIMEOUT_MS = 10_000;
const CHAT_BURST_CAPACITY = 3;
const DEFAULT_CHAT_REFILL_DELAY_MS = 1_100;
const ATUM_FILE_PATH_PATTERN = /^media\/[A-Za-z0-9/_.-]+$/u;

export interface ProcessAtumBotQueueOptions {
  botId?: string;
  updateId?: number;
  fetchImpl?: typeof fetch;
  repo?: NobitaxRepository;
  hooks?: TurnPipelineHooks;
  nowMs?: number;
  maxBatch?: number;
  chunkRefillDelayMs?: number;
}

export interface ProcessAtumBotQueueResult {
  ok: true;
  processed: number;
  sent: number;
  welcomed: number;
  skipped: number;
  pruned: number;
  failed: number;
}

export interface ValidatedAtumPhoto {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  sizeBytes: number;
  sha256: string;
}

class DeliveryRejectedError extends Error {
  readonly code: number;
  readonly retryAfterSeconds?: number;

  constructor(code: number, retryAfterSeconds?: number) {
    super(`atum_delivery_rejected_${code}`);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

class DeliveryUnknownError extends Error {
  constructor() {
    super("atum_delivery_outcome_unknown");
  }
}

class BindingChangedError extends Error {
  constructor() {
    super("atum_bot_binding_changed");
  }
}

class PhotoValidationError extends Error {
  readonly reason: "too_large" | "unsupported_format" | "invalid_file_path";

  constructor(reason: "too_large" | "unsupported_format" | "invalid_file_path") {
    super(`atum_photo_${reason}`);
    this.reason = reason;
  }
}

function createBotClientForConfig(
  config: AtumBotConfig,
  fetchImpl: typeof fetch,
) {
  return createAtumBotClient({
    token: config.token,
    fetch: (input, init) => {
      const target =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(target);
      if (url.origin !== DEFAULT_ATUM_BOT_API_BASE_URL) {
        throw new Error("unexpected_sdk_origin");
      }
      return fetchImpl(`${config.apiBaseUrl}${url.pathname}`, {
        ...init,
        redirect: "error",
        signal: init?.signal ?? AbortSignal.timeout(15_000),
      });
    },
  });
}

function detectSupportedImageType(
  bytes: Uint8Array,
): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * Resolves and validates an inbound Atum Bot photo via `getFile` + configured file origin.
 * Enforces <= 4 MB, JPG/PNG/WebP magic bytes, and a 10s timeout.
 * Never logs `file_id`, `file_path`, or image bytes.
 */
export async function validateInboundAtumPhoto(
  photoFileId: string,
  config: AtumBotConfig,
  fetchImpl: typeof fetch,
): Promise<ValidatedAtumPhoto> {
  if (!photoFileId || photoFileId.length > 512) {
    throw new PhotoValidationError("invalid_file_path");
  }

  const getFileResp = await fetchImpl(
    `${config.apiBaseUrl}/bot${config.token}/getFile`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file_id: photoFileId }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(ATUM_BOT_PHOTO_TIMEOUT_MS),
    },
  );
  const metaBody = (await getFileResp.json().catch(() => null)) as {
    ok?: unknown;
    result?: { file_path?: unknown; file_size?: unknown };
  } | null;

  if (!getFileResp.ok || metaBody?.ok !== true) {
    throw new Error("atum_get_file_unavailable");
  }

  const declaredSize = metaBody.result?.file_size;
  if (
    typeof declaredSize === "number" &&
    Number.isFinite(declaredSize) &&
    declaredSize > MAX_ATUM_BOT_PHOTO_BYTES
  ) {
    throw new PhotoValidationError("too_large");
  }

  const filePath = metaBody.result?.file_path;
  if (
    typeof filePath !== "string" ||
    !ATUM_FILE_PATH_PATTERN.test(filePath) ||
    /%(?:2e|2f|5c)/iu.test(filePath) ||
    filePath
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new PhotoValidationError("invalid_file_path");
  }

  const fileResp = await fetchImpl(`${config.fileBaseUrl}/file/${filePath}`, {
    method: "GET",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(ATUM_BOT_PHOTO_TIMEOUT_MS),
  });
  if (!fileResp.ok) {
    throw new Error("atum_photo_download_failed");
  }

  const headerLen = Number(fileResp.headers.get("content-length"));
  if (Number.isFinite(headerLen) && headerLen > MAX_ATUM_BOT_PHOTO_BYTES) {
    throw new PhotoValidationError("too_large");
  }

  let bytes: Uint8Array;
  if (fileResp.body) {
    const reader = fileResp.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        total += next.value.byteLength;
        if (total > MAX_ATUM_BOT_PHOTO_BYTES) {
          throw new PhotoValidationError("too_large");
        }
        parts.push(next.value);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(Buffer.concat(parts, total));
  } else {
    const ab = await fileResp.arrayBuffer();
    if (ab.byteLength > MAX_ATUM_BOT_PHOTO_BYTES) {
      throw new PhotoValidationError("too_large");
    }
    bytes = new Uint8Array(ab);
  }

  const mediaType = detectSupportedImageType(bytes);
  if (!mediaType) {
    throw new PhotoValidationError("unsupported_format");
  }

  return {
    mediaType,
    sizeBytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

const GUEST_WELCOME =
  "Chào bạn! Mình là Nobitax — trợ lý AI chuyên về thuế Việt Nam. Mình có thể giúp bạn tra cứu quy định thuế có trích dẫn điều khoản, tính thuế, rà soát rủi ro tuân thủ và chuẩn bị hồ sơ kê khai ngay trong cuộc trò chuyện này.\n\nBấm nút bên dưới để đăng nhập hoặc liên kết tài khoản Nobitax và bắt đầu nhé.";

const EXPIRED_DECISION =
  "Yêu cầu này không còn hiệu lực. Bạn yêu cầu lại nếu vẫn cần nhé.";

/** Proposals belong to one chat and one generation of the link, so relinking retires them. */
function botActionBinding(
  row: AtumBotQueueRow,
  binding: AtumBotBindingRecord,
  linkEpoch: number,
  repo: NobitaxRepository,
): TurnActionBinding {
  return {
    channel: "atum_bot",
    bindingRevision: `${binding.bindingRevision}:${linkEpoch}`,
    chatRef: `${row.botId}:${row.chatId}`,
    isCurrent: async () => {
      const [current, link] = await Promise.all([
        repo.findBotBinding(row.pairwiseUserId),
        repo.findActiveAtumLinkByAccount(binding.accountId),
      ]);
      return (
        current?.status === "active" &&
        current.accountId === binding.accountId &&
        current.bindingRevision === binding.bindingRevision &&
        (link?.linkEpoch ?? 0) === linkEpoch
      );
    },
  };
}

/**
 * Answer a tapped Confirm or Cancel button. It runs before any model call, and
 * the code never becomes part of a prompt. Null: an ordinary message.
 */
async function answerActionReply(
  row: AtumBotQueueRow,
  accountId: string,
  actions: TurnActionBinding,
  repo: NobitaxRepository,
): Promise<{ text: string; turnId?: string; replyMarkup?: AtumBotReplyMarkup } | null> {
  if (row.photoFileId) return null;
  const reply = readAtumActionReply(row.messageText);
  if (!reply) return isBrokenActionReply(row.messageText) ? { text: EXPIRED_DECISION } : null;
  const [entity, { legalDataAsOf }] = await Promise.all([
    repo.getActiveTaxEntity(accountId),
    repo.getActiveVersion(),
  ]);
  if (!entity) return { text: EXPIRED_DECISION };
  const turn = createNobitaxActionTurn({
    repo,
    entity,
    binding: actions,
    turnId: `atum_update:${row.botId}:${row.updateId}`,
    commerceFree: true,
    locale: "vi",
    legalDataAsOf,
    userText: null,
  });
  const result = await decideNobitaxAction(turn, { code: reply.code }, reply.decision);
  const link = "link" in result ? result.link : undefined;
  const replyMarkup = link
    ? toAtumReplyMarkup(
        [
          {
            id: "navigate:receipt",
            kind: "navigate",
            label: `Mở ${link.label}`,
            link,
            tone: "secondary",
            commerce: link.commerce,
          },
        ],
        { commerceFree: true },
      )
    : undefined;
  // A decision receipt can repeat a private fact. Bind its retries to the
  // original turn's consent epochs and profile just like the proposal.
  const source = "receiptId" in result
    ? await repo.pendingActions.find(accountId, result.idempotencyKey)
    : null;
  if ("receiptId" in result && !source) throw new BindingChangedError();
  return { text: result.summary, turnId: source?.turnId, ...(replyMarkup ? { replyMarkup } : {}) };
}

function computeRetryDelayMs(attempt: number, error: unknown): number {
  if (
    error instanceof DeliveryRejectedError &&
    error.code === 429 &&
    typeof error.retryAfterSeconds === "number" &&
    Number.isSafeInteger(error.retryAfterSeconds) &&
    error.retryAfterSeconds > 0
  ) {
    return Math.min(error.retryAfterSeconds, 3600) * 1000;
  }
  if (attempt <= 1) return 60_000;
  if (attempt === 2) return 5 * 60_000;
  return 30 * 60_000;
}

async function deliverFrozenReply(input: {
  bot: ReturnType<typeof createAtumBotClient>;
  row: AtumBotQueueRow;
  frozen: AtumBotFrozenReply;
  repo: NobitaxRepository;
  chunkRefillDelayMs: number;
}): Promise<void> {
  const { bot, row, frozen, repo, chunkRefillDelayMs } = input;

  const verifyBindingStillValid = async () => {
    if (frozen.kind !== "reply") return;
    if (!frozen.accountId || !frozen.bindingRevision) throw new BindingChangedError();
    if (frozen.turnId) {
      const [turn, core, adult, active, link, current, consentOk] = await Promise.all([
        repo.findTurnById(frozen.turnId),
        repo.getConsentEpoch(frozen.accountId, "core"),
        repo.getConsentEpoch(frozen.accountId, "adult"),
        repo.getActiveTaxEntity(frozen.accountId),
        repo.findActiveAtumLinkByAccount(frozen.accountId),
        repo.findBotBinding(row.pairwiseUserId),
        requireBaselineConsent(frozen.accountId, () => true, undefined, repo).catch((err) => {
          if (err instanceof ConsentRequiredError) return false;
          throw err;
        }),
      ]);
      if (
        !consentOk ||
        !current ||
        current.status !== "active" ||
        current.accountId !== frozen.accountId ||
        current.bindingRevision !== frozen.bindingRevision ||
        !turn?.receiptCompleted ||
        turn.accountId !== frozen.accountId ||
        core?.currentAction !== "grant" ||
        adult?.currentAction !== "grant" ||
        core.epoch !== turn.consentEpoch ||
        adult.epoch !== turn.adultConsentEpoch ||
        !active ||
        entityScopeKey(active) !== turn.scopeKey ||
        (link?.linkEpoch ?? 0) !== turn.linkEpoch ||
        (link?.bindingRevision ?? 0) !== turn.bindingRevision
      ) {
        throw new BindingChangedError();
      }
      const fence = turn.canonicalCards.find(
        (card): card is { revision: string; usedPanel: boolean } =>
          (card as { kind?: string } | null)?.kind === "bot_delivery_scope",
      );
      if (fence && fence.revision !== `${frozen.bindingRevision}:${turn.linkEpoch}`) {
        throw new BindingChangedError();
      }
      // A decision is independent of the page that was open on the proposal.
      // A frozen answer that used that page must still have access on every send.
      if (fence?.usedPanel && (row.photoFileId || !readAtumActionReply(row.messageText)) &&
          (!row.panelContext || !(await describeAtumPanelItem(repo, active, row.panelContext)))) {
        throw new BindingChangedError();
      }
      return;
    }
    const current = await repo.findBotBinding(row.pairwiseUserId);
    if (
      !current ||
      current.status !== "active" ||
      current.accountId !== frozen.accountId ||
      current.bindingRevision !== frozen.bindingRevision
    ) {
      throw new BindingChangedError();
    }
  };

  if (frozen.kind === "welcome") {
    const markup = buildAtumUrlButtonMarkup(frozen.buttonLabel, frozen.buttonUrl);
    const idempotencyKey = `${row.botId}:${row.updateId}:0`;
    const res = await bot.sendMessage(
      row.chatId,
      { text: frozen.text, reply_markup: markup },
      idempotencyKey,
    );
    if (res.status === "accepted") return;
    if (res.status === "rejected") {
      throw new DeliveryRejectedError(res.code, res.retryAfterSeconds);
    }
    throw new DeliveryUnknownError();
  }

  const lastIndex = frozen.chunks.length - 1;
  const finalMarkup =
    frozen.replyMarkup ??
    (frozen.buttonLabel && frozen.buttonUrl
      ? buildAtumUrlButtonMarkup(frozen.buttonLabel, frozen.buttonUrl)
      : undefined);

  for (let i = 0; i < frozen.chunks.length; i += 1) {
    if (i >= CHAT_BURST_CAPACITY && chunkRefillDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, chunkRefillDelayMs));
    }
    await verifyBindingStillValid();

    const message: AtumBotMessage = {
      text: frozen.chunks[i]!,
      ...(i === lastIndex && finalMarkup ? { reply_markup: finalMarkup } : {}),
    };
    const idempotencyKey = `${row.botId}:${row.updateId}:${i}`;
    const res = await bot.sendMessage(row.chatId, message, idempotencyKey);
    if (res.status === "accepted") continue;
    if (res.status === "rejected") {
      throw new DeliveryRejectedError(res.code, res.retryAfterSeconds);
    }
    throw new DeliveryUnknownError();
  }
}

export async function processAtumBotQueue(
  options?: ProcessAtumBotQueueOptions,
): Promise<ProcessAtumBotQueueResult> {
  const config = getAtumBotConfig();
  const botId = options?.botId ?? config.botId;
  if (botId !== config.botId) {
    throw new Error("atum_bot_id_mismatch");
  }

  const repo = options?.repo ?? getRepository();
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const nowMs = options?.nowMs ?? Date.now();
  const chunkRefillDelayMs =
    options?.chunkRefillDelayMs ?? DEFAULT_CHAT_REFILL_DELAY_MS;

  // Always run 30-day retention pruning on every authorized tick (disjoint status sets from claim)
  const [pruneResult, candidates] = await Promise.all([
    pruneAtumBotData({ nowMs }, repo),
    claimRunnableAtumBotUpdates(
      {
        botId,
        updateId: options?.updateId,
        limit: options?.maxBatch ?? 10,
        nowMs,
      },
      repo,
    ),
  ]);

  if (candidates.length === 0) {
    return {
      ok: true,
      processed: 0,
      sent: 0,
      welcomed: 0,
      skipped: 0,
      pruned: pruneResult.totalPruned,
      failed: 0,
    };
  }

  const bot = createBotClientForConfig(config, fetchImpl);
  let processed = 0;
  let sent = 0;
  let welcomed = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of candidates) {
    try {
      // 1. If reply was already frozen on a prior attempt, deliver directly without re-running LLM/nonce!
      if (row.frozenReplyJson) {
        await deliverFrozenReply({
          bot,
          row,
          frozen: row.frozenReplyJson,
          repo,
          chunkRefillDelayMs,
        });
        await completeAtumBotQueueItem(
          { botId: row.botId, updateId: row.updateId, status: "done", nowMs },
          repo,
        );
        processed += 1;
        sent += 1;
        if (row.frozenReplyJson.kind === "welcome") {
          welcomed += 1;
        }
        continue;
      }

      // 2. Check pairwise bot binding
      const binding = await repo.findBotBinding(row.pairwiseUserId);

      // 2a. Unlinked pairwise user: throttled welcome + native URL button (NEVER synthetic account or LLM!)
      if (!binding || binding.status !== "active") {
        const welcomeReservation = await repo.withAccountLock(
          `atum:welcome:${row.botId}:${row.pairwiseUserId}`,
          () => reserveAtumBotWelcome(
            { botId: row.botId, pairwiseUserId: row.pairwiseUserId, nowMs },
            repo,
          ),
        );
        if (!welcomeReservation.allowed) {
          await completeAtumBotQueueItem(
            { botId: row.botId, updateId: row.updateId, status: "skipped", nowMs },
            repo,
          );
          processed += 1;
          skipped += 1;
          continue;
        }

        const typing = bot.startTyping(row.chatId);
        let frozenWelcome: AtumBotFrozenReply;
        try {
          const expiresAtMs = nowMs + ATUM_BOT_LOGIN_TTL_MS;
          const nonce = await createAtumBotLoginNonce(
            {
              botId: row.botId,
              pairwiseUserId: row.pairwiseUserId,
              chatId: row.chatId,
              expiresAt: new Date(expiresAtMs).toISOString(),
              nowMs,
            },
            repo,
          );
          const loginUrl = buildAtumBotLoginUrl({
            nonceId: nonce.nonceId,
            botId: row.botId,
            pairwiseUserId: row.pairwiseUserId,
            chatId: row.chatId,
            origin: config.appOrigin,
            issuedAt: nowMs,
            expiresAt: expiresAtMs,
          });
          frozenWelcome = await freezeAtumBotQueueReply(
            {
              botId: row.botId,
              updateId: row.updateId,
              frozenReply: {
                kind: "welcome",
                text: GUEST_WELCOME,
                buttonLabel: "Đăng nhập Nobitax",
                buttonUrl: loginUrl,
                nonceId: nonce.nonceId,
              },
              nowMs,
            },
            repo,
          );
        } finally {
          await typing.stop().catch(() => undefined);
        }

        await deliverFrozenReply({
          bot,
          row,
          frozen: frozenWelcome,
          repo,
          chunkRefillDelayMs,
        });
        await completeAtumBotQueueItem(
          { botId: row.botId, updateId: row.updateId, status: "done", nowMs },
          repo,
        );
        processed += 1;
        sent += 1;
        welcomed += 1;
        continue;
      }

      // 2b. Linked pairwise user: validate optional photo, run private-verified turn (commerceFree: true)
      const recipient = { accountId: binding.accountId, bindingRevision: binding.bindingRevision };
      const typing = bot.startTyping(row.chatId);
      let frozenReply: AtumBotFrozenReply | null = null;
      let shouldSkip = false;

      try {
        const activeLink = await repo.findActiveAtumLinkByAccount(binding.accountId);
        const actions = botActionBinding(row, binding, activeLink?.linkEpoch ?? 0, repo);
        const decision = await answerActionReply(row, binding.accountId, actions, repo);
        if (decision) {
          frozenReply = await freezeAtumBotQueueReply(
            {
              botId: row.botId,
              updateId: row.updateId,
              frozenReply: {
                kind: "reply",
                ...recipient,
                chunks: [decision.text],
                turnId: decision.turnId,
                ...(decision.replyMarkup ? { replyMarkup: decision.replyMarkup } : {}),
              },
              nowMs,
            },
            repo,
          );
        }

        let userText = row.messageText.trim();

        if (row.photoFileId) {
          try {
            const photo = await validateInboundAtumPhoto(
              row.photoFileId,
              config,
              fetchImpl,
            );
            const photoNote = `[Đã đính kèm ảnh ${photo.mediaType}, ${Math.max(1, Math.round(photo.sizeBytes / 1024))} KB]`;
            userText = userText ? `${userText}\n${photoNote}` : photoNote;
          } catch (photoError) {
            if (photoError instanceof PhotoValidationError) {
              const refusalText =
                photoError.reason === "too_large"
                  ? "Ảnh bạn gửi nặng hơn 4 MB. Bạn nén nhỏ dưới 4 MB (JPG, PNG hoặc WebP) rồi gửi lại cho Nobi nhé."
                  : "Nobi chỉ đọc được ảnh JPG, PNG hoặc WebP (tối đa 4 MB). Bạn kiểm tra lại định dạng ảnh rồi gửi lại nhé.";
              frozenReply = await freezeAtumBotQueueReply(
                {
                  botId: row.botId,
                  updateId: row.updateId,
                  frozenReply: {
                    kind: "reply",
                    ...recipient,
                    chunks: [refusalText],
                  },
                  nowMs,
                },
                repo,
              );
            } else {
              throw photoError;
            }
          }
        }

        if (!frozenReply) {
          const turnResult = await executePrivateVerifiedTurn(
            {
              accountId: binding.accountId,
              requestKey: `atum_bot_dm:${row.botId}:${row.updateId}`,
              userText: userText || "Xin chào Nobi",
              surface: "atum_bot",
              commerceFree: true,
              botDelivery: "dm_queue",
              targetChatId: row.chatId,
              actions,
              panelContext: row.panelContext,
              ...(activeLink
                ? {
                    atumLinkEpoch: activeLink.linkEpoch,
                    atumBindingRevision: activeLink.bindingRevision,
                  }
                : {}),
              hooks: options?.hooks,
            },
            repo,
          );

          if (turnResult.kind === "refused") {
            if (turnResult.code === "stale_link_epoch") {
              shouldSkip = true;
            } else {
              const chunks = chunkAtumBotReply(
                turnResult.message,
                MAX_ATUM_BOT_CHUNK_CHARS,
              );
              if (chunks.length === 0) {
                shouldSkip = true;
              } else {
                frozenReply = await freezeAtumBotQueueReply(
                  {
                    botId: row.botId,
                    updateId: row.updateId,
                    frozenReply: {
                      kind: "reply",
                      ...recipient,
                      chunks,
                    },
                    nowMs,
                  },
                  repo,
                );
              }
            }
          } else if (!turnResult.deliveredToSurface) {
            shouldSkip = true;
          } else {
            const action = await botActionReply({
              repo,
              accountId: binding.accountId,
              receipts: turnResult.actionPart?.payload.receipts ?? [],
              inlineActions: turnResult.inlineActions ?? [],
              view: resolveNobitaxView({ channel: "atum_bot", commerceFree: true, locale: "vi" }),
            });
            const replyMarkup = toAtumReplyMarkup(action.chips, { commerceFree: true });
            const chunks = chunkAtumBotReply(
              [turnResult.text, action.text].filter(Boolean).join("\n\n"),
              MAX_ATUM_BOT_CHUNK_CHARS,
            );
            if (chunks.length === 0) {
              throw new Error("atum_bot_empty_reply");
            }
            frozenReply = await freezeAtumBotQueueReply(
              {
                botId: row.botId,
                updateId: row.updateId,
                frozenReply: {
                  kind: "reply",
                  ...recipient,
                  chunks,
                  ...(replyMarkup ? { replyMarkup } : {}),
                  turnId: turnResult.turnId,
                  messageId: turnResult.messageId,
                },
                nowMs,
              },
              repo,
            );
          }
        }
      } finally {
        await typing.stop().catch(() => undefined);
      }

      if (shouldSkip || !frozenReply) {
        await completeAtumBotQueueItem(
          { botId: row.botId, updateId: row.updateId, status: "skipped", nowMs },
          repo,
        );
        processed += 1;
        skipped += 1;
        continue;
      }

      await deliverFrozenReply({
        bot,
        row,
        frozen: frozenReply,
        repo,
        chunkRefillDelayMs,
      });
      await completeAtumBotQueueItem(
        { botId: row.botId, updateId: row.updateId, status: "done", nowMs },
        repo,
      );
      processed += 1;
      sent += 1;
    } catch (error) {
      if (error instanceof BindingChangedError) {
        await completeAtumBotQueueItem(
          { botId: row.botId, updateId: row.updateId, status: "skipped", nowMs },
          repo,
        );
        processed += 1;
        skipped += 1;
        continue;
      }

      const nextAttempts = row.attempts + 1;
      const delayMs = computeRetryDelayMs(nextAttempts, error);
      const nextAttemptAt = new Date(nowMs + delayMs).toISOString();
      const safeErrorCode =
        error instanceof DeliveryRejectedError
          ? `delivery_rejected_${error.code}`
          : error instanceof DeliveryUnknownError
            ? "delivery_outcome_unknown"
            : "atum_bot_worker_failed";

      await failAtumBotQueueItem(
        {
          botId: row.botId,
          updateId: row.updateId,
          attempts: nextAttempts,
          nextAttemptAt,
          lastError: safeErrorCode,
          nowMs,
        },
        repo,
      );
      failed += 1;
    }
  }

  return {
    ok: true,
    processed,
    sent,
    welcomed,
    skipped,
    pruned: pruneResult.totalPruned,
    failed,
  };
}
