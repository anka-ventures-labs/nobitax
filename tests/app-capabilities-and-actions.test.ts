import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderAppCapabilitiesPrompt } from "@anka-ventures/expert-runtime/actions";
import { POST as checklistPost } from "@/app/api/checklist/route";
import { POST as actionPost } from "@/app/api/chat/actions/route";
import { GET as chatGet, POST as chatPost } from "@/app/api/chat/route";
import {
  createAtumBotQueueHarness,
  type AtumBotQueueHarness,
} from "./support/atum-bot";
import {
  createMember,
  jsonRequest,
  scriptModel,
  type Member,
} from "./support/app-actions";
import {
  getConsentSnapshot,
  recordSingleBaselinePurposeChange,
} from "@/lib/consent/service";
import { devLoginWithEmail } from "@/lib/auth/session";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { createSelfTaxEntity, switchActiveEntity } from "@/lib/entities/vault";
import {
  createNobitaxActionExecutor,
  createNobitaxActionTurn,
  entityScopeKey,
  evaluateEntityEvidence,
  extractTypedTaxCodes,
  getFullNobitaxCapabilities,
  guardActionClaims,
  NOBI_TOOL_NAMES,
  proposalReference,
  resetNobiState,
  resolveNobitaxView,
  startTurnActions,
  userAsksToTurnOff,
  type TurnActionBinding,
} from "@/lib/nobi";
import { buildBoundedSelfExport } from "@/lib/privacy/rights";
import { executePrivateVerifiedTurn } from "@/lib/turn/executor";

const FACT = { fact: "tax_registered", value: "true", effective_date: "2026-01-15" };
const COMMERCE_TOOLS = ["purchase_package", "top_up_messages"];
const COMMERCE_TEXT = /goi-ho-so|nap-tin-nhan|purchase_package|top_up_messages/;

interface ActionPartView {
  payload: {
    receipts: Array<{
      actionId: string;
      status: string;
      summary: string;
      confirmation?: { confirmationId: string; lines: string[] };
    }>;
  };
}
interface ChatReply {
  text: string;
  actionPart: ActionPartView | null;
  inlineActions: Array<{ kind: string; href?: string; payload?: Record<string, unknown> }>;
}

const ENV_KEYS = [
  "OPENROUTER_API_KEY",
  "NOBITAX_OFFLINE_MODE",
  "NOBITAX_PUBLIC_MST_LOOKUP_ENABLED",
] as const;

describe("OR-EXT-4 — app capabilities and in-chat actions", () => {
  let repo: MemoryNobitaxRepository;
  let member: Member;
  let bot: AtumBotQueueHarness;
  const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

  beforeEach(async () => {
    repo = resetRepository();
    resetNobiState();
    bot = createAtumBotQueueHarness(repo);
    process.env.NOBITAX_OFFLINE_MODE = "1";
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.NOBITAX_PUBLIC_MST_LOOKUP_ENABLED;
    member = await createMember(repo, "a@example.vn");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    bot.restore();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function chat(who: Member, message: string): Promise<ChatReply> {
    const response = await chatPost(jsonRequest("/api/chat", who.token, { message }));
    expect(response.status).toBe(200);
    return (await response.json()) as ChatReply;
  }

  async function proposeFact(who: Member = member, input: Record<string, unknown> = FACT) {
    const model = scriptModel(
      { tool: "record_declared_fact", args: input },
      "Bạn kiểm tra lại rồi bấm xác nhận nhé.",
    );
    const reply = await chat(who, "Tôi đã đăng ký thuế từ 15/01/2026, lưu giúp tôi nhé");
    const receipt = reply.actionPart?.payload.receipts[0];
    return { model, reply, receipt, id: receipt?.confirmation?.confirmationId ?? "" };
  }

  async function decide(who: Member | null, body: unknown, headers = {}) {
    const response = await actionPost(
      jsonRequest("/api/chat/actions", who?.token ?? null, body, headers),
    );
    const json = (await response.json()) as { receipt?: { status: string; summary: string } };
    return { status: response.status, receipt: json.receipt };
  }

  const confirm = (who: Member, confirmationId: string) =>
    decide(who, { confirmationId, decision: "confirm" });

  const storedFacts = (who: Member = member) => repo.getDeclaredFacts(who.account.id, who.entity.id);

  const webBinding = (who: Member): TurnActionBinding => ({
    channel: "web",
    bindingRevision: who.session.id,
    sessionRef: who.session.id,
  });

  async function actionTurn(
    who: Member,
    options: { userText?: string | null; turnId?: string; commerceFree?: boolean } = {},
  ) {
    const { legalDataAsOf } = await repo.getActiveVersion();
    return {
      repo,
      entity: who.entity,
      binding: webBinding(who),
      turnId: options.turnId ?? "turn_test",
      commerceFree: options.commerceFree ?? false,
      locale: "vi" as const,
      legalDataAsOf,
      userText: options.userText ?? null,
    };
  }

  describe("registry and policy floors", () => {
    it("gives every action the policy its effect requires", () => {
      const actions = Object.fromEntries(
        getFullNobitaxCapabilities().actions.map(({ id, policy, effect }) => [id, [policy, effect]]),
      );
      expect(actions).toEqual({
        lookup_business_mst: ["execute_now", "read"],
        request_document_upload: ["execute_now", "read"],
        record_declared_fact: ["confirm_first", "update"],
        turn_off_long_term_memory: ["execute_now", "opt_out"],
        turn_off_deadline_reminders: ["execute_now", "opt_out"],
        request_data_export: ["confirm_first", "create"],
        turn_on_long_term_memory: ["handoff_only", "opt_in"],
        turn_on_deadline_reminders: ["handoff_only", "opt_in"],
        request_data_deletion: ["handoff_only", "identity"],
        switch_tax_profile: ["handoff_only", "identity"],
        add_tax_profile: ["handoff_only", "identity"],
        manage_atum_link: ["handoff_only", "identity"],
        purchase_package: ["handoff_only", "payment"],
        top_up_messages: ["handoff_only", "payment"],
      });
    });

    it("never lets the model choose an account, profile or tax code", () => {
      for (const action of getFullNobitaxCapabilities().actions) {
        for (const property of Object.keys(action.input.properties ?? {})) {
          expect(property).not.toMatch(/account|entity|taxpayer|session|tax_code|mst/i);
        }
      }
    });

    it("rejects impossible facts and future or malformed dates before proposing", async () => {
      for (const [index, input] of [
        { ...FACT, value: "profit" },
        { ...FACT, fact: "__proto__" },
        { ...FACT, effective_date: "2026-02-31" },
        { ...FACT, effective_date: "2999-01-01" },
        { ...FACT, account_id: member.account.id },
      ].entries()) {
        const actions = startTurnActions(await actionTurn(member, { turnId: `bad_${index}` }));
        const outcome = await actions.execute("record_declared_fact", input);
        expect(outcome).not.toMatchObject({ status: "confirmation_required" });
      }
      expect(await storedFacts()).toEqual({});
    });
  });

  describe("confirm_first on the web", () => {
    it("keeps pasted web references out of the prompt and history", async () => {
      const { id } = await proposeFact();
      const model = scriptModel("Bạn kiểm tra lại nhé.");
      await chat(member, `Mã ${id} nghĩa là gì?`);
      expect(JSON.stringify(model.requests)).not.toContain(id);
      expect(JSON.stringify(await repo.listTurnMessagesByScope(entityScopeKey(member.entity)))).not.toContain(id);
    });

    it("refuses an old proposal after baseline consent is withdrawn and granted again", async () => {
      const { id } = await proposeFact();
      for (const action of ["withdraw", "grant"] as const) {
        await recordSingleBaselinePurposeChange({
          accountId: member.account.id, purpose: "core", action, locale: "vi", surface: "web",
        }, repo);
      }
      expect((await confirm(member, id)).receipt?.status).not.toBe("executed");
      expect(await storedFacts()).toEqual({});
    });

    it("refuses forged registry provenance and unowned checklist updates", async () => {
      const other = await createMember(repo, "other@example.vn");
      const save = (entityId: string, source: string) => checklistPost(jsonRequest(
        "/api/checklist", member.token, {
          action: "set_classification", entityId,
          declaredFact: { fact: "tax_registered", value: "true", source },
        },
      ));
      expect((await save(other.entity.id, "user_declared")).status).toBe(404);
      expect((await save(member.entity.id, "public_lookup")).status).toBe(409);
      expect(await storedFacts(other)).toEqual({});
      expect(await storedFacts()).toEqual({});
      expect((await save(member.entity.id, "user_declared")).status).toBe(200);
      expect(await storedFacts()).toHaveProperty("tax_registered");
    });

    it("rejects cross-origin browser requests before any opt-out can run", async () => {
      const model = scriptModel({ tool: "turn_off_long_term_memory", args: {} });
      const response = await chatPost(jsonRequest("/api/chat", null, { message: "Tắt ghi nhớ" }, {
        Cookie: `nobitax_session=${member.token}`, Origin: "https://other.example",
      }));
      expect(response.status).toBe(403);
      expect(model.requests).toHaveLength(0);
    });

    it("changes nothing until the button is pressed, then writes once", async () => {
      const { model, reply, receipt, id } = await proposeFact();
      expect(receipt).toMatchObject({
        actionId: "record_declared_fact",
        status: "confirmation_required",
      });
      expect(receipt!.confirmation!.lines.join("\n")).toContain("Áp dụng từ: 15/01/2026");
      expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      // The model never learns the reference it would need to confirm.
      expect(JSON.stringify(model.requests)).not.toContain(id);
      expect(JSON.stringify(model.requests)).not.toContain("HKD Tên Riêng");
      expect(reply.text).toMatch(/^Bạn kiểm tra lại rồi bấm xác nhận nhé\./);
      expect(await storedFacts()).toEqual({});

      const write = vi.spyOn(repo, "compareAndSetDeclaredFact");
      const pressed = await Promise.all([confirm(member, id), confirm(member, id)]);
      expect(pressed.map(({ status }) => status)).toEqual([200, 200]);
      const again = await confirm(member, id);
      expect(again.receipt).toMatchObject({ status: "executed" });
      expect(write).toHaveBeenCalledTimes(1);
      expect(await storedFacts()).toMatchObject({
        tax_registered: {
          value: "true",
          date: "2026-01-15",
          source: "user_declared",
          proposalRef: proposalReference(id),
        },
      });
      // A late Cancel cannot rewrite what happened.
      const cancelled = await decide(member, { confirmationId: id, decision: "cancel" });
      expect(cancelled.receipt?.status).toBe("executed");
    });

    it("keeps a confirmed fact after a restart and includes it in the data export", async () => {
      const { id } = await proposeFact();
      await confirm(member, id);
      resetNobiState();
      const evidence = await evaluateEntityEvidence(member.entity, repo);
      expect(evidence.state.declaredFacts.tax_registered).toMatchObject({ value: "true" });

      const model = scriptModel(
        { tool: "request_data_export", args: {} },
        "Bạn bấm nút để gửi yêu cầu nhé.",
      );
      const reply = await chat(member, "Cho tôi xin bản sao dữ liệu của tôi");
      expect(model.toolNames()).toContain("request_data_export");
      const exportId = reply.actionPart!.payload.receipts[0]!.confirmation!.confirmationId;
      expect(await repo.listPrivacyRequests(member.account.id)).toHaveLength(0);
      await Promise.all([confirm(member, exportId), confirm(member, exportId)]);
      const requests = await repo.listPrivacyRequests(member.account.id);
      expect(requests).toHaveLength(1);
      const file = await buildBoundedSelfExport(member.account.id, requests[0]!.id, repo);
      expect(file.entities[0]!.declaredFacts).toHaveProperty("tax_registered");
    });

    it("cancels, and a cancelled proposal can never be confirmed", async () => {
      const { id } = await proposeFact();
      const cancelled = await decide(member, { confirmationId: id, decision: "cancel" });
      expect(cancelled.receipt?.status).toBe("cancelled");
      expect((await confirm(member, id)).receipt?.status).toBe("cancelled");
      expect(await storedFacts()).toEqual({});
    });

    it("rejects another account, another session, another origin and malformed bodies", async () => {
      const { id } = await proposeFact();
      const stranger = await createMember(repo, "b@example.vn");
      const otherDevice = await createMember(repo, "c@example.vn");
      const secondLogin = await devLoginWithEmail({ email: "a@example.vn" }, repo);

      expect((await confirm(stranger, id)).receipt?.status).toBe("expired");
      expect(
        (await confirm({ ...otherDevice, token: secondLogin.rawToken }, id)).receipt?.status,
      ).toBe("expired");
      expect((await decide(null, { confirmationId: id, decision: "confirm" })).status).toBe(401);
      expect(
        (
          await decide(
            member,
            { confirmationId: id, decision: "confirm" },
            { Origin: "https://evil.example" },
          )
        ).status,
      ).toBe(403);
      for (const body of [
        { confirmationId: id, decision: "confirm", accountId: member.account.id },
        { confirmationId: id, decision: "yes" },
        { decision: "confirm" },
      ]) {
        expect((await decide(member, body)).status).toBe(422);
      }
      expect(await storedFacts()).toEqual({});
      expect((await confirm(member, id)).receipt?.status).toBe("executed");
    });

    it("refuses when the profile, the stored fact or the consent changed in between", async () => {
      const first = await proposeFact();
      const { entity: other } = await createSelfTaxEntity(
        {
          accountId: member.account.id,
          entityType: "salaried",
          customName: "Lương",
          taxYear: 2026,
          activate: true,
        },
        repo,
      );
      expect((await confirm(member, first.id)).receipt?.status).not.toBe("executed");
      expect(await repo.getDeclaredFacts(member.account.id, other.id)).toEqual({});
      await switchActiveEntity(member.account.id, member.entity.id, repo);
      member = { ...member, entity: (await repo.getActiveTaxEntity(member.account.id))! };

      const second = await proposeFact();
      await repo.compareAndSetDeclaredFact({
        accountId: member.account.id,
        entityId: member.entity.id,
        fact: "tax_registered",
        next: {
          fact: "tax_registered",
          value: "false",
          date: "2025-01-01",
          source: "user_declared",
          recordedAt: new Date().toISOString(),
        },
      });
      expect((await confirm(member, second.id)).receipt?.status).not.toBe("executed");
      expect(await storedFacts()).toMatchObject({ tax_registered: { value: "false" } });

      const third = await proposeFact();
      await recordSingleBaselinePurposeChange(
        {
          accountId: member.account.id,
          purpose: "core",
          action: "withdraw",
          locale: "vi",
          surface: "web",
        },
        repo,
      );
      const afterWithdrawal = await confirm(member, third.id);
      expect(afterWithdrawal.receipt?.status).not.toBe("executed");
      expect(await storedFacts()).toMatchObject({ tax_registered: { value: "false" } });
    });

    it("expires, and only the newest proposal stays usable", async () => {
      const old = await proposeFact();
      const newer = await proposeFact(member, { ...FACT, value: "false" });
      expect((await confirm(member, old.id)).receipt?.status).not.toBe("executed");
      vi.useFakeTimers({ now: Date.now() + 61 * 60_000, toFake: ["Date"] });
      expect((await confirm(member, newer.id)).receipt?.status).not.toBe("executed");
      expect(await storedFacts()).toEqual({});
    });

    it("shows the current state in history, with buttons only for the asking session", async () => {
      const { id } = await proposeFact();
      const elsewhere = await devLoginWithEmail({ email: "a@example.vn" }, repo);
      const history = async (token: string) => {
        const response = await chatGet(jsonRequest("/api/chat", token));
        return (await response.json()) as {
          messages: Array<{ id: string; role: string; actionPart?: ActionPartView | null }>;
        };
      };
      const receipts = async (token: string) =>
        (await history(token)).messages.flatMap((m) => m.actionPart?.payload.receipts ?? []);

      expect(await receipts(member.token)).toMatchObject([{ confirmation: { confirmationId: id } }]);
      expect(await receipts(elsewhere.rawToken)).toEqual([]);
      await confirm(member, id);
      const [settled] = await receipts(member.token);
      expect(settled).toMatchObject({ status: "executed" });
      expect(settled).not.toHaveProperty("confirmation");
      expect((await history(member.token)).messages.some((m) => m.id.startsWith("msg_act_"))).toBe(
        false,
      );
      // The next turn does know what was decided.
      const model = scriptModel("Chào bạn.");
      await chat(member, "Chào Nobi");
      expect(JSON.stringify(model.requests[0]!.messages)).toContain("Đã lưu: Đã đăng ký thuế");
    });
  });

  describe("an interrupted confirmation", () => {
    async function interrupt(wrote: boolean) {
      const { id } = await proposeFact();
      const row = (await repo.pendingActions.find(member.account.id, id))!;
      await repo.pendingActions.decide(row, { id }, "confirm");
      if (wrote) {
        await repo.compareAndSetDeclaredFact({
          accountId: member.account.id,
          entityId: member.entity.id,
          fact: "tax_registered",
          next: {
            fact: "tax_registered",
            value: "true",
            date: FACT.effective_date,
            source: "user_declared",
            recordedAt: new Date().toISOString(),
            proposalRef: proposalReference(id),
          },
        });
      }
      vi.useFakeTimers({ now: Date.now() + 3 * 60_000, toFake: ["Date"] });
      return id;
    }

    it.each([
      [true, "executed"],
      [false, "failed"],
    ] as const)("is settled from stored data (written: %s)", async (wrote, status) => {
      const id = await interrupt(wrote);
      const write = vi.spyOn(repo, "compareAndSetDeclaredFact");
      expect((await confirm(member, id)).receipt?.status).toBe(status);
      expect(write).not.toHaveBeenCalled();
    });

    it("does not block the next proposal", async () => {
      const id = await interrupt(false);
      const next = await proposeFact();
      expect(next.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(next.id).not.toBe(id);
    });
  });

  describe("opt-outs", () => {
    it.each([
      ["Tắt ghi nhớ dài hạn giúp mình", true],
      ["tat ghi nho dai han giup minh", true],
      ["Đừng ghi nhớ dài hạn nữa", true],
      ["Làm sao để tắt ghi nhớ dài hạn?", false],
      ["Nếu tắt ghi nhớ dài hạn thì sao?", false],
      ["Đừng tắt ghi nhớ dài hạn", false],
      ["Bật ghi nhớ dài hạn", false],
      ['Email viết "tắt ghi nhớ dài hạn", nghĩa là gì', false],
      ["> tắt ghi nhớ dài hạn", false],
      ["Thuế khoán là gì?", false],
    ])("reads %j as a request: %s", (text, expected) => {
      expect(userAsksToTurnOff("turn_off_long_term_memory", text)).toBe(expected);
    });

    it("turns memory off only when the user asked, and never turns it on", async () => {
      const memory = async () =>
        (await getConsentSnapshot(member.account.id, { displayLocale: "vi" }, repo)).decisions.memory
          .state;
      expect(await memory()).toBe("current");

      scriptModel({ tool: "turn_off_long_term_memory", args: {} }, "Mình trả lời câu hỏi nhé.");
      await chat(member, "Thuế khoán là gì?");
      expect(await memory()).toBe("current");

      scriptModel(
        { tool: "turn_off_long_term_memory", args: {} },
        "Đã tắt ghi nhớ dài hạn cho bạn.",
      );
      const off = await chat(member, "Tắt ghi nhớ dài hạn giúp mình");
      expect(off.actionPart?.payload.receipts[0]).toMatchObject({ status: "executed" });
      expect(await memory()).not.toBe("current");

      scriptModel(
        { tool: "turn_on_long_term_memory", args: {} },
        "Bạn mở trang Quyền riêng tư để tự bật nhé.",
      );
      const on = await chat(member, "Bật lại ghi nhớ dài hạn");
      expect(on.inlineActions).toMatchObject([{ href: "/profile/privacy" }]);
      expect(await memory()).not.toBe("current");
    });
  });

  describe("business tax code lookup", () => {
    it("is absent from the prompt and tools while the flag is off", async () => {
      const model = scriptModel("Hiện chưa tra cứu được.");
      await chat(member, "Tra MST 0312345678");
      expect(model.toolNames()).not.toContain("lookup_business_mst");
      expect(model.prompt()).not.toContain("lookup_business_mst");
    });

    it("uses the code the user typed while the model only sees it masked", async () => {
      process.env.NOBITAX_PUBLIC_MST_LOOKUP_ENABLED = "1";
      const model = scriptModel(
        { tool: "lookup_business_mst", args: {} },
        "Kết quả ở thẻ bên dưới.",
      );
      const reply = await chat(member, "Tra MST 0312345678 giúp mình");
      expect(JSON.stringify(model.requests)).not.toContain("0312345678");
      const receipt = reply.actionPart!.payload.receipts[0]!;
      expect(receipt.summary).toContain("CÔNG TY TNHH CÀ PHÊ MÂY VIỆT NAM — MST 0312345678");
      expect(receipt.summary).toContain("Dữ liệu thử nghiệm");
      expect(JSON.stringify(reply)).not.toContain("079090001234");
    });

    it("ignores numbers that are not labelled as a business tax code", () => {
      expect(extractTypedTaxCodes("MST 0312345678 và 0312345678")).toEqual(["0312345678"]);
      expect(extractTypedTaxCodes("Gọi mình số 0912345678")).toEqual([]);
      expect(extractTypedTaxCodes("MST 079090001234")).toEqual([]);
    });
  });

  describe("commerceFree", () => {
    it("removes commerce from the prompt, tools, buttons and dispatch together", async () => {
      const open = scriptModel("Bạn xem gói nhé.");
      const sold = await chat(member, "Mình muốn mua bộ hồ sơ khai thuế");
      expect(open.toolNames()).toEqual(expect.arrayContaining(COMMERCE_TOOLS));
      expect(open.prompt()).toMatch(COMMERCE_TEXT);

      const reader = await createMember(repo, "reader@example.vn", { surface: "atum_reader" });
      const model = scriptModel(
        { tool: "purchase_package", args: { sku: "filing_pack" } },
        "Mình chưa hỗ trợ việc này ở đây.",
      );
      const reply = await chat(reader, "Mình muốn mua bộ hồ sơ khai thuế");
      expect(model.toolNames()).not.toEqual(expect.arrayContaining(COMMERCE_TOOLS));
      expect(model.toolNames()).toContain("record_declared_fact");
      expect(model.prompt()).not.toMatch(COMMERCE_TEXT);
      expect(JSON.stringify(model.toolResults())).not.toMatch(/goi-ho-so|nap-tin-nhan/);
      expect(JSON.stringify(reply)).not.toMatch(COMMERCE_TEXT);
      expect(sold.inlineActions.some(({ kind }) => kind === "offer")).toBe(true);
      expect(reply.inlineActions.some(({ kind }) => kind === "offer")).toBe(false);
    });

    it("filters the text of an earlier web offer on panel GET, replay and prompt history", async () => {
      const body = { requestKey: "web_sale", message: "Mình xem ở đâu?" };
      scriptModel("Bạn xem tại /nap-tin-nhan nhé.");
      const post = (token: string) => chatPost(jsonRequest("/api/chat", token, body));
      expect(await (await post(member.token)).text()).toContain("/nap-tin-nhan");
      const panel = await devLoginWithEmail({ email: "a@example.vn", surface: "atum_panel" }, repo);
      const replay = await post(panel.rawToken);
      expect(replay.status).toBe(200);
      expect(await replay.text()).not.toMatch(COMMERCE_TEXT);
      expect(await (await chatGet(jsonRequest("/api/chat", panel.rawToken))).text()).not.toMatch(COMMERCE_TEXT);
      const model = scriptModel("Chào bạn.");
      await chat({ ...member, token: panel.rawToken }, "Xin chào");
      expect(JSON.stringify(model.requests)).not.toMatch(COMMERCE_TEXT);
    });

    it("also filters replies that were stored while commerce was allowed", async () => {
      scriptModel(
        { tool: "purchase_package", args: { sku: "filing_pack" } },
        "Bạn xem gói trên trang này nhé.",
      );
      await chat(member, "Mình muốn mua bộ hồ sơ khai thuế");
      const reader = await devLoginWithEmail(
        { email: "a@example.vn", surface: "atum_reader" },
        repo,
      );
      const read = async (token: string) => (await chatGet(jsonRequest("/api/chat", token))).text();
      expect(await read(member.token)).toContain("goi-ho-so");
      expect(await read(reader.rawToken)).not.toMatch(COMMERCE_TEXT);
    });

    it("makes every channel other than the web commerce-free, whatever the caller says", async () => {
      const input = await actionTurn(member);
      for (const channel of ["atum_bot", "atum_panel"] as const) {
        const turn = createNobitaxActionTurn({
          ...input,
          commerceFree: false,
          binding: { ...input.binding, channel, ...(channel === "atum_bot" ? { chatRef: "b:1" } : {}) },
        });
        expect(turn.commerceFree).toBe(true);
        const session = createNobitaxActionExecutor(repo).forTurn(turn);
        const outcome = await session.execute("top_up_messages", {});
        expect(outcome).toMatchObject({ status: "not_available" });
        expect(JSON.stringify(outcome)).not.toContain("nap-tin-nhan");
      }
      const prompt = renderAppCapabilitiesPrompt(
        resolveNobitaxView({ channel: "atum_bot", commerceFree: true, locale: "vi" }),
      );
      expect(prompt).not.toMatch(COMMERCE_TEXT);
    });
  });

  describe("server-truth guard", () => {
    it.each([
      "Đã tắt ghi nhớ dài hạn cho bạn.",
      "Mình đã ghi nhận thông tin này rồi.",
      "Mình đã gửi yêu cầu xuất dữ liệu.",
      "Mình đã xóa tài khoản của bạn.",
      "Mình đã chuyển sang hồ sơ khác.",
      "Đã thanh toán gói cho bạn.",
    ])("drops a claim nothing backs: %s", async (claim) => {
      expect(await guardActionClaims(`${claim} Bạn cần gì nữa không?`, [])).not.toContain(claim);
    });

    it("does not touch ordinary tax explanations", async () => {
      const text =
        "Hộ kinh doanh đã nộp tờ khai thì vẫn cần lưu hóa đơn. Bạn mở Kho hồ sơ để xem báo cáo.";
      expect(await guardActionClaims(text, [])).toBe(text);
    });

    it("removes a false claim from a real reply, and a proposal is not a completed action", async () => {
      scriptModel(
        { tool: "record_declared_fact", args: FACT },
        "Mình đã lưu thông tin này rồi. Bạn cần gì nữa không?",
      );
      const reply = await chat(member, "Tôi đã đăng ký thuế từ 15/01/2026");
      expect(reply.text).not.toContain("đã lưu");
      expect(reply.actionPart?.payload.receipts[0]?.status).toBe("confirmation_required");
    });

    it("never sends a tool name to the user", async () => {
      const text = await guardActionClaims(
        "Mình sẽ gọi record_declared_fact và propose_declared_fact. Bạn chờ nhé.",
        [],
      );
      expect(text).not.toMatch(/_declared_fact/);
    });
  });

  describe("buttons that lead to a page", () => {
    it("offers an upload on the web", async () => {
      scriptModel(
        { tool: "request_document_upload", args: { sourceKind: "bank_statement" } },
        "Bạn bấm nút để tải sao kê nhé.",
      );
      const reply = await chat(member, "Tải sao kê ngân hàng ở đâu?");
      expect(reply.inlineActions).toMatchObject([
        { kind: "upload", payload: { sourceKind: "bank_statement" } },
      ]);
      expect(reply.actionPart).toBeNull();
    });

    it("opens the package page and says it cannot pay for the user", async () => {
      const model = scriptModel(
        { tool: "purchase_package", args: { sku: "risk_audit" } },
        "Bạn xem gói trên trang này nhé.",
      );
      const reply = await chat(member, "Mua gói rà soát rủi ro giúp tôi");
      expect(JSON.stringify(model.toolResults())).toContain("không thể thanh toán thay bạn");
      expect(reply.inlineActions.map(({ href }) => href)).toContain(
        "/goi-ho-so?product=risk_audit",
      );
    });

    it("leaves the active profile alone when asked to switch", async () => {
      scriptModel({ tool: "switch_tax_profile", args: {} }, "Bạn chọn hồ sơ ở trang này nhé.");
      const reply = await chat(member, "Chuyển sang hồ sơ của vợ tôi");
      expect(reply.inlineActions).toMatchObject([{ href: "/profile" }]);
      expect((await repo.getActiveTaxEntity(member.account.id))?.id).toBe(member.entity.id);
    });
  });

  it("offers no actions without an authenticated binding", async () => {
    const model = scriptModel(
      { tool: "record_declared_fact", args: FACT },
      "Bạn mở Nobitax để lưu nhé.",
    );
    const result = await executePrivateVerifiedTurn(
      {
        accountId: member.account.id,
        requestKey: "no_binding",
        userText: "Lưu giúp tôi",
        surface: "web",
      },
      repo,
    );
    expect(result.kind).toBe("completed");
    expect(model.toolNames()).toEqual([...NOBI_TOOL_NAMES]);
    expect(model.toolResults()).toEqual([{ status: "not_available" }]);
    expect(await storedFacts()).toEqual({});
  });

  it("offers no actions in a shared room, even with a binding", async () => {
    const model = scriptModel("Bạn hỏi riêng Nobi để lưu nhé.");
    await executePrivateVerifiedTurn(
      {
        accountId: member.account.id,
        requestKey: "room",
        userText: "Lưu giúp tôi",
        surface: "atum_bot",
        sharedRoom: true,
        actions: webBinding(member),
      },
      repo,
    );
    expect(model.toolNames()).toEqual([]);
    expect(model.prompt()).not.toMatch(COMMERCE_TEXT);
  });

  describe("Atum bot", () => {
    const USER = 700_501;
    const buttons = (call: { body: Record<string, unknown> }) =>
      (
        call.body.reply_markup as
          | { inline_keyboard: Array<Array<{ text: string; url?: string; atum_reply?: { text: string } }>> }
          | undefined
      )?.inline_keyboard.flat() ?? [];

    async function proposeInBot(user = USER) {
      const model = scriptModel(
        { tool: "record_declared_fact", args: FACT },
        "Bạn kiểm tra lại nhé.",
      );
      await bot.send(user, "Tôi đã đăng ký thuế từ 15/01/2026");
      const reply = bot.messages().at(-1)!;
      const [yes, no] = buttons(reply).map((button) => button.atum_reply?.text ?? "");
      return { model, reply, yes: yes!, no: no! };
    }

    beforeEach(() => bot.link(USER, member.account.id));

    it("confirms with a button and no model call", async () => {
      const { model, reply, yes, no } = await proposeInBot();
      expect(yes).toMatch(/^Xác nhận [0-9A-Z]{16}$/);
      expect(no).toMatch(/^Hủy [0-9A-Z]{16}$/);
      const code = yes.split(" ").at(-1)!;
      expect(String(reply.body.text)).not.toContain(code);
      expect(String(reply.body.text)).not.toContain("HKD Tên Riêng");
      expect(JSON.stringify(model.requests)).not.toContain(code);
      expect(model.prompt()).not.toMatch(COMMERCE_TEXT);

      const silent = scriptModel();
      const write = vi.spyOn(repo, "compareAndSetDeclaredFact");
      await bot.send(USER, yes);
      await bot.send(USER, yes);
      expect(silent.requests).toHaveLength(0);
      expect(write).toHaveBeenCalledTimes(1);
      expect(String(bot.messages().at(-1)!.body.text)).toContain("Đã lưu: Đã đăng ký thuế");
      expect(await storedFacts()).toHaveProperty("tax_registered");
      const history = await repo.listTurnMessagesByScope(entityScopeKey(member.entity));
      expect(JSON.stringify(history)).not.toContain(code);
    });

    it("never sends a quoted button code to the model or treats it as a decision", async () => {
      const { yes } = await proposeInBot();
      const model = scriptModel("Bạn kiểm tra lại nhé.");
      await bot.send(USER, `Nút “${yes}” có nghĩa gì?`);
      expect(model.requests).toHaveLength(1);
      expect(JSON.stringify(model.requests)).not.toContain(yes.split(" ").at(-1));
      expect(await storedFacts()).toEqual({});
    });

    it("does not retry a private decision receipt after consent withdrawal", async () => {
      const { yes } = await proposeInBot();
      bot.rejectNextDelivery();
      await bot.send(USER, yes);
      expect(await storedFacts()).toHaveProperty("tax_registered");
      await recordSingleBaselinePurposeChange({
        accountId: member.account.id, purpose: "core", action: "withdraw", locale: "vi", surface: "web",
      }, repo);
      expect(await bot.work(60 * 60_000)).toMatchObject({ sent: 0, skipped: 1 });
      expect(bot.messages()).toHaveLength(2);
    });

    it("does not accept a code from another person, a forwarded message or a web session", async () => {
      const { yes } = await proposeInBot();
      const stranger = await createMember(repo, "b@example.vn");
      await bot.link(USER + 1, stranger.account.id);
      const silent = scriptModel();
      await bot.send(USER + 1, yes);
      await bot.send(USER, yes, { forward_date: 1_797_850_000 });
      expect((await confirm(member, yes.split(" ").at(-1)!)).receipt?.status).toBe("expired");
      expect(silent.requests).toHaveLength(0);
      expect(await storedFacts()).toEqual({});
      expect(await storedFacts(stranger)).toEqual({});
    });

    it("retires proposals when the chat is linked again", async () => {
      const { yes } = await proposeInBot();
      await bot.link(USER, member.account.id, 2);
      const silent = scriptModel();
      await bot.send(USER, yes);
      expect(silent.requests).toHaveLength(0);
      expect(await storedFacts()).toEqual({});
    });

    it("stops a proposal after five wrong codes", async () => {
      const { yes } = await proposeInBot();
      scriptModel();
      for (const digit of ["1", "2", "3", "4", "5"]) {
        await bot.send(USER, `Xác nhận ${digit.repeat(16)}`);
      }
      await bot.send(USER, yes);
      expect(await storedFacts()).toEqual({});
    });

    it("treats a bare yes as an ordinary message", async () => {
      await proposeInBot();
      const model = scriptModel("Bạn bấm nút xác nhận giúp mình nhé.");
      await bot.send(USER, "Đồng ý");
      expect(model.requests).toHaveLength(1);
      expect(await storedFacts()).toEqual({});
    });
  });

  it("refuses new calls once the reply is being written", async () => {
    const actions = startTurnActions(await actionTurn(member));
    await actions.close();
    await expect(actions.execute("record_declared_fact", FACT)).rejects.toThrow("turn_aborted");
  });

  it("redacts decided proposals after a day and deletes them after thirty", async () => {
    const { id } = await proposeFact();
    await confirm(member, id);
    const day = 24 * 60 * 60_000;
    expect(await repo.pendingActions.prune(Date.now() + day + 1000)).toMatchObject({ redacted: 1 });
    expect(await repo.pendingActions.find(member.account.id, id)).toMatchObject({
      input: {},
      state: "executed",
    });
    expect(await repo.pendingActions.prune(Date.now() + 31 * day)).toMatchObject({ deleted: 1 });
  });
});
