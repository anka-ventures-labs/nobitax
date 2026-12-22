import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { requestIsSameOrigin } from "@/lib/atum/auth";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { hasCommerceText } from "@/lib/turn/gate";
import { requireBaselineConsent } from "@/lib/consent/service";
import { formatScopeKey, getRepository } from "@/lib/db";
import type { InlineActionChip } from "@anka-ventures/expert-runtime";
import {
  ACTION_MESSAGE_PREFIX,
  actionBindingOf,
  actionPart,
  filterInlineActions,
  hydrateActionReceipts,
} from "@/lib/nobi/app-actions";
import { resolveNobitaxView } from "@/lib/nobi/capabilities";
import { getEntityFilingProfileAsync } from "@/lib/nobi/state";
import { sessionActionContext } from "@/lib/nobi/session-actions";
import {
  resolvePersistedWalkthroughCard,
  type PersistedWalkthroughCard,
} from "@/lib/nobi/visual-guides";
import { executePrivateVerifiedTurn, storedActionReceipts } from "@/lib/turn/executor";

const ChatRequestSchema = z.object({
  message: z.string().min(1).max(8000),
  requestKey: z.string().min(1).max(160).optional(),
  locale: z.enum(["vi", "en"]).optional(),
});

/**
 * Web Chat GET route: restores persisted PostgreSQL `turn_messages` strictly for
 * the authenticated account's active entity & current revision `scopeKey`.
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const repo = getRepository();
  try {
    await requireBaselineConsent(auth.account.id, () => true, undefined, repo);
  } catch {
    return NextResponse.json(
      { ok: false, error: "consent_required", messages: [] },
      { status: 403 },
    );
  }

  const url = new URL(request.url);
  const requestedEntityId = url.searchParams.get("entityId");
  const entity = requestedEntityId
    ? await repo.findTaxEntityById(auth.account.id, requestedEntityId)
    : await repo.getActiveTaxEntity(auth.account.id);

  if (!entity) {
    return NextResponse.json({
      ok: true,
      entityId: null,
      scopeKey: null,
      messages: [],
    });
  }

  const scopeKey = formatScopeKey({
    accountId: auth.account.id,
    taxpayerKey: entity.taxpayerKey,
    entityId: entity.id,
    taxPeriod: String(entity.taxYear),
    revision: entity.entityRevision,
  });

  const { binding, commerceFree } = sessionActionContext(auth);
  const view = resolveNobitaxView({ channel: binding.channel, commerceFree, locale: "vi" });
  const [storedRows, profile] = await Promise.all([
    repo.listTurnMessagesByScope(scopeKey),
    commerceFree ? Promise.resolve(null) : getEntityFilingProfileAsync(entity),
  ]);

  // A decision is already visible in its card. Its history line is for the next turn only.
  const rows = storedRows.filter((m) => !m.id.startsWith(ACTION_MESSAGE_PREFIX));

  const citationsByTurnId = new Map<string, unknown[]>();
  const actionsByTurnId = new Map<string, unknown[]>();
  const actionPartByTurnId = new Map<string, unknown>();
  const walkthroughByTurnId = new Map<string, unknown>();

  if (rows.length > 0) {
    const turnIds = [
      ...new Set(rows.map((m) => m.turnId).filter((id): id is string => Boolean(id))),
    ];
    const turns = await repo.listTurnsByIds(auth.account.id, turnIds);
    for (const t of turns) {
      const cards = Array.isArray(t.canonicalCards) ? t.canonicalCards : [];
      const citCard = cards.find(
        (c: unknown): c is { kind?: string; payload?: { citations?: unknown[] } } =>
          Boolean(c && typeof c === "object" && (c as { kind?: string }).kind === "verified_citations"),
      );
      if (citCard?.payload?.citations && Array.isArray(citCard.payload.citations)) {
        citationsByTurnId.set(t.id, citCard.payload.citations);
      }

      const actCard = cards.find(
        (c: unknown): c is { kind?: string; payload?: { actions?: InlineActionChip[] } } =>
          Boolean(c && typeof c === "object" && (c as { kind?: string }).kind === "inline_actions"),
      );
      if (Array.isArray(actCard?.payload?.actions)) {
        actionsByTurnId.set(t.id, filterInlineActions(actCard.payload.actions, view));
      }

      const receipts = storedActionReceipts(cards);
      if (receipts.length > 0) {
        const part = actionPart(
          await hydrateActionReceipts({
            repo,
            accountId: auth.account.id,
            receipts,
            view,
            binding: actionBindingOf(entity, binding),
          }),
        );
        if (part) actionPartByTurnId.set(t.id, part);
      }

      const vwCard = cards.find(
        (c: unknown): c is { kind?: string; payload?: PersistedWalkthroughCard } =>
          Boolean(c && typeof c === "object" && (c as { kind?: string }).kind === "visual_walkthrough"),
      );
      if (vwCard?.payload && vwCard.payload.kind === "visual_walkthrough") {
        const resolved = resolvePersistedWalkthroughCard(vwCard.payload, {
          profile,
          commerceFree,
        });
        if (resolved) {
          walkthroughByTurnId.set(t.id, resolved);
        }
      }
    }
  }

  return NextResponse.json({
    ok: true,
    entityId: entity.id,
    scopeKey,
    messages: rows.map((m) => ({
      id: m.id,
      turnId: m.turnId,
      role: m.role,
      text: commerceFree && m.role === "assistant" && hasCommerceText(m.content)
        ? CHAT_COPY.commerceFreeReaderCard
        : m.content,
      locale: m.locale,
      createdAt: m.createdAt,
      citations:
        m.role === "assistant" && m.turnId
          ? citationsByTurnId.get(m.turnId) ?? []
          : undefined,
      inlineActions:
        m.role === "assistant" && m.turnId
          ? actionsByTurnId.get(m.turnId) ?? []
          : undefined,
      actionPart:
        m.role === "assistant" && m.turnId
          ? actionPartByTurnId.get(m.turnId) ?? null
          : undefined,
      visualWalkthrough:
        m.role === "assistant" && m.turnId
          ? walkthroughByTurnId.get(m.turnId) ?? null
          : undefined,
    })),
  });
}

/**
 * Web Chat POST route: strictly completion-only (I1.2-1).
 * Never streams unverified draft bytes; returns only the committed canonical reply.
 */
export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // The writer can now perform an opt-out. Cookie-backed calls require
  // same-origin proof even on the standalone web surface.
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      (!/^Bearer +\S/i.test(request.headers.get("authorization") ?? "") && !requestIsSameOrigin(request))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { binding, commerceFree } = sessionActionContext(auth, request);
  const requestKey = parsed.data.requestKey ?? `web_${randomUUID()}`;
  const result = await executePrivateVerifiedTurn({
    accountId: auth.account.id,
    requestKey,
    userText: parsed.data.message,
    surface: "web",
    locale: parsed.data.locale ?? "vi",
    commerceFree,
    actions: binding,
    signal: request.signal,
  });

  if (result.kind === "refused") {
    const status =
      result.code === "consent_required"
        ? 403
        : result.code === "starter_exhausted"
          ? 402
          : result.code === "input_fingerprint_mismatch" ||
              result.code === "turn_in_progress" ||
              result.code === "stale_link_epoch"
            ? 409
            : result.code === "aborted"
              ? 499
              : 400;
    return NextResponse.json(
      {
        ok: false,
        error: result.code,
        message: result.message,
        starterRemaining: result.starterRemaining,
      },
      { status },
    );
  }

  // P0.1: OMIT `text` (and cards/claims/citations) completely whenever delivery is blocked!
  if (!result.deliveredToSurface) {
    const status =
      result.deliveryBlockedReason === "stale_consent_epoch" ? 403 : 409;
    return NextResponse.json(
      {
        ok: false,
        blocked: true,
        error: result.deliveryBlockedReason ?? "delivery_blocked",
        turnId: result.turnId,
        messageId: result.messageId,
        deliveredToSurface: false,
        deliveryBlockedReason: result.deliveryBlockedReason,
      },
      { status },
    );
  }

  return NextResponse.json({
    ok: true,
    ...result,
  });
}
