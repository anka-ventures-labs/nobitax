import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type {
  ActionExecutionReceipt,
  PendingActionRecord,
} from "@anka-ventures/expert-runtime/actions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAtumBotQueueRow, parseStoredPanelContext } from "@/lib/atum-bot";
import {
  PgNobitaxRepository,
  resetRepository,
  setRepository,
  type NobitaxRepository,
} from "@/lib/db";
import { PENDING_ACTION_STALE_EXECUTING_MS } from "@/lib/db/pending-actions";
import { resetNobiState } from "@/lib/nobi";
import { createMember, scriptModel, type Member } from "./support/app-actions";
import {
  BOT_ID,
  createAtumBotQueueHarness,
  type AtumBotQueueHarness,
} from "./support/atum-bot";

const DAY = 24 * 60 * 60_000;
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// Opt in only with an isolated, migrated test database.
const pgUrl = process.env.NOBITAX_ATUM_TEST_DATABASE_URL;

describe.each(pgUrl ? ["memory", "postgres"] : ["memory"])("app action storage — %s", (backend) => {
  let repo: NobitaxRepository;
  /** A second worker process. In memory there is only one. */
  let peer: NobitaxRepository;
  let member: Member;
  let bot: AtumBotQueueHarness;
  const savedEnv = [process.env.OPENROUTER_API_KEY, process.env.NOBITAX_OFFLINE_MODE] as const;

  beforeEach(async () => {
    if (backend === "postgres") {
      repo = new PgNobitaxRepository(pgUrl!);
      peer = new PgNobitaxRepository(pgUrl!);
      setRepository(repo);
    } else {
      repo = resetRepository();
      peer = repo;
    }
    resetNobiState();
    bot = createAtumBotQueueHarness(repo);
    member = await createMember(repo, `${randomUUID()}@nobitax.test`);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    bot.restore();
    (["OPENROUTER_API_KEY", "NOBITAX_OFFLINE_MODE"] as const).forEach((key, index) => {
      const value = savedEnv[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    for (const each of new Set([repo, peer])) {
      if (each instanceof PgNobitaxRepository) await each.close();
    }
    resetRepository();
  });

  const code = () =>
    Array.from({ length: 16 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

  function proposal(patch: Partial<PendingActionRecord> = {}): PendingActionRecord {
    const now = Date.now();
    return {
      id: randomBytes(16).toString("base64url"),
      code: code(),
      scope: {
        kind: "ordinary-private",
        appId: "nobitax",
        accountId: member.account.id,
        conversationId: "conversation",
      },
      channel: "atum_bot",
      bindingRevision: "1:0",
      turnId: randomUUID(),
      actionId: "record_declared_fact",
      input: { fact: "tax_registered", value: "true" },
      inputHash: "input",
      contractHash: "contract",
      fingerprint: "fingerprint",
      locale: "vi",
      state: "pending",
      summary: { title: "Lưu?", lines: ["Có"] } as unknown as PendingActionRecord["summary"],
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 10 * 60_000).toISOString(),
      ...patch,
    };
  }

  const receipt = (row: PendingActionRecord): ActionExecutionReceipt => ({
    receiptId: "receipt",
    actionId: row.actionId,
    policy: "confirm_first",
    status: "executed",
    summary: "Đã lưu.",
    idempotencyKey: row.id,
    issuedAt: new Date().toISOString(),
    replayed: false,
  });

  it("lets exactly one of many concurrent confirmations win", async () => {
    const row = await repo.pendingActions.propose(proposal());
    const decisions = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        (index % 2 ? peer : repo).pendingActions.decide(row, { code: row.code! }, "confirm"),
      ),
    );
    expect(decisions.filter((decision) => decision?.won)).toHaveLength(1);
    await repo.pendingActions.settle(row, row.id, "executed", receipt(row));
    await expect(
      peer.pendingActions.settle(row, row.id, "executed", receipt(row)),
    ).rejects.toThrow();
    expect(await peer.pendingActions.decide(row, { id: row.id }, "cancel")).toMatchObject({
      won: false,
      row: { state: "executed", receipt: { summary: "Đã lưu." } },
    });
  });

  it("keeps one live proposal per binding and finds a retried turn's own", async () => {
    const [first, second] = await Promise.all([
      repo.pendingActions.propose(proposal()),
      peer.pendingActions.propose(proposal()),
    ]);
    const states = await Promise.all(
      [first, second].map(async ({ id }) =>
        (await repo.pendingActions.find(member.account.id, id))!.state,
      ),
    );
    expect(states.sort()).toEqual(["pending", "superseded"]);

    const row = await repo.pendingActions.propose(proposal());
    expect(await peer.pendingActions.propose(proposal({ turnId: row.turnId }))).toMatchObject({
      id: row.id,
    });
    await repo.pendingActions.decide(row, { id: row.id }, "confirm");
    // While a decision is running, a new proposal returns the running one.
    expect(await peer.pendingActions.propose(proposal())).toMatchObject({ id: row.id });
  });

  it("binds a proposal to its account, conversation, channel and link generation", async () => {
    const row = await repo.pendingActions.propose(proposal());
    const other = await createMember(repo, `${randomUUID()}@nobitax.test`);
    for (const binding of [
      { ...row, scope: { ...row.scope, accountId: other.account.id } },
      { ...row, scope: { ...row.scope, conversationId: "elsewhere" } },
      { ...row, channel: "web" as const },
      { ...row, bindingRevision: "2:0" },
    ]) {
      expect(await repo.pendingActions.decide(binding, { id: row.id }, "confirm")).toBeNull();
    }
    expect(await repo.pendingActions.find(other.account.id, row.id)).toBeNull();
    // Relinking the chat retires what the old link proposed.
    await repo.pendingActions.propose(proposal({ bindingRevision: "2:0" }));
    expect((await repo.pendingActions.find(member.account.id, row.id))?.state).toBe("superseded");
  });

  it("counts a wrong code once per update and cancels at five", async () => {
    const row = await repo.pendingActions.propose(proposal());
    const miss = (decisionTurnId: string) =>
      repo.pendingActions.decide({ ...row, decisionTurnId }, { code: code() }, "confirm");
    for (let retry = 0; retry < 8; retry += 1) await miss("same-update");
    for (const update of ["2", "3", "4"]) await miss(update);
    expect((await repo.pendingActions.find(member.account.id, row.id))?.state).toBe("pending");
    await miss("5");
    expect((await repo.pendingActions.find(member.account.id, row.id))?.state).toBe("cancelled");
  });

  it("finds and settles an interrupted decision once", async () => {
    const row = await repo.pendingActions.propose(proposal());
    await repo.pendingActions.decide(row, { id: row.id }, "confirm");
    expect(await repo.pendingActions.findInterrupted(row)).toBeNull();
    if (repo instanceof PgNobitaxRepository) {
      await repo.query(
        "UPDATE app_pending_actions SET decided_at = decided_at - INTERVAL '3 minutes' WHERE id = $1",
        [row.id],
      );
    } else {
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + PENDING_ACTION_STALE_EXECUTING_MS + 1000);
    }
    expect(await peer.pendingActions.findInterrupted(row)).toMatchObject({ id: row.id });
    const settle = () =>
      repo.pendingActions.resolveInterrupted(member.account.id, row.id, "executed", receipt(row));
    expect(await settle()).toBe(true);
    expect(await settle()).toBe(false);
  });

  it("redacts after a day, deletes after thirty, and forgets an erased account", async () => {
    const row = await repo.pendingActions.propose(proposal());
    await repo.pendingActions.decide(row, { id: row.id }, "cancel");
    await repo.pendingActions.prune(Date.now() + DAY + 60_000);
    const redacted = await repo.pendingActions.find(member.account.id, row.id);
    expect(redacted).toMatchObject({ state: "cancelled", input: {} });
    expect(redacted?.code).toBeUndefined();
    await repo.pendingActions.prune(Date.now() + 31 * DAY);
    expect(await repo.pendingActions.find(member.account.id, row.id)).toBeNull();

    const kept = await repo.pendingActions.propose(proposal());
    await repo.eraseAccountData(member.account.id);
    expect(await repo.pendingActions.find(member.account.id, kept.id)).toBeNull();
  });

  it("writes a declared fact only over the value the user saw", async () => {
    const next = (value: string) => ({
      fact: "tax_registered",
      value,
      date: "2026-01-15",
      source: "user_declared",
      recordedAt: new Date().toISOString(),
    });
    const { entity, account } = member;
    const write = (target: NobitaxRepository, value: string, prior: ReturnType<typeof next> | null) =>
      target.compareAndSetDeclaredFact({
        accountId: account.id,
        entityId: entity.id,
        fact: "tax_registered",
        next: next(value),
        expected: {
          entityRevision: entity.entityRevision,
          evidenceRevision: entity.evidenceRevision,
          taxYear: entity.taxYear,
          prior,
        },
      });
    const raced = await Promise.all([write(repo, "true", null), write(peer, "false", null)]);
    expect(raced.filter(Boolean)).toHaveLength(1);
    const stored = (await peer.getDeclaredFacts(account.id, entity.id))!
      .tax_registered as ReturnType<typeof next>;
    expect(await write(repo, "true", { ...stored, value: "maybe" })).toBe(false);
    expect(await write(repo, "true", stored)).toBe(true);
    const other = await createMember(repo, `${randomUUID()}@nobitax.test`);
    expect(await repo.getDeclaredFacts(other.account.id, entity.id)).toBeNull();
  });

  it("does not let a delayed bot update supersede a newer confirmation", async () => {
    const user = randomInt(1_000_000, 2_000_000_000);
    await bot.link(user, member.account.id);
    const older = await bot.receive(user, "Tôi chưa đăng ký thuế");
    const newer = await bot.receive(user, "Tôi đã đăng ký thuế");
    const propose = (value: string) => scriptModel({
      tool: "record_declared_fact",
      args: { fact: "tax_registered", value, effective_date: "2026-01-15" },
    }, "Bạn kiểm tra lại nhé.");
    propose("true");
    await bot.work(1000, newer);
    const buttons = bot.messages().at(-1)!.body.reply_markup as {
      inline_keyboard: Array<Array<{ atum_reply: { text: string } }>>;
    };
    const confirm = buttons.inline_keyboard[0]![0]!.atum_reply.text;
    propose("false");
    await bot.work(1000, older);
    expect(bot.messages().at(-1)!.body.reply_markup).toBeUndefined();
    await bot.send(user, confirm);
    expect(await peer.getDeclaredFacts(member.account.id, member.entity.id)).toMatchObject({
      tax_registered: { value: "true" },
    });
  });

  it("runs a bot message with panel context, a proposal and its confirmation end to end", async () => {
    const user = randomInt(1_000_000, 2_000_000_000);
    await bot.link(user, member.account.id);
    const model = scriptModel(
      {
        tool: "record_declared_fact",
        args: { fact: "tax_registered", value: "true", effective_date: "2026-01-15" },
      },
      "Bạn kiểm tra lại nhé.",
    );
    const riskId = `${member.entity.id}:R01`;
    const updateId = await bot.receive(user, "Tôi đã đăng ký thuế từ 15/01/2026", {
      atum_panel_context: {
        surface: "panel",
        route_id: "risk",
        path: "/rui-ro",
        entity: { kind: "risk_item", id: riskId },
      },
    });
    const queued = await getAtumBotQueueRow(BOT_ID, updateId, peer);
    expect(queued?.panelContext).toEqual(
      parseStoredPanelContext({
        surface: "panel",
        routeId: "risk",
        path: "/rui-ro",
        entity: { kind: "risk_item", id: riskId },
      }),
    );
    await bot.work();
    expect(model.prompt()).toContain("Hạng mục rủi ro");
    expect((await getAtumBotQueueRow(BOT_ID, updateId, peer))?.panelContext).toBeNull();

    const markup = bot.messages().at(-1)!.body.reply_markup as {
      inline_keyboard: Array<Array<{ atum_reply?: { text: string } }>>;
    };
    const confirm = markup.inline_keyboard.flat()[0]!.atum_reply!.text;
    expect(confirm).toMatch(/^Xác nhận /);
    const silent = scriptModel();
    await bot.send(user, confirm);
    expect(silent.requests).toHaveLength(0);
    expect(await peer.getDeclaredFacts(member.account.id, member.entity.id)).toMatchObject({
      tax_registered: { value: "true", date: "2026-01-15" },
    });
  });
});
