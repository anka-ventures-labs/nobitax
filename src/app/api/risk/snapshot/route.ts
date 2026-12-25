import { NextResponse } from "next/server";
import { z } from "zod";
import {
  DEFAULT_RULE_BUNDLE,
  runRiskSnapshot,
} from "@nobitax/tax-engine";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { getRepository } from "@/lib/db";
import {
  getOrCreateEntityIntakeState,
  saveEntityIntakeState,
} from "@/lib/nobi/state";

const SnapshotRequestSchema = z.object({
  entityId: z.string().min(1).optional(),
  answers: z
    .object({
      businessRevenueYtdAllActivities: z.number().int().nonnegative().optional(),
      crossedThresholdOn: z.string().optional(),
      einvoiceRegistered: z.boolean().optional(),
      lastReturnDueDate: z.string().optional(),
      lastReturnFiledDate: z.string().optional(),
      lastReturnTaxDue: z.number().int().nonnegative().optional(),
      incomeSourcesCount: z.number().int().nonnegative().optional(),
      casualMonthlyAvg: z.number().int().nonnegative().optional(),
      claimsMedicalOrEducation: z.boolean().optional(),
    })
    .default({}),
});

/**
 * GET /api/risk/snapshot — read latest free 4-rule snapshot for active entity (0 message cost).
 */
export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const repo = getRepository();
  const url = new URL(request.url);
  const entityId = url.searchParams.get("entityId") ?? undefined;
  const entity = entityId
    ? await repo.findTaxEntityById(auth.account.id, entityId)
    : await repo.getActiveTaxEntity(auth.account.id);

  if (!entity) {
    return NextResponse.json({ error: "no_active_entity" }, { status: 404 });
  }

  const state = getOrCreateEntityIntakeState(entity);
  return NextResponse.json({
    ok: true,
    entityId: entity.id,
    entityName: entity.customName,
    entityType: entity.entityType,
    taxYear: entity.taxYear,
    snapshot: state.latestSnapshot ?? null,
    commerceFree: auth.session.commerceFree,
  });
}

/**
 * POST /api/risk/snapshot — free deterministic 4-rule risk snapshot (R01, R03, R05, R11).
 * Structurally incapable of returning `green`, consumes ZERO starter/paid messages.
 */
export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = SnapshotRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const repo = getRepository();
  const [entity, activeVersion] = await Promise.all([
    parsed.data.entityId
      ? repo.findTaxEntityById(auth.account.id, parsed.data.entityId)
      : repo.getActiveTaxEntity(auth.account.id),
    repo.getActiveVersion(),
  ]);

  if (!entity) {
    return NextResponse.json({ error: "no_active_entity" }, { status: 404 });
  }
  const snapshot = runRiskSnapshot(
    {
      entityType: entity.entityType,
      taxYear: entity.taxYear,
      answers: parsed.data.answers,
    },
    {
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      asOfDate: activeVersion.legalDataAsOf,
      versionSet: activeVersion.versionSetId,
    },
    DEFAULT_RULE_BUNDLE,
  );

  const state = getOrCreateEntityIntakeState(entity);
  state.latestSnapshot = snapshot;
  saveEntityIntakeState(state);

  return NextResponse.json({
    ok: true,
    free: true,
    messagesDebited: 0,
    entityId: entity.id,
    entityName: entity.customName,
    entityType: entity.entityType,
    taxYear: entity.taxYear,
    statusPill: CHAT_COPY.statusPills.quickSnapshot,
    snapshot,
    commerceFree: auth.session.commerceFree,
  });
}
