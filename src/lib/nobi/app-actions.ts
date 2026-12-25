import { createHash } from "node:crypto";
import {
  buildAppLink,
  createAppActionExecutor,
  toActionMessagePart,
  toInlineActionChips,
  type ActionBinding,
  type ActionDecisionResult,
  type ActionExecutionReceipt,
  type ActionRef,
  type ActionTurn,
  type ActionTurnSession,
  type AppActionChip,
  type AppActionExecutor,
  type AppChannel,
  type CapabilityView,
  type ExpertActionPartPayload,
  type PendingActionRecord,
  type PendingActionStore,
  type VerifiedAppLink,
} from "@anka-ventures/expert-runtime/actions";
import {
  createServerTruthGuard,
  guardOptionsFromCapabilities,
} from "@anka-ventures/expert-runtime/server-truth";
import type { InlineActionChip } from "@anka-ventures/expert-runtime";
import type { CivilDate } from "@nobitax/legal-core";
import { DEFAULT_NOBITAX_APP_ORIGIN, getNobitaxAppOrigin } from "@/lib/atum-bot/config";
import { NOBITAX_APP_ID, requireBaselineConsent } from "@/lib/consent/service";
import type { CopyLocale } from "@/lib/copy/nobi-copy";
import type { NobitaxRepository, TaxEntityRecord } from "@/lib/db";
import { privacyRequestIdForKey } from "@/lib/privacy/rights";
import {
  entityIdFromFactFingerprint,
  entityScopeKey,
  getFullNobitaxCapabilities,
  getNobitaxCapabilities,
  proposalReference,
  UPLOAD_SOURCE_LABELS,
  type NobitaxActionHost,
} from "./capabilities";
import { NOBI_TOOL_NAMES } from "./tools";

export type NobitaxView = CapabilityView<NobitaxActionHost>;
export type ActionReceiptView = ExpertActionPartPayload["receipts"][number];

export const EXPERT_ACTION_CARD_KIND = "expert.action";
export const MAX_INLINE_ACTIONS = 3;
const NAVIGATE_TOOL = "open_app_screen";
const UPLOAD_ACTION = "request_document_upload";
/** History rows for a decision. The pending row already renders it, so the web chat hides them. */
export const ACTION_MESSAGE_PREFIX = "msg_act_";

/** Who may use actions in a turn. A turn without one gets guidance only. */
export interface TurnActionBinding {
  readonly channel: Extract<AppChannel, "web" | "atum_panel" | "atum_bot">;
  /** The web session, or the generation of the bot binding. */
  readonly bindingRevision: string;
  /** Bot only: the chat the proposal belongs to, `<botId>:<chatId>`. */
  readonly chatRef?: string;
  readonly sessionRef?: string | null;
  /** Rechecked before every effect. */
  readonly isCurrent?: () => Promise<boolean>;
}

/** Links are always built on the public https origin, also while developing on localhost. */
export function actionOrigin(): string {
  try {
    return getNobitaxAppOrigin();
  } catch {
    return DEFAULT_NOBITAX_APP_ORIGIN;
  }
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

const OPT_OUT_OBJECT: Readonly<Record<string, { accented: string; plain: string }>> = {
  turn_off_long_term_memory: {
    accented: "ghi nhớ|nhớ dài hạn|bộ nhớ|memory",
    plain: "ghi nho|nho dai han|bo nho|memory",
  },
  turn_off_deadline_reminders: {
    accented: "nhắc (?:nhở|hạn|lịch|nộp|thuế|mình|tôi|nữa)|reminders?",
    plain: "nhac (?:nho|han|lich|nop|thue|minh|toi|nua)|reminders?",
  },
};
const WORD_START = "(?<![\\p{L}\\p{N}])";
const WORD_END = "(?![\\p{L}\\p{N}])";
const ACCENTED_VERB = "tắt|ngừng|ngưng|dừng|hủy|huỷ|bỏ|turn off|stop|disable";
// "dung" and "bo" are left out: without accents they also mean "use" and "set".
const PLAIN_VERB = "tat|ngung|huy|turn off|stop|disable";
const ACCENTED_REFUSAL_RE = new RegExp(
  `${WORD_START}(?:bật|nếu|có nên|làm sao|làm thế nào|cách|ở đâu|khi nào|vì sao|tại sao|(?:đừng|không|chưa)(?: \\p{L}+){0,2} (?:tắt|ngừng|ngưng|dừng|hủy|huỷ|bỏ)|có (?:sao|ảnh hưởng|mất|bị)|if|how|don'?t|do not|should)${WORD_END}`,
  "u",
);
const PLAIN_REFUSAL_RE = new RegExp(
  `${WORD_START}(?:bat|neu|co nen|lam sao|lam the nao|cach|o dau|khi nao|vi sao|tai sao|(?:dung|khong|chua)(?: [a-z]+){0,2} (?:tat|ngung|huy|bo)|co (?:sao|anh huong|mat|bi)|if|how|don'?t|do not|should)${WORD_END}`,
  "u",
);
const OPT_OUT_PATTERNS: Readonly<
  Record<string, { accented: RegExp; plain: RegExp }>
> = Object.fromEntries(
  Object.entries(OPT_OUT_OBJECT).map(([actionId, obj]) => [
    actionId,
    {
      accented: new RegExp(
        `${WORD_START}(?:(?:${ACCENTED_VERB})${WORD_END}[^,;]{0,40}?${WORD_START}|đừng (?:\\p{L}+ )?)(?:${obj.accented})`,
        "u",
      ),
      plain: new RegExp(
        `${WORD_START}(?:(?:${PLAIN_VERB})${WORD_END}[^,;]{0,40}?${WORD_START}|đừng (?:\\p{L}+ )?)(?:${obj.plain})`,
        "u",
      ),
    },
  ]),
);

/**
 * True when the user's own words in this message ask to turn the setting off.
 * Quoted text, how-to questions, conditions and negations do not count, so
 * neither the model nor a pasted document can trigger an opt-out.
 */
export function userAsksToTurnOff(actionId: string, userText: string): boolean {
  const patterns = OPT_OUT_PATTERNS[actionId];
  if (!patterns) return false;
  const text = userText
    .normalize("NFC")
    .toLowerCase()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .replace(/["“«][^"”»]*["”»]/g, " ");
  const accented = /[^\u0000-\u007f]/.test(text);
  const matchRe = accented ? patterns.accented : patterns.plain;
  const refusalRe = accented ? ACCENTED_REFUSAL_RE : PLAIN_REFUSAL_RE;
  return text
    .split(/[.!?\n]+/)
    .some((sentence) => matchRe.test(sentence) && !refusalRe.test(sentence));
}

/** Enterprise codes only: ten digits next to a tax-code word, never a personal ID. */
export function extractTypedTaxCodes(userText: string): string[] {
  if (!/(?:\bmst\b|mã số thuế|ma so thue|tax code)/iu.test(userText.normalize("NFC"))) return [];
  return [...new Set([...userText.matchAll(/(?<!\d)\d{10}(?!\d)/g)].map(([code]) => code))];
}

export interface NobitaxActionTurnInput {
  readonly repo: NobitaxRepository;
  readonly entity: TaxEntityRecord;
  readonly binding: TurnActionBinding;
  readonly turnId: string;
  readonly commerceFree: boolean;
  readonly locale: CopyLocale;
  readonly legalDataAsOf: CivilDate;
  /** The user's own message. Null when the user only pressed a button. */
  readonly userText: string | null;
  readonly signal?: AbortSignal;
}

function actionScope(entity: TaxEntityRecord, binding: TurnActionBinding) {
  const scopeKey = entityScopeKey(entity);
  return {
    kind: "ordinary-private" as const,
    appId: NOBITAX_APP_ID,
    accountId: entity.accountId,
    conversationId:
      binding.channel === "atum_bot" ? `atum_bot:${binding.chatRef ?? ""}:${scopeKey}` : scopeKey,
  };
}

export function actionBindingOf(
  entity: TaxEntityRecord,
  binding: TurnActionBinding,
): ActionBinding {
  return {
    scope: actionScope(entity, binding),
    channel: binding.channel,
    bindingRevision: binding.bindingRevision,
  };
}

export function createNobitaxActionTurn(
  input: NobitaxActionTurnInput,
): ActionTurn<NobitaxActionHost> {
  const { repo, entity, binding, userText } = input;
  const isCurrent = async () => {
    await requireBaselineConsent(entity.accountId, () => true, undefined, repo);
    if (binding.isCurrent && !(await binding.isCurrent())) return false;
    const active = await repo.getActiveTaxEntity(entity.accountId);
    return !!active && entityScopeKey(active) === entityScopeKey(entity);
  };
  return {
    ...actionBindingOf(entity, binding),
    turnId: input.turnId,
    commerceFree: input.commerceFree || binding.channel !== "web",
    shared: false,
    locale: input.locale,
    ...(input.signal ? { signal: input.signal } : {}),
    host: {
      repo,
      entity,
      legalDataAsOf: input.legalDataAsOf,
      typedTaxCodes: userText === null ? [] : extractTypedTaxCodes(userText),
      surface: binding.channel,
      sessionRef: binding.sessionRef ?? null,
      isCurrent,
    },
    authorize: async (actionId, _input, phase) => {
      if (!(await isCurrent())) return false;
      return phase === "dispatch" && Object.hasOwn(OPT_OUT_OBJECT, actionId)
        ? userText !== null && userAsksToTurnOff(actionId, userText)
        : true;
    },
  };
}

// ---------------------------------------------------------------------------
// Storage: settle interrupted confirmations from the app's own data
// ---------------------------------------------------------------------------

const RECONCILED: Readonly<Record<"executed" | "failed", Record<CopyLocale, string>>> = {
  executed: { vi: "Thao tác đã được thực hiện.", en: "The action was carried out." },
  failed: {
    vi: "Không thấy thay đổi này trong dữ liệu của bạn. Bạn yêu cầu lại nếu vẫn cần nhé.",
    en: "This change is not in your data. Ask again if you still need it.",
  },
};

async function hasEvidence(repo: NobitaxRepository, row: PendingActionRecord): Promise<boolean> {
  const { accountId } = row.scope;
  if (row.actionId === "request_data_export") {
    return (await repo.findPrivacyRequestById(accountId, privacyRequestIdForKey(row.id))) !== null;
  }
  const entityId = entityIdFromFactFingerprint(row.fingerprint);
  const facts = entityId ? await repo.getDeclaredFacts(accountId, entityId) : null;
  const stored = facts?.[String(row.input.fact)] as { proposalRef?: unknown } | undefined;
  return stored?.proposalRef === proposalReference(row.id);
}

/**
 * A crash between the write and its receipt leaves a row that would block the
 * conversation for good. Handlers write under the account lock, so once that
 * lock is held the app's data shows whether the change was made.
 */
function reconcilingStore(repo: NobitaxRepository): PendingActionStore {
  const store = repo.pendingActions;
  const reconcile = (binding: ActionBinding) =>
    repo.withAccountLock(binding.scope.accountId, async () => {
      const row = await store.findInterrupted(binding);
      if (!row) return;
      const status = (await hasEvidence(repo, row)) ? "executed" : "failed";
      await store.resolveInterrupted(binding.scope.accountId, row.id, status, {
        receiptId: `reconciled_${proposalReference(row.id)}`,
        actionId: row.actionId,
        policy: "confirm_first",
        status,
        summary: RECONCILED[status][row.locale],
        idempotencyKey: row.id,
        issuedAt: new Date().toISOString(),
        replayed: false,
      });
    });
  return {
    propose: async (record) => {
      await reconcile(record);
      return store.propose(record);
    },
    decide: async (binding, ref, decision) => {
      await reconcile(binding);
      return store.decide(binding, ref, decision);
    },
    settle: (binding, id, state, receipt) => store.settle(binding, id, state, receipt),
  };
}

export function createNobitaxActionExecutor(
  repo: NobitaxRepository,
): AppActionExecutor<NobitaxActionHost> {
  return createAppActionExecutor({
    capabilities: getNobitaxCapabilities(),
    origin: actionOrigin(),
    pendingStore: reconcilingStore(repo),
    reservedToolNames: NOBI_TOOL_NAMES,
  });
}

// ---------------------------------------------------------------------------
// One turn
// ---------------------------------------------------------------------------

/** The turn's action session, plus a way to stop it before the reply is written. */
export interface TurnActions
  extends Pick<ActionTurnSession<NobitaxActionHost>, "view" | "tools" | "execute" | "receipts"> {
  /** Refuse new calls and wait for running ones, so no effect lands after the reply. */
  close(): Promise<void>;
}

export function startTurnActions(input: NobitaxActionTurnInput): TurnActions {
  const session = createNobitaxActionExecutor(input.repo).forTurn(createNobitaxActionTurn(input));
  const running = new Set<Promise<unknown>>();
  let closed = false;
  return {
    view: session.view,
    tools: session.tools,
    get receipts() {
      return session.receipts;
    },
    execute: async (name, args) => {
      if (closed || input.signal?.aborted) throw new Error("turn_aborted");
      const call = session.execute(name, args);
      running.add(call);
      return call.finally(() => running.delete(call));
    },
    close: async () => {
      closed = true;
      await Promise.allSettled([...running]);
    },
  };
}

/** Receipts that need their own card. The rest is a button, or a question for the user. */
function needsCard({ status, actionId }: ActionExecutionReceipt): boolean {
  if (status === "handoff" || status === "needs_input") return false;
  return !(status === "executed" && (actionId === NAVIGATE_TOOL || actionId === UPLOAD_ACTION));
}

export function actionCardPayload(
  receipts: readonly ActionExecutionReceipt[],
): ExpertActionPartPayload | null {
  return toActionMessagePart(receipts.filter(needsCard))?.payload ?? null;
}

export function actionPart(receipts: readonly ActionReceiptView[]) {
  return receipts.length === 0
    ? null
    : { type: "host" as const, kind: EXPERT_ACTION_CARD_KIND, payload: { receipts } };
}

/** Upload, navigation and handoff buttons for the receipts that have no card. */
export function actionChips(
  receipts: readonly ActionExecutionReceipt[],
  view: NobitaxView,
): InlineActionChip[] {
  const { locale } = view.options;
  const chips: InlineActionChip[] = [];
  const seen = new Set<string>();
  for (const receipt of receipts) {
    if (needsCard(receipt)) continue;
    const sourceKind = receipt.data?.sourceKind;
    if (receipt.actionId === UPLOAD_ACTION && typeof sourceKind === "string") {
      const label = UPLOAD_SOURCE_LABELS[sourceKind];
      if (!label || seen.has(sourceKind)) continue;
      seen.add(sourceKind);
      chips.push({
        id: `upload:${sourceKind}`,
        kind: "upload",
        label: typeof label === "string" ? label : label[locale],
        tone: "primary",
        payload: { sourceKind },
      });
    } else if (receipt.link && !seen.has(receipt.link.path)) {
      seen.add(receipt.link.path);
      const kind = receipt.status === "handoff" ? "handoff" : "navigate";
      chips.push(
        ...toInlineActionChips([
          {
            id: `${kind}:${receipt.actionId}:${chips.length + 1}`,
            kind,
            label: `${locale === "vi" ? "Mở" : "Open"} ${receipt.link.label}`,
            actionId: receipt.actionId,
            link: receipt.link,
            tone: kind === "handoff" ? "primary" : "secondary",
            commerce: receipt.link.commerce,
          },
        ]),
      );
    }
  }
  return chips;
}

/** What to say when nothing the model wrote may be sent but something did happen. */
export function receiptText(receipts: readonly ActionExecutionReceipt[]): string {
  return [...new Set(receipts.map(({ summary }) => summary))].join("\n");
}

export async function guardActionClaims(
  text: string,
  receipts: readonly ActionExecutionReceipt[],
): Promise<string> {
  const options = guardOptionsFromCapabilities(getFullNobitaxCapabilities());
  const { text: guarded } = await createServerTruthGuard({
    ...options,
    // `propose_declared_fact` is retired, but it is still in the model's older context.
    toolNames: [...options.toolNames, ...NOBI_TOOL_NAMES, "propose_declared_fact"],
  }).guard({ text, receipts });
  return guarded.trim();
}

// ---------------------------------------------------------------------------
// One visibility rule for stored and fresh buttons
// ---------------------------------------------------------------------------

/** Rebuild a stored in-app path as a verified link, or null if this surface may not show it. */
export function resolveAppPath(view: NobitaxView, path: string): VerifiedAppLink | null {
  const origin = actionOrigin();
  try {
    const url = new URL(path, origin);
    if (url.origin !== origin) return null;
    const screen = view.screens.find((candidate) => candidate.path === url.pathname);
    return screen
      ? buildAppLink(view, origin, screen.id, Object.fromEntries(url.searchParams))
      : null;
  } catch {
    return null;
  }
}

/** The only filter for buttons: new replies, replays, history and the bot all use it. */
export function filterInlineActions(
  actions: readonly InlineActionChip[],
  view: NobitaxView,
): InlineActionChip[] {
  const can = (id: string) => view.actions.some((action) => action.id === id);
  return actions.filter((action) => {
    if (action.kind === "offer" && view.options.commerceFree) return false;
    if (action.kind === "upload") return can(UPLOAD_ACTION);
    if (action.kind === "lookup") return can("lookup_business_mst");
    const path = action.href ?? (action as { route?: unknown }).route;
    return typeof path === "string" && resolveAppPath(view, path) !== null;
  });
}

const CARD_STATUS_TEXT = {
  cancelled: { vi: "Đã hủy. Chưa có gì thay đổi.", en: "Cancelled. Nothing was changed." },
  expired: {
    vi: "Yêu cầu này không còn hiệu lực. Bạn yêu cầu lại nếu vẫn cần nhé.",
    en: "This request is no longer valid. Ask again if you still need it.",
  },
  uncertain: {
    vi: "Chưa xác nhận được kết quả. Bạn kiểm tra trước khi thử lại nhé.",
    en: "We could not confirm the result. Check before trying again.",
  },
} as const;

/**
 * A stored card with its current state. Confirm buttons stay only for the
 * session or chat that got them; everywhere else the proposal is left out.
 */
export async function hydrateActionReceipts(input: {
  repo: NobitaxRepository;
  accountId: string;
  receipts: readonly ActionReceiptView[];
  view: NobitaxView;
  binding: ActionBinding | null;
}): Promise<ActionReceiptView[]> {
  const { repo, accountId, view, binding } = input;
  const { locale } = view.options;
  const visible = (receipt: ActionReceiptView): ActionReceiptView => {
    const { link, ...rest } = receipt;
    return link && resolveAppPath(view, link.path) ? receipt : rest;
  };
  const output: ActionReceiptView[] = [];
  for (const receipt of input.receipts) {
    if (!view.actions.some(({ id }) => id === receipt.actionId)) continue;
    if (!receipt.confirmation) {
      output.push(visible(receipt));
      continue;
    }
    const row = await repo.pendingActions.find(accountId, receipt.confirmation.confirmationId);
    if (!row) continue;
    const bare = { receiptId: receipt.receiptId, actionId: receipt.actionId };
    const settled = (status: keyof typeof CARD_STATUS_TEXT) =>
      output.push({ ...bare, status, summary: CARD_STATUS_TEXT[status][locale] });
    if (row.receipt) {
      const stored = toActionMessagePart([row.receipt])!.payload.receipts[0]!;
      output.push(visible({ ...stored, ...bare }));
    } else if (row.state === "cancelled") {
      settled("cancelled");
    } else if (row.state === "executing" || row.state === "uncertain") {
      settled("uncertain");
    } else if (row.state !== "pending" || Date.parse(row.expiresAt) <= Date.now()) {
      settled("expired");
    } else if (
      binding &&
      row.channel === binding.channel &&
      row.bindingRevision === binding.bindingRevision &&
      row.scope.conversationId === binding.scope.conversationId
    ) {
      output.push(visible(receipt));
    }
  }
  return output;
}

/** The server-written lines and the buttons a private Atum chat gets with a reply. */
export async function botActionReply(input: {
  repo: NobitaxRepository;
  accountId: string;
  receipts: readonly ActionReceiptView[];
  inlineActions: readonly InlineActionChip[];
  view: NobitaxView;
}): Promise<{ text: string; chips: AppActionChip[] }> {
  const { repo, accountId, view } = input;
  const { locale } = view.options;
  const vi = locale === "vi";
  const blocks: string[] = [];
  const chips: AppActionChip[] = [];
  const addLink = (actionId: string, link: VerifiedAppLink | null) => {
    if (!link || chips.some((chip) => chip.link?.url === link.url)) return;
    chips.push({
      id: `navigate:${actionId}:${chips.length + 1}`,
      kind: "navigate",
      label: `${vi ? "Mở" : "Open"} ${link.label}`,
      actionId,
      link,
      tone: "secondary",
      commerce: link.commerce,
    });
  };
  for (const { actionId, summary, link, confirmation } of input.receipts) {
    if (!confirmation) {
      blocks.push(summary);
      if (link) addLink(actionId, resolveAppPath(view, link.path));
      continue;
    }
    const code = (await repo.pendingActions.find(accountId, confirmation.confirmationId))?.code;
    if (!code) continue;
    const time = new Intl.DateTimeFormat("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(confirmation.expiresAt));
    blocks.push(
      [
        confirmation.title,
        ...confirmation.lines.map((line) => `• ${line}`),
        ...(confirmation.cost ? [confirmation.cost] : []),
        vi
          ? `Chưa thực hiện. Bấm nút bên dưới trước ${time}.`
          : `Not done yet. Press a button below before ${time} (Vietnam time).`,
      ].join("\n"),
    );
    for (const kind of ["confirm", "cancel"] as const) {
      chips.push({
        id: `${kind}:${actionId}`,
        kind,
        label: kind === "confirm" ? confirmation.confirmLabel : confirmation.cancelLabel,
        actionId,
        code,
        tone: kind === "confirm" ? "primary" : "secondary",
        commerce: false,
      });
    }
  }
  for (const action of filterInlineActions(input.inlineActions, view)) {
    // Atum has no upload sheet of ours, so the button opens the upload page instead.
    addLink(action.id, resolveAppPath(view, action.kind === "upload" ? "/tai-lieu" : (action.href ?? "")));
  }
  return { text: blocks.join("\n\n"), chips };
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

/** Confirm or cancel, then leave a line in the history so the next turn knows. */
export async function decideNobitaxAction(
  turn: ActionTurn<NobitaxActionHost>,
  ref: ActionRef,
  decision: "confirm" | "cancel",
): Promise<ActionDecisionResult> {
  const { repo, entity } = turn.host;
  const executor = createNobitaxActionExecutor(repo);
  const result = await executor[decision]({ ...turn, ref });
  if ("receiptId" in result && (result.status === "executed" || result.status === "cancelled")) {
    try {
      await recordDecision(repo, entity, turn.locale, result);
    } catch {
      // The decision stands. Only the model's memory of it is missing.
    }
  }
  return result;
}

async function recordDecision(
  repo: NobitaxRepository,
  entity: TaxEntityRecord,
  locale: CopyLocale,
  receipt: ActionExecutionReceipt,
): Promise<void> {
  const id = `${ACTION_MESSAGE_PREFIX}${createHash("sha256").update(receipt.idempotencyKey).digest("hex").slice(0, 32)}`;
  const scopeKey = entityScopeKey(entity);
  await repo.withAccountLock(entity.accountId, async () => {
    const row = await repo.pendingActions.find(entity.accountId, receipt.idempotencyKey);
    if (!row || (await repo.listTurnMessagesByScope(scopeKey)).some((message) => message.id === id)) {
      return;
    }
    await repo.appendTurnMessage({
      id,
      turnId: row.turnId,
      scopeKey,
      accountId: entity.accountId,
      entityId: entity.id,
      role: "assistant",
      content: `${row.summary.title}\n${receipt.summary}`,
      locale,
      createdAt: new Date().toISOString(),
    });
  });
}
