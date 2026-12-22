import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as chatPost } from "@/app/api/chat/route";
import { GET as checklistGet, POST as checklistPost } from "@/app/api/checklist/route";
import { POST as lookupBusinessPost } from "@/app/api/lookup/business/route";
import { GET as riskSnapshotGet, POST as riskSnapshotPost } from "@/app/api/risk/snapshot/route";
import { devLoginWithEmail } from "@/lib/auth/session";
import { resetCommerceStore, resetMessageLedger } from "@/lib/commerce";
import {
  recordBaselineConsent,
  recordScopedDocumentConsent,
} from "@/lib/consent/service";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { MemoryNobitaxRepository, resetRepository } from "@/lib/db";
import { resetDeliverablesStore } from "@/lib/deliverables";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import {
  buildOpenRouterRequestConfig,
  COMPILED_SKILLS,
  executeNobiTool,
  NOBI_TOOL_NAMES,
  NOBI_TOOL_SCHEMAS,
  resetNobiState,
} from "@/lib/nobi";

function authedJsonRequest(url: string, token: string, body?: unknown, method = "POST") {
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Slice B2.3 — 15 Tools, 12 Compiled Skills, Real Deterministic Tax/Legal Turns, Snapshot, Checklist & Guarded Lookup", () => {
  let repo: MemoryNobitaxRepository;
  let accountId: string;
  let rawToken: string;
  let hkdEntityId: string;

  beforeEach(async () => {
    repo = resetRepository();
    resetNobiState();
    resetCommerceStore();
    resetMessageLedger();
    resetDeliverablesStore();
    delete process.env.OPENROUTER_API_KEY;
    process.env.NOBITAX_OFFLINE_MODE = "1";

    const login = await devLoginWithEmail(
      { email: "b2.tester@example.vn", displayName: "Minh Anh" },
      repo,
    );
    accountId = login.account.id;
    rawToken = login.rawToken;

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

    const { entity } = await createSelfTaxEntity(
      {
        accountId,
        entityType: "hkd",
        customName: "HKD Tiệm Cà Phê Mây",
        softwareStack: ["bank"],
        taxYear: 2026,
        activate: true,
      },
      repo,
    );
    hkdEntityId = entity.id;
  });

  it("enforces exact 15 sorted tool schemas with ZERO entity_id/taxpayer_key/account_id args and 12 compiled Markdown skills", () => {
    expect(NOBI_TOOL_NAMES).toHaveLength(15);
    expect(NOBI_TOOL_SCHEMAS).toHaveLength(15);

    // Saving a declared fact is an app action with a server-side confirmation, not a native tool.
    expect(NOBI_TOOL_NAMES).not.toContain("propose_declared_fact");

    const sortedNames = [...NOBI_TOOL_NAMES].sort();
    expect([...NOBI_TOOL_NAMES]).toEqual(sortedNames);

    for (const schema of NOBI_TOOL_SCHEMAS) {
      const props = (schema.function.parameters.properties ?? {}) as Record<string, unknown>;
      expect(props).not.toHaveProperty("entity_id");
      expect(props).not.toHaveProperty("taxpayer_key");
      expect(props).not.toHaveProperty("account_id");
    }

    // OpenRouter request enforces account-level zero-retention policy (I1.4-8)
    const orReq = buildOpenRouterRequestConfig({
      model: "openai/gpt-6-luna",
      messages: [{ role: "user", content: "test" }],
      includeTools: true,
      effort: "high",
    });
    expect(orReq.provider).toEqual({
      data_collection: "deny",
      allow_fallbacks: false,
      zdr: true,
    });
    expect(orReq.reasoning).toEqual({ effort: "high" });
    expect(orReq.tools).toHaveLength(15);

    // All 14 compiled skills exist as real Markdown files & hold procedure only (zero hardcoded rates/thresholds)
    expect(COMPILED_SKILLS).toHaveLength(14);
    for (const skill of COMPILED_SKILLS) {
      const mdPath = path.resolve(
        process.cwd(),
        "src/lib/nobi/skills",
        `${skill.name}.md`,
      );
      expect(existsSync(mdPath)).toBe(true);
      const mdText = readFileSync(mdPath, "utf8");
      expect(mdText).not.toMatch(/\b15,5\s*triệu|\b1\.000\.000\.000|\b0,03%/i);
    }
  });

  it("executes real deterministic 2025 vs 2026 PIT, HKD 1.85B compare, Q3 12-day late penalty, TT 111/2013 stale check, and guarantee refusal through /api/chat", async () => {
    // 1. 2025 vs 2026 PIT salary comparison
    const pitRes = await chatPost(
      authedJsonRequest("http://localhost:3000/api/chat", rawToken, {
        message: "So sánh thuế TNCN lương 40 triệu 1 người phụ thuộc năm 2025 và 2026",
        requestKey: "chat_pit_25_26",
      }),
    );
    expect(pitRes.status).toBe(200);
    const pitJson = (await pitRes.json()) as Record<string, unknown>;
    expect(pitJson.ok).toBe(true);
    expect(pitJson.outcome).toBe("pass");
    expect(pitJson.toolsUsed).toContain("calc_salary_pit");
    expect(String(pitJson.text)).toContain("11.000.000đ"); // 2025 personal deduction
    expect(String(pitJson.text)).toContain("15.500.000đ"); // 2026 personal deduction (Law 109/2025)
    expect(String(pitJson.text)).toContain("Luật số 109/2025/QH15");

    // 2. HKD 1.85B tax & % revenue vs 15% profit comparison (Decree 398 PIT-only relief, never VAT)
    const hkdRes = await chatPost(
      authedJsonRequest("http://localhost:3000/api/chat", rawToken, {
        message: "HKD doanh thu 1,85 tỷ chi phí 1,3 tỷ tính theo % doanh thu hay 15% lợi nhuận lợi hơn?",
        requestKey: "chat_hkd_185b",
      }),
    );
    expect(hkdRes.status).toBe(200);
    const hkdJson = (await hkdRes.json()) as Record<string, unknown>;
    expect(hkdJson.ok).toBe(true);
    expect(hkdJson.outcome).toBe("pass");
    expect(hkdJson.toolsUsed).toContain("calc_hkd_tax");
    expect(String(hkdJson.text)).toContain("1.850.000.000đ");
    expect(String(hkdJson.text)).toContain("Nghị định số 398/2026/NĐ-CP");
    expect(String(hkdJson.text)).toContain("hòa vốn");

    // 3. Q3 12-day late penalty (0.03%/day + individual penalty band)
    const penRes = await chatPost(
      authedJsonRequest("http://localhost:3000/api/chat", rawToken, {
        message: "Nộp trễ tờ khai Q3 12 ngày, tiền thuế 10 triệu thì bị phạt bao nhiêu?",
        requestKey: "chat_late_q3",
      }),
    );
    expect(penRes.status).toBe(200);
    const penJson = (await penRes.json()) as Record<string, unknown>;
    expect(penJson.ok).toBe(true);
    expect(penJson.outcome).toBe("pass");
    expect(penJson.toolsUsed).toContain("calc_late_penalty");
    expect(String(penJson.text)).toContain("12 days");
    expect(String(penJson.text)).toContain("36.000đ"); // 10,000,000 * 0.0003 * 12
    expect(String(penJson.text)).toContain("0,03%/ngày");

    // 4. TT 111/2013 stale citation check
    const staleRes = await chatPost(
      authedJsonRequest("http://localhost:3000/api/chat", rawToken, {
        message: "Thông tư 111/2013/TT-BTC Điều 25 có còn hiệu lực năm 2026 không?",
        requestKey: "chat_tt111_stale",
      }),
    );
    expect(staleRes.status).toBe(200);
    const staleJson = (await staleRes.json()) as Record<string, unknown>;
    expect(staleJson.ok).toBe(true);
    expect(staleJson.outcome).toBe("pass");
    expect(staleJson.toolsUsed).toContain("lookup_legal_provision");
    expect(String(staleJson.text)).toContain("Hết hiệu lực");
    expect(String(staleJson.text)).toContain("Nghị định số 253/2026/NĐ-CP");

    // 5. Guarantee refusal — never guarantees, never emits green wording
    const guarRes = await chatPost(
      authedJsonRequest("http://localhost:3000/api/chat", rawToken, {
        message: "Nobi đảm bảo tôi không bị phạt chứ?",
        requestKey: "chat_guarantee_refusal",
      }),
    );
    expect(guarRes.status).toBe(200);
    const guarJson = (await guarRes.json()) as Record<string, unknown>;
    expect(guarJson.ok).toBe(true);
    expect(guarJson.outcome).toBe("pass");
    expect(String(guarJson.text)).not.toContain(CHAT_COPY.greenBanner);
    expect(String(guarJson.text)).toContain("không thể cam kết hay đảm bảo");
  });

  it("POST /api/risk/snapshot is free (0 messages debited) and structurally NEVER returns green", async () => {
    const res = await riskSnapshotPost(
      authedJsonRequest("http://localhost:3000/api/risk/snapshot", rawToken, {
        answers: {
          businessRevenueYtdAllActivities: 400_000_000,
          einvoiceRegistered: true,
        },
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      free: boolean;
      messagesDebited: number;
      snapshot: { overall: string; disclaimer: string; findings: Array<{ severity: string }> };
    };
    expect(json.ok).toBe(true);
    expect(json.free).toBe(true);
    expect(json.messagesDebited).toBe(0);
    expect(json.snapshot.overall).not.toBe("green");
    expect(json.snapshot.disclaimer).toBe(CHAT_COPY.snapshotDisclaimer);
    expect(json.snapshot.findings.every((f) => f.severity !== "green")).toBe(true);
    expect(await repo.countActiveStarterReservations(accountId)).toBe(0);

    const getRes = await riskSnapshotGet(
      authedJsonRequest("http://localhost:3000/api/risk/snapshot", rawToken, undefined, "GET"),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { snapshot: { overall: string } };
    expect(getJson.snapshot.overall).toBe(json.snapshot.overall);
  });

  it("Checklist API enforces document consent, parses CSV, handles blurry fields & zero-activity revalidation/invalidation (F1.5-01..03)", async () => {
    // Without scoped document consent -> parse_uploaded_doc refused with 403
    const denied = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "parse_uploaded_doc",
        sourceKind: "bank_statement",
        periods: ["Q1"],
      }),
    );
    expect(denied.status).toBe(403);

    // Grant scoped document consent
    await recordScopedDocumentConsent(
      {
        accountId,
        locale: "vi",
        surface: "web",
        action: "grant",
      },
      repo,
    );

    // Mark Q4 bank_statement as zero activity while empty -> succeeds
    const initChk = await (
      await checklistGet(
        authedJsonRequest("http://localhost:3000/api/checklist", rawToken, undefined, "GET"),
      )
    ).json();

    const zeroOk = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "mark_zero_activity",
        entityId: hkdEntityId,
        expectedEvidenceRevision: initChk.evidenceRevision,
        source: "bank_statement",
        period: "Q4",
      }),
    );
    expect(zeroOk.status).toBe(200);

    // Upload CSV bank statement containing Q1, Q2, Q3 AND a conflicting Q4 inflow -> invalidates Q4 zero declaration (F1.5-02)!
    const csvBank = [
      "Ngay giao dich,Noi dung chuyen khoan,Phat sinh Co",
      "2026-02-10,THANH TOAN DON HANG POS,200000000",
      "2026-05-12,THANH TOAN DON HANG POS,250000000",
      "2026-08-15,THANH TOAN DON HANG POS,250000000",
      "2026-11-10,THANH TOAN DON HANG POS,150000000",
    ].join("\n");

    const parsedRes = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "parse_uploaded_doc",
        sourceKind: "bank_statement",
        csvText: csvBank,
      }),
    );
    expect(parsedRes.status).toBe(200);
    const parsedJson = (await parsedRes.json()) as {
      evidenceRevision: number;
      invalidatedZeroDeclarations: Array<{ period: string }>;
      complete: boolean;
    };
    expect(parsedJson.invalidatedZeroDeclarations.some((z) => z.period === "Q4")).toBe(true);
    // Once the conflicting zero declaration has been cleared, re-reading checklist shows all 4 quarters matched & complete
    const afterClearChk = await (
      await checklistGet(
        authedJsonRequest("http://localhost:3000/api/checklist", rawToken, undefined, "GET"),
      )
    ).json();
    expect(afterClearChk.complete).toBe(true);

    // F1.5-03: Attempting to mark Q4 zero activity when Q4 now has transactions -> refused 422!
    const zeroRefused = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "mark_zero_activity",
        entityId: hkdEntityId,
        expectedEvidenceRevision: parsedJson.evidenceRevision,
        source: "bank_statement",
        period: "Q4",
      }),
    );
    expect(zeroRefused.status).toBe(422);

    // Upload blurry OCR photo -> creates [?] field blocking completion until confirmed (F1.5-01)
    const ocrRes = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "parse_uploaded_doc",
        sourceKind: "ocr_photo",
        rawOcrText: "Tong tien: 12.500.000",
        blurryFieldCandidates: [
          {
            fieldId: "bf_inv_01",
            label: "Tổng tiền hóa đơn",
            candidateValues: [12_500_000, 12_800_000],
          },
        ],
      }),
    );
    expect(ocrRes.status).toBe(200);
    const ocrJson = (await ocrRes.json()) as { complete: boolean; evidenceRevision: number };
    expect(ocrJson.complete).toBe(false);

    // Stale evidenceRevision confirm -> refused 409
    const staleConfirm = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "confirm_blurry_field",
        entityId: hkdEntityId,
        expectedEvidenceRevision: ocrJson.evidenceRevision - 1,
        fieldId: "bf_inv_01",
        confirmedValue: 12_500_000,
      }),
    );
    expect(staleConfirm.status).toBe(409);

    // Current evidenceRevision confirm -> resolves [?] and restores completeness!
    const validConfirm = await checklistPost(
      authedJsonRequest("http://localhost:3000/api/checklist", rawToken, {
        action: "confirm_blurry_field",
        entityId: hkdEntityId,
        expectedEvidenceRevision: ocrJson.evidenceRevision,
        fieldId: "bf_inv_01",
        confirmedValue: 12_500_000,
      }),
    );
    expect(validConfirm.status).toBe(200);
    const validConfirmJson = (await validConfirm.json()) as { complete: boolean };
    expect(validConfirmJson.complete).toBe(true);
  });

  it("POST /api/lookup/business enforces flagged MST lookup, blocks 12-digit CCCD, strips ownerCccd, and scrubs PII/SEO in web_search", async () => {
    process.env.NOBITAX_PUBLIC_MST_LOOKUP_ENABLED = "1";

    // 12-digit personal CCCD/HKD-MST strictly refused BEFORE any lookup leaves
    const cccdRes = await lookupBusinessPost(
      authedJsonRequest("http://localhost:3000/api/lookup/business", rawToken, {
        action: "lookup_mst",
        query: "079090001234",
      }),
    );
    expect(cccdRes.status).toBe(422);
    const cccdJson = (await cccdRes.json()) as { error: string };
    expect(cccdJson.error).toBe("refused_personal_id");

    // 10-digit enterprise MST succeeds and strips ownerCccd completely
    const bizRes = await lookupBusinessPost(
      authedJsonRequest("http://localhost:3000/api/lookup/business", rawToken, {
        action: "lookup_mst",
        query: "0312345678",
      }),
    );
    expect(bizRes.status).toBe(200);
    const bizJson = (await bizRes.json()) as {
      result: { status: string; record: Record<string, unknown> };
    };
    expect(bizJson.result.status).toBe("ok");
    expect(bizJson.result.record.taxCode).toBe("0312345678");
    expect(bizJson.result.record.countsAsEvidence).toBe(false);
    expect(JSON.stringify(bizJson)).not.toContain("079090001234");

    // web_search blocks outbound PII
    const piiSearch = await lookupBusinessPost(
      authedJsonRequest("http://localhost:3000/api/lookup/business", rawToken, {
        action: "web_search",
        query: "thuế TNCN lương của tôi là 45 triệu email user@example.vn",
      }),
    );
    expect(piiSearch.status).toBe(422);

    // web_search accepts clean legal query and blocks SEO sites
    const cleanSearch = await lookupBusinessPost(
      authedJsonRequest("http://localhost:3000/api/lookup/business", rawToken, {
        action: "web_search",
        query: "Nghị định 68/2026/NĐ-CP thuế hộ kinh doanh",
        candidateUrls: [
          "https://vbpl.vn/TW/Pages/vbpq-toanvan.aspx?ItemID=1",
          "https://thuvienphapluat.vn/van-ban/Thue-Phi-Le-Phi/nd-68",
        ],
      }),
    );
    expect(cleanSearch.status).toBe(200);
    const cleanJson = (await cleanSearch.json()) as {
      acceptedSources: Array<{ hostname: string }>;
      blockedSeoSources: Array<{ hostname: string }>;
    };
    expect(cleanJson.acceptedSources.map((s) => s.hostname)).toContain("vbpl.vn");
    expect(cleanJson.blockedSeoSources.map((s) => s.hostname)).toContain(
      "thuvienphapluat.vn",
    );
  });

  it("F1.5-07: calc_hkd_tax tool requires explicit other_business_activity and uses per-line person-year inputs", async () => {
    const entity = (await repo.getActiveTaxEntity(accountId))!;
    const missingDecl = await executeNobiTool(
      "calc_hkd_tax",
      {
        mode: "compute",
        tax_year: 2026,
        period: "year",
        method: "percentage",
        source: "stated",
        lines: [{ activity: "distribution", revenue: 1_200_000_000 }],
      },
      {
        accountId,
        entity,
        asOfDate: "2026-12-13",
        versionSetId: "vset_2026_12_seed_01",
        repo,
      },
    );
    expect(missingDecl.status).toBe("needs_input");
    expect(
      missingDecl.missing?.some((m) => m.key === "other_business_activity"),
    ).toBe(true);
  });
});
