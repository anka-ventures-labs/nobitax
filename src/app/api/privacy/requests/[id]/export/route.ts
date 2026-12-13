import { NextResponse } from "next/server";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { buildBoundedSelfExport } from "@/lib/privacy/rights";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  try {
    const bundle = await buildBoundedSelfExport(auth.account.id, id);
    return NextResponse.json(bundle, {
      status: 200,
      headers: {
        "Content-Disposition": `attachment; filename="nobitax-export-${id}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: "export_not_found",
        message: error instanceof Error ? error.message : "Export not found",
      },
      { status: 404 },
    );
  }
}
