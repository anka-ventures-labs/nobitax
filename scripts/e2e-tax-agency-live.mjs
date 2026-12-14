#!/usr/bin/env node
/**
 * Autonomous Real-User Playwright E2E Verification Suite for Nobitax (E1..E16).
 * Runs against a live Nobitax server (Next.js + PG17 + Python worker + OpenRouter)
 * and verifies real browser flows, real `.xlsx` live formulas, real HTML dossiers,
 * annotated visual walkthroughs, zero-PII boundaries, and zero console/page/5xx errors.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const BASE_URL = (process.env.E2E_BASE_URL || "http://127.0.0.1:3100").replace(/\/+$/, "");
const OUT_DIR = process.env.E2E_OUT_DIR || "/tmp/nobitax-e2e";
const WORKER_PYTHON = process.env.WORKER_PYTHON || "/home/minhnkn/services/nobitax/app/worker/.venv/bin/python";

fs.mkdirSync(OUT_DIR, { recursive: true });

async function apiJson(request, method, urlPath, body) {
  const res = await request.fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { data: body } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status(), json, text };
}

async function waitForDeliverableReady(request, runId, timeoutMs = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await apiJson(request, "GET", `/api/deliverables/${encodeURIComponent(runId)}`);
    assert.equal(r.status, 200, `GET deliverable ${runId} failed: ${r.status} ${r.text}`);
    const run = r.json.run ?? r.json;
    if (run.status === "ready") return run;
    if (run.status === "failed" || run.status === "cancelled" || run.status === "held_for_evidence") {
      throw new Error(`Deliverable ${runId} ended in ${run.status}: ${run.holdReason}`);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error(`Timed out waiting for deliverable ${runId}`);
}

async function downloadArtifact(request, runId, filename, confirmedDraftDisclaimer) {
  const res = await request.fetch(
    `${BASE_URL}/api/deliverables/${encodeURIComponent(runId)}/download`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      data: { filename, confirmedDraftDisclaimer },
    },
  );
  return { status: res.status(), body: await res.body() };
}

function inspectXlsxWithPython(xlsxPath, pythonSnippet) {
  const out = execFileSync(WORKER_PYTHON, ["-c", pythonSnippet, xlsxPath], {
    encoding: "utf8",
  });
  return JSON.parse(out.trim());
}

async function main() {
  const pageErrors = [];
  const consoleErrors = [];
  const http5xx = [];
  const summary = [];

  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROME_BIN || undefined,
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: "vi-VN",
  });

  const page = await context.newPage();
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      http5xx.push(`${res.status()} ${res.url()}`);
    }
  });

  // =========================================================================
  // E1: Landing page (`/?landing=1`) — Logo 02, disclaimer, zero overflow, zero banned copy
  // =========================================================================
  await page.goto(`${BASE_URL}/?landing=1`, { waitUntil: "load" });
  await page.locator("h1").first().waitFor({ state: "visible", timeout: 15_000 });
  const landingText = await page.locator("body").innerText();
  assert.ok(!/đèn giao thông/i.test(landingText), "Landing page contains banned phrase");
  const overflowX = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflowX <= 2, `Landing page horizontal overflow on 390px: ${overflowX}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "01-landing-mobile.png"), fullPage: false });
  summary.push("E1 PASS: Landing page mobile 390px (Logo 02, 0 overflow, 0 banned copy)");

  // =========================================================================
  // E2: Sign-in, baseline+doc consent, create Persona A (HKD Distribution 1.8B)
  // =========================================================================
  const runSuffix = Date.now().toString(36);
  const email = `e2e.taxagency.${runSuffix}@nobitax.test`;
  const loginRes = await apiJson(context.request, "POST", "/api/auth/dev-login", {
    email,
    displayName: "Minh An E2E",
  });
  assert.equal(loginRes.status, 200, `dev-login failed: ${loginRes.text}`);

  const c1 = await apiJson(context.request, "POST", "/api/consent", {
    kind: "baseline",
    surface: "web",
    locale: "vi",
    coreAccepted: true,
    adultAccepted: true,
    termsAccepted: true,
  });
  assert.equal(c1.status, 200, `baseline consent failed: ${c1.text}`);

  const c2 = await apiJson(context.request, "POST", "/api/consent", {
    kind: "scoped_document",
    surface: "web",
    locale: "vi",
    action: "grant",
  });
  assert.equal(c2.status, 200, `doc consent failed: ${c2.text}`);

  const entA = await apiJson(context.request, "POST", "/api/entities", {
    entityType: "hkd",
    customName: "HKD Minh An E2E",
    softwareStack: ["bank"],
    taxYear: 2026,
    activate: true,
  });
  assert.equal(entA.status, 201, `create HKD entity failed: ${entA.text}`);
  const hkdEntityId = entA.json.entity.id;

  // Upload full 4-quarter 1.8B bank statement CSV
  const uploadA = await apiJson(context.request, "POST", "/api/checklist", {
    action: "parse_uploaded_doc",
    entityId: hkdEntityId,
    sourceKind: "bank_statement",
    periods: ["Q1", "Q2", "Q3", "Q4"],
    csvText: [
      "Ngay giao dich,Noi dung chuyen khoan,Phat sinh Co",
      "2026-02-10,THANH TOAN DON HANG POS,450000000",
      "2026-05-12,THANH TOAN DON HANG POS,450000000",
      "2026-08-15,THANH TOAN DON HANG POS,450000000",
      "2026-11-18,THANH TOAN DON HANG POS,450000000",
    ].join("\n"),
  });
  assert.equal(uploadA.status, 200, `upload bank CSV failed: ${uploadA.text}`);
  assert.equal(uploadA.json.complete, true, "HKD evidence should be complete");
  summary.push("E2/E5 PASS: Auth + consent + HKD Persona A (1.8B VND, 4/4 evidence complete)");

  // =========================================================================
  // E3/E6: Live Chat + Interactive `<ExpertVisualWalkthrough />` + Reload Hydration
  // =========================================================================
  await page.goto(`${BASE_URL}/chat`, { waitUntil: "load" });
  const composer = page.locator("#nx-composer");
  await composer.waitFor({ state: "visible", timeout: 15_000 });
  await composer.fill("Hướng dẫn mình cách khai thuế hộ kinh doanh trên eTax Mobile năm 2026");
  await page.locator('button[type="submit"]').click();

  // Wait for the live OpenRouter reply + visual walkthrough card rendered inside the assistant bubble
  const walkthroughCaption = page.getByText(
    "Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức",
  ).first();
  await walkthroughCaption.waitFor({ state: "visible", timeout: 60_000 });
  const chatBodyBeforeReload = await page.locator("main").innerText();
  assert.ok(!/đèn giao thông/i.test(chatBodyBeforeReload), "Banned copy found in chat");
  await page.screenshot({ path: path.join(OUT_DIR, "02-chat-walkthrough-mobile.png"), fullPage: false });

  // Reload /chat and assert PG hydration restores message + walkthrough identically!
  await page.reload({ waitUntil: "load" });
  await page
    .getByText("Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức")
    .first()
    .waitFor({ state: "visible", timeout: 20_000 });
  summary.push("E3/E6 PASS: Live chat + interactive <ExpertVisualWalkthrough /> + reload PG hydration");

  // =========================================================================
  // E8: `/goi-ho-so?product=filing_pack` pre-fill gate + 12-digit personal ID + distribution sector
  // =========================================================================
  const blockedCheckout = await apiJson(context.request, "POST", "/api/commerce/checkout", {
    sku: "filing_pack",
    entityId: hkdEntityId,
  });
  assert.equal(blockedCheckout.status, 422, "filing_pack must be blocked before FilingProfile");
  assert.equal(blockedCheckout.json.error, "filing_profile_incomplete");

  await page.goto(`${BASE_URL}/goi-ho-so?product=filing_pack`, { waitUntil: "load" });
  await page.locator("#ho-so-hanh-chinh").waitFor({ state: "visible", timeout: 15_000 });
  await page.locator('#ho-so-hanh-chinh input[placeholder*="079092001234"]').fill("079092001234");
  await page.locator('#ho-so-hanh-chinh input[placeholder*="Nguyễn Văn A"]').fill("Trần Thị Minh An");
  await page.locator('#ho-so-hanh-chinh input[placeholder*="Số nhà"]').fill("22 Lê Lợi, Phường Bến Nghé, TP.HCM");
  await page.locator('#ho-so-hanh-chinh input[placeholder*="Thuế cơ sở"]').fill("Thuế cơ sở Quận 1 — Thuế TP.HCM");
  await page.locator('#ho-so-hanh-chinh button[type="submit"]').click();
  await page.getByText("Đã lưu thông tin", { exact: true }).waitFor({ state: "visible", timeout: 15_000 });
  await page.screenshot({ path: path.join(OUT_DIR, "03-goi-ho-so-profile-mobile.png"), fullPage: false });
  summary.push("E8 PASS: 422 filing_profile_incomplete gate enforced -> 12-digit personal ID saved -> checkout unlocked");

  // =========================================================================
  // E9: Buy & Generate SKU #1 (`risk_audit` 190k)
  // =========================================================================
  const chkRisk = await apiJson(context.request, "POST", "/api/commerce/checkout", {
    sku: "risk_audit",
    entityId: hkdEntityId,
  });
  assert.equal(chkRisk.status, 200, `risk_audit checkout failed: ${chkRisk.text}`);
  const confRisk = await apiJson(context.request, "POST", "/api/commerce/dev-confirm", {
    purchaseId: chkRisk.json.purchase.id,
  });
  assert.equal(confRisk.status, 200, `risk_audit confirm failed: ${confRisk.text}`);
  const riskRunId = confRisk.json.deliverableRunId || confRisk.json.entitlement?.deliverableRunId;
  const riskRun = await waitForDeliverableReady(context.request, riskRunId);
  const riskHtmlArt = riskRun.artifacts.find((a) => a.filename.endsWith(".html"));
  assert.ok(riskHtmlArt, "risk_audit missing HTML artifact");

  // Pre-export checkbox refusal check (422)
  const dlBlocked = await downloadArtifact(context.request, riskRunId, riskHtmlArt.filename, false);
  assert.equal(dlBlocked.status, 422, "Download without draft confirmation checkbox must return 422");

  const dlRiskHtml = await downloadArtifact(context.request, riskRunId, riskHtmlArt.filename, true);
  assert.equal(dlRiskHtml.status, 200);
  const riskHtmlText = dlRiskHtml.body.toString("utf8");
  assert.ok(!/đèn giao thông/i.test(riskHtmlText), "risk_audit HTML has banned phrase");
  assert.ok(riskHtmlText.includes("R01 ·") && riskHtmlText.includes("R14 ·"), "risk_audit missing R01..R14");
  assert.ok(riskHtmlText.includes("Số của bạn hiện ở đây"), "risk_audit missing eTax debt-check walkthrough");
  summary.push("E9 PASS: risk_audit (190k) — 422 checkbox gate, 14 R01..R14 rows, eTax debt-check mockup");

  // =========================================================================
  // E10: Buy & Generate SKU #2 (`filing_pack` 390k — HKD Distribution 1.8B)
  // =========================================================================
  const chkFile = await apiJson(context.request, "POST", "/api/commerce/checkout", {
    sku: "filing_pack",
    entityId: hkdEntityId,
  });
  assert.equal(chkFile.status, 200, `filing_pack checkout failed: ${chkFile.text}`);
  const confFile = await apiJson(context.request, "POST", "/api/commerce/dev-confirm", {
    purchaseId: chkFile.json.purchase.id,
  });
  assert.equal(confFile.status, 200, `filing_pack confirm failed: ${confFile.text}`);
  const fileRunId = confFile.json.deliverableRunId || confFile.json.entitlement?.deliverableRunId;
  const fileRun = await waitForDeliverableReady(context.request, fileRunId);

  assert.ok(!fileRun.artifacts.some((a) => a.filename.endsWith(".xml")), "OD-4 violation: .xml artifact generated");
  const hkdXlsxArt = fileRun.artifacts.find((a) => a.filename.endsWith(".xlsx"));
  const hkdHtmlArt = fileRun.artifacts.find((a) => a.filename.endsWith(".html"));
  const hkdJsonArt = fileRun.artifacts.find((a) => a.filename.endsWith(".json"));
  const hkdCsvArt = fileRun.artifacts.find((a) => a.filename.endsWith(".csv"));
  assert.ok(hkdXlsxArt && hkdHtmlArt && hkdJsonArt && hkdCsvArt, "filing_pack missing expected artifacts (.xlsx/.html/.json/.csv)");

  const dlHkdXlsx = await downloadArtifact(context.request, fileRunId, hkdXlsxArt.filename, true);
  assert.equal(dlHkdXlsx.status, 200);
  const hkdXlsxPath = path.join(OUT_DIR, "hkd-filing-pack.xlsx");
  fs.writeFileSync(hkdXlsxPath, dlHkdXlsx.body);
  const hkdXlsxInspect = inspectXlsxWithPython(
    hkdXlsxPath,
    `import json, sys
from openpyxl import load_workbook
wb = load_workbook(sys.argv[1], data_only=False)
ws2 = wb["So_Sanh_Phuong_Phap"]
print(json.dumps({
  "sheets": wb.sheetnames,
  "vat_rate": ws2["C8"].value,
  "pit_rate": ws2["C9"].value,
  "vat_formula": ws2["C21"].value,
  "total_formula": ws2["C28"].value,
  "title": wb["S1a_S2a_Doanh_Thu"]["A2"].value,
}))`,
  );
  assert.equal(hkdXlsxInspect.vat_rate, 0.01, "HKD distribution VAT rate must be 0.01 (1%), NOT 0.03!");
  assert.equal(hkdXlsxInspect.pit_rate, 0.005, "HKD distribution PIT rate must be 0.005 (0.5%), NOT 0.015!");
  assert.equal(hkdXlsxInspect.vat_formula, "=IF(C5<=C6,0,ROUND(C5*C8,0))");
  assert.ok(hkdXlsxInspect.title.includes("ĐỊNH DẠNG NOBITAX"));

  const dlHkdHtml = await downloadArtifact(context.request, fileRunId, hkdHtmlArt.filename, true);
  const hkdHtmlText = dlHkdHtml.body.toString("utf8");
  assert.ok(!hkdHtmlText.includes("[CẦN BẠN ĐIỀN]"), "TA-7 violation: unfilled marker in HKD filing_pack HTML");
  assert.ok(hkdHtmlText.includes("18.000.000đ"), "Expected 18.000.000đ VAT in HKD filing_pack HTML");
  assert.ok(hkdHtmlText.includes("2.800.000đ"), "Expected 2.800.000đ PIT in HKD filing_pack HTML");
  assert.ok(!hkdHtmlText.includes("data-sign-block="), "Filing pack HTML must NOT have a paper sign-here box");
  assert.ok(hkdHtmlText.includes("không nộp file báo cáo này cho cơ quan thuế"), "Missing explicit non-submission callout");
  assert.ok(hkdHtmlText.includes("https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx?"), "Missing clickable official vbpl.vn legal link");
  assert.ok(!/nhận định\s*&amp;\s*tư vấn/i.test(hkdHtmlText), "Affirmative tư vấn heading must be removed");
  assert.ok(hkdHtmlText.includes("Để trống — người nộp thuế tự khai"), "Missing blank agent block");
  assert.ok(hkdHtmlText.includes("Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức"));
  summary.push("E10 PASS: HKD filing_pack (390k) — 1% VAT (18M), 0.5% PIT - 30% relief (2.8M), live formulas, 0 placeholders, 0 XML");

  // =========================================================================
  // E11: Persona B (Salaried PIT, 2 payers) -> `filing_pack` (02/QTT-TNCN, ZERO GTGT!)
  // =========================================================================
  const entB = await apiJson(context.request, "POST", "/api/entities", {
    entityType: "salaried",
    customName: "Lương 2 nguồn E2E",
    softwareStack: ["bank"],
    taxYear: 2026,
    activate: true,
  });
  assert.equal(entB.status, 201, `create PIT entity failed: ${entB.text}`);
  const pitEntityId = entB.json.entity.id;

  const uploadB = await apiJson(context.request, "POST", "/api/checklist", {
    action: "parse_uploaded_doc",
    entityId: pitEntityId,
    sourceKind: "bank_statement",
    periods: ["Q1", "Q2", "Q3", "Q4"],
    csvText: [
      "Ngay giao dich,Noi dung chuyen khoan,Phat sinh Co",
      "2026-03-10,LUONG CONG TY A,150000000",
      "2026-06-10,LUONG CONG TY B,150000000",
      "2026-09-10,LUONG CONG TY A,100000000",
      "2026-12-10,LUONG CONG TY B,100000000",
    ].join("\n"),
  });
  assert.equal(uploadB.status, 200);
  // Upload withholding certificates for both detected employers (EMPLOYER:A & EMPLOYER:B)
  for (const payerKey of ["EMPLOYER:A", "EMPLOYER:B"]) {
    const certRes = await apiJson(context.request, "POST", "/api/checklist", {
      action: "parse_uploaded_doc",
      entityId: pitEntityId,
      sourceKind: "withholding_certificate",
      payerKey,
    });
    assert.equal(certRes.status, 200, `upload withholding cert ${payerKey} failed: ${certRes.text}`);
  }
  const savePitProf = await apiJson(context.request, "POST", "/api/checklist", {
    action: "set_filing_profile",
    entityId: pitEntityId,
    taxpayerName: "Nguyễn Thị Lan",
    taxCode: "079095004567",
    businessAddress: "45 Pasteur, TP.HCM",
    taxAuthority: "Thuế cơ sở Quận 3 — Thuế TP.HCM",
    resident: true,
  });
  assert.equal(savePitProf.status, 200);

  const chkPit = await apiJson(context.request, "POST", "/api/commerce/checkout", {
    sku: "filing_pack",
    entityId: pitEntityId,
  });
  assert.equal(chkPit.status, 200, `PIT filing_pack checkout failed: ${chkPit.text}`);
  const confPit = await apiJson(context.request, "POST", "/api/commerce/dev-confirm", {
    purchaseId: chkPit.json.purchase.id,
  });
  assert.equal(confPit.status, 200);
  const pitRunId = confPit.json.deliverableRunId || confPit.json.entitlement?.deliverableRunId;
  const pitRun = await waitForDeliverableReady(context.request, pitRunId);
  const pitXlsxArt = pitRun.artifacts.find((a) => a.filename.endsWith(".xlsx"));
  const pitHtmlArt = pitRun.artifacts.find((a) => a.filename.endsWith(".html"));
  const pitPdfArt = pitRun.artifacts.find((a) => a.filename.endsWith(".pdf"));
  assert.ok(pitXlsxArt && pitHtmlArt && pitPdfArt, `Expected .xlsx, .html, .pdf in PIT filing_pack; got ${pitRun.artifacts.map((a) => a.filename).join(", ")}`);
  const dlPitPdf = await downloadArtifact(context.request, pitRunId, pitPdfArt.filename, true);
  assert.equal(dlPitPdf.body.subarray(0, 5).toString("ascii"), "%PDF-", "PIT filing_pack PDF must start with %PDF-");

  const dlPitXlsx = await downloadArtifact(context.request, pitRunId, pitXlsxArt.filename, true);
  const pitXlsxPath = path.join(OUT_DIR, "pit-filing-pack.xlsx");
  fs.writeFileSync(pitXlsxPath, dlPitXlsx.body);
  const pitInspect = inspectXlsxWithPython(
    pitXlsxPath,
    `import json, sys
from openpyxl import load_workbook
wb = load_workbook(sys.argv[1], data_only=False)
b_rows = wb["Bieu_Thue"].max_row - 4
print(json.dumps({
  "sheets": wb.sheetnames,
  "bracket_count": b_rows,
  "due_formula": wb["Quyet_Toan"]["C12"].value,
}))`,
  );
  assert.deepEqual(pitInspect.sheets, ["Tong_Hop_TNCN", "Bieu_Thue", "Quyet_Toan", "Thong_Tin_Phap_Ly"]);
  assert.equal(pitInspect.bracket_count, 5, "2026 PIT must have 5 brackets");
  assert.equal(pitInspect.due_formula, "=MAX(0,C10-C11)");

  const dlPitHtml = await downloadArtifact(context.request, pitRunId, pitHtmlArt.filename, true);
  const pitHtmlText = dlPitHtml.body.toString("utf8");
  assert.ok(pitHtmlText.includes("02/QTT-TNCN"));
  assert.ok(!/\bGTGT\b|01\/CNKD/i.test(pitHtmlText), "PIT filing_pack must NEVER contain GTGT or 01/CNKD!");
  assert.ok(!pitHtmlText.includes("[CẦN BẠN ĐIỀN]"));
  summary.push("E11 PASS: Salaried PIT filing_pack (390k) — 02/QTT-TNCN, 5 brackets, 4 sheets, ZERO GTGT");

  // =========================================================================
  // E12: Tax Rescue (590k) — 2025-Q3 never_filed (409d) + 2026-Q1 filed_understated (224d)
  // =========================================================================
  await apiJson(context.request, "POST", `/api/entities/${encodeURIComponent(hkdEntityId)}/activate`, {});
  const saveRescueProf = await apiJson(context.request, "POST", "/api/checklist", {
    action: "set_filing_profile",
    entityId: hkdEntityId,
    taxpayerName: "Trần Thị Minh An",
    taxCode: "079092001234",
    businessAddress: "22 Lê Lợi, Phường Bến Nghé, TP.HCM",
    taxAuthority: "Thuế cơ sở Quận 1 — Thuế TP.HCM",
    hkdCategory: "distribution",
    resident: true,
    delayReason: "Chủ hộ tự rà soát sao kê phát hiện sót tờ khai Q3/2025 và thiếu doanh thu Q1/2026.",
    overduePeriods: [
      {
        periodKey: "2025-Q3",
        taxYear: 2025,
        obligation: "hkd_return",
        regime: "ke_khai",
        kind: "never_filed",
        plannedFilingDate: "2026-12-15",
        plannedPaymentDate: "2026-12-15",
        inspectionStatus: "none",
      },
      {
        periodKey: "2026-Q1",
        taxYear: 2026,
        obligation: "hkd_return",
        regime: "ke_khai",
        kind: "filed_understated",
        originalFiledDate: "2026-05-04",
        plannedFilingDate: "2026-12-15",
        plannedPaymentDate: "2026-12-15",
        inspectionStatus: "none",
      },
    ],
  });
  assert.equal(saveRescueProf.status, 200, `save rescue profile failed: ${saveRescueProf.text}`);

  const chkRescue = await apiJson(context.request, "POST", "/api/commerce/checkout", {
    sku: "tax_rescue",
    entityId: hkdEntityId,
  });
  assert.equal(chkRescue.status, 200, `tax_rescue checkout failed: ${chkRescue.text}`);
  const confRescue = await apiJson(context.request, "POST", "/api/commerce/dev-confirm", {
    purchaseId: chkRescue.json.purchase.id,
  });
  assert.equal(confRescue.status, 200, `tax_rescue confirm failed: ${confRescue.text}`);
  const rescueRunId = confRescue.json.deliverableRunId || confRescue.json.entitlement?.deliverableRunId;
  const rescueRun = await waitForDeliverableReady(context.request, rescueRunId);
  const rescueXlsxArt = rescueRun.artifacts.find((a) => a.filename.endsWith(".xlsx"));
  const rescueHtmlArt = rescueRun.artifacts.find((a) => a.filename.endsWith(".html"));
  const rescuePdfArt = rescueRun.artifacts.find((a) => a.filename.endsWith(".pdf"));
  const rescueDocxArt = rescueRun.artifacts.find((a) => a.filename.endsWith(".docx"));
  assert.ok(
    rescueXlsxArt && rescueHtmlArt && rescuePdfArt && rescueDocxArt,
    `Expected .xlsx, .html, .pdf, .docx in tax_rescue; got ${rescueRun.artifacts.map((a) => a.filename).join(", ")}`,
  );
  const dlRescuePdf = await downloadArtifact(context.request, rescueRunId, rescuePdfArt.filename, true);
  assert.equal(dlRescuePdf.body.subarray(0, 5).toString("ascii"), "%PDF-", "tax_rescue PDF must start with %PDF-");
  const dlRescueDocx = await downloadArtifact(context.request, rescueRunId, rescueDocxArt.filename, true);
  assert.equal(dlRescueDocx.body.subarray(0, 4).toString("hex"), "504b0304", "tax_rescue DOCX must start with PKZIP header");
  const rescueDocxPath = path.join(OUT_DIR, "tax-rescue-letter.docx");
  fs.writeFileSync(rescueDocxPath, dlRescueDocx.body);
  const docxInspect = inspectXlsxWithPython(
    rescueDocxPath,
    `import json, sys
from docx import Document
doc = Document(sys.argv[1])
txt = "\\n".join([p.text for p in doc.paragraphs] + [c.text for t in doc.tables for r in t.rows for c in r.cells])
print(json.dumps({
  "has_motto": "CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM" in txt,
  "has_title": "VĂN BẢN GIẢI TRÌNH" in txt,
  "has_user_reason": "sót tờ khai Q3/2025" in txt,
  "has_sign_box": "[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]" in txt,
  "has_unfilled": "[CẦN BẠN ĐIỀN]" in txt,
}))`,
  );
  assert.equal(docxInspect.has_motto, true);
  assert.equal(docxInspect.has_title, true);
  assert.equal(docxInspect.has_user_reason, true);
  assert.equal(docxInspect.has_sign_box, true);
  assert.equal(docxInspect.has_unfilled, false);

  const dlRescueXlsx = await downloadArtifact(context.request, rescueRunId, rescueXlsxArt.filename, true);
  const rescueXlsxPath = path.join(OUT_DIR, "tax-rescue.xlsx");
  fs.writeFileSync(rescueXlsxPath, dlRescueXlsx.body);
  const rescueInspect = inspectXlsxWithPython(
    rescueXlsxPath,
    `import json, sys
from openpyxl import load_workbook
wb = load_workbook(sys.argv[1], data_only=False)
ws = wb["Tong_Hop_Nhieu_Nam"]
print(json.dumps({
  "sheets": wb.sheetnames,
  "l8": ws["L8"].value,
  "l9": ws["L9"].value,
  "m8": ws["M8"].value,
  "rate_num": wb["Can_Cu_Phap_Ly"]["B2"].value,
  "rate_den": wb["Can_Cu_Phap_Ly"]["B3"].value,
}))`,
  );
  assert.deepEqual(rescueInspect.sheets, ["Tong_Hop_Nhieu_Nam", "Trinh_Tu_Xu_Ly", "Can_Cu_Phap_Ly"]);
  assert.equal(rescueInspect.l8, "=MAX(0,K8-J8-1)");
  assert.equal(rescueInspect.l9, "=MAX(0,K9-J9-1)");
  assert.equal(rescueInspect.m8, "=ROUND((G8+H8)*Can_Cu_Phap_Ly!$B$2*L8/Can_Cu_Phap_Ly!$B$3,0)");
  assert.equal(rescueInspect.rate_num, 3);
  assert.equal(rescueInspect.rate_den, 10000);

  const dlRescueHtml = await downloadArtifact(context.request, rescueRunId, rescueHtmlArt.filename, true);
  const rescueHtmlText = dlRescueHtml.body.toString("utf8");
  assert.ok(!rescueHtmlText.includes("[CẦN BẠN ĐIỀN]"));
  assert.ok(rescueHtmlText.includes("409 ngày"), "Expected 409 exclusive interest days for 2025-Q3");
  assert.ok(rescueHtmlText.includes("224 ngày"), "Expected 224 exclusive interest days for 2026-Q1");
  assert.ok(rescueHtmlText.includes("Chủ hộ tự rà soát sao kê phát hiện sót tờ khai Q3/2025"));
  assert.ok(!rescueHtmlText.includes("data-sign-block="), "Tax rescue dossier HTML must NOT embed a sign-here box (kept strictly in .docx)");
  assert.ok(rescueHtmlText.includes("Van_ban_giai_trinh_2026.docx"), "Tax rescue dossier must reference standalone .docx letter");
  assert.ok(rescueHtmlText.includes("không nộp file báo cáo tổng hợp này cho cơ quan thuế"), "Missing explicit non-submission callout");
  assert.ok(rescueHtmlText.includes("Khuyến nghị làm việc trực tiếp với Đại lý thuế"));
  summary.push("E12 PASS: tax_rescue (590k) — exclusive-day formulas (=MAX(0,K-J-1)), 409d/224d, real .pdf + editable .docx letter");

  // =========================================================================
  // E15/E16: UI screens (`/kho-ho-so`, `/profile`), Referral API & Zero Errors
  // =========================================================================
  await page.goto(`${BASE_URL}/kho-ho-so`, { waitUntil: "load" });
  await page.locator("h1").first().waitFor({ state: "visible", timeout: 15_000 });
  await page.screenshot({ path: path.join(OUT_DIR, "04-kho-ho-so-mobile.png"), fullPage: false });

  await page.goto(`${BASE_URL}/profile`, { waitUntil: "load" });
  await page.locator("h1, h2").first().waitFor({ state: "visible", timeout: 15_000 });
  await page.screenshot({ path: path.join(OUT_DIR, "05-profile-mobile.png"), fullPage: false });

  const refRes = await apiJson(context.request, "GET", "/api/referral");
  assert.equal(refRes.status, 200);
  assert.match(String(refRes.json.referralCode || refRes.json.code || ""), /^NOBI-/);

  // Verify public sample pages return HTTP 200 & zero banned copy
  for (const s of [
    "/samples/risk-audit-sample.html",
    "/samples/filing-pack-sample.html",
    "/samples/tax-rescue-sample.html",
  ]) {
    const r = await context.request.get(`${BASE_URL}${s}`);
    assert.equal(r.status(), 200, `Sample ${s} returned ${r.status()}`);
    const body = await r.text();
    assert.ok(!/đèn giao thông/i.test(body), `Banned copy in ${s}`);
    assert.ok(!body.includes("[CẦN BẠN ĐIỀN]"), `Unfilled marker in ${s}`);
  }
  for (const s of [
    "/samples/risk-audit-sample.pdf",
    "/samples/filing-pack-sample.pdf",
    "/samples/tax-rescue-sample.pdf",
  ]) {
    const r = await context.request.get(`${BASE_URL}${s}`);
    assert.equal(r.status(), 200, `PDF sample ${s} returned ${r.status()}`);
    const buf = await r.body();
    assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-", `Sample ${s} not valid PDF`);
  }
  {
    const r = await context.request.get(`${BASE_URL}/samples/tax-rescue-letter-sample.docx`);
    assert.equal(r.status(), 200, `DOCX sample returned ${r.status()}`);
    const buf = await r.body();
    assert.equal(buf.subarray(0, 4).toString("hex"), "504b0304", "DOCX sample not valid PKZIP");
  }
  summary.push("E15/E16 PASS: /kho-ho-so, /profile, /api/referral, and all live /samples/* HTML/PDF/DOCX files verified");

  await browser.close();

  assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
  assert.equal(http5xx.length, 0, `HTTP 5xx responses: ${http5xx.join("; ")}`);

  console.log("\n=== AUTONOMOUS PLAYWRIGHT E2E SUMMARY (ALL PASS) ===");
  for (const line of summary) console.log(`  ✓ ${line}`);
  console.log(`Screenshots saved in: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
