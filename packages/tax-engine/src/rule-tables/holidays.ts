/**
 * Versioned Vietnam public holidays (2025–2027) for deterministic tax deadline shifting.
 * Adapted from MIT googlesky/thue-2026 taxDeadlines.ts (zero clock calls).
 */

import type { CivilDate, RuleRow } from '../types.js';

export interface HolidayTablePayload {
  readonly officialUntilYear: number;
  readonly holidays: readonly CivilDate[];
}

export const VIETNAM_HOLIDAYS_ROW: RuleRow<HolidayTablePayload> = {
  id: 'vn_holidays_2025_2027',
  domain: 'tax_calendar.holidays',
  version: '2026-12-v1',
  appliesFrom: '2025-01-01',
  appliesTo: '2027-12-31',
  effectiveFrom: '2025-01-01',
  effectiveTo: null,
  status: 'active',
  sourceHash: 'sha256:vn-holidays-2025-2027-nd252-2026-d3k7',
  provision: 'Nghị định 252/2026/NĐ-CP Điều 3 khoản 7; Bộ luật Lao động 45/2019/QH14 Điều 112',
  citationId: 'nd-252-2026-nd-cp:d3:k7',
  tier: 1,
  roundingPolicy: 'exact_vnd',
  reviewer: 'nobitax-rule-reviewer',
  reviewedAt: '2026-12-12',
  testRun: 'golden-2026-12-12',
  dataAsOf: '2026-12-12',
  payload: {
    officialUntilYear: 2026,
    holidays: [
      // 2025
      '2025-01-01',
      '2025-01-27',
      '2025-01-28',
      '2025-01-29',
      '2025-01-30',
      '2025-01-31',
      '2025-04-07',
      '2025-04-30',
      '2025-05-01',
      '2025-09-01',
      '2025-09-02',
      // 2026 (official)
      '2026-01-01',
      '2026-02-16',
      '2026-02-17',
      '2026-02-18',
      '2026-02-19',
      '2026-02-20',
      '2026-04-27',
      '2026-04-30',
      '2026-05-01',
      '2026-09-01',
      '2026-09-02',
      // 2027 (provisional — Tet Dinh Mui & National Day adjacent day pending official notice)
      '2027-01-01',
      '2027-04-30',
      '2027-05-03',
      '2027-09-02',
    ],
  },
};

export function getHolidaySet(row: RuleRow<HolidayTablePayload> = VIETNAM_HOLIDAYS_ROW): ReadonlySet<CivilDate> {
  return new Set(row.payload.holidays);
}
