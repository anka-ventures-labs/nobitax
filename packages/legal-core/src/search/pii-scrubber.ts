/**
 * Deterministic Outbound PII Scrubber & Egress Choke Point (F1.4-05).
 * Detects & blocks/masks:
 * - 12-digit CCCD & 9-digit CMND (and personal 12-digit HKD MST)
 * - Vietnam mobile phone numbers (03/05/07/08/09 & +84)
 * - Bank account numbers & 16-digit payment card numbers
 * - Email addresses
 * - Personal salary / financial amounts in outbound search queries
 * - Vault paths, filenames & internal account/entity IDs
 */

export type DetectedPiiKind =
  | 'cccd_12_digit'
  | 'cmnd_9_digit'
  | 'vn_phone'
  | 'bank_account_or_card'
  | 'email'
  | 'salary_or_money_amount'
  | 'vault_context';

export interface ScrubOutboundResult {
  readonly allowed: boolean; // false if outbound search must be blocked due to PII / vault context
  readonly scrubbedText: string;
  readonly detectedPiiTypes: readonly DetectedPiiKind[];
  readonly blockedReasons: readonly string[];
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const VN_PHONE_RE = /(?:\+84|0)(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-9])[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const CARD_16_RE = /\b(?:\d{4}[\s-]?){3}\d{4}\b/g;
const CCCD_12_RE = /\b0\d{11}\b|\b(?:cccd|căn\s+cước|mst\s+cá\s+nhân)\s*:?\s*\d{12}\b|\b\d{12}\b/gi;
const CMND_9_RE = /\b(?:cmnd|chứng\s+minh)\s*:?\s*\d{9}\b|\b\d{9}\b/gi;
const BANK_ACCT_CONTEXT_RE =
  /\b(?:stk|số\s+tài\s+khoản|tài\s+khoản|tk|acct|account)\s*(?:ngân\s+hàng\s*)?:?\s*\d{8,19}\b/gi;
const SALARY_MONEY_RE =
  /\b(?:lương|thu\s+nhập|doanh\s+thu|số\s+dư|salary|income)\s*(?:của\s+(?:tôi|mình)\s*)?(?:là\s*)?\d+(?:[.,]\d+)?\s*(?:triệu|tr|tỷ|tỉ|nghìn|đ|vnd|million)?\b|\b\d{1,3}(?:[.,]\d{3}){2,}\s*(?:đ|₫|vnd|đồng)?\b/gi;
const VAULT_CONTEXT_RE =
  /\b(?:vault\/|artifacts\/|account_id|entity_id|document_id|taxpayer_key)\S*|\b[\w\-]+\.(?:xlsx|xls|csv|pdf|xml|jpg|png)\b/gi;

export interface ScrubOptions {
  /**
   * When true, allows a 10-digit or 10-3 enterprise tax code (MST doanh nghiệp) ONLY,
   * while STILL blocking 12-digit personal CCCD/HKD-MST and all other PII!
   */
  readonly allowEnterpriseTaxCode10Digit?: boolean;
}

export function scrubOutboundQuery(raw: string, options: ScrubOptions = {}): ScrubOutboundResult {
  const normalized = raw.normalize('NFC').trim();
  const detected = new Set<DetectedPiiKind>();
  const reasons: string[] = [];
  let scrubbed = normalized;

  if (EMAIL_RE.test(scrubbed)) {
    detected.add('email');
    reasons.push('Phát hiện địa chỉ email cá nhân trong truy vấn gửi ra ngoài.');
    scrubbed = scrubbed.replace(EMAIL_RE, '[REDACTED_EMAIL]');
  }
  EMAIL_RE.lastIndex = 0;

  if (VN_PHONE_RE.test(scrubbed)) {
    detected.add('vn_phone');
    reasons.push('Phát hiện số điện thoại di động Việt Nam.');
    scrubbed = scrubbed.replace(VN_PHONE_RE, '[REDACTED_PHONE]');
  }
  VN_PHONE_RE.lastIndex = 0;

  if (VAULT_CONTEXT_RE.test(scrubbed)) {
    detected.add('vault_context');
    reasons.push('Phát hiện đường dẫn kho hồ sơ, tên tệp hoặc mã nội bộ tài khoản.');
    scrubbed = scrubbed.replace(VAULT_CONTEXT_RE, '[REDACTED_VAULT]');
  }
  VAULT_CONTEXT_RE.lastIndex = 0;

  if (BANK_ACCT_CONTEXT_RE.test(scrubbed)) {
    detected.add('bank_account_or_card');
    reasons.push('Phát hiện số tài khoản ngân hàng.');
    scrubbed = scrubbed.replace(BANK_ACCT_CONTEXT_RE, '[REDACTED_BANK_ACCOUNT]');
  }
  BANK_ACCT_CONTEXT_RE.lastIndex = 0;

  if (CARD_16_RE.test(scrubbed)) {
    detected.add('bank_account_or_card');
    reasons.push('Phát hiện dãy 16 chữ số dạng số thẻ thanh toán.');
    scrubbed = scrubbed.replace(CARD_16_RE, '[REDACTED_CARD]');
  }
  CARD_16_RE.lastIndex = 0;

  if (CCCD_12_RE.test(scrubbed)) {
    detected.add('cccd_12_digit');
    reasons.push('Phát hiện dãy 12 chữ số dạng số CCCD / mã số thuế cá nhân.');
    scrubbed = scrubbed.replace(CCCD_12_RE, '[REDACTED_CCCD]');
  }
  CCCD_12_RE.lastIndex = 0;

  if (CMND_9_RE.test(scrubbed)) {
    detected.add('cmnd_9_digit');
    reasons.push('Phát hiện dãy 9 chữ số dạng số CMND.');
    scrubbed = scrubbed.replace(CMND_9_RE, '[REDACTED_CMND]');
  }
  CMND_9_RE.lastIndex = 0;

  if (!options.allowEnterpriseTaxCode10Digit) {
    // Also scrub standalone 10-14 digit bank/tax numbers in general web search
    const genericLongDigits = /\b\d{10,14}\b/g;
    if (genericLongDigits.test(scrubbed)) {
      detected.add('bank_account_or_card');
      reasons.push('Phát hiện chuỗi số dài (10–14 chữ số) nghi ngờ số tài khoản hoặc mã định danh.');
      scrubbed = scrubbed.replace(genericLongDigits, '[REDACTED_ID]');
    }
  }

  if (SALARY_MONEY_RE.test(scrubbed)) {
    detected.add('salary_or_money_amount');
    reasons.push('Phát hiện con số lương/doanh thu/tiền tệ cá nhân trong truy vấn gửi ra ngoài.');
    scrubbed = scrubbed.replace(SALARY_MONEY_RE, '[REDACTED_AMOUNT]');
  }
  SALARY_MONEY_RE.lastIndex = 0;

  return {
    allowed: detected.size === 0,
    scrubbedText: scrubbed,
    detectedPiiTypes: [...detected],
    blockedReasons: reasons,
  };
}
