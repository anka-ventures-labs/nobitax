/**
 * Signed Rule Manifest Validator (F1.6-03) and Copy-Constant Lint (F1.6-06).
 * Refuses promotion of any rule row missing required manifest fields or drifting from locked copy constants.
 */

import { isValidCivilDate } from '../math/exact.js';
import type { RuleRow } from '../types.js';
import type { PenaltyRulesPayload } from './penalties.js';
import type { HkdRulesPayload } from './rules-2025.js';

export interface ManifestValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export function validateRuleRowForPromotion(row: Partial<RuleRow<unknown>>): ManifestValidationResult {
  const errors: string[] = [];

  if (!row.id || row.id.trim().length === 0) errors.push('missing:id');
  if (!row.domain || row.domain.trim().length === 0) errors.push('missing:domain');
  if (!row.version || row.version.trim().length === 0) errors.push('missing:version');
  if (!row.sourceHash || !row.sourceHash.startsWith('sha256:') || row.sourceHash.length <= 7) {
    errors.push('missing_or_invalid:source_sha256');
  }
  if (!row.provision || row.provision.trim().length === 0) errors.push('missing:provision');
  if (!row.citationId || row.citationId.trim().length === 0) errors.push('missing:citationId');
  if (!row.effectiveFrom || !isValidCivilDate(row.effectiveFrom)) {
    errors.push('missing_or_invalid:effective_interval');
  }
  if (row.effectiveTo !== null && row.effectiveTo !== undefined && !isValidCivilDate(row.effectiveTo)) {
    errors.push('invalid:effectiveTo');
  }
  if (!row.appliesFrom || !isValidCivilDate(row.appliesFrom)) {
    errors.push('missing_or_invalid:applicability_interval');
  }
  if (row.appliesTo !== null && row.appliesTo !== undefined && !isValidCivilDate(row.appliesTo)) {
    errors.push('invalid:appliesTo');
  }
  if (!row.roundingPolicy) errors.push('missing:rounding_policy');
  if (!row.reviewer || row.reviewer.trim().length === 0) errors.push('missing:reviewer');
  if (!row.reviewedAt || !isValidCivilDate(row.reviewedAt)) errors.push('missing:reviewedAt');
  if (!row.testRun || row.testRun.trim().length === 0) errors.push('missing:test_run');
  if (row.tier !== 1) {
    errors.push('invalid:tier_must_be_1_for_numeric_rule_row');
  }
  if (row.payload === undefined || row.payload === null) {
    errors.push('missing:payload');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export interface CopyConstantLintViolation {
  readonly copyKey: string;
  readonly labelText: string;
  readonly expectedFromRule: string;
  readonly reason: string;
}

export interface CopyConstantLintResult {
  readonly passed: boolean;
  readonly violations: readonly CopyConstantLintViolation[];
}

/**
 * F1.6-06: Compare legal figures embedded in locked copy (e.g., R04 "0,03%/ngày", R01 Atum alias "1 tỷ")
 * against the candidate active rule rows. Holds promotion if any embedded legal figure drifts.
 */
export function lintCopyConstantsAgainstRules(params: {
  readonly r04Label: string;
  readonly r01AtumAlias: string;
  readonly penaltyRow: RuleRow<PenaltyRulesPayload>;
  readonly hkd2026Row: RuleRow<HkdRulesPayload>;
}): CopyConstantLintResult {
  const violations: CopyConstantLintViolation[] = [];

  // Format daily interest rate as Vietnamese decimal percent: 3/10000 -> "0,03%/ngày"
  const { num, den } = params.penaltyRow.payload.lateInterestDailyRate;
  const pctScaled = (num * 100) / den;
  const expectedRateText = `${String(pctScaled).replace('.', ',')}%/ngày`;
  if (!params.r04Label.includes(expectedRateText)) {
    violations.push({
      copyKey: 'R04.label',
      labelText: params.r04Label,
      expectedFromRule: expectedRateText,
      reason: `Locked R04 label does not match active penalty daily interest rate (${expectedRateText}); promotion held until copy authority updates label.`,
    });
  }

  // Check R01 Atum alias against 2026 HKD exempt threshold (1_000_000_000 -> "1 tỷ")
  const thresholdTy = params.hkd2026Row.payload.exemptThreshold / 1_000_000_000;
  const expectedThresholdText = `${String(thresholdTy).replace('.', ',')} tỷ`;
  if (!params.r01AtumAlias.includes(expectedThresholdText)) {
    violations.push({
      copyKey: 'R01.atumAlias',
      labelText: params.r01AtumAlias,
      expectedFromRule: expectedThresholdText,
      reason: `Locked R01 Atum alias does not match active 2026 HKD exempt threshold (${expectedThresholdText}); promotion held until copy authority updates label.`,
    });
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}
