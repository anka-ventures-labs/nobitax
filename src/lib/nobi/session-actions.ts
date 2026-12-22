import { randomUUID } from "node:crypto";
import type { ActionTurn } from "@anka-ventures/expert-runtime/actions";
import { resolveAuthenticatedSession, type AuthenticatedSession } from "@/lib/auth/session";
import { getRepository, type NobitaxRepository } from "@/lib/db";
import { createNobitaxActionTurn, type TurnActionBinding } from "./app-actions";
import type { NobitaxActionHost } from "./capabilities";

/**
 * What a signed-in browser may do with app actions. A proposal belongs to the
 * session that asked for it. Anything that is not the web app is commerce-free.
 */
export function sessionActionContext(
  auth: AuthenticatedSession,
  request?: Request,
): { binding: TurnActionBinding; commerceFree: boolean } {
  const isWeb = auth.session.surface === "web";
  return {
    commerceFree: !isWeb || Boolean(auth.session.commerceFree),
    binding: {
      channel: isWeb ? "web" : "atum_panel",
      bindingRevision: auth.session.id,
      sessionRef: auth.session.id,
      ...(request
        ? {
            // Signing out or unlinking while a turn runs stops its actions.
            isCurrent: async () =>
              (await resolveAuthenticatedSession(request))?.session.id === auth.session.id,
          }
        : {}),
    },
  };
}

/** The turn behind a pressed Confirm or Cancel button, or null when not signed in. */
export async function authenticateActionDecision(
  request: Request,
  repo: NobitaxRepository = getRepository(),
): Promise<ActionTurn<NobitaxActionHost> | null> {
  const auth = await resolveAuthenticatedSession(request, repo);
  if (!auth) return null;
  const entity = await repo.getActiveTaxEntity(auth.account.id);
  if (!entity) return null;
  const { binding, commerceFree } = sessionActionContext(auth, request);
  const { legalDataAsOf } = await repo.getActiveVersion();
  return createNobitaxActionTurn({
    repo,
    entity,
    binding,
    commerceFree,
    legalDataAsOf,
    turnId: `decision_${randomUUID()}`,
    locale: "vi",
    // No abort signal: a pressed button is carried out even if the page goes away.
    userText: null,
  });
}
