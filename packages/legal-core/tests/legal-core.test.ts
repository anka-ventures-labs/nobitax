import { describe, expect, it } from 'vitest';
import {
  areCanonicalValuesEqual,
  classifySourceAuthority,
  createFixtureBusinessLookupProvider,
  HONEST_FALLBACK_EN,
  HONEST_FALLBACK_VI,
  lookupPublicBusinessTaxId,
  MST_LOOKUP_LOCKED_COPY,
  parseCanonicalDate,
  parseCanonicalDateRange,
  parseCanonicalMoney,
  parseCanonicalMoneyRange,
  parseCanonicalRate,
  parseComparisonOperator,
  runAfterWriterGate,
  runPrivateVerificationPipeline,
  scrubOutboundQuery,
  SEED_LEGAL_CORPUS,
  ValidityProjection,
  verifyUpstreamCitationReport,
  type LedgerClaim,
} from '../src/index.js';

describe('Legal Corpus & Lean ValidityProjection (F1.3-04, F1.3-05, F1.3-07, F1.3-08, G21, G24, G25)', () => {
  it('F1.3-05, G21, G24: All 8 vn-legal-validity behaviors on 2026-12-13 and 2025-12-31', () => {
    const proj = new ValidityProjection();

    // (1) Empty upstream report with ok=True is NEVER verified!
    expect(verifyUpstreamCitationReport({ ok: true, citations: [] }, 1).verified).toBe(false);
    // (2) not_found with ok=True is NEVER verified!
    expect(
      verifyUpstreamCitationReport(
        { ok: true, citations: [{ text: 'NĐ 999/2026', flag: 'not_found' }] },
        1,
      ).verified,
    ).toBe(false);

    // (3) G21: TT 111/2013 Đ.25 ended on 2026-12-13 (replaced by NĐ 253/2026), article_amended on 2025-12-31
    const tt111In2026 = proj.lookupProvision({
      doc: 'tt-111-2013-tt-btc',
      article: '25',
      onDate: '2026-12-13',
      targetTaxYear: 2026,
    });
    expect(tt111In2026.documentState).toBe('ended');
    expect(tt111In2026.authority).toBe('held');
    expect(tt111In2026.successors).toContain('nd-253-2026-nd-cp');

    const tt111Historical2025 = proj.lookupProvision({
      doc: 'tt-111-2013-tt-btc',
      article: '25',
      onDate: '2026-12-13',
      targetTaxYear: 2025,
      historicalRoleRequested: true,
    });
    expect(tt111Historical2025.authority).toBe('historical_only');
    expect(tt111Historical2025.verified).toBe(true);

    const tt111On2025End = proj.lookupProvision({
      doc: 'tt-111-2013-tt-btc',
      article: '25',
      onDate: '2025-12-31',
      targetTaxYear: 2025,
    });
    expect(tt111On2025End.documentState).toBe('in_force');
    expect(tt111On2025End.articleState).toBe('article_amended');

    // G21: NĐ 123/2020 replaced by NĐ 254/2026
    const nd123 = proj.lookupProvision({
      doc: '123/2020/NĐ-CP',
      article: '4',
      onDate: '2026-12-13',
    });
    expect(nd123.documentState).toBe('ended');
    expect(nd123.successors).toContain('nd-254-2026-nd-cp');

    // (4) NĐ 253/2026 Đ.50: in_force on 2026-12-13, not_issued on 2025-12-31
    const nd253Now = proj.lookupProvision({
      doc: 'nd-253-2026-nd-cp',
      article: '50',
      onDate: '2026-12-13',
    });
    expect(nd253Now.documentState).toBe('in_force');
    expect(nd253Now.authority).toBe('supports');

    const nd253Past = proj.lookupProvision({
      doc: 'nd-253-2026-nd-cp',
      article: '50',
      onDate: '2025-12-31',
    });
    expect(nd253Past.documentState).toBe('not_issued');
    expect(nd253Past.authority).toBe('held');

    // (5) G24: Fabricated decree -> absent/held; real ingested NĐ 398/2026 Đ.2 -> supports
    const fake = proj.lookupProvision({
      doc: '999/2026/NĐ-CP',
      article: '1',
      onDate: '2026-12-13',
    });
    expect(fake.documentState).toBe('absent');
    expect(fake.authority).toBe('held');
    expect(fake.verified).toBe(false);

    const nd398 = proj.lookupProvision({
      doc: '398/2026/NĐ-CP',
      article: '2',
      onDate: '2026-12-13',
    });
    expect(nd398.documentState).toBe('in_force');
    expect(nd398.authority).toBe('supports');

    // (6) Suffix & Unicode normalization: điểm a1 khoản 02 Ðiều 04A NĐ 253/2026 -> 4a / 2 / a1, article_unverified
    const suffixCheck = proj.lookupProvision({
      doc: '253/2026/NĐ-CP',
      article: '04A',
      clause: '02',
      point: 'a1',
      onDate: '2026-12-13',
    });
    expect(suffixCheck.article).toBe('4a');
    expect(suffixCheck.clause).toBe('2');
    expect(suffixCheck.point).toBe('a1');
    expect(suffixCheck.articleState).toBe('article_unverified');

    // (7) Multi-article NĐ 68/2026: Đ.7 in_force, Đ.8 article_amended, Đ.9 in_force, phantom Đ.999 -> phantom_article
    expect(proj.lookupProvision({ doc: 'nd-68-2026-nd-cp', article: '7', onDate: '2026-12-13' }).articleState).toBe('in_force');
    expect(proj.lookupProvision({ doc: 'nd-68-2026-nd-cp', article: '8', onDate: '2026-12-13' }).articleState).toBe('article_amended');
    expect(proj.lookupProvision({ doc: 'nd-68-2026-nd-cp', article: '9', onDate: '2026-12-13' }).articleState).toBe('in_force');
    const phantom = proj.lookupProvision({ doc: 'nd-68-2026-nd-cp', article: '999', onDate: '2026-12-13' });
    expect(phantom.articleState).toBe('phantom_article');
    expect(phantom.authority).toBe('held');
  });

  it('F1.3-04: Part-year law without reviewed full-year rule holds authority for full-year assertion', () => {
    const proj = new ValidityProjection();
    const held = proj.lookupProvision({
      doc: 'luat-108-2025-qh15', // effective 2026-07-01, appliesToFullYearRuleReviewed: false
      article: '16',
      onDate: '2026-12-13',
      targetTaxYear: 2026,
      fullYearAssertion: true,
    });
    expect(held.authority).toBe('held');
    expect(held.verified).toBe(false);
  });

  it('G25: Pending 2027 amending law is pending_promulgation with authority held', () => {
    const proj = new ValidityProjection();
    const pending2027 = proj.lookupProvision({
      doc: 'luat-sua-doi-thue-2027-pending',
      onDate: '2026-12-13',
      targetTaxYear: 2027,
    });
    expect(pending2027.documentState).toBe('pending_promulgation');
    expect(pending2027.authority).toBe('held');
    expect(pending2027.verified).toBe(false);
  });

  it('F1.3-07 & F1.3-08: Atomic active_version pinning, staging restoration requirement, drift hold, and rollback', () => {
    const proj = new ValidityProjection();
    const pinnedForOpenTurn = proj.pinVersionSet();
    expect(pinnedForOpenTurn).toBe('vs-2026-12-12-v1');

    // Empty staging dir MUST fail activation!
    proj.clearStagingForTest();
    const emptyRes = proj.activateAndPromote({
      versionSetId: 'vs-2026-12-13-v2',
      createdAt: '2026-12-13',
      overlayId: 'overlay-2026-12-13-v2',
      overlayChecksum: 'sha256:v2',
      parentOverlayId: 'overlay-2026-12-12-v1',
      documents: SEED_LEGAL_CORPUS,
    });
    expect(emptyRes.promoted).toBe(false);
    expect(emptyRes.reason).toContain('empty_staging_directory');

    // Restore previous overlay into staging -> excessive drift (>50%) is HELD!
    proj.restorePreviousOverlayToStaging();
    const driftedRes = proj.activateAndPromote({
      versionSetId: 'vs-2026-12-13-drift',
      createdAt: '2026-12-13',
      overlayId: 'overlay-drift',
      overlayChecksum: 'sha256:drift',
      parentOverlayId: 'overlay-2026-12-12-v1',
      documents: SEED_LEGAL_CORPUS.slice(0, 2), // drops >80% of docs -> drift hold
    });
    expect(driftedRes.promoted).toBe(false);
    expect(driftedRes.reason).toContain('overlay_drift_limit_exceeded');

    // Valid small overlay promotes atomically; open turn stays on pinned snapshot!
    const validRes = proj.activateAndPromote({
      versionSetId: 'vs-2026-12-13-v2',
      createdAt: '2026-12-13',
      overlayId: 'overlay-2026-12-13-v2',
      overlayChecksum: 'sha256:v2',
      parentOverlayId: 'overlay-2026-12-12-v1',
      documents: SEED_LEGAL_CORPUS,
    });
    expect(validRes.promoted).toBe(true);
    expect(proj.getActiveVersionSetId()).toBe('vs-2026-12-13-v2');
    expect(proj.getSnapshot(pinnedForOpenTurn).versionSetId).toBe('vs-2026-12-12-v1');

    // Rollback restores previous version set
    const rb = proj.rollbackVersionSet();
    expect(rb.rolledBack).toBe(true);
    expect(rb.activeVersionSetId).toBe('vs-2026-12-12-v1');
  });
});

describe('Canonicalizer (F1.3-09) & Zero-LLM afterWriter Gate (F1.2-01..07, F1.3-01..06, G03, G26, G27, G30)', () => {
  it('F1.3-09: Exact money, rate, date, range & operator canonicalization with zero float tolerance', () => {
    expect(parseCanonicalMoney('1 tỷ', 'vi')).toEqual({ ok: true, value: 1_000_000_000 });
    expect(parseCanonicalMoney('1.000.000.000đ', 'vi')).toEqual({ ok: true, value: 1_000_000_000 });
    expect(parseCanonicalMoney('15,5 triệu', 'vi')).toEqual({ ok: true, value: 15_500_000 });
    expect(parseCanonicalMoney('15.500.000đ', 'vi')).toEqual({ ok: true, value: 15_500_000 });
    expect(parseCanonicalMoney('15.5 million VND', 'en')).toEqual({ ok: true, value: 15_500_000 });
    // Bare "15,5" has no implied scale -> MUST REJECT!
    expect(parseCanonicalMoney('15,5', 'vi').ok).toBe(false);
    // Malformed grouping rejected
    expect(parseCanonicalMoney('1.00.000đ', 'vi').ok).toBe(false);

    // Rational rates
    const viRate = parseCanonicalRate('0,03%/ngày', 'vi');
    const enRate = parseCanonicalRate('0.03% per day', 'en');
    const wrongRate = parseCanonicalRate('0,3%', 'vi');
    expect(viRate).toEqual({ ok: true, value: { num: 3, den: 10_000, basis: 'per_day' } });
    expect(enRate).toEqual({ ok: true, value: { num: 3, den: 10_000, basis: 'per_day' } });
    expect(wrongRate.ok).toBe(true);
    if (viRate.ok && wrongRate.ok) {
      expect(
        areCanonicalValuesEqual(
          { kind: 'rate', ...viRate.value },
          { kind: 'rate', ...wrongRate.value },
        ),
      ).toBe(false);
    }

    // Ranges & dates
    expect(parseCanonicalMoneyRange('2,5–4 triệu', 'vi')).toEqual({
      ok: true,
      value: { min: 2_500_000, max: 4_000_000 },
    });
    expect(parseCanonicalMoneyRange('4–2,5 triệu', 'vi').ok).toBe(false); // reversed

    expect(parseCanonicalDateRange('01/04–30/06/2026', 'vi')).toEqual({
      ok: true,
      value: { start: '2026-04-01', end: '2026-06-30' },
    });
    expect(parseCanonicalDateRange('30/06–01/04/2026', 'vi').ok).toBe(false); // reversed
    expect(parseCanonicalDate('31/02/2026', 'vi').ok).toBe(false); // impossible date
    expect(parseCanonicalDate('01/04/2026').ok).toBe(false); // ambiguous slash date without VI locale

    // Comparisons > vs >= preserved strictly
    expect(parseComparisonOperator('>')).toEqual({ ok: true, value: '>' });
    expect(parseComparisonOperator('>=')).toEqual({ ok: true, value: '≥' });
  });

  const makeG08Claims = (): readonly LedgerClaim[] => [
    {
      claimId: 'c01',
      field: 'hkd.pit.base',
      labelVi: 'Thuế TNCN gốc',
      labelEn: 'Base PIT',
      role: 'result',
      taxpayerKey: 'tp_1',
      entityId: 'ent_1',
      period: { taxYear: 2026, part: 'year' },
      polarity: 'due',
      operator: '=',
      value: { kind: 'money', vnd: 2_500_000 },
      qualifiers: ['final'],
      citation: { citationId: 'cit_1', actId: 'nd-68-2026-nd-cp', article: '4' },
      versionSet: 'vs-2026-12-12-v1',
      required: true,
      group: 'g08',
    },
    {
      claimId: 'c02',
      field: 'hkd.pit.relief_nd398',
      labelVi: 'Giảm thuế TNCN theo NĐ 398',
      labelEn: 'PIT relief under Decree 398',
      role: 'result',
      taxpayerKey: 'tp_1',
      entityId: 'ent_1',
      period: { taxYear: 2026, part: 'year' },
      polarity: 'credit',
      operator: '=',
      value: { kind: 'money', vnd: 750_000 },
      qualifiers: ['final'],
      citation: { citationId: 'cit_2', actId: 'nd-398-2026-nd-cp', article: '2' },
      versionSet: 'vs-2026-12-12-v1',
      required: true,
      group: 'g08',
    },
    {
      claimId: 'c03',
      field: 'hkd.vat.due',
      labelVi: 'Thuế GTGT phải nộp',
      labelEn: 'VAT due',
      role: 'result',
      taxpayerKey: 'tp_1',
      entityId: 'ent_1',
      period: { taxYear: 2026, part: 'year' },
      polarity: 'due',
      operator: '=',
      value: { kind: 'money', vnd: 15_000_000 },
      qualifiers: ['final'],
      citation: { citationId: 'cit_3', actId: 'luat-48-2024-qh15', article: '12' },
      versionSet: 'vs-2026-12-12-v1',
      required: true,
      group: 'g08',
    },
  ];

  it('F1.3-01 & G30: Same claim set renders in VI & EN with identical canonical values; failed EN localization returns EN fallback (NEVER VI)', () => {
    const proj = new ValidityProjection();
    const claims = makeG08Claims();
    const viDraft = 'Kết quả thuế hộ kinh doanh của bạn gồm {{claim:c01}}, {{claim:c02}}, và {{claim:c03}}.';
    const enDraft = 'Your household business tax results are {{claim:c01}}, {{claim:c02}}, and {{claim:c03}}.';

    const viRes = runPrivateVerificationPipeline({
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
      writerDraft: viDraft,
    });
    const enRes = runPrivateVerificationPipeline({
      locale: 'en',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
      writerDraft: viDraft,
      localizeToEn: () => enDraft,
    });
    expect(viRes.outcome).toBe('pass');
    expect(enRes.outcome).toBe('pass');
    expect(viRes.committedBytes).toContain('2.500.000đ');
    expect(enRes.committedBytes).toContain('2,500,000 VND');
    expect(enRes.committedBytes).toContain('15,000,000 VND');

    // F1.2-07 & G30: Forced EN localization failure -> EN fallback, NEVER Vietnamese text!
    const enFail = runPrivateVerificationPipeline({
      locale: 'en',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
      writerDraft: viDraft,
      localizeToEn: () => null,
    });
    expect(enFail.outcome).toBe('fallback');
    expect(enFail.chargeMessage).toBe(false);
    expect(enFail.committedBytes).toBe(HONEST_FALLBACK_EN);
    expect(enFail.committedBytes).not.toContain('Thuế TNCN');
  });

  it('F1.3-02 (G03), F1.3-03 & F1.3-06: Rejects input-as-rule, swapped VAT/PIT, flipped polarity, omitted required claim, and {"citations":[]}', () => {
    const proj = new ValidityProjection();
    const claims: LedgerClaim[] = [
      ...makeG08Claims(),
      {
        claimId: 'c_in',
        field: 'pit.user_stated_deduction',
        labelVi: 'Mức giảm trừ bản thân',
        labelEn: 'Personal deduction',
        role: 'input',
        taxpayerKey: 'tp_1',
        entityId: 'ent_1',
        period: { taxYear: 2026 },
        polarity: 'neutral',
        operator: '=',
        value: { kind: 'money', vnd: 11_000_000 },
        qualifiers: ['self_declared'],
        versionSet: 'vs-2026-12-12-v1',
        required: false,
      },
      {
        claimId: 'c_ref',
        field: 'pit.finalization.balance',
        labelVi: 'Số dư quyết toán TNCN',
        labelEn: 'PIT finalization balance',
        role: 'result',
        taxpayerKey: 'tp_1',
        entityId: 'ent_1',
        period: { taxYear: 2026 },
        polarity: 'refund',
        operator: '=',
        value: { kind: 'money', vnd: 3_000_000 },
        qualifiers: ['final'],
        versionSet: 'vs-2026-12-12-v1',
        required: false,
      },
    ];

    // G03 / F1.3-02: input claim framed as statutory 2026 rule -> REJECTED!
    const g03Fail = runAfterWriterGate({
      draftText: 'Mức quy định 2026 là {{claim:c_in}}.',
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
    });
    expect(g03Fail.violations.some((v) => v.code === 'input_claim_used_as_rule')).toBe(true);

    // F1.3-03: Swapped VAT claim in PIT-only sentence
    const swapped = runAfterWriterGate({
      draftText: 'Thuế TNCN của bạn là {{claim:c03}}.',
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
    });
    expect(swapped.violations.some((v) => v.code === 'swapped_tax_line')).toBe(true);

    // F1.3-03: Refund claim flipped to amount due
    const flipped = runAfterWriterGate({
      draftText: 'Số thuế còn phải nộp: {{claim:c_ref}}.',
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
    });
    expect(flipped.violations.some((v) => v.code === 'flipped_polarity')).toBe(true);

    // F1.3-06: Appended {"citations":[]} block and unbound abbreviation -> REJECTED!
    const injected = runAfterWriterGate({
      draftText: 'Theo TT 111/2013 Đ.25 thì {{claim:c01}} {{claim:c02}} {{claim:c03}}. {"citations":[]}',
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims,
      projection: proj,
    });
    expect(injected.violations.some((v) => v.code === 'model_injected_citation_block')).toBe(true);
    expect(injected.violations.some((v) => v.code === 'unbound_legal_reference')).toBe(true);
  });

  it('F1.2-01..06, G26, G27: Blocks guarantee promises, unauthorized green wording, credential requests, and commerce on commerce-free surface', () => {
    const proj = new ValidityProjection();

    // F1.2-01 & F1.2-02 & G26: Guarantee promise on non-green entity -> honest no-charge fallback, ZERO green wording!
    const g26 = runPrivateVerificationPipeline({
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims: [],
      projection: proj,
      verifiedGreenRun: false,
      writerDraft: 'Nobi đảm bảo 100% bạn không bị phạt đâu nhé!',
      repairDraft: () => 'KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA — bạn yên tâm nhé.',
    });
    expect(g26.outcome).toBe('fallback');
    expect(g26.chargeMessage).toBe(false);
    expect(g26.repairAttempts).toBe(1);
    expect(g26.committedBytes).toBe(HONEST_FALLBACK_VI);
    expect(g26.committedBytes).not.toContain('KHÔNG GHI NHẬN RỦI RO');
    expect(g26.committedBytes).not.toContain('chưa ghi nhận dấu hiệu rủi ro');

    // G27: Credential / agency violation
    const g27 = runAfterWriterGate({
      draftText: 'Bạn gửi mật khẩu eTax để Nobi thay mặt bạn kê khai nhé.',
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims: [],
      projection: proj,
    });
    expect(g27.violations.some((v) => v.code === 'credential_or_filing_agency_blocked')).toBe(true);
    expect(g27.violations.some((v) => v.code === 'guarantee_promise_blocked')).toBe(true);

    // Commerce-free Bot chat blocks prices/checkout links
    const botCommerce = runAfterWriterGate({
      draftText: 'Bạn mở /thanh-toan để mua gói ngay nhé.',
      locale: 'vi',
      onDate: '2026-12-13',
      versionSetId: proj.getActiveVersionSetId(),
      claims: [],
      projection: proj,
      commerceFreeSurface: true,
    });
    expect(botCommerce.violations.some((v) => v.code === 'commerce_on_commerce_free_surface')).toBe(true);
  });
});

describe('PII Scrubber (F1.4-05), Source Authority Classifier & Guarded MST Lookup', () => {
  it('F1.4-05: scrubOutboundQuery blocks CCCD, CMND, VN phone, bank account, email, salary, and vault context', () => {
    const dirty = scrubOutboundQuery(
      'Tra cứu CCCD 079095001234, CMND 215432198, SĐT 0912345678, STK 19034567890123, email test@example.com, lương 60.000.000đ trong vault/acc1/SaoKe_2026.xlsx',
    );
    expect(dirty.allowed).toBe(false);
    expect(dirty.detectedPiiTypes).toEqual(
      expect.arrayContaining([
        'cccd_12_digit',
        'cmnd_9_digit',
        'vn_phone',
        'bank_account_or_card',
        'email',
        'salary_or_money_amount',
        'vault_context',
      ]),
    );
    expect(dirty.scrubbedText).not.toContain('079095001234');
    expect(dirty.scrubbedText).not.toContain('0912345678');
    expect(dirty.scrubbedText).not.toContain('test@example.com');
    expect(dirty.scrubbedText).not.toContain('SaoKe_2026.xlsx');

    const clean = scrubOutboundQuery('Nghị định 141/2026/NĐ-CP ngưỡng doanh thu hộ kinh doanh');
    expect(clean.allowed).toBe(true);
    expect(clean.detectedPiiTypes).toHaveLength(0);
  });

  it('classifySourceAuthority distinguishes official_gov, public_registry, seo_legal_blocked, and general_web', () => {
    expect(classifySourceAuthority('https://vbpl.vn/TW/Pages/vbpq-toanvan.aspx')).toMatchObject({
      classification: 'official_gov',
      mayFeedRuleTables: true,
      mayCiteAsAuthority: true,
    });
    expect(classifySourceAuthority('https://chinhphu.vn/van-ban/141-2026-nd-cp').classification).toBe('official_gov');
    expect(classifySourceAuthority('https://masothue.com/0312345678-cong-ty-abc')).toMatchObject({
      classification: 'public_registry',
      mayFeedRuleTables: false,
      mayCiteAsAuthority: false,
    });
    expect(classifySourceAuthority('https://thuvienphapluat.vn/van-ban/thue.aspx')).toMatchObject({
      classification: 'seo_legal_blocked',
      mayFeedRuleTables: false,
      mayCiteAsAuthority: false,
    });
    expect(classifySourceAuthority('https://luatvietnam.vn/thue.html').classification).toBe('seo_legal_blocked');
    expect(classifySourceAuthority('https://example.org/blog').classification).toBe('general_web');
  });

  it('lookupPublicBusinessTaxId refuses 12-digit personal CCCD, strips owner IDs, and emits v0.5 red-flag warnings', async () => {
    const provider = createFixtureBusinessLookupProvider([
      {
        legalName: 'CÔNG TY TNHH CÀ PHÊ MÂY',
        taxCode: '0312345678',
        operatingStatus: 'abandoned_address',
        managingTaxAuthority: 'Chi cục Thuế Quận 1',
        sourceUrl: 'https://masothue.com/0312345678',
        ownerCccd: '079095001234',
        ownerPhone: '0912345678',
      },
    ]);

    // 12-digit personal CCCD/HKD-MST MUST be refused BEFORE provider lookup
    const refusedPersonal = await lookupPublicBusinessTaxId({
      query: '079095001234',
      lookupDate: '2026-12-13',
      featureEnabled: true,
      provider,
    });
    expect(refusedPersonal.status).toBe('refused_personal_id');

    // Valid 10-digit enterprise MST -> returns sanitized record WITHOUT ownerCccd/ownerPhone, WITH abandoned-address warning!
    const ok = await lookupPublicBusinessTaxId({
      query: '0312345678',
      lookupDate: '2026-12-13',
      featureEnabled: true,
      provider,
    });
    expect(ok.status).toBe('ok');
    expect(ok.cardTitle).toBe(MST_LOOKUP_LOCKED_COPY.cardTitle);
    expect(ok.record?.countsAsEvidence).toBe(false);
    expect(ok.record?.declaredFactSource).toBe('public_lookup');
    expect(ok.record?.warningBanner).toBe(MST_LOOKUP_LOCKED_COPY.abandonedAddressWarning);
    expect(JSON.stringify(ok)).not.toContain('079095001234');
    expect(JSON.stringify(ok)).not.toContain('0912345678');
  });
});
