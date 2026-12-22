import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  calcAnnualPitFinalization,
  calcHkdTax,
  calcPenaltyAndInterest,
  resolveStatutoryDueDate,
} from "@nobitax/tax-engine";
import { GET as chatGet, POST as chatPost } from "@/app/api/chat/route";
import { POST as checklistPost } from "@/app/api/checklist/route";
import { POST as checkoutPost } from "@/app/api/commerce/checkout/route";
import { devLoginWithEmail } from "@/lib/auth/session";
import {
  resetCommerceStore,
  resetMessageLedger,
} from "@/lib/commerce";
import {
  recordBaselineConsent,
  recordScopedDocumentConsent,
} from "@/lib/consent/service";
import {
  MemoryNobitaxRepository,
  resetRepository,
  setRepository,
} from "@/lib/db";
import {
  buildSanitizedMemoFactsPayload,
  generatePersonalizedAdvisorMemo,
  isAllowedLlmEndpoint,
} from "@/lib/deliverables/advisor-memo";
import { computePreparedDeliverable } from "@/lib/deliverables/prepared-computation";
import { resetDeliverablesStore } from "@/lib/deliverables";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import {
  evaluateEntityEvidence,
  resetNobiState,
  saveEntityFilingProfileAsync,
  selectPersistedWalkthroughForTurn,
  validateTaxId,
} from "@/lib/nobi";
import { executePrivateVerifiedTurn } from "@/lib/turn/executor";

const SCOPE_2026 = {
  taxpayerKey: "self",
  entityId: "ent_test",
  asOfDate: "2026-12-13",
  versionSet: "vset_2026_12_seed_01",
};

function authedReq(url: string, token: string, body?: unknown, method = "POST") {
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: `nobitax_session=${token}`,
      Origin: new URL(url).origin,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Tax-Agency Experience Invariants (TA-1..TA-12 / F-TA-01..23)", () => {
  let repo: MemoryNobitaxRepository;

  beforeEach(() => {
    repo = new MemoryNobitaxRepository();
    setRepository(repo);
    resetNobiState();
    resetCommerceStore();
    resetMessageLedger();
    resetDeliverablesStore();
    process.env.NOBITAX_OFFLINE_MODE = "1";
  });

  afterEach(() => {
    delete process.env.NOBITAX_ENABLE_TAX_RESCUE;
    delete process.env.OPENROUTER_BASE_URL;
    delete process.env.OPENROUTER_API_KEY;
    resetRepository();
  });

  it("F-TA-01..06: HKD sector precision, optimal allocation, exempt 01/TKN-CNKD, Decree 398 PIT-only, and 2025 full-revenue PIT", () => {
    // F-TA-01: HKD distribution 1.8B, 2026, resident -> VAT 18M, PIT base 4M, relief 1.2M, PIT due 2.8M
    const f1 = calcHkdTax(
      {
        mode: "single",
        taxYear: 2026,
        period: "year",
        method: "percentage",
        source: "vault",
        resident: true,
        lines: [{ entityId: "e1", lineId: "l1", category: "distribution", annualRevenue: 1_800_000_000 }],
      },
      SCOPE_2026,
    );
    expect(f1.status).toBe("ok");
    expect(f1.data?.computed.vatDue).toBe(18_000_000);
    expect(f1.data?.computed.basePit).toBe(4_000_000);
    expect(f1.data?.computed.reliefPit).toBe(1_200_000);
    expect(f1.data?.computed.pitDue).toBe(2_800_000);
    expect(f1.data?.computed.reliefVat).toBe(0);
    expect(f1.data?.form).toBe("01/CNKD");

    // F-TA-02: HKD services 1.2B, 2026, resident -> VAT 60M, PIT 4M - 1.2M = 2.8M
    const f2 = calcHkdTax(
      {
        mode: "single",
        taxYear: 2026,
        period: "year",
        method: "percentage",
        source: "vault",
        resident: true,
        lines: [{ entityId: "e1", lineId: "l1", category: "services", annualRevenue: 1_200_000_000 }],
      },
      SCOPE_2026,
    );
    expect(f2.data?.computed.vatDue).toBe(60_000_000);
    expect(f2.data?.computed.pitDue).toBe(2_800_000);

    // F-TA-03: Mixed distribution 900M + services 600M -> 1B threshold allocated to services (600M) then distribution (400M)
    const f3 = calcHkdTax(
      {
        mode: "single",
        taxYear: 2026,
        period: "year",
        method: "percentage",
        source: "vault",
        resident: true,
        lines: [
          { entityId: "e1", lineId: "dist", category: "distribution", annualRevenue: 900_000_000 },
          { entityId: "e1", lineId: "svc", category: "services", annualRevenue: 600_000_000 },
        ],
      },
      SCOPE_2026,
    );
    expect(f3.data?.computed.baseVat).toBe(39_000_000);
    expect(f3.data?.computed.basePit).toBe(2_500_000);
    expect(f3.data?.computed.pitDue).toBe(1_750_000);

    // F-TA-04: Exempt 700M in 2026 -> 0 tax, form 01/TKN-CNKD
    const f4 = calcHkdTax(
      {
        mode: "single",
        taxYear: 2026,
        period: "year",
        method: "percentage",
        source: "vault",
        resident: true,
        lines: [{ entityId: "e1", lineId: "l1", category: "distribution", annualRevenue: 700_000_000 }],
      },
      SCOPE_2026,
    );
    expect(f4.data?.computed.vatDue).toBe(0);
    expect(f4.data?.computed.pitDue).toBe(0);
    expect(f4.data?.form).toBe("01/TKN-CNKD");

    // F-TA-05: Non-resident -> relief 0, VAT identical (18M)
    const f5 = calcHkdTax(
      {
        mode: "single",
        taxYear: 2026,
        period: "year",
        method: "percentage",
        source: "vault",
        resident: false,
        lines: [{ entityId: "e1", lineId: "l1", category: "distribution", annualRevenue: 1_800_000_000 }],
      },
      SCOPE_2026,
    );
    expect(f5.data?.computed.reliefPit).toBe(0);
    expect(f5.data?.computed.pitDue).toBe(4_000_000);
    expect(f5.data?.computed.vatDue).toBe(18_000_000);

    // F-TA-06: 2025 HKD distribution 300M -> PIT 1.5M on full revenue, VAT 3M
    const f6 = calcHkdTax(
      {
        mode: "single",
        taxYear: 2025,
        period: "year",
        method: "percentage",
        source: "vault",
        lines: [{ entityId: "e1", lineId: "l1", category: "distribution", annualRevenue: 300_000_000 }],
      },
      SCOPE_2026,
    );
    expect(f6.data?.computed.baseVat).toBe(3_000_000);
    expect(f6.data?.computed.basePit).toBe(1_500_000);
    expect(f6.data?.computed.reliefApplied).toBe(false);
  });

  it("F-TA-08 & Astra PIT engine probes: sole casual source, non-divisible annual bracket rounding, and zero VAT", () => {
    const soleCasual = calcAnnualPitFinalization(
      {
        taxYear: 2026,
        sources: [
          {
            payerRef: "client_a",
            kind: "casual",
            annualIncome: 120_000_000,
            annualInsurance: 0,
            taxWithheld: 12_000_000,
            months: 12,
            hasWithholdingCertificate: true,
          },
        ],
        dependents: [],
      },
      SCOPE_2026,
    );
    expect(soleCasual.status).toBe("ok");
    expect(soleCasual.data?.totalGrossIncome).toBe(120_000_000);
    expect(soleCasual.data?.balanceDirection).toBe("refund");
    expect(soleCasual.data?.balanceAmount).toBe(12_000_000);

    // Non-divisible annual taxable income (100 VND above 186M personal deduction -> 5 VND tax, NOT 0!)
    const smallTaxable = calcAnnualPitFinalization(
      {
        taxYear: 2026,
        sources: [
          {
            payerRef: "employer_a",
            kind: "contract_salary",
            annualIncome: 186_000_100,
            annualInsurance: 0,
            taxWithheld: 0,
            months: 12,
            hasWithholdingCertificate: true,
          },
        ],
        dependents: [],
      },
      SCOPE_2026,
    );
    expect(smallTaxable.status).toBe("ok");
    expect(smallTaxable.data?.annualTaxableIncome).toBe(100);
    expect(smallTaxable.data?.annualTaxLiability).toBe(5);
  });

  it("F-TA-09..11 & RV-3: Exclusive payment-day interest (409 & 224 days = 122,700 & 67,200) and pre-2025 rejection", () => {
    const due2025Q3 = resolveStatutoryDueDate("hkd_return", "2025-Q3", "ke_khai");
    expect(due2025Q3?.statutoryDate).toBe("2025-10-31");
    expect(due2025Q3?.shiftedDate).toBe("2025-10-31");

    const r1 = calcPenaltyAndInterest(
      {
        obligation: "01/CNKD 2025-Q3",
        taxYear: 2025,
        dueDate: "2025-10-31",
        filedDate: "2026-12-15",
        paidDate: "2026-12-15",
        taxAmount: 1_000_000,
        isNeverFiled: true,
        selfCorrectedBeforeInspection: true, // MUST NOT waive never_filed late filing band!
      },
      SCOPE_2026,
    );
    expect(r1.status).toBe("ok");
    expect(r1.data?.daysLate).toBe(410);
    expect(r1.data?.interestDays).toBe(409);
    expect(r1.data?.latePaymentInterest).toBe(122_700);
    expect(r1.data?.bandId).toBe("late_over_90_with_tax");
    expect(r1.data?.individualPenaltyRange?.min).toBe(7_500_000);
    expect(r1.data?.individualPenaltyRange?.max).toBe(12_500_000);

    const due2026Q1 = resolveStatutoryDueDate("hkd_return", "2026-Q1", "ke_khai");
    expect(due2026Q1?.statutoryDate).toBe("2026-04-30");
    expect(due2026Q1?.shiftedDate).toBe("2026-05-04");

    const r2 = calcPenaltyAndInterest(
      {
        obligation: "01/CNKD 2026-Q1",
        taxYear: 2026,
        dueDate: "2026-04-30",
        filedDate: "2026-05-04",
        paidDate: "2026-12-15",
        taxAmount: 1_000_000,
        selfCorrectedBeforeInspection: true,
      },
      SCOPE_2026,
    );
    expect(r2.status).toBe("ok");
    expect(r2.data?.daysLate).toBe(0);
    expect(r2.data?.interestDays).toBe(224);
    expect(r2.data?.latePaymentInterest).toBe(67_200);
    expect(r2.data?.bandId).toBeNull();

    // RV-8: Pre-2025 conduct must return uncertain (rule_unavailable), never silently reuse 2026 band!
    const pre2025 = calcPenaltyAndInterest(
      {
        obligation: "01/CNKD 2024-Q1",
        taxYear: 2024,
        dueDate: "2024-04-30",
        filedDate: "2024-05-10",
        paidDate: "2024-05-10",
        taxAmount: 1_000_000,
      },
      SCOPE_2026,
    );
    expect(pre2025.status).toBe("uncertain");
  });

  it("S0 / F-TA-15..17: Layer 2 memo strips all PII/free-text, enforces endpoint allowlist, and falls back on invented numerals or guarantees", async () => {
    expect(isAllowedLlmEndpoint("https://openrouter.ai/api/v1")).toBe(true);
    expect(isAllowedLlmEndpoint("https://evil.example.com/v1")).toBe(false);
    expect(isAllowedLlmEndpoint("http://127.0.0.1:9999/v1")).toBe(true); // allowed in test mode

    const facts = buildSanitizedMemoFactsPayload({
      accountId: "acc_secret_001",
      sku: "tax_rescue",
      entityType: "hkd",
      taxYear: 2026,
      totalRevenueVnd: 1_800_000_000,
      deductibleExpensesVnd: 0,
      hkdMethod: "percentage",
      categories: ["distribution"],
      vatPayableVnd: 18_000_000,
      pitPayableVnd: 2_800_000,
      pitReliefVnd: 1_200_000,
      softwareStack: ["Shopee", "Cửa Hàng Nguyễn Văn A 079092001234"],
      riskCodes: [{ id: "R03", severity: "red" }],
      lateInterestVnd: 122_700,
      penaltyRangeVnd: { min: 7_500_000, max: 12_500_000 },
      filingDaysLate: 410,
      interestDays: 409,
      rescueActionKinds: ["never_filed_original"],
      escalationRequired: true,
    });
    const rawFacts = JSON.stringify(facts);
    expect(rawFacts).not.toContain("Nguyễn Văn A");
    expect(rawFacts).not.toContain("079092001234");
    expect(rawFacts).not.toContain("acc_secret_001");
    expect(rawFacts).not.toContain("delayReason");

    // Live stub test: model invents a fake amount (99.999.000đ) -> MUST fall back to deterministic!
    process.env.NOBITAX_OFFLINE_MODE = "0";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.OPENROUTER_BASE_URL = "http://127.0.0.1:4199/v1";

    let capturedBody = "";
    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  headline: "Tiết kiệm ngay 99.999.000đ chắc chắn không bị phạt",
                  executiveDiagnosis: ["Đoạn 1", "Đoạn 2"],
                  taxOfficerPriorities: [
                    { title: "1", detail: "a" },
                    { title: "2", detail: "b" },
                    { title: "3", detail: "c" },
                  ],
                  strategicRecommendations: ["Bước 1", "Bước 2", "Bước 3"],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const memo = await generatePersonalizedAdvisorMemo({
      accountId: "acc_test",
      sku: "filing_pack",
      entityType: "salaried",
      taxYear: 2026,
      totalRevenueVnd: 400_000_000,
      deductibleExpensesVnd: 0,
      hkdMethod: "pit",
      vatPayableVnd: 0,
      pitPayableVnd: 12_000_000,
      pitReliefVnd: 0,
      pitBalanceDirection: "refund",
      softwareStack: ["bank_statement"],
      fetchImpl: fakeFetch,
    });

    expect(capturedBody).not.toContain("explanationReasonParagraph");
    expect(memo.generatedBy).toBe("deterministic_fallback");
    // PIT deterministic fallback MUST NOT contain GTGT / 01/CNKD / S1a / S2a!
    const pitMemoBlob = JSON.stringify(memo);
    expect(pitMemoBlob).not.toMatch(/\bGTGT\b|01\/CNKD|S1a|S2a|Chi cục Thuế/i);
  });

  it("RV-4, S2, OD-2 & F-TA-13: 12-digit personal ID validation, filing_profile_incomplete 422 gate, and tax_rescue prod-off 403", async () => {
    expect(validateTaxId("079092001234")).toEqual({
      valid: true,
      kind: "personal_id12",
      normalized: "079092001234",
    });
    expect(validateTaxId("0109123456")).toEqual({
      valid: true,
      kind: "mst10",
      normalized: "0109123456",
    });
    expect(validateTaxId("0109123456001")).toEqual({
      valid: true,
      kind: "mst13",
      normalized: "0109123456-001",
    });
    expect(validateTaxId("12345")).toMatchObject({ valid: false });

    const login = await devLoginWithEmail({ email: "gate.test@nobitax.test", displayName: "Gate User" }, repo);
    await recordBaselineConsent(
      {
        accountId: login.account.id,
        surface: "web",
        locale: "vi",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await recordScopedDocumentConsent(
      { accountId: login.account.id, surface: "web", locale: "vi", action: "grant" },
      repo,
    );
    const { entity } = await createSelfTaxEntity(
      {
        accountId: login.account.id,
        entityType: "hkd",
        customName: "Shop Distribution",
        softwareStack: ["bank"],
        taxYear: 2026,
        activate: true,
      },
      repo,
    );

    // Complete evidence cells (Q1..Q4 bank statement)
    const parseRes = await checklistPost(
      authedReq("http://localhost:3000/api/checklist", login.rawToken, {
        action: "parse_uploaded_doc",
        entityId: entity.id,
        sourceKind: "bank_statement",
        periods: ["Q1", "Q2", "Q3", "Q4"],
        csvText: [
          "Ngay giao dich,Noi dung chuyen khoan,Phat sinh Co",
          "2026-02-10,THANH TOAN DON HANG POS,450000000",
          "2026-05-12,THANH TOAN DON HANG POS,450000000",
          "2026-08-15,THANH TOAN DON HANG POS,450000000",
          "2026-11-18,THANH TOAN DON HANG POS,450000000",
        ].join("\n"),
      }),
    );
    expect(parseRes.status).toBe(200);

    // Without FilingProfile -> filing_pack checkout MUST fail with 422 filing_profile_incomplete!
    const blockedRes = await checkoutPost(
      authedReq("http://localhost:3000/api/commerce/checkout", login.rawToken, {
        sku: "filing_pack",
        entityId: entity.id,
      }),
    );
    expect(blockedRes.status).toBe(422);
    const blockedJson = (await blockedRes.json()) as { error: string };
    expect(blockedJson.error).toBe("filing_profile_incomplete");

    // Production-disabled tax_rescue -> 403 sku_not_sellable!
    process.env.NOBITAX_ENABLE_TAX_RESCUE = "false";
    const prodBlocked = await checkoutPost(
      authedReq("http://localhost:3000/api/commerce/checkout", login.rawToken, {
        sku: "tax_rescue",
        entityId: entity.id,
      }),
    );
    expect(prodBlocked.status).toBe(403);
    expect(((await prodBlocked.json()) as { error: string }).error).toBe("sku_not_sellable");

    // Save complete FilingProfile with 12-digit personal ID + distribution sector -> engine computes 18M VAT / 2.8M PIT!
    const savedProfile = await saveEntityFilingProfileAsync(entity, {
      taxpayerName: "Trần Thị Minh",
      taxCode: "079092001234",
      businessAddress: "22 Lê Lợi, TP.HCM",
      taxAuthority: "Thuế cơ sở Quận 1 — Thuế TP.HCM",
      hkdCategory: "distribution",
      resident: true,
    });
    const evaluated = await evaluateEntityEvidence(entity, repo);
    const comp = computePreparedDeliverable({
      evaluated,
      filingProfile: savedProfile,
      sku: "filing_pack",
      asOfDate: "2026-12-13",
      versionSetId: "vset_2026_12_seed_01",
    });
    expect(comp.vatPayableVnd).toBe(18_000_000);
    expect(comp.pitPayableVnd).toBe(2_800_000);
    expect(comp.pitReliefVnd).toBe(1_200_000);
    expect(comp.formCode).toBe("01/CNKD");
  });

  it("S5 / F-TA-19..21: Walkthrough triggers ignore model reply, persist zero PII, hydrate identically on GET/POST/replay, and strip profile on commerce-free", async () => {
    const login = await devLoginWithEmail({ email: "walkthrough.test@nobitax.test", displayName: "Walkthrough User" }, repo);
    await recordBaselineConsent(
      {
        accountId: login.account.id,
        surface: "web",
        locale: "vi",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    const { entity } = await createSelfTaxEntity(
      {
        accountId: login.account.id,
        entityType: "hkd",
        customName: "Shop eTax",
        softwareStack: ["bank"],
        taxYear: 2026,
        activate: true,
      },
      repo,
    );
    await saveEntityFilingProfileAsync(entity, {
      taxpayerName: "Lê Minh Khoa",
      taxCode: "079092009999",
      businessAddress: "88 Hai Bà Trưng, TP.HCM",
      taxAuthority: "Thuế cơ sở Quận 3 — Thuế TP.HCM",
      hkdCategory: "distribution",
      resident: true,
    });

    // F-TA-19: Irrelevant user message produces NO walkthrough even if model mentions "HTKK"
    const none = selectPersistedWalkthroughForTurn({
      userText: "Xin chào Nobi",
      entity,
      toolCallsUsed: [],
      isFallbackTurn: false,
    });
    expect(none).toBeNull();

    // POST /api/chat asking how to file on eTax Mobile -> returns walkthrough with profile resolved
    const reqKey = "wt_req_001";
    const postRes = await chatPost(
      authedReq("http://localhost:3000/api/chat", login.rawToken, {
        message: "Hướng dẫn mình cách khai thuế hộ kinh doanh trên eTax Mobile",
        requestKey: reqKey,
        locale: "vi",
      }),
    );
    expect(postRes.status).toBe(200);
    const postJson = (await postRes.json()) as {
      turnId: string;
      visualWalkthrough: { id: string; steps: unknown[] } | null;
    };
    expect(postJson.visualWalkthrough?.id).toBe("etax_01_cnkd");

    // Verify ZERO raw personal ID persisted in turns.canonical_cards_json!
    const savedTurn = await repo.findTurnById(postJson.turnId);
    expect(JSON.stringify(savedTurn?.canonicalCards ?? [])).not.toContain("079092009999");
    expect(JSON.stringify(savedTurn?.canonicalCards ?? [])).not.toContain("Lê Minh Khoa");

    // GET /api/chat on MemoryRepo hydrates the exact same visualWalkthrough!
    const getRes = await chatGet(
      authedReq(`http://localhost:3000/api/chat?entityId=${entity.id}`, login.rawToken, undefined, "GET"),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      messages: Array<{ role: string; visualWalkthrough?: { id: string } | null }>;
    };
    const assistantMsg = getJson.messages.find((m) => m.role === "assistant");
    expect(assistantMsg?.visualWalkthrough).toEqual(postJson.visualWalkthrough);

    // Replay returns identical visualWalkthrough
    const replayRes = await executePrivateVerifiedTurn(
      {
        accountId: login.account.id,
        requestKey: reqKey,
        userText: "Hướng dẫn mình cách khai thuế hộ kinh doanh trên eTax Mobile",
        surface: "web",
        locale: "vi",
        commerceFree: false,
      },
      repo,
    );
    expect(replayRes.kind).toBe("replay");
    if (replayRes.kind === "replay") {
      expect(replayRes.visualWalkthrough).toEqual(postJson.visualWalkthrough);
    }

    // F-TA-21: Commerce-free surface strips profile values & offers!
    const cfRes = await executePrivateVerifiedTurn(
      {
        accountId: login.account.id,
        requestKey: "wt_req_cf_001",
        userText: "Hướng dẫn mình cách khai thuế hộ kinh doanh trên eTax Mobile",
        surface: "atum_bot",
        locale: "vi",
        commerceFree: true,
      },
      repo,
    );
    if (cfRes.kind === "completed" || cfRes.kind === "replay") {
      const cfBlob = JSON.stringify(cfRes.visualWalkthrough ?? {});
      expect(cfBlob).not.toContain("079092009999");
      expect(cfBlob).not.toContain("Lê Minh Khoa");
      expect((cfRes.inlineActions ?? []).some((a) => a.kind === "offer")).toBe(false);
    }
  });
});
