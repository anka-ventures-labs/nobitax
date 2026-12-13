import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeEvidenceGaps,
  checkVnEInvoiceXml,
  DEFAULT_RULE_BUNDLE,
  DISABLED_INTERNAL_RULES,
  evaluateSkuEligibility,
  getRetrievalGuide,
  HKD_RULES_2026_ROW,
  lintCopyConstantsAgainstRules,
  makeRational,
  parseCsvLedger,
  PENALTY_RULES_2026_ROW,
  renderHrRequestMessage,
  RISK_CATALOG,
  RISK_CATALOG_BY_ID,
  RISK_STATUS_BADGES,
  runRiskAudit,
  runRiskSnapshot,
  validateRuleRowForPromotion,
  validateZeroActivityDeclaration,
  type EngineScope,
} from '../src/index.js';

const SCOPE_2026: EngineScope = {
  taxpayerKey: 'tp_self_01',
  entityId: 'ent_hkd_01',
  asOfDate: '2026-12-13',
  versionSet: 'vs-2026-12-12-v1',
};

describe('Risk Engine, Catalog Integrity (F1.6-01..06), G15, G20 & Zero-Clock Audit', () => {
  it('F1.6-01 & F1.6-02: R01–R14 labels match copy pack v0.5 verbatim, Atum aliases <=40u, badges <=24u, X2 absent', () => {
    expect(RISK_CATALOG).toHaveLength(14);
    for (const item of RISK_CATALOG) {
      expect(item.atumAlias.length).toBeLessThanOrEqual(40);
      expect(item.id).not.toBe('X2');
      expect(item.label).not.toContain('X2');
    }
    for (const badge of Object.values(RISK_STATUS_BADGES)) {
      expect(badge.atumShortBadge.length).toBeLessThanOrEqual(24);
    }

    // Spot-check exact v0.5 copy pack strings
    expect(RISK_CATALOG_BY_ID.R01.label).toBe('R01 · Ngưỡng doanh thu miễn thuế (HKD)');
    expect(RISK_CATALOG_BY_ID.R01.atumAlias).toBe('R01 · Ngưỡng doanh thu 1 tỷ');
    expect(RISK_CATALOG_BY_ID.R04.label).toBe('R04 · Tiền chậm nộp thuế (0,03%/ngày)');
    expect(RISK_CATALOG_BY_ID.R14.label).toBe('R14 · Phân loại nguồn thu & khoản thu nhập chưa kê khai');
    expect(DISABLED_INTERNAL_RULES).toContain('X2');

    // Run full audit and verify serialized output contains zero mention of disabled X2
    const audit = runRiskAudit(
      {
        entityType: 'hkd',
        taxYear: 2026,
        completeness: {
          complete: true,
          missingItems: [],
          unresolvedBlurryFieldsCount: 0,
          unclassifiedInflowBlocksThreshold: false,
          incompleteSiblingEntities: [],
        },
        legalDataStale: false,
        legalDataLastUpdated: '2026-12-12',
        facts: {
          personYearRevenue: 700_000_000,
          businessRegistered: true,
          returnDueDate: '2027-02-01',
          taxAmountDue: 0,
          booksRevenue: 700_000_000,
          bankBusinessInflows: 700_000_000,
          hasBusinessBankAccount: true,
          bankAccountsNotified01BkStk: true,
          ledgersPresent: ['S1a'],
        },
      },
      SCOPE_2026,
    );
    expect(audit.categories).toHaveLength(14);
    expect(audit.overall).toBe('green');
    expect(audit.greenSubcopy).toContain('2026-12-13');
    expect(JSON.stringify(audit)).not.toContain('X2');
    expect(JSON.stringify(audit).toLowerCase()).not.toContain('xuất cảnh');
  });

  it('Free 4-rule snapshot (R01, R03, R05, R11) CAN NEVER RETURN GREEN', () => {
    const snap = runRiskSnapshot(
      {
        entityType: 'hkd',
        taxYear: 2026,
        answers: {
          businessRevenueYtdAllActivities: 400_000_000,
          lastReturnDueDate: '2027-02-01',
          einvoiceRegistered: true,
        },
      },
      SCOPE_2026,
    );
    expect(snap.overall).not.toBe('green');
    expect(snap.findings.every((f) => (f.severity as string) !== 'green')).toBe(true);
    expect(snap.disclaimer).toBe('Rà soát nhanh theo thông tin bạn tự khai (chưa đối chiếu chứng từ gốc)');
  });

  it('G20: Crossed 1B on 2026-08-20, asOf 2026-12-13, unregistered -> R05 deadline 2026-10-30, red', () => {
    const audit = runRiskAudit(
      {
        entityType: 'hkd',
        taxYear: 2026,
        completeness: {
          complete: true,
          missingItems: [],
          unresolvedBlurryFieldsCount: 0,
          unclassifiedInflowBlocksThreshold: false,
          incompleteSiblingEntities: [],
        },
        legalDataStale: false,
        legalDataLastUpdated: '2026-12-12',
        facts: {
          personYearRevenue: 1_400_000_000,
          crossedThresholdOn: '2026-08-20',
          einvoiceRegistered: false,
          businessRegistered: true,
        },
      },
      SCOPE_2026,
    );
    const r05 = audit.categories.find((c) => c.id === 'R05');
    expect(r05?.severity).toBe('red');
    expect(r05?.summary).toContain('2026-10-30');
    expect(audit.overall).toBe('red');
  });

  it('G15 & X3: Affiliate unregistered -> R02 yellow guidance tier; X3 downgrades rule under review & stale data blocks green', () => {
    const audit = runRiskAudit(
      {
        entityType: 'freelancer',
        taxYear: 2026,
        completeness: {
          complete: true,
          missingItems: [],
          unresolvedBlurryFieldsCount: 0,
          unclassifiedInflowBlocksThreshold: false,
          incompleteSiblingEntities: [],
        },
        legalDataStale: true,
        legalDataLastUpdated: '2026-11-01',
        rulesUnderReview: ['R11'],
        facts: {
          affiliateUnregistered: true,
          salarySourcesCount: 1,
          missingWithholdingCertificateCount: 0,
        },
      },
      SCOPE_2026,
    );
    const r02 = audit.categories.find((c) => c.id === 'R02');
    const r11 = audit.categories.find((c) => c.id === 'R11');
    const r12 = audit.categories.find((c) => c.id === 'R12');
    expect(r02?.severity).toBe('yellow');
    expect(r02?.guidanceTier).toBe(true);
    expect(r11?.severity).toBe('insufficient_evidence'); // X3 under review!
    expect(r12?.severity).toBe('insufficient_evidence'); // Stale data withholds green!
    expect(audit.staleLegalBanner).toContain('2026-11-01');
  });

  it('F1.6-03 & F1.6-06: Manifest promotion refuses missing fields & copy-constant lint catches drifted rate/threshold', () => {
    const valid = validateRuleRowForPromotion(HKD_RULES_2026_ROW);
    expect(valid.valid).toBe(true);

    const invalid = validateRuleRowForPromotion({
      ...HKD_RULES_2026_ROW,
      sourceHash: '',
      reviewer: '',
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors).toContain('missing_or_invalid:source_sha256');
    expect(invalid.errors).toContain('missing:reviewer');

    const lintOk = lintCopyConstantsAgainstRules({
      r04Label: RISK_CATALOG_BY_ID.R04.label,
      r01AtumAlias: RISK_CATALOG_BY_ID.R01.atumAlias,
      penaltyRow: PENALTY_RULES_2026_ROW,
      hkd2026Row: HKD_RULES_2026_ROW,
    });
    expect(lintOk.passed).toBe(true);

    const driftedPenalty = {
      ...PENALTY_RULES_2026_ROW,
      payload: {
        ...PENALTY_RULES_2026_ROW.payload,
        lateInterestDailyRate: makeRational(5, 10_000, 'per_day'), // 0.05%/day != 0.03%/day in R04 label!
      },
    };
    const lintFail = lintCopyConstantsAgainstRules({
      r04Label: RISK_CATALOG_BY_ID.R04.label,
      r01AtumAlias: RISK_CATALOG_BY_ID.R01.atumAlias,
      penaltyRow: driftedPenalty,
      hkd2026Row: HKD_RULES_2026_ROW,
    });
    expect(lintFail.passed).toBe(false);
    expect(lintFail.violations[0]?.copyKey).toBe('R04.label');
  });

  it('ZERO clock usage (new Date / Date.now) across all tax-engine source files', () => {
    const srcDir = resolve(import.meta.dirname, '../src');
    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          files.push(...walk(full));
        } else if (full.endsWith('.ts')) {
          files.push(full);
        }
      }
      return files;
    };

    const tsFiles = walk(srcDir);
    expect(tsFiles.length).toBeGreaterThan(10);
    for (const file of tsFiles) {
      const content = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(content, `Clock call forbidden in ${file}`).not.toMatch(/\bnew\s+Date\s*\(/);
      expect(content, `Date.now forbidden in ${file}`).not.toMatch(/\bDate\.now\s*\(/);
    }
  });
});

describe('Intake Parsers, Gap Detector (F1.5-01..05, F1.5-08, G28, G29) & Retrieval Guides', () => {
  it('Deterministic Circular 78 / QĐ 1450 e-invoice XML parser & validator', () => {
    const xml = `
      <HDon>
        <DLHDon>
          <TTChung>
            <KHMSHDon>1</KHMSHDon>
            <KHHDon>C26TAA</KHHDon>
            <SHDon>00001234</SHDon>
            <NLap>2026-08-15</NLap>
            <DVTTe>VND</DVTTe>
          </TTChung>
          <NDHDon>
            <NBan><Ten>CONG TY TNHH ABC</Ten><MST>0312345678</MST></NBan>
            <NMua><Ten>HKD TIEM CA PHE MAY</Ten><MST>0109876543</MST></NMua>
            <DSHHDVu>
              <HHDVu>
                <STT>1</STT>
                <THHDVu>Ca phe hat rang xay</THHDVu>
                <DVTinh>Kg</DVTinh>
                <SLuong>10</SLuong>
                <DGia>250000</DGia>
                <ThTien>2500000</ThTien>
                <TSuat>8%</TSuat>
                <TThue>200000</TThue>
              </HHDVu>
            </DSHHDVu>
            <TToan>
              <TgTCThue>2500000</TgTCThue>
              <TgTThue>200000</TgTThue>
              <TgTTTBSo>2700000</TgTTTBSo>
            </TToan>
          </NDHDon>
        </DLHDon>
      </HDon>
    `;
    const report = checkVnEInvoiceXml(xml, { expectedTaxYear: 2026 });
    expect(report.valid).toBe(true);
    expect(report.parsed?.totalPayment).toBe(2_700_000);
    expect(report.parsed?.lines).toHaveLength(1);
    expect(report.checks.every((c) => c.result === 'pass')).toBe(true);
  });

  it('G28, G29 & F1.5-01..05: CSV bank statement parsing, unmatched SHOPEE & 2nd employer, blurry [?], zero-activity invalidation, unclassified threshold blocker', () => {
    const bankCsv = [
      'Ngày giao dịch,Nội dung chuyển khoản,Phát sinh Có,Phát sinh Nợ',
      '15/01/2026,SHOPEE PAYOUT ORDER 101,15.000.000,0',
      '22/01/2026,SHOPEE PAYOUT ORDER 102,12.000.000,0',
      '05/02/2026,CTY TNHH BETA TRA LUONG THANG 1,25.000.000,0',
      '05/03/2026,CTY TNHH BETA TRA LUONG THANG 2,25.000.000,0',
      '05/04/2026,CTY TNHH BETA TRA LUONG THANG 3,25.000.000,0',
      '10/05/2026,CHUYEN KHOAN TU NGUYEN VAN X,120.000.000,0',
    ].join('\n');

    const parsed = parseCsvLedger(bankCsv, 'bank_statement', 222_000_000);
    expect(parsed.selfCheckPassed).toBe(true);
    expect(parsed.totalInflow).toBe(222_000_000);

    // G28 + G29 + F1.5-01 + F1.5-02 + F1.5-04 + F1.5-05
    const gap = analyzeEvidenceGaps({
      entityType: 'hkd',
      taxYear: 2026,
      requiredPeriods: ['Q1', 'Q2'],
      knownSources: ['bank_statement', 'shopee_settlement'],
      ledgerEntries: parsed.entries,
      uploadedSourcesByPeriod: {
        bank_statement: ['Q1', 'Q2'],
      },
      uploadedCertificatesForPayers: [],
      blurryFields: [
        {
          fieldId: 'bf_1',
          documentId: 'doc_img_1',
          label: 'Tổng tiền hóa đơn',
          candidateValues: [1_250_000, 7_250_000],
          evidenceRevision: 1,
        },
      ],
      zeroDeclarations: [
        // F1.5-02: user declared zero for shopee Q1, but bank has SHOPEE payouts in Q1 -> MUST INVALIDATE!
        {
          cellKey: 'shopee_settlement:Q1',
          source: 'shopee_settlement',
          period: 'Q1',
          declaredAt: '2026-04-05',
          evidenceRevision: 1,
        },
      ],
      knownRevenueExcludingUnclassified: 920_000_000, // +120M unclassified crosses 1B threshold (F1.5-04)!
    });

    expect(gap.complete).toBe(false);
    // F1.5-02: invalidated zero declaration
    expect(gap.invalidatedZeroDeclarations).toHaveLength(1);
    // G29 & F1.5-05: unmatched SHOPEE & employer BETA without certificate, zeroEligible MUST be false!
    const shopeeGap = gap.cells.find((c) => c.cellKey.includes('unmatched:shopee'));
    const employerGap = gap.cells.find((c) => c.cellKey.includes('unmatched:cert:EMPLOYER:BETA'));
    expect(shopeeGap?.state).toBe('unmatched_source');
    expect(shopeeGap?.zeroEligible).toBe(false);
    expect(employerGap?.state).toBe('unmatched_source');
    expect(employerGap?.offerHrTemplate).toBe(true);
    expect(employerGap?.zeroEligible).toBe(false);
    // G28 / F1.5-01: blurry field
    expect(gap.cells.some((c) => c.state === 'needs_confirmation' && c.detail.includes('[?]'))).toBe(true);
    // F1.5-04: unclassified deposit crossing threshold
    expect(gap.blockers.some((b) => b.kind === 'unclassified_inflow')).toBe(true);

    // F1.5-03: attempting to press zero-activity on shopee Q1 (where bank has SHOPEE payouts) -> REFUSED!
    const shopeeQ1Cell = gap.cells.find((c) => c.cellKey === 'shopee_settlement:Q1')!;
    const reval = validateZeroActivityDeclaration({
      cell: shopeeQ1Cell,
      ledgerEntries: parsed.entries,
      sourceFilter: 'shopee_settlement',
      period: 'Q1',
    });
    expect(reval.allowed).toBe(false);
  });

  it('F1.5-08 & F1.5-09: Server-side SKU eligibility blocks profit-method filing_pack, unclassified freelancer, tax_rescue, and incomplete evidence', () => {
    expect(
      evaluateSkuEligibility({
        sku: 'filing_pack',
        entityType: 'hkd',
        hkdMethod: 'profit',
        evidenceComplete: true,
        hasRuleUnderReview: false,
      }),
    ).toMatchObject({ eligible: false, checkoutAllowed: false, reasonCode: 'unsupported_method' });

    expect(
      evaluateSkuEligibility({
        sku: 'filing_pack',
        entityType: 'freelancer',
        freelancerClassification: 'unclassified',
        evidenceComplete: true,
        hasRuleUnderReview: false,
      }),
    ).toMatchObject({ eligible: false, checkoutAllowed: false, reasonCode: 'needs_classification' });

    expect(
      evaluateSkuEligibility({
        sku: 'tax_rescue',
        entityType: 'hkd',
        evidenceComplete: true,
        hasRuleUnderReview: false,
      }),
    ).toMatchObject({ eligible: true, checkoutAllowed: true });
    expect(
      evaluateSkuEligibility({
        sku: 'tax_rescue',
        entityType: 'hkd',
        evidenceComplete: false,
        hasRuleUnderReview: false,
      }),
    ).toMatchObject({ eligible: true, checkoutAllowed: false, reasonCode: 'evidence_incomplete' });

    expect(
      evaluateSkuEligibility({
        sku: 'risk_audit',
        entityType: 'hkd',
        evidenceComplete: false,
        hasRuleUnderReview: false,
      }),
    ).toMatchObject({ eligible: true, checkoutAllowed: false, reasonCode: 'evidence_incomplete' });
  });

  it('Curated retrieval guides & HR template copy match nobi-copy-pack.md v0.5 and flag stale >90 days', () => {
    const misaFresh = getRetrievalGuide('misa', '2026-12-13');
    expect(misaFresh?.header).toBe('Hướng dẫn lấy chứng từ — MISA eShop / meInvoice');
    expect(misaFresh?.stale).toBe(false);

    const misaStale = getRetrievalGuide('misa', '2027-03-01'); // > 90 days after 2026-11-15
    expect(misaStale?.stale).toBe(true);

    const hrMsg = renderHrRequestMessage({ fullName: 'Nguyễn Văn A', taxYear: 2026 });
    expect(hrMsg).toContain('Nguyễn Văn A');
    expect(hrMsg).toContain('năm 2026');
    expect(hrMsg).toContain('Chứng từ khấu trừ thuế TNCN điện tử (file PDF/XML)');
  });
});
