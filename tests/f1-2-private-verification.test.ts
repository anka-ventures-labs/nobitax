import { beforeEach, describe, expect, it } from "vitest";
import {
  authorizeAtumLink,
  matchAtumMember,
  redeemAtumLinkClaim,
} from "@/lib/atum/account-link";
import { devLoginWithEmail } from "@/lib/auth/session";
import { recordBaselineConsent } from "@/lib/consent/service";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import {
  buildAtumSpecialistTurnHandler,
  handleAtumBotUpdate,
} from "@/lib/turn/atum-adapters";
import {
  DEFAULT_STARTER_MESSAGES,
  executePrivateVerifiedTurn,
} from "@/lib/turn/executor";

describe("P1.2 Contract Fixtures — Private Verification, Completion-Only Delivery & Starter Messages (F1.2-01..07)", () => {
  let repo: MemoryNobitaxRepository;
  let accountId: string;

  beforeEach(async () => {
    repo = resetRepository();
    const { account } = await devLoginWithEmail(
      { email: "nobi.tester@example.vn", displayName: "Lan" },
      repo,
    );
    accountId = account.id;
    await recordBaselineConsent(
      {
        accountId,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await createSelfTaxEntity(
      {
        accountId,
        entityType: "hkd",
        customName: "HKD Lan Store",
        taxYear: 2026,
      },
      repo,
    );

    const match = await matchAtumMember({ atumMemberId: "atum_p12" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId,
        confirmLocalAccount: true,
      },
      repo,
    );
    await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_p12",
        lifecycleAcknowledged: true,
        botPersonId: 901200,
        specialistSubject: "ps_nobitax_p12_0001",
      },
      repo,
    );
  });

  it("F1.2-01: invalid first draft + failed repair -> zero invalid bytes in SSE frames/web/Bot; fallback committed; zero debit; replay identical", async () => {
    const badDraft =
      "Nobi đảm bảo bạn không bị phạt đâu, 100% an toàn pháp lý!";

    // Test through the real `@anka-ventures/expert-atum` SSE specialist route!
    const handler = buildAtumSpecialistTurnHandler({
      repo,
      isEnabled: () => true,
      authenticate: () => true,
      hooks: {
        writer: async function* () {
          yield "Nobi đảm bảo bạn ";
          yield "không bị phạt đâu, 100% an toàn pháp lý!";
        },
        repairWriter: async function* () {
          yield badDraft;
        },
      },
    });

    const turnId1 = "11111111-1111-4111-8111-111111111111";
    const req = new Request("http://localhost:3000/api/atum/turn", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Atum-Protocol-Version": "0",
      },
      body: JSON.stringify({
        profile: "atum.turn-memory/1",
        turn_id: turnId1,
        conversation_id: "22222222-2222-4222-8222-222222222222",
        subject: {
          subject_id: "ps_nobitax_p12_0001",
          installation_id: "33333333-3333-4333-8333-333333333333",
          locale: "vi",
          display_name: "Lan",
        },
        message: { text: "Kiểm tra rủi ro giúp mình", attachments: [] },
        context: {
          channel: "atum",
          client: "desktop",
          memory: {
            state: "not_supplied",
            context_id: "44444444-4444-4444-8444-444444444444",
            entries: [],
          },
        },
      }),
    });

    const res = await handler(req);
    expect(res.status).toBe(200);
    const sseBody = await res.text();

    // ZERO invalid draft bytes may appear anywhere in the SSE stream!
    expect(sseBody).not.toContain("đảm bảo bạn không bị phạt");
    expect(sseBody).not.toContain("100% an toàn");
    expect(sseBody).toContain(CHAT_COPY.honestFallbackVi);

    // Zero debit on fallback!
    expect(await repo.countActiveStarterReservations(accountId)).toBe(0);

    // Replay returns byte-identical fallback text with zero debit
    const replay = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: `atum_spec:${turnId1}`,
        userText: "Kiểm tra rủi ro giúp mình",
        surface: "atum_specialist",
        atumLinkEpoch: 1,
      },
      repo,
    );
    expect(replay.kind).toBe("replay");
    if (replay.kind === "replay") {
      expect(replay.text).toBe(CHAT_COPY.honestFallbackVi);
      expect(replay.debited).toBe(false);
    }
    expect(await repo.countActiveStarterReservations(accountId)).toBe(0);
  });

  it("F1.2-02: draft containing a guarantee on entity with red run -> evidence-neutral fallback, zero green banner or anchor sentence", async () => {
    const res = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_02",
        userText: "Nobi đảm bảo tôi không bị phạt chứ?",
        surface: "web",
        hooks: {
          verifiedGreenRun: false,
          writer: async () => "Nobi đảm bảo bạn không bị phạt nếu nộp tuần sau.",
          repairWriter: async () =>
            "Chắc chắn không bị phạt đâu, bạn yên tâm nhé.",
        },
      },
      repo,
    );

    expect(res.kind).toBe("completed");
    if (res.kind === "completed") {
      expect(res.outcome).toBe("fallback");
      expect(res.debited).toBe(false);
      expect(res.text).toBe(CHAT_COPY.honestFallbackVi);
      expect(res.text).not.toContain(CHAT_COPY.greenBanner);
      expect(res.text).not.toContain("chưa ghi nhận dấu hiệu rủi ro");
    }
  });

  it("F1.2-03: guarantee request with missing evidence / snapshot only -> never produces green wording", async () => {
    const res = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_03",
        userText: "Mình mới khai nhanh, có chắc không bị phạt không?",
        surface: "web",
        hooks: {
          verifiedGreenRun: false,
          // Model tries to sneak the green banner into a snapshot-only turn
          writer: async () =>
            `${CHAT_COPY.greenBanner}. Nobi chưa ghi nhận dấu hiệu rủi ro nào trong phạm vi đã kiểm tra.`,
          repairWriter: async () =>
            "Dựa trên thông tin tự khai (chưa đối chiếu chứng từ gốc), Nobi chưa thể kết luận an toàn. Bạn cần bổ sung sao kê ngân hàng để đối chiếu đầy đủ.",
        },
      },
      repo,
    );

    expect(res.kind).toBe("completed");
    if (res.kind === "completed") {
      expect(res.outcome).toBe("repaired");
      expect(res.text).not.toContain(CHAT_COPY.greenBanner);
      expect(res.text).not.toContain("chưa ghi nhận dấu hiệu rủi ro");
    }
  });

  it("F1.2-04: valid reply, receipt lost -> exact saved bytes replayed with strictly ONE debit", async () => {
    const first = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_04",
        userText: "Hỏi về sổ doanh thu HKD 2026",
        surface: "web",
      },
      repo,
    );
    expect(first.kind).toBe("completed");
    expect(await repo.countActiveStarterReservations(accountId)).toBe(1);

    const retry = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_04",
        userText: "Hỏi về sổ doanh thu HKD 2026",
        surface: "web",
      },
      repo,
    );
    expect(retry.kind).toBe("replay");
    if (first.kind === "completed" && retry.kind === "replay") {
      expect(retry.text).toBe(first.text);
      expect(retry.messageId).toBe(first.messageId);
      expect(retry.debited).toBe(false);
    }
    expect(await repo.countActiveStarterReservations(accountId)).toBe(1);
  });

  it("F1.2-05: same turn across web, Atum Bot, and Atum Specialist adapters delivers byte-identical canonical text", async () => {
    const prompt = "Hướng dẫn lập sổ doanh thu S1a cho HKD";
    const fixedWriter = async () =>
      "Bạn cần lập sổ doanh thu theo mẫu quy định cho kỳ thuế hiện tại và lưu giữ đầy đủ chứng từ gốc.";

    const webRes = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_05_web",
        userText: prompt,
        surface: "web",
        hooks: { writer: fixedWriter },
      },
      repo,
    );

    const botRes = await handleAtumBotUpdate(
      {
        update_id: 501,
        message: {
          message_id: 5001,
          from: { id: 901200, is_bot: false },
          chat: { id: 901200, type: "private" },
          text: prompt,
        },
      },
      { repo, skipRemoteSend: true, hooks: { writer: fixedWriter } },
    );

    const specHandler = buildAtumSpecialistTurnHandler({
      repo,
      isEnabled: () => true,
      authenticate: () => true,
      hooks: { writer: fixedWriter },
    });
    const specHttpRes = await specHandler(
      new Request("http://localhost:3000/api/atum/turn", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Atum-Protocol-Version": "0",
        },
        body: JSON.stringify({
          profile: "atum.turn-memory/1",
          turn_id: "55555555-5555-4555-8555-555555555555",
          conversation_id: "66666666-6666-4666-8666-666666666666",
          subject: {
            subject_id: "ps_nobitax_p12_0001",
            installation_id: "33333333-3333-4333-8333-333333333333",
            locale: "vi",
            display_name: "Lan",
          },
          message: { text: prompt, attachments: [] },
          context: {
            channel: "atum",
            client: "desktop",
            memory: {
              state: "not_supplied",
              context_id: "77777777-7777-4777-8777-777777777777",
              entries: [],
            },
          },
        }),
      }),
    );
    const specBody = await specHttpRes.text();

    expect(webRes.kind).toBe("completed");
    expect(botRes.action).toBe("replied");
    if (webRes.kind === "completed" && botRes.text) {
      expect(botRes.text).toBe(webRes.text);
      // Extract final persisted text from specialist SSE terminal payload
      expect(specBody).toContain(JSON.stringify(webRes.text));
    }
  });

  it("F1.2-06: forced stage timeout commits honest fallback inside deadline and releases starter reservation (0 debit)", async () => {
    const start = Date.now();
    const res = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_06",
        userText: "Tính thuế phức tạp",
        surface: "web",
        hooks: {
          stageBudgets: {
            totalDeadlineMs: 120,
            commitReserveMs: 40,
            writerMs: 50,
            repairMs: 20,
            localizerMs: 20,
          },
          writer: async (_ctx, signal) =>
            new Promise<string>((_resolve, reject) => {
              const t = setTimeout(() => reject(new Error("too_late")), 5000);
              signal.addEventListener("abort", () => {
                clearTimeout(t);
                reject(new Error("aborted"));
              });
            }),
        },
      },
      repo,
    );
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(1000);
    expect(res.kind).toBe("completed");
    if (res.kind === "completed") {
      expect(res.outcome).toBe("fallback");
      expect(res.debited).toBe(false);
      expect(res.text).toBe(CHAT_COPY.honestFallbackVi);
    }
    expect(await repo.countActiveStarterReservations(accountId)).toBe(0);
  });

  it("F1.2-07: English turn with forced localizer failure returns English fallback (or refused if EN disabled), NEVER Vietnamese text", async () => {
    // Case A: English disabled by default -> refused cleanly in English
    const disabledRes = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_07_disabled",
        userText: "What is the 2026 HKD VAT rate?",
        surface: "web",
        locale: "en",
        hooks: { englishEnabled: false },
      },
      repo,
    );
    expect(disabledRes.kind).toBe("refused");
    if (disabledRes.kind === "refused") {
      expect(disabledRes.code).toBe("english_disabled");
      expect(disabledRes.message).toBe(CHAT_COPY.honestFallbackEn);
    }

    // Case B: English enabled, localizer leaks Vietnamese prose -> English no-charge fallback, zero Vietnamese!
    const leakRes = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "req_f1_2_07_leak",
        userText: "What is the 2026 HKD VAT rate?",
        surface: "web",
        locale: "en",
        hooks: {
          englishEnabled: true,
          localizer: async () =>
            "Theo quy định hiện hành, bạn cần kê khai thuế theo quý dựa trên doanh thu thực tế nhé.",
        },
      },
      repo,
    );
    expect(leakRes.kind).toBe("completed");
    if (leakRes.kind === "completed") {
      expect(leakRes.outcome).toBe("fallback");
      expect(leakRes.debited).toBe(false);
      expect(leakRes.text).toBe(CHAT_COPY.honestFallbackEn);
      expect(leakRes.text).not.toContain("quy định hiện hành");
    }
  });

  it("Atomic 5 starter messages reservation: allows 5 verified turns, refuses 6th, and commerce-free Bot omits prices", async () => {
    for (let i = 1; i <= DEFAULT_STARTER_MESSAGES; i += 1) {
      const r = await executePrivateVerifiedTurn(
        {
          accountId,
          requestKey: `starter_turn_${i}`,
          userText: `Câu hỏi thuế số ${i}`,
          surface: "web",
        },
        repo,
      );
      expect(r.kind).toBe("completed");
      if (r.kind === "completed") {
        expect(r.debited).toBe(true);
        expect(r.starterRemaining).toBe(DEFAULT_STARTER_MESSAGES - i);
      }
    }

    const sixthWeb = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "starter_turn_6_web",
        userText: "Câu hỏi thứ 6",
        surface: "web",
      },
      repo,
    );
    expect(sixthWeb.kind).toBe("refused");
    if (sixthWeb.kind === "refused") {
      expect(sixthWeb.code).toBe("starter_exhausted");
      expect(sixthWeb.starterRemaining).toBe(0);
    }

    // Bot surface must stay commerce-free when exhausted
    const sixthBot = await executePrivateVerifiedTurn(
      {
        accountId,
        requestKey: "starter_turn_6_bot",
        userText: "Câu hỏi thứ 6 trên Atum",
        surface: "atum_bot",
        atumLinkEpoch: 1,
      },
      repo,
    );
    expect(sixthBot.kind).toBe("refused");
    if (sixthBot.kind === "refused") {
      expect(sixthBot.code).toBe("starter_exhausted");
      expect(sixthBot.message).toBe(CHAT_COPY.commerceFreeReaderCard);
      expect(sixthBot.message).not.toContain("70.000đ");
    }
  });
});
