import {
  runAfterWriterGate,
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
  /\b(70\.000|150\.000|190\.000|350\.000|390\.000|590\.000)\s*(đ|vnd)\b/iu,
  /\/thanh-toan\//iu,
  /\bquét mã vietqr\b/iu,
];

const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/iu;

const HAS_CLAIM_TOKEN_RE = /\{\{claim:[a-zA-Z0-9_-]+\}\}/;

/**
 * Deterministic, zero-LLM private verification gate (ARCHITECTURE_PLAN §6.3).
 * Never strips sentences — any violation fails the draft so the host either runs
 * at most one repair or commits the evidence-neutral no-charge fallback.
 */
export function verifyDraftPrivately(
  draftText: string,
  ctx: VerificationGateContext,
  options?: { allowCodeRenderedGreen?: boolean },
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
  const baseCheck = verifyDraftPrivately(trimmed, ctx);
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
  const vnMatches = withoutGlossed.match(
    new RegExp(VIETNAMESE_DIACRITIC_RE.source, "giu"),
  );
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

/**
 * Egress PII screen (I1.4-7 / F1.4-05): masks CCCD (12 digits), MST (10-13 digits),
 * bank account/card numbers (9-19 digits), and Vietnam phone numbers before model egress.
 */
export function scrubEgressPii(text: string): string {
  return text
    .replace(/\b0\d{11}\b/g, "[CCCD_MASKED]")
    .replace(/\b\d{10}(?:-\d{3})?\b/g, "[TAX_OR_ACCT_MASKED]")
    .replace(/\b(?:\+?84|0)(?:3|5|7|8|9)\d{8}\b/g, "[PHONE_MASKED]")
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[CARD_MASKED]");
}
