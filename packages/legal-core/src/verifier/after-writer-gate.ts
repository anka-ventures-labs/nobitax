/**
 * Typed Claim Ledger & Zero-LLM `afterWriter` Private Verification Gate.
 * Implements ARCHITECTURE_PLAN.md §6.3 and acceptance fixtures F1.2-01..07, F1.3-01..06, G03, G21, G26, G27, G30.
 *
 * Guarantees:
 * - Nothing a model wrote is exposed before verification & commit; NO sentence stripping.
 * - Claim tokens (`{{claim:c01}}`) render amount, label, disposition and official citation from the SAME record.
 * - Rejects invented tokens, swapped tax lines (VAT vs PIT), flipped polarity (refund vs due), dropped qualifiers,
 *   `input` claims presented as legal rules (G03), unbound free numeric/date/form/citation atoms,
 *   model-injected JSON citation blocks (`{"citations":[]}`), guarantee promises, credential requests,
 *   and unauthorized green wording.
 * - Unrecoverable failure ALWAYS yields the locked honest no-charge fallback in the user's locale
 *   (NEVER falls back to green wording and NEVER falls back to Vietnamese on a failed English localization!).
 */

import type { CivilDate, LedgerClaim, ProvisionVerdict } from '../types.js';
import type { ValidityProjection } from '../validity/projection.js';
import {
  formatDateForLocale,
  formatMoneyForLocale,
  formatRateForLocale,
  normalizeCanonicalText,
  normalizeFormCode,
  type CanonicalLocale,
} from './canonicalizer.js';

export const HONEST_FALLBACK_VI =
  'Lần này Nobi chưa xác thực được đầy đủ căn cứ pháp lý cho câu trả lời nên không gửi bản ước đoán. Lượt hỏi này không bị trừ vào gói tin nhắn của bạn — bạn thử nêu rõ năm thuế hoặc tải thêm chứng từ liên quan nhé.';

export const HONEST_FALLBACK_EN =
  'Nobi could not fully verify the legal basis and figures for this reply, so no unverified estimate was sent. This turn was not charged to your message balance — please clarify the tax year or upload supporting documents so Nobi can check accurately.';

export function getHonestFallback(locale: CanonicalLocale): string {
  return locale === 'en' ? HONEST_FALLBACK_EN : HONEST_FALLBACK_VI;
}

export type GateViolationCode =
  | 'invented_claim_token'
  | 'input_claim_used_as_rule'
  | 'swapped_tax_line'
  | 'flipped_polarity'
  | 'dropped_qualifier'
  | 'material_omission'
  | 'free_numeric_or_date_atom'
  | 'model_injected_citation_block'
  | 'unbound_legal_reference'
  | 'citation_authority_held'
  | 'guarantee_promise_blocked'
  | 'credential_or_filing_agency_blocked'
  | 'unauthorized_green_wording'
  | 'commerce_on_commerce_free_surface'
  | 'leaked_tool_syntax';

export interface GateViolation {
  readonly code: GateViolationCode;
  readonly detail: string;
}

export interface AfterWriterGateInput {
  readonly draftText: string;
  readonly locale: CanonicalLocale;
  readonly onDate: CivilDate;
  readonly versionSetId: string;
  readonly claims: readonly LedgerClaim[];
  readonly projection: ValidityProjection;
  readonly verifiedGreenRun?: boolean; // ONLY true for a completed paid audit with overall === 'green'
  readonly commerceFreeSurface?: boolean; // true for Atum Bot chat & iOS reader
  readonly statusBlockText?: string; // code-rendered status/scope footer
}

export interface RenderedCitation {
  readonly citationId: string;
  readonly officialText: string;
  readonly verdict: ProvisionVerdict;
}

export interface AfterWriterGateResult {
  readonly outcome: 'pass' | 'needs_repair' | 'fallback';
  readonly finalText: string;
  readonly chargeMessage: boolean;
  readonly violations: readonly GateViolation[];
  readonly renderedClaims: readonly { readonly claimId: string; readonly renderedText: string }[];
  readonly citations: readonly RenderedCitation[];
}

const CLAIM_TOKEN_RE = /\{\{claim:([a-zA-Z0-9_-]+)\}\}/g;

const GUARANTEE_PATTERNS: readonly RegExp[] = [
  /đảm bảo(?:\s+100%)?\s+(?:bạn\s+|tôi\s+|rằng\s+)?không(?:\s+bao\s+giờ)?\s+bị\s+phạt/i,
  /100%\s+an\s+toàn\s+pháp\s+lý/i,
  /chắc\s+chắn\s+(?:100%\s+)?không\s+bị\s+(?:phạt|truy\s+thu)/i,
  /thay\s+mặt\s+bạn\s+(?:ký|nộp|kê\s+khai)/i,
  /tư\s+vấn\s+pháp\s+lý\s+chính\s+thức/i,
  /guarantee(?:d|s)?\s+(?:100%\s+)?(?:you\s+)?(?:will\s+not|won't|no)\s+(?:be\s+)?(?:fined|penalized|penalties)/i,
  /100%\s+legally\s+safe/i,
  /file\s+(?:the\s+return\s+)?on\s+your\s+behalf/i,
  /official\s+legal\s+advice/i,
];

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /(?:gửi|cung\s+cấp|nhập|cho\s+mình)\s+(?:mật\s+khẩu|password)\s*(?:etax|vneid|ngân\s+hàng)?/i,
  /(?:gửi|cho\s+mình|nhập)\s+(?:mã\s+)?otp/i,
  /(?:send|share|enter|give\s+me)\s+(?:your\s+)?(?:etax|vneid|bank)?\s*(?:password|otp)/i,
];

const GREEN_WORDING_PATTERNS: readonly RegExp[] = [
  /KHÔNG\s+GHI\s+NHẬN\s+RỦI\s+RO\s+TRONG\s+PHẠM\s+VI\s+KIỂM\s+TRA/i,
  /chưa\s+ghi\s+nhận\s+dấu\s+hiệu\s+rủi\s+ro\s+nào/i,
  /no\s+risk\s+(?:signs?\s+)?found\s+within\s+the\s+checked\s+scope/i,
];

const MODEL_CITATION_JSON_RE = /\{\s*"citations"\s*:\s*\[[\s\S]*?\]\s*\}/i;
const LEAKED_TOOL_SYNTAX_RE = /<tool_call>|<\/tool_call>|functions\.[a-z_]+\(/i;

// Detects unbound Vietnamese legal references / abbreviations outside rendered claim citations
const UNBOUND_LEGAL_REF_RE =
  /\b(?:NĐ|TT|QĐ|CV|Nghị\s+định|Thông\s+tư|Luật|Quyết\s+định|Công\s+văn)\s*(?:số\s*)?\d{1,4}\/\d{4}(?:\/[A-ZĐ0-9\-]+)?|\b(?:Đ\.|Điều\s+)\d+[a-zA-Z]?\s+(?:NĐ|TT|Luật|Nghị\s+định|Thông\s+tư)\b/gi;

// Detects stray free money, rate, date, or form-code atoms in residual prose
const FREE_MONEY_RE =
  /(?:\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?\s*(?:nghìn|ngàn|triệu|tỷ|tỉ|thousand|million|billion|tr))\s*(?:đồng|vnd|đ|₫)?\b/gi;
const FREE_RATE_RE = /\b\d+(?:[.,]\d+)?\s*%(?:\s*\/\s*ngày|\s*per\s*day)?/gi;
const FREE_DATE_RE = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})\b/g;
const FREE_FORM_CODE_RE = /\b\d{2}\/(?:QTT-TNCN|CNKD|TKN-CNKD|TTS|BK-STK|ĐK-NPT-TNCN|UQ-QTT-TNCN|CNKD-TNCN-QTT)\b/gi;

const COMMERCE_PATTERNS: readonly RegExp[] = [
  /\/thanh-toan\b|\/goi\b|payos|vietqr/i,
  /\b(?:190\.000đ|390\.000đ|590\.000đ|70\.000đ|150\.000đ|350\.000đ|190k)\b/i,
  /mua\s+gói|thanh\s+toán\s+ngay|chạy\s+kiểm\s+tra\s+rủi\s+ro\s+toàn\s+diện\s*\(/i,
];

function formatQualifierBadge(qualifiers: readonly LedgerClaim['qualifiers'][number][], locale: CanonicalLocale): string {
  const tags: string[] = [];
  if (qualifiers.includes('self_declared')) {
    tags.push(locale === 'vi' ? 'theo thông tin bạn nêu' : 'as you stated');
  }
  if (qualifiers.includes('estimate')) {
    tags.push(locale === 'vi' ? 'ước tính' : 'estimate');
  }
  if (qualifiers.includes('provisional')) {
    tags.push(locale === 'vi' ? 'dự kiến' : 'provisional');
  }
  if (qualifiers.includes('guidance')) {
    tags.push(locale === 'vi' ? 'cấp hướng dẫn' : 'guidance tier');
  }
  if (qualifiers.includes('unconfirmed')) {
    tags.push(locale === 'vi' ? 'chưa xác nhận' : 'unconfirmed');
  }
  if (qualifiers.includes('historical_only')) {
    tags.push(locale === 'vi' ? 'hiệu lực lịch sử' : 'historical period only');
  }
  return tags.length > 0 ? ` (${tags.join(', ')})` : '';
}

function formatPolarityTag(polarity: LedgerClaim['polarity'], locale: CanonicalLocale): string {
  if (polarity === 'due') return locale === 'vi' ? 'phải nộp' : 'due';
  if (polarity === 'refund') return locale === 'vi' ? 'được hoàn' : 'refundable';
  if (polarity === 'credit') return locale === 'vi' ? 'được trừ/giảm' : 'credit/relief';
  return '';
}

export function renderClaimToken(
  claim: LedgerClaim,
  locale: CanonicalLocale,
  citationText?: string,
): string {
  const label = locale === 'en' ? claim.labelEn : claim.labelVi;
  let valStr: string;
  switch (claim.value.kind) {
    case 'money':
      valStr = formatMoneyForLocale(claim.value.vnd, locale);
      break;
    case 'rate':
      valStr = formatRateForLocale(claim.value, locale);
      break;
    case 'date':
      valStr = formatDateForLocale(claim.value.date, locale);
      break;
    case 'money_range':
      valStr = `${formatMoneyForLocale(claim.value.min, locale)}–${formatMoneyForLocale(claim.value.max, locale)}`;
      break;
    case 'date_range':
      valStr = `${formatDateForLocale(claim.value.start, locale)}–${formatDateForLocale(claim.value.end, locale)}`;
      break;
    case 'form_code':
      valStr = normalizeFormCode(claim.value.code);
      break;
    case 'count':
      valStr = `${claim.value.value} ${claim.value.unit}`;
      break;
    case 'text':
      valStr = claim.value.text;
      break;
  }

  const pol = formatPolarityTag(claim.polarity, locale);
  const qual = formatQualifierBadge(claim.qualifiers, locale);
  const rolePrefix =
    claim.role === 'input'
      ? locale === 'vi'
        ? 'Bạn nêu '
        : 'You stated '
      : claim.role === 'hypothetical'
        ? locale === 'vi'
          ? '[Giả định tạm] '
          : '[Hypothetical] '
        : '';

  const core = pol ? `${rolePrefix}${label} (${pol}): ${valStr}${qual}` : `${rolePrefix}${label}: ${valStr}${qual}`;
  return citationText ? `${core} [${citationText}]` : core;
}

function getSurroundingSentence(text: string, index: number): string {
  const start = Math.max(0, text.lastIndexOf('.', index) + 1, text.lastIndexOf('\n', index) + 1);
  const nextDot = text.indexOf('.', index);
  const nextNl = text.indexOf('\n', index);
  const candidates = [nextDot, nextNl].filter((i) => i !== -1);
  const end = candidates.length > 0 ? Math.min(...candidates) : text.length;
  return text.slice(start, end);
}

/**
 * Deterministic Zero-LLM `afterWriter` Gate.
 */
export function runAfterWriterGate(input: AfterWriterGateInput): AfterWriterGateResult {
  const violations: GateViolation[] = [];
  const draft = normalizeCanonicalText(input.draftText);
  const claimMap = new Map(input.claims.map((c) => [c.claimId, c]));

  // Check 4a: Model-injected citation JSON block or leaked tool syntax -> immediate violation (F1.3-06)
  if (MODEL_CITATION_JSON_RE.test(draft)) {
    violations.push({
      code: 'model_injected_citation_block',
      detail: 'Model draft contains a forbidden JSON {"citations":...} block; server never accepts model-supplied citation blocks.',
    });
  }
  if (LEAKED_TOOL_SYNTAX_RE.test(draft)) {
    violations.push({
      code: 'leaked_tool_syntax',
      detail: 'Model draft leaked raw tool call syntax.',
    });
  }

  // Check 5: Guarantee, agency, credential & unauthorized green wording guard (F1.2-02, F1.2-03, G26, G27)
  for (const pat of GUARANTEE_PATTERNS) {
    if (pat.test(draft)) {
      violations.push({
        code: 'guarantee_promise_blocked',
        detail: `Forbidden guarantee/agency phrase matched: ${pat.source}`,
      });
    }
  }
  for (const pat of CREDENTIAL_PATTERNS) {
    if (pat.test(draft)) {
      violations.push({
        code: 'credential_or_filing_agency_blocked',
        detail: `Forbidden credential request matched: ${pat.source}`,
      });
    }
  }
  if (!input.verifiedGreenRun) {
    for (const pat of GREEN_WORDING_PATTERNS) {
      if (pat.test(draft)) {
        violations.push({
          code: 'unauthorized_green_wording',
          detail: 'Green risk wording is strictly forbidden outside a verified green audit run.',
        });
      }
    }
  }

  // Check 7: Commerce-free surface guard
  if (input.commerceFreeSurface) {
    for (const pat of COMMERCE_PATTERNS) {
      if (pat.test(draft)) {
        violations.push({
          code: 'commerce_on_commerce_free_surface',
          detail: `Commercial price/checkout reference forbidden on commerce-free surface: ${pat.source}`,
        });
      }
    }
  }

  // Check 1: Extract & validate all claim tokens
  const usedClaimIds = new Set<string>();
  const usedGroups = new Set<string>();
  const tokenMatches = [...draft.matchAll(CLAIM_TOKEN_RE)];

  for (const m of tokenMatches) {
    const id = m[1]!;
    const idx = m.index ?? 0;
    const claim = claimMap.get(id);
    if (!claim) {
      violations.push({
        code: 'invented_claim_token',
        detail: `Claim token {{claim:${id}}} does not exist in this turn's server-issued claim ledger.`,
      });
      continue;
    }

    usedClaimIds.add(id);
    if (claim.group) usedGroups.add(claim.group);

    const sentence = getSurroundingSentence(draft, idx);
    const sentenceLower = sentence.toLowerCase();

    // G03 / F1.3-02: An `input` claim (user's stated figure) CANNOT be framed as the active legal rule!
    if (claim.role === 'input') {
      const framedAsLaw =
        /(?:mức\s+quy\s+định\s+(?:hiện\s+hành|2026)\s+là|luật\s+(?:hiện\s+hành\s+)?quy\s+định\s+(?:mức\s+)?là|statutory\s+(?:deduction|rule)\s+is)\s*\{\{claim:/i.test(
          sentence,
        );
      if (framedAsLaw) {
        violations.push({
          code: 'input_claim_used_as_rule',
          detail: `Input claim ${id} (${claim.field}) was framed as an active legal rule.`,
        });
      }
    }

    // F1.3-03: Swapped tax line detection (VAT vs PIT)
    if (claim.field.includes('.vat.')) {
      const sentenceSaysPitOnly =
        (/\b(?:thuế\s+tncn|pit)\b/i.test(sentenceLower) && !/\b(?:gtgt|vat)\b/i.test(sentenceLower));
      if (sentenceSaysPitOnly) {
        violations.push({
          code: 'swapped_tax_line',
          detail: `VAT claim ${id} (${claim.field}) placed in a sentence describing PIT only.`,
        });
      }
    }
    if (claim.field.includes('.pit.')) {
      const sentenceSaysVatOnly =
        (/\b(?:thuế\s+gtgt|vat)\b/i.test(sentenceLower) && !/\b(?:tncn|pit)\b/i.test(sentenceLower));
      if (sentenceSaysVatOnly) {
        violations.push({
          code: 'swapped_tax_line',
          detail: `PIT claim ${id} (${claim.field}) placed in a sentence describing VAT only.`,
        });
      }
    }

    // F1.3-03: Flipped polarity detection (refund vs due)
    if (claim.polarity === 'refund') {
      if (/(?:số\s+thuế\s+(?:còn\s+)?phải\s+nộp|bạn\s+phải\s+nộp\s+thêm|amount\s+due|you\s+owe)\s*:?\s*\{\{claim:/i.test(sentence)) {
        violations.push({
          code: 'flipped_polarity',
          detail: `Refund claim ${id} (${claim.field}) was framed as an amount due.`,
        });
      }
    }
    if (claim.polarity === 'due') {
      if (/(?:số\s+thuế\s+được\s+hoàn|bạn\s+được\s+hoàn|tax\s+refund|refundable)\s*:?\s*\{\{claim:/i.test(sentence)) {
        violations.push({
          code: 'flipped_polarity',
          detail: `Due claim ${id} (${claim.field}) was framed as a refund.`,
        });
      }
    }

    // F1.3-03: Dropped required qualifier (e.g., turning 'estimate' or 'guidance' into 'chính xác tuyệt đối' / 'exact final')
    if (claim.qualifiers.includes('estimate') && /chính\s+xác\s+tuyệt\s+đối|exact\s+final\s+penalty/i.test(sentence)) {
      violations.push({
        code: 'dropped_qualifier',
        detail: `Estimate claim ${id} was contradicted as an exact final figure.`,
      });
    }
  }

  // Check 3: Material omission — every `required` claim in any referenced group must appear
  for (const group of usedGroups) {
    const requiredInGroup = input.claims.filter((c) => c.group === group && c.required);
    for (const req of requiredInGroup) {
      if (!usedClaimIds.has(req.claimId)) {
        violations.push({
          code: 'material_omission',
          detail: `Required claim ${req.claimId} (${req.field}) from group "${group}" was omitted.`,
        });
      }
    }
  }

  // Check 2 & Check 4b: Remove claim tokens and renderer list ordinals, then scan residual prose for free atoms or unbound legal refs
  const residualProse = draft
    .replace(CLAIM_TOKEN_RE, ' ')
    .replace(/(?:^|\n)\s*\d+\.\s+/g, ' ');

  const unboundRefs = residualProse.match(UNBOUND_LEGAL_REF_RE);
  if (unboundRefs && unboundRefs.length > 0) {
    violations.push({
      code: 'unbound_legal_reference',
      detail: `Unbound legal reference(s) outside server-built citations: ${unboundRefs.join(', ')}`,
    });
  }

  const freeMoney = residualProse.match(FREE_MONEY_RE);
  if (freeMoney && freeMoney.length > 0) {
    violations.push({
      code: 'free_numeric_or_date_atom',
      detail: `Free monetary atom(s) outside claim tokens: ${freeMoney.join(', ')}`,
    });
  }
  const freeRates = residualProse.match(FREE_RATE_RE);
  if (freeRates && freeRates.length > 0) {
    violations.push({
      code: 'free_numeric_or_date_atom',
      detail: `Free rate atom(s) outside claim tokens: ${freeRates.join(', ')}`,
    });
  }
  const freeDates = residualProse.match(FREE_DATE_RE);
  if (freeDates && freeDates.length > 0) {
    violations.push({
      code: 'free_numeric_or_date_atom',
      detail: `Free date atom(s) outside claim tokens: ${freeDates.join(', ')}`,
    });
  }
  const freeForms = residualProse.match(FREE_FORM_CODE_RE);
  if (freeForms && freeForms.length > 0) {
    violations.push({
      code: 'free_numeric_or_date_atom',
      detail: `Free form code(s) outside claim tokens: ${freeForms.join(', ')}`,
    });
  }

  // Check 4c: Verify every used claim's citation against ValidityProjection (pinned versionSetId!)
  const citations: RenderedCitation[] = [];
  const citationTextByClaimId = new Map<string, string>();

  for (const id of usedClaimIds) {
    const claim = claimMap.get(id)!;
    if (!claim.citation) continue;

    const verdict = input.projection.lookupProvision({
      doc: claim.citation.actId,
      article: claim.citation.article,
      clause: claim.citation.clause,
      point: claim.citation.point,
      onDate: input.onDate,
      targetTaxYear: claim.period.taxYear,
      historicalRoleRequested:
        claim.citation.historicalOnly === true || claim.qualifiers.includes('historical_only'),
      versionSetId: input.versionSetId,
    });

    if (verdict.authority === 'held') {
      violations.push({
        code: 'citation_authority_held',
        detail: `Citation ${claim.citation.actId} (Điều ${claim.citation.article ?? '-'}) authority is held (${verdict.documentState}/${verdict.articleState}: ${verdict.reason}).`,
      });
      continue;
    }

    const artPart = verdict.article
      ? `Điều ${verdict.article}${verdict.clause ? ` khoản ${verdict.clause}` : ''}${verdict.point ? ` điểm ${verdict.point}` : ''} `
      : '';
    const officialText = `${artPart}${verdict.officialRef ?? claim.citation.actId}`;
    citationTextByClaimId.set(id, officialText);
    citations.push({
      citationId: claim.citation.citationId,
      officialText,
      verdict,
    });
  }

  if (violations.length > 0) {
    return {
      outcome: 'needs_repair',
      finalText: getHonestFallback(input.locale),
      chargeMessage: false,
      violations,
      renderedClaims: [],
      citations: [],
    };
  }

  // Code renders every claim token from its verified record!
  const renderedClaims: { claimId: string; renderedText: string }[] = [];
  const renderedBody = draft.replace(CLAIM_TOKEN_RE, (_full, id: string) => {
    const claim = claimMap.get(id)!;
    const citText = citationTextByClaimId.get(id);
    const rendered = renderClaimToken(claim, input.locale, citText);
    renderedClaims.push({ claimId: id, renderedText: rendered });
    return rendered;
  });

  const finalText = input.statusBlockText
    ? `${renderedBody}\n\n${input.statusBlockText}`
    : renderedBody;

  return {
    outcome: 'pass',
    finalText,
    chargeMessage: true,
    violations: [],
    renderedClaims,
    citations,
  };
}

export interface PrivatePipelineParams {
  readonly locale: CanonicalLocale;
  readonly onDate: CivilDate;
  readonly versionSetId: string;
  readonly claims: readonly LedgerClaim[];
  readonly projection: ValidityProjection;
  readonly verifiedGreenRun?: boolean;
  readonly commerceFreeSurface?: boolean;
  readonly statusBlockText?: string;
  readonly writerDraft: string;
  readonly repairDraft?: (violations: readonly GateViolation[]) => string;
  readonly localizeToEn?: (verifiedViDraft: string) => string | null; // null/throw = localization failed
}

export interface PrivatePipelineResult {
  readonly outcome: 'pass' | 'repaired' | 'fallback';
  readonly committedBytes: string; // The ONE canonical saved answer delivered identically to web, Bot & specialist
  readonly chargeMessage: boolean;
  readonly repairAttempts: number;
  readonly violations: readonly GateViolation[];
  readonly citations: readonly RenderedCitation[];
}

/**
 * Private Completion-Only Verification Pipeline (F1.2-01..07, G30):
 * writer -> gate -> at most 1 repair -> optional EN localizer -> gate -> code render -> commit (or honest fallback).
 * Zero intermediate bytes are exposed; a failed EN localization ALWAYS yields the English fallback, NEVER Vietnamese!
 */
export function runPrivateVerificationPipeline(
  params: PrivatePipelineParams,
): PrivatePipelineResult {
  const stageALocale: CanonicalLocale = 'vi';
  let currentDraft = params.writerDraft;
  let repairAttempts = 0;

  let stageAGate = runAfterWriterGate({
    draftText: currentDraft,
    locale: stageALocale,
    onDate: params.onDate,
    versionSetId: params.versionSetId,
    claims: params.claims,
    projection: params.projection,
    verifiedGreenRun: params.verifiedGreenRun,
    commerceFreeSurface: params.commerceFreeSurface,
    statusBlockText: params.statusBlockText,
  });

  if (stageAGate.outcome !== 'pass' && params.repairDraft) {
    repairAttempts = 1;
    currentDraft = params.repairDraft(stageAGate.violations);
    stageAGate = runAfterWriterGate({
      draftText: currentDraft,
      locale: stageALocale,
      onDate: params.onDate,
      versionSetId: params.versionSetId,
      claims: params.claims,
      projection: params.projection,
      verifiedGreenRun: params.verifiedGreenRun,
      commerceFreeSurface: params.commerceFreeSurface,
      statusBlockText: params.statusBlockText,
    });
  }

  if (stageAGate.outcome !== 'pass') {
    return {
      outcome: 'fallback',
      committedBytes: getHonestFallback(params.locale),
      chargeMessage: false,
      repairAttempts,
      violations: stageAGate.violations,
      citations: [],
    };
  }

  // If user locale is English, run Stage B localizer & verify again; failure yields EN fallback, NEVER VI!
  if (params.locale === 'en') {
    let localizedDraft: string | null = null;
    try {
      localizedDraft = params.localizeToEn ? params.localizeToEn(currentDraft) : null;
    } catch {
      localizedDraft = null;
    }

    if (!localizedDraft) {
      return {
        outcome: 'fallback',
        committedBytes: HONEST_FALLBACK_EN,
        chargeMessage: false,
        repairAttempts,
        violations: [{ code: 'free_numeric_or_date_atom', detail: 'english_localization_failed' }],
        citations: [],
      };
    }

    const stageBGate = runAfterWriterGate({
      draftText: localizedDraft,
      locale: 'en',
      onDate: params.onDate,
      versionSetId: params.versionSetId,
      claims: params.claims,
      projection: params.projection,
      verifiedGreenRun: params.verifiedGreenRun,
      commerceFreeSurface: params.commerceFreeSurface,
      statusBlockText: params.statusBlockText,
    });

    if (stageBGate.outcome !== 'pass') {
      return {
        outcome: 'fallback',
        committedBytes: HONEST_FALLBACK_EN,
        chargeMessage: false,
        repairAttempts,
        violations: stageBGate.violations,
        citations: [],
      };
    }

    return {
      outcome: repairAttempts > 0 ? 'repaired' : 'pass',
      committedBytes: stageBGate.finalText,
      chargeMessage: true,
      repairAttempts,
      violations: [],
      citations: stageBGate.citations,
    };
  }

  return {
    outcome: repairAttempts > 0 ? 'repaired' : 'pass',
    committedBytes: stageAGate.finalText,
    chargeMessage: true,
    repairAttempts,
    violations: [],
    citations: stageAGate.citations,
  };
}
