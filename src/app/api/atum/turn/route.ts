import { buildAtumSpecialistTurnHandler } from "@/lib/turn/atum-adapters";

export const maxDuration = 90;

export async function POST(request: Request): Promise<Response> {
  const handler = buildAtumSpecialistTurnHandler();
  return handler(request);
}
