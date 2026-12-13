import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { executePrivateVerifiedTurn } from "@/lib/turn/executor";

const ChatRequestSchema = z.object({
  message: z.string().min(1).max(8000),
  requestKey: z.string().min(1).max(160).optional(),
  locale: z.enum(["vi", "en"]).optional(),
});

/**
 * Web Chat POST route: strictly completion-only (I1.2-1).
 * Never streams unverified draft bytes; returns only the committed canonical reply.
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

  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const requestKey = parsed.data.requestKey ?? `web_${randomUUID()}`;
  const result = await executePrivateVerifiedTurn({
    accountId: auth.account.id,
    requestKey,
    userText: parsed.data.message,
    surface: "web",
    locale: parsed.data.locale ?? "vi",
    commerceFree: auth.session.commerceFree,
  });

  if (result.kind === "refused") {
    const status =
      result.code === "consent_required"
        ? 403
        : result.code === "starter_exhausted"
          ? 402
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

  return NextResponse.json({
    ok: true,
    ...result,
  });
}
