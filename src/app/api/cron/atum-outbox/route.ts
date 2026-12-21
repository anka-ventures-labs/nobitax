import {
  createAtumBotClient,
  type AtumBotMessage,
} from "@anka-ventures/expert-atum/bot-api";
import { NextResponse } from "next/server";
import { verifyAtumLinkEpochCurrent } from "@/lib/atum/account-link";
import { requireBaselineConsent } from "@/lib/consent/service";
import { verifyCronRequest } from "@/lib/cron/auth";
import {
  getRepository,
  resolvePgExecutor,
  type NobitaxRepository,
  type OutboxDeliveryRecord,
  type TurnSurface,
} from "@/lib/db";

const OUTBOX_SENDING_LEASE_MS = 30_000;
const MAX_OUTBOX_ATTEMPTS = 10;
const MAX_OUTBOX_BATCH = 50;

interface MemoryRepoInternalView {
  readonly outboxDeliveries?: Map<string, OutboxDeliveryRecord>;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

async function listDrainableOutboxDeliveries(
  repo: NobitaxRepository,
  nowMs: number,
): Promise<OutboxDeliveryRecord[]> {
  const staleBeforeIso = new Date(nowMs - OUTBOX_SENDING_LEASE_MS).toISOString();
  const pg = resolvePgExecutor(repo);

  if (pg) {
    const res = await pg.query(
      `SELECT id, turn_id, account_id, surface, target_chat_id, link_epoch,
              binding_revision, consent_epoch, adult_consent_epoch, payload_json,
              status, attempts, created_at, updated_at, delivered_at
       FROM outbox_deliveries
       WHERE attempts < $1
         AND (
           status = 'pending'
           OR (status = 'sending' AND COALESCE(updated_at, created_at) <= $2)
         )
       ORDER BY created_at ASC
       LIMIT $3`,
      [MAX_OUTBOX_ATTEMPTS, staleBeforeIso, MAX_OUTBOX_BATCH],
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      turnId: String(r.turn_id),
      accountId: String(r.account_id),
      surface: String(r.surface) as TurnSurface,
      targetChatId:
        r.target_chat_id !== null && r.target_chat_id !== undefined
          ? Number(r.target_chat_id)
          : null,
      linkEpoch: Number(r.link_epoch),
      bindingRevision: Number(r.binding_revision),
      consentEpoch: Number(r.consent_epoch),
      adultConsentEpoch: Number(r.adult_consent_epoch ?? 0),
      payload:
        r.payload_json && typeof r.payload_json === "object"
          ? (r.payload_json as Record<string, unknown>)
          : {},
      status: String(r.status) as OutboxDeliveryRecord["status"],
      attempts: Number(r.attempts ?? 0),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at ?? r.created_at),
      deliveredAt: toNullableIso(r.delivered_at),
    }));
  }

  const mem = repo as unknown as MemoryRepoInternalView;
  if (!mem.outboxDeliveries) return [];

  return [...mem.outboxDeliveries.values()]
    .filter((row) => {
      if (row.attempts >= MAX_OUTBOX_ATTEMPTS) return false;
      if (row.status === "pending") return true;
      if (row.status === "sending") {
        const updatedMs = Date.parse(row.updatedAt ?? row.createdAt);
        return (
          Number.isFinite(updatedMs) &&
          nowMs - updatedMs >= OUTBOX_SENDING_LEASE_MS
        );
      }
      return false;
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, MAX_OUTBOX_BATCH)
    .map((row) => ({ ...row }));
}

async function handleAtumOutboxCron(request: Request) {
  const auth = verifyCronRequest(request);
  if (!auth.ok) {
    return auth.response;
  }

  const repo = getRepository();
  const nowMs = Date.now();
  const candidates = await listDrainableOutboxDeliveries(repo, nowMs);

  const botToken = process.env.ATUM_BOT_TOKEN?.trim();
  const skipRemoteSend = process.env.NOBITAX_BOT_SKIP_REMOTE_SEND === "1";
  const botClient =
    !skipRemoteSend && botToken
      ? createAtumBotClient({
          token: botToken,
          fetch: globalThis.fetch,
        })
      : null;

  let processed = 0;
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  for (const candidate of candidates) {
    const claimResult = await repo.withAccountLock(
      candidate.accountId,
      async () => {
        const fresh = await repo.findOutboxDeliveryByTurnId(candidate.turnId);
        if (!fresh || fresh.id !== candidate.id) {
          return { state: "ignore" as const };
        }
        if (
          fresh.status === "delivered" ||
          fresh.status === "blocked_stale_epoch" ||
          fresh.status === "cancelled" ||
          fresh.attempts >= MAX_OUTBOX_ATTEMPTS
        ) {
          return { state: "ignore" as const };
        }
        if (fresh.status === "sending") {
          const updatedMs = Date.parse(fresh.updatedAt ?? fresh.createdAt);
          const isStaleSending =
            Number.isFinite(updatedMs) &&
            Date.now() - updatedMs >= OUTBOX_SENDING_LEASE_MS;
          if (!isStaleSending) {
            return { state: "ignore" as const };
          }
        }

        // Recheck active Atum link epoch & binding revision under account lock (I1.1-4)
        let allowed = await verifyAtumLinkEpochCurrent(
          {
            accountId: fresh.accountId,
            expectedLinkEpoch: fresh.linkEpoch,
            expectedBindingRevision: fresh.bindingRevision,
          },
          repo,
        );

        const savedTurn = await repo.findTurnById(fresh.turnId);

        // Recheck baseline consent (core + adult) & exact consent epochs under account lock (P1.6)
        if (allowed) {
          try {
            await requireBaselineConsent(
              fresh.accountId,
              () => true,
              undefined,
              repo,
            );
            const [curCore, curAdult] = await Promise.all([
              repo.getConsentEpoch(fresh.accountId, "core"),
              repo.getConsentEpoch(fresh.accountId, "adult"),
            ]);
            const expectedCoreEpoch =
              fresh.consentEpoch || savedTurn?.consentEpoch || 0;
            const expectedAdultEpoch =
              fresh.adultConsentEpoch ?? savedTurn?.adultConsentEpoch ?? 0;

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
          await repo.updateOutboxDelivery({
            ...fresh,
            status: "blocked_stale_epoch",
          });
          return { state: "skipped_blocked" as const };
        }

        const replyText =
          typeof fresh.payload?.text === "string" && fresh.payload.text.trim()
            ? fresh.payload.text
            : (savedTurn?.canonicalReplyText ?? "");

        if (
          !botClient ||
          fresh.surface !== "atum_bot" ||
          fresh.targetChatId === null ||
          !replyText
        ) {
          if (fresh.status === "sending") {
            await repo.updateOutboxDelivery({
              ...fresh,
              status: "pending",
              deliveredAt: null,
            });
          }
          return { state: "skipped_unsendable" as const };
        }

        const claimed = await repo.updateOutboxDelivery({
          ...fresh,
          status: "sending",
        });

        return {
          state: "claimed" as const,
          outboxRow: claimed,
          replyText,
        };
      },
    );

    if (claimResult.state === "ignore") {
      continue;
    }

    if (
      claimResult.state === "skipped_blocked" ||
      claimResult.state === "skipped_unsendable"
    ) {
      processed += 1;
      skipped += 1;
      continue;
    }

    const { outboxRow, replyText } = claimResult;
    const botPayload: AtumBotMessage = { text: replyText };
    let accepted = false;
    try {
      const sendRes = await botClient!.sendMessage(
        outboxRow.targetChatId!,
        botPayload,
        `nobitax:${outboxRow.turnId}`,
      );
      accepted = sendRes.status === "accepted";
    } catch {
      accepted = false;
    }

    processed += 1;
    if (accepted) {
      await repo.withAccountLock(outboxRow.accountId, async () => {
        await repo.updateOutboxDelivery({
          ...outboxRow,
          attempts: outboxRow.attempts + 1,
          status: "delivered",
          deliveredAt: new Date().toISOString(),
        });
      });
      sent += 1;
    } else {
      await repo.withAccountLock(outboxRow.accountId, async () => {
        await repo.updateOutboxDelivery({
          ...outboxRow,
          attempts: outboxRow.attempts + 1,
          status: "pending",
          deliveredAt: null,
        });
      });
      failed += 1;
    }
  }

  return NextResponse.json(
    {
      ok: true,
      processed,
      sent,
      skipped,
      failed,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  return handleAtumOutboxCron(request);
}

export async function POST(request: Request) {
  return handleAtumOutboxCron(request);
}
