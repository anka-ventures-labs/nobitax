import { createActionConfirmationHandler } from "@anka-ventures/expert-runtime/actions";
import { requestIsSameOrigin } from "@/lib/atum/auth";
import { getRepository } from "@/lib/db";
import { createNobitaxActionExecutor, decideNobitaxAction } from "@/lib/nobi/app-actions";
import { authenticateActionDecision } from "@/lib/nobi/session-actions";

/**
 * Confirm or cancel one proposal: `{ confirmationId, decision }`. The account,
 * profile and session come from the signed-in user, never from the body.
 */
export async function POST(request: Request): Promise<Response> {
  const handle = createActionConfirmationHandler({
    executor: {
      ...createNobitaxActionExecutor(getRepository()),
      confirm: ({ ref, ...turn }) => decideNobitaxAction(turn, ref, "confirm"),
      cancel: ({ ref, ...turn }) => decideNobitaxAction(turn, ref, "cancel"),
    },
    authenticate: authenticateActionDecision,
    isSameOrigin: requestIsSameOrigin,
  });
  return handle(request);
}
