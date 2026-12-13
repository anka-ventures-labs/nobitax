import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { getRepository } from "@/lib/db";
import {
  createSelfTaxEntity,
  SelfOnlyVaultError,
} from "@/lib/entities/vault";

const CreateEntitySchema = z.object({
  relationship: z.string().optional(),
  entityType: z.enum(["salaried", "freelancer", "hkd", "rental", "sme"]),
  customName: z.string().min(1).max(160),
  softwareStack: z.array(z.string().min(1).max(80)).optional(),
  urgentGoal: z.string().max(160).nullable().optional(),
  taxYear: z.number().int().min(2024).max(2030).optional(),
  activate: z.boolean().optional(),
});

export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const repo = getRepository();
  const entities = await repo.listTaxEntities(auth.account.id);
  const activeEntity = entities.find((e) => e.isActive) ?? null;

  return NextResponse.json({
    ok: true,
    entities,
    activeEntity,
  });
}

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

  const parsed = CreateEntitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  try {
    const { entity, context } = await createSelfTaxEntity({
      accountId: auth.account.id,
      ...parsed.data,
    });
    return NextResponse.json(
      { ok: true, entity, context },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof SelfOnlyVaultError) {
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: 400 },
      );
    }
    return NextResponse.json(
      {
        error: "create_entity_failed",
        message: error instanceof Error ? error.message : "Failed to create entity",
      },
      { status: 400 },
    );
  }
}
