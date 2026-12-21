import { buildAtumProtocolV18TurnHandler } from "@/lib/turn/atum-adapters";

export const maxDuration = 90;

export async function POST(request: Request): Promise<Response> {
  const handler = buildAtumProtocolV18TurnHandler();
  return handler(request);
}
