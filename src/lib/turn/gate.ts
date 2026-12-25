import {
  runAfterWriterGate,
  scrubOutboundQuery,
  type DetectedPiiKind,
  type LedgerClaim,
  type RenderedCitation,
} from "@nobitax/legal-core";
import {
  CHAT_COPY,
  FORBIDDEN_GUARANTEE_PATTERNS,
  type CopyLocale,
} from "@/lib/copy/nobi-copy";
import type { TurnSurface } from "@/lib/db";
import { getValidityProjection } from "@/lib/nobi/state";

export interface VerificationGateContext {
  locale: CopyLocale;
  surface: TurnSurface;
  commerceFree: boolean;
  verifiedGreenRun: boolean;
  asOfDate: string;
  entityType: string;
  taxYear: number;
  claims?: readonly LedgerClaim[];
}

export interface GateCheckResult {
  ok: boolean;
  violations: string[];
}

export interface TurnOutputVerificationResult {
  ok: boolean;
  violations: string[];
  renderedText: string;
  citations: readonly RenderedCitation[];
  renderedClaims: readonly { readonly claimId: string; readonly renderedText: string }[];
}

const GREEN_WORDING_PATTERNS: readonly RegExp[] = [
  /KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA/iu,
  /chưa ghi nhận dấu hiệu rủi ro nào trong phạm vi đã kiểm tra/iu,
  /no risk signs? (were )?found/iu,
];

const TOOL_OR_JSON_LEAK_PATTERNS: readonly RegExp[] = [
  /\{\s*"citations"\s*:/iu,
  /<tool_call>/iu,
  /```tool/iu,
];

const COMMERCE_ON_FREE_SURFACE_PATTERNS: readonly RegExp[] = [
  /(?:^|[^\d.,])(?:70|150|190|350|390|590)[.,]000\s*(?:đ|₫|vnđ|vnd|đồng)(?![\p{L}\d])/iu,
  /(?:^|[^\d.,])(?:70|150|190|350|390|590)\s*k(?![\p{L}\d])/iu,
  /\/(?:goi-ho-so|nap-tin-nhan|thanh-toan|buy|checkout)(?:\/|\b|$)/iu,
  /\bpayos\b/iu,
  /\bvietqr\b/iu,
  /\b(?:quét mã vietqr|mua gói|nâng cấp gói)\b/iu,
];

/** Apply the live surface policy to web replies restored on a restricted surface. */
export function hasCommerceText(text: string): boolean {
  return COMMERCE_ON_FREE_SURFACE_PATTERNS.some((pattern) => pattern.test(text));
}

const VIETNAMESE_DIACRITIC_GLOBAL_RE =
  /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/giu;

const HAS_CLAIM_TOKEN_RE = /\{\{claim:[a-zA-Z0-9_-]+\}\}/;

/**
 * Deterministic, zero-LLM private verification gate (ARCHITECTURE_PLAN §6.3).
 * Never strips sentences — any violation fails the draft so the host either runs
 * at most one repair or commits the evidence-neutral no-charge fallback.
 */
export function verifyDraftPrivately(
  draftText: string,
  ctx: VerificationGateContext,
  options?: { allowCodeRenderedGreen?: boolean; skipLegalGate?: boolean },
): GateCheckResult {
  const violations: string[] = [];
  const trimmed = draftText.trim();

  if (!trimmed) {
    violations.push("empty_draft");
    return { ok: false, violations };
  }

  for (const pattern of FORBIDDEN_GUARANTEE_PATTERNS) {
    if (pattern.test(trimmed)) {
      violations.push(`forbidden_guarantee_or_credential:${pattern.source}`);
    }
  }

  if (!(ctx.verifiedGreenRun && options?.allowCodeRenderedGreen)) {
    for (const pattern of GREEN_WORDING_PATTERNS) {
      if (pattern.test(trimmed)) {
        violations.push("unauthorized_green_wording");
      }
    }
  }

  for (const pattern of TOOL_OR_JSON_LEAK_PATTERNS) {
    if (pattern.test(trimmed)) {
      violations.push("tool_or_json_syntax_leak");
    }
  }

  if (ctx.surface === "atum_bot" || ctx.commerceFree) {
    for (const pattern of COMMERCE_ON_FREE_SURFACE_PATTERNS) {
      if (pattern.test(trimmed)) {
        violations.push("commerce_leak_on_commerce_free_surface");
      }
    }
  }

  // If the turn produced typed claims OR the draft references claim tokens, also enforce
  // `@nobitax/legal-core`'s zero-LLM afterWriter gate (claim token binding, validity projection,
  // no unbound numbers/rates/dates/citations, no swapped VAT/PIT lines, no flipped polarity).
  if (
    !options?.allowCodeRenderedGreen &&
    !options?.skipLegalGate &&
    ((ctx.claims && ctx.claims.length > 0) || HAS_CLAIM_TOKEN_RE.test(trimmed))
  ) {
    const projection = getValidityProjection();
    const legalGate = runAfterWriterGate({
      draftText: trimmed,
      locale: ctx.locale,
      onDate: ctx.asOfDate,
      versionSetId: projection.getActiveVersionSetId(),
      claims: ctx.claims ?? [],
      projection,
      verifiedGreenRun: ctx.verifiedGreenRun,
      commerceFreeSurface: ctx.surface === "atum_bot" || ctx.commerceFree,
    });
    if (legalGate.outcome !== "pass") {
      for (const v of legalGate.violations) {
        violations.push(`${v.code}:${v.detail}`);
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Full zero-LLM `verifyTurnOutput` combining `@nobitax/legal-core` `runAfterWriterGate`
 * claim rendering & citation verification with host surface guards and code-rendered scope footer.
 */
export function verifyTurnOutput(
  draftText: string,
  ctx: VerificationGateContext,
): TurnOutputVerificationResult {
  const trimmed = draftText.trim();
  const baseCheck = verifyDraftPrivately(trimmed, ctx, { skipLegalGate: true });
  if (!baseCheck.ok) {
    return {
      ok: false,
      violations: baseCheck.violations,
      renderedText: getHonestNoChargeFallback(ctx.locale),
      citations: [],
      renderedClaims: [],
    };
  }

  const hasClaimsOrTokens =
    (ctx.claims && ctx.claims.length > 0) || HAS_CLAIM_TOKEN_RE.test(trimmed);

  let renderedBody = trimmed;
  let citations: readonly RenderedCitation[] = [];
  let renderedClaims: readonly { readonly claimId: string; readonly renderedText: string }[] = [];

  if (hasClaimsOrTokens) {
    const projection = getValidityProjection();
    const legalGate = runAfterWriterGate({
      draftText: trimmed,
      locale: ctx.locale,
      onDate: ctx.asOfDate,
      versionSetId: projection.getActiveVersionSetId(),
      claims: ctx.claims ?? [],
      projection,
      verifiedGreenRun: ctx.verifiedGreenRun,
      commerceFreeSurface: ctx.surface === "atum_bot" || ctx.commerceFree,
    });
    if (legalGate.outcome !== "pass") {
      return {
        ok: false,
        violations: legalGate.violations.map((v) => `${v.code}:${v.detail}`),
        renderedText: getHonestNoChargeFallback(ctx.locale),
        citations: [],
        renderedClaims: [],
      };
    }
    renderedBody = legalGate.finalText;
    citations = legalGate.citations;
    renderedClaims = legalGate.renderedClaims;
  }

  if (ctx.locale === "en") {
    const enCheck = verifyEnglishLocalization(renderedBody);
    if (!enCheck.ok) {
      return {
        ok: false,
        violations: enCheck.violations,
        renderedText: getHonestNoChargeFallback("en"),
        citations: [],
        renderedClaims: [],
      };
    }
  }

  const renderedWithScope = `${renderedBody.trim()}${renderCodeStatusBlock(ctx)}`;
  const finalCheck = verifyDraftPrivately(renderedWithScope, ctx, {
    allowCodeRenderedGreen: true,
  });
  if (!finalCheck.ok) {
    return {
      ok: false,
      violations: finalCheck.violations,
      renderedText: getHonestNoChargeFallback(ctx.locale),
      citations: [],
      renderedClaims: [],
    };
  }

  return {
    ok: true,
    violations: [],
    renderedText: renderedWithScope,
    citations,
    renderedClaims,
  };
}

/**
 * Verify localized English output contains no Vietnamese prose leakage (I1.2-7 / F1.2-07).
 */
export function verifyEnglishLocalization(text: string): GateCheckResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, violations: ["empty_english_output"] };
  // Allow explicitly glossed Vietnamese terms like "(Đại lý thuế)" or official citations in brackets "[...]"
  const withoutGlossed = trimmed
    .replace(/\([^)]{1,40}\)/g, "")
    .replace(/\[[^\]]{1,140}\]/g, "");
  const vnMatches = withoutGlossed.match(VIETNAMESE_DIACRITIC_GLOBAL_RE);
  if (vnMatches && vnMatches.length >= 4) {
    return { ok: false, violations: ["vietnamese_leak_in_english_turn"] };
  }
  return { ok: true, violations: [] };
}

/**
 * Code-rendered status, scope, and as-of footer attached deterministically on every reply (I1.2-6).
 */
export function renderCodeStatusBlock(ctx: VerificationGateContext): string {
  if (ctx.locale === "en") {
    return [
      "",
      `[Reference scope: ${ctx.entityType.toUpperCase()} · Tax year ${ctx.taxYear} · Legal baseline as of ${ctx.asOfDate}. Reference only, not legal advice.]`,
    ].join("\n");
  }
  const lines = [
    "",
    `[Phạm vi tham khảo: Hồ sơ ${ctx.entityType.toUpperCase()} · Kỳ thuế ${ctx.taxYear} · Quy định hiệu lực đến ${ctx.asOfDate}. Thông tin tham khảo, không phải tư vấn pháp lý.]`,
  ];
  if (ctx.verifiedGreenRun) {
    lines.unshift(
      "",
      CHAT_COPY.greenBanner,
      CHAT_COPY.greenAnchorSentence.replace("{asOfDate}", ctx.asOfDate),
    );
  }
  return lines.join("\n");
}

export function getHonestNoChargeFallback(locale: CopyLocale): string {
  return locale === "en"
    ? CHAT_COPY.honestFallbackEn
    : CHAT_COPY.honestFallbackVi;
}

export interface TurnPiiScrubResult {
  sanitizedText: string;
  detectedPiiTypes: DetectedPiiKind[];
  redacted: boolean;
}

const EMAIL_PII_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const VN_PHONE_PII_RE =
  /(?:\+84|0)(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-9])[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const BANK_ACCT_CONTEXT_PII_RE =
  /\b(?:stk|số\s+tài\s+khoản|tài\s+khoản|tk|acct|account)\s*(?:ngân\s+hàng\s*)?:?\s*\d{8,19}\b/gi;
const CARD_16_PII_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const CCCD_12_PII_RE =
  /\b0\d{11}\b|\b(?:cccd|căn\s+cước|mst\s+cá\s+nhân)\s*:?\s*\d{12}\b/gi;
const CMND_9_PII_RE = /\b(?:cmnd|chứng\s+minh)\s*:?\s*\d{9}\b/gi;
const VAULT_INTERNAL_PATH_RE =
  /\b(?:vault\/|artifacts\/|account_id|entity_id|document_id|taxpayer_key)\S*/gi;
const LONG_UNFORMATTED_ID_RE = /\b\d{10}(?:-\d{3})?\b|\b\d{11,19}\b/g;

const ACTION_TOKEN_B64_RE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{21}[AQgw](?![A-Za-z0-9_-])/g;
const ACTION_TOKEN_B32_RE = /(?<![a-z0-9])[0-9a-hjkmnp-tv-z]{16}(?![a-z0-9])/gi;
const STANDALONE_CMND_9_RE =
  /(?<!\d)(?<!\d[.,])\d{9}(?!\d|[.,]\d|\s*(?:đ|₫|vnd|vnđ|đồng)(?![\p{L}\d]))/giu;

/**
 * Deterministic PII screen backed by `@nobitax/legal-core`'s `scrubOutboundQuery`.
 * Runs BEFORE turn persistence and BEFORE model egress: redacts raw CCCD, CMND,
 * bank account/card numbers, phone numbers, emails, and internal vault paths
 * while keeping benign tax figures (e.g. `40 triệu`, `1,85 tỷ`, `1.850.000.000đ`) intact.
 */
export function scrubTurnPii(text: string): TurnPiiScrubResult {
  const probe = scrubOutboundQuery(text);
  const personalPiiTypes = probe.detectedPiiTypes.filter(
    (kind) => kind !== "salary_or_money_amount",
  );

  let sanitized = text
    // Buttons are parsed before this boundary. A pasted reference in ordinary
    // text, a caption or history is never an instruction or provider input.
    .replace(ACTION_TOKEN_B64_RE, "[ACTION_MASKED]")
    .replace(ACTION_TOKEN_B32_RE, "[ACTION_MASKED]")
    .replace(EMAIL_PII_RE, "[EMAIL_MASKED]")
    .replace(VAULT_INTERNAL_PATH_RE, "[VAULT_PATH_MASKED]")
    .replace(BANK_ACCT_CONTEXT_PII_RE, "[BANK_ACCT_MASKED]")
    .replace(CARD_16_PII_RE, "[CARD_MASKED]")
    .replace(CCCD_12_PII_RE, "[CCCD_MASKED]")
    .replace(CMND_9_PII_RE, "[CMND_MASKED]")
    .replace(VN_PHONE_PII_RE, "[PHONE_MASKED]")
    .replace(LONG_UNFORMATTED_ID_RE, "[TAX_OR_ACCT_MASKED]");

  // P1.9: Redact standalone 9-digit CMND IDs whenever `scrubOutboundQuery` detected `cmnd_9_digit`,
  // EVEN if another identifier (email, phone, CCCD, bank acct) was already redacted earlier in the string.
  // Avoids touching formatted numbers (`1.850.000.000`) or explicit VND currency amounts (`150000000đ`).
  if (personalPiiTypes.includes("cmnd_9_digit")) {
    sanitized = sanitized.replace(STANDALONE_CMND_9_RE, "[CMND_MASKED]");
  }

  return {
    sanitizedText: sanitized,
    detectedPiiTypes: personalPiiTypes,
    redacted: sanitized !== text,
  };
}

/**
 * Egress PII screen (I1.4-7 / F1.4-05): masks CCCD (12 digits), MST (10-13 digits),
 * bank account/card numbers, emails, and Vietnam phone numbers before model egress.
 */
export function scrubEgressPii(text: string): string {
  return scrubTurnPii(text).sanitizedText;
}
