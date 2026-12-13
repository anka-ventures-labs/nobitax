import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { switchActiveEntity } from "@/lib/entities/vault";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: "missing_entity_id" }, { status: 400 });
  }

  try {
    const result = await switchActiveEntity(auth.account.id, id);
    return NextResponse.json({
      ok: true,
      entity: result.entity,
      context: result.context,
      scopeKey: result.scopeKey,
      freshConversationContext: true,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: "activate_entity_failed",
        message: error instanceof Error ? error.message : "Entity not found",
      },
      { status: 404 },
    );
  }
}
