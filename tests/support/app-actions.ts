import { vi } from "vitest";
import { devLoginWithEmail } from "@/lib/auth/session";
import { recordBaselineConsent } from "@/lib/consent/service";
import type { NobitaxRepository, SessionSurface } from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";

export const ORIGIN = "https://nobitax.atumplatform.com";

export async function createMember(
  repo: NobitaxRepository,
  email: string,
  options: { surface?: SessionSurface; commerceFree?: boolean } = {},
) {
  const login = await devLoginWithEmail({ email, displayName: "Thành viên", ...options }, repo);
  await recordBaselineConsent(
    {
      accountId: login.account.id,
      locale: "vi",
      surface: "web",
      coreAccepted: true,
      adultAccepted: true,
      termsAccepted: true,
      memoryOptIn: true,
      deadlineAlertsOptIn: true,
    },
    repo,
  );
  const { entity } = await createSelfTaxEntity(
    {
      accountId: login.account.id,
      entityType: "hkd",
      customName: "HKD Tên Riêng",
      taxYear: 2026,
      activate: true,
    },
    repo,
  );
  return { account: login.account, session: login.session, token: login.rawToken, entity };
}

export type Member = Awaited<ReturnType<typeof createMember>>;

export interface ModelRequest {
  messages: Array<{ role: string; content: string; tool_call_id?: string }>;
  tools?: Array<{ function: { name: string } }>;
}

export type ModelStep = string | { tool: string; args: Record<string, unknown> };

/**
 * Script the live model at its HTTP boundary, so a test runs the real prompt,
 * tool loop, verification gate and guard.
 */
export function scriptModel(...steps: ModelStep[]) {
  process.env.OPENROUTER_API_KEY = "test-key";
  delete process.env.NOBITAX_OFFLINE_MODE;
  const requests: ModelRequest[] = [];
  const queue = [...steps];
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)) as ModelRequest);
    const step = queue.shift();
    if (step === undefined) throw new Error("unexpected_model_call");
    const message =
      typeof step === "string"
        ? { role: "assistant", content: step }
        : {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: `call_${requests.length}`,
                type: "function",
                function: { name: step.tool, arguments: JSON.stringify(step.args) },
              },
            ],
          };
    return Response.json({
      choices: [{ message }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0 },
    });
  });
  return {
    requests,
    toolNames: () => (requests[0]?.tools ?? []).map((tool) => tool.function.name),
    prompt: () =>
      (requests[0]?.messages ?? [])
        .filter(({ role }) => role === "system")
        .map(({ content }) => content)
        .join("\n"),
    toolResults: () =>
      (requests.at(-1)?.messages ?? [])
        .filter(({ role }) => role === "tool")
        .map(({ content }) => JSON.parse(content) as Record<string, unknown>),
  };
}

export function jsonRequest(path: string, token: string | null, body?: unknown, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: ORIGIN }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
