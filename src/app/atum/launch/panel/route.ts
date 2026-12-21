import { handlePanelLaunchRequest } from "@/lib/atum/panel-launch";

import { buildLaunchFailureResponse } from "@/lib/atum/app-launch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  return handlePanelLaunchRequest(request).catch(() => buildLaunchFailureResponse("temporarily_unavailable"));
}
