import { getHolidaySet, VIETNAM_HOLIDAYS_ROW } from './holidays.js';
import { PENALTY_RULES_2026_ROW } from './penalties.js';
import { RULESET_2025, type TaxYearRuleSet } from './rules-2025.js';
import { RULESET_2026 } from './rules-2026.js';

export * from './holidays.js';
export * from './penalties.js';
export * from './rules-2025.js';
export * from './rules-2026.js';
export * from './manifest.js';

export interface RuleTableBundle {
  readonly versionSet: string;
  readonly byYear: Readonly<Record<number, TaxYearRuleSet>>;
  readonly penalties: typeof PENALTY_RULES_2026_ROW;
  readonly holidays: typeof VIETNAM_HOLIDAYS_ROW;
}

export const DEFAULT_RULE_BUNDLE: RuleTableBundle = {
  versionSet: 'vs-2026-12-12-v1',
  byYear: {
    2025: RULESET_2025,
    2026: RULESET_2026,
  },
  penalties: PENALTY_RULES_2026_ROW,
  holidays: VIETNAM_HOLIDAYS_ROW,
};

export function resolveTaxYearRuleSet(
  taxYear: number,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): TaxYearRuleSet | null {
  return bundle.byYear[taxYear] ?? null;
}

export { getHolidaySet };
