/**
 * Deterministic Tax Calendar & RFC 5545 .ics Generator.
 * Uses frozen DTSTAMP (from explicit asOfDate, ZERO new Date() calls!) and weekend/holiday shifts.
 */

import {
  addDays,
  compareCivilDates,
  daysBetween,
  endOfMonth,
  shiftToNextWorkingDay,
} from '../math/exact.js';
import {
  DEFAULT_RULE_BUNDLE,
  getHolidaySet,
  type RuleTableBundle,
} from '../rule-tables/index.js';
import type {
  CivilDate,
  EngineResult,
  EngineScope,
  EntityType,
} from '../types.js';
import { ClaimBuilder } from './claims.js';

export interface TaxCalendarInput {
  readonly entityType: EntityType;
  readonly taxYear: number;
  readonly hkdBand?: 'exempt_le_1b' | 'percentage_1b_3b' | 'profit_gt_3b';
  readonly fromDate?: CivilDate;
  readonly toDate?: CivilDate;
  readonly entityDisplayName?: string;
}

export interface TaxCalendarEvent {
  readonly uid: string;
  readonly obligation: string;
  readonly form: string;
  readonly period: string;
  readonly statutoryDate: CivilDate;
  readonly dueDate: CivilDate;
  readonly shifted: boolean;
  readonly provisionalHolidayShift: boolean;
  readonly status: 'upcoming' | 'due_soon' | 'overdue';
}

export interface TaxCalendarOutput {
  readonly events: readonly TaxCalendarEvent[];
  readonly icsContent: string;
}

function toIcsDate(date: CivilDate): string {
  return date.replace(/-/g, '');
}

function escapeIcsText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

export function resolveStatutoryDueDate(
  obligation: 'hkd_return' | 'pit_finalization' | 'rental_return',
  periodKey: string,
  regime: 'ke_khai' | 'khoan' | 'exempt_notice' | 'pit_self_finalization' | 'pit_org_finalization' | 'profit',
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): { readonly statutoryDate: CivilDate; readonly shiftedDate: CivilDate; readonly shifted: boolean } | null {
  const yearMatch = /^(\d{4})(?:-(Q[1-4]|H1))?$/i.exec(periodKey.trim());
  if (!yearMatch) return null;
  const y = Number(yearMatch[1]);
  const part = yearMatch[2]?.toUpperCase();
  let statutoryDate: CivilDate;

  if (obligation === 'pit_finalization') {
    statutoryDate =
      regime === 'pit_org_finalization' ? endOfMonth(y + 1, 3) : endOfMonth(y + 1, 4);
  } else if (obligation === 'rental_return') {
    statutoryDate = part === 'H1' ? `${y}-07-31` : `${y + 1}-01-31`;
  } else if (regime === 'exempt_notice') {
    statutoryDate = `${y + 1}-01-31`;
  } else if (regime === 'profit') {
    statutoryDate = `${y + 1}-03-31`;
  } else {
    if (part === 'Q1') statutoryDate = endOfMonth(y, 4);
    else if (part === 'Q2') statutoryDate = endOfMonth(y, 7);
    else if (part === 'Q3') statutoryDate = endOfMonth(y, 10);
    else statutoryDate = `${y + 1}-01-31`;
  }

  const holidays = getHolidaySet(bundle.holidays);
  const { effectiveDate: shiftedDate, shifted } = shiftToNextWorkingDay(statutoryDate, holidays);
  return { statutoryDate, shiftedDate, shifted };
}

export function generateTaxCalendarIcs(
  input: TaxCalendarInput,
  scope: EngineScope,
  bundle: RuleTableBundle = DEFAULT_RULE_BUNDLE,
): EngineResult<TaxCalendarOutput> {
  if (input.entityType === 'sme') {
    return {
      status: 'not_applicable',
      missing: [],
      asOfDate: scope.asOfDate,
      versionSet: scope.versionSet,
      claims: [],
      trace: [],
      warnings: ['Lịch thuế tự động bản v1 chưa áp dụng cho Doanh nghiệp nhỏ (SME).'],
    };
  }

  const holidays = getHolidaySet(bundle.holidays);
  const officialUntil = bundle.holidays.payload.officialUntilYear;
  const y = input.taxYear;

  const rawItems: { readonly key: string; readonly obligation: string; readonly form: string; readonly period: string; readonly statutory: CivilDate }[] = [];

  if (input.entityType === 'hkd') {
    const band = input.hkdBand ?? 'percentage_1b_3b';
    if (band === 'exempt_le_1b') {
      rawItems.push({
        key: `hkd-exempt-${y}`,
        obligation: `Thông báo doanh thu năm ${y} (HKD ≤ 1 tỷ)`,
        form: '01/TKN-CNKD',
        period: `${y}`,
        statutory: `${y + 1}-01-31`,
      });
    } else {
      rawItems.push(
        {
          key: `hkd-q1-${y}`,
          obligation: `Khai & nộp thuế HKD Quý 1/${y}`,
          form: '01/CNKD',
          period: `Q1/${y}`,
          statutory: endOfMonth(y, 4),
        },
        {
          key: `hkd-q2-${y}`,
          obligation: `Khai & nộp thuế HKD Quý 2/${y}`,
          form: '01/CNKD',
          period: `Q2/${y}`,
          statutory: endOfMonth(y, 7),
        },
        {
          key: `hkd-q3-${y}`,
          obligation: `Khai & nộp thuế HKD Quý 3/${y}`,
          form: '01/CNKD',
          period: `Q3/${y}`,
          statutory: endOfMonth(y, 10),
        },
        {
          key: `hkd-q4-${y}`,
          obligation: `Khai & nộp thuế HKD Quý 4/${y}`,
          form: '01/CNKD',
          period: `Q4/${y}`,
          statutory: `${y + 1}-01-31`,
        },
      );
      if (band === 'profit_gt_3b') {
        rawItems.push({
          key: `hkd-profit-qtt-${y}`,
          obligation: `Quyết toán thuế TNCN HKD phương pháp thu nhập năm ${y}`,
          form: '02/CNKD-TNCN-QTT',
          period: `${y}`,
          statutory: `${y + 1}-03-31`,
        });
      }
    }
  } else if (input.entityType === 'salaried' || input.entityType === 'freelancer') {
    rawItems.push(
      {
        key: `pit-dep-${y}`,
        obligation: `Hạn đăng ký người phụ thuộc kỳ thuế ${y}`,
        form: '07/ĐK-NPT-TNCN',
        period: `${y}`,
        statutory: `${y}-12-31`,
      },
      {
        key: `pit-org-qtt-${y}`,
        obligation: `Hạn ủy quyền quyết toán TNCN năm ${y} (qua công ty)`,
        form: '08/UQ-QTT-TNCN',
        period: `${y}`,
        statutory: `${y + 1}-03-31`,
      },
      {
        key: `pit-self-qtt-${y}`,
        obligation: `Hạn cá nhân tự quyết toán thuế TNCN năm ${y}`,
        form: '02/QTT-TNCN',
        period: `${y}`,
        statutory: `${y + 1}-04-30`,
      },
    );
  } else if (input.entityType === 'rental') {
    rawItems.push(
      {
        key: `rental-h1-${y}`,
        obligation: `Khai thuế cho thuê tài sản kỳ 1/${y} (nếu khai 2 lần/năm)`,
        form: '01/TTS',
        period: `H1/${y}`,
        statutory: `${y}-07-31`,
      },
      {
        key: `rental-year-${y}`,
        obligation: `Khai thuế cho thuê tài sản cả năm ${y}`,
        form: '01/TTS',
        period: `${y}`,
        statutory: `${y + 1}-01-31`,
      },
    );
  }

  const events: TaxCalendarEvent[] = [];
  const builder = new ClaimBuilder(scope);

  for (const item of rawItems) {
    const { effectiveDate: dueDate, shifted } = shiftToNextWorkingDay(item.statutory, holidays);
    if (input.fromDate && compareCivilDates(dueDate, input.fromDate) < 0) continue;
    if (input.toDate && compareCivilDates(dueDate, input.toDate) > 0) continue;

    const daysUntil = daysBetween(scope.asOfDate, dueDate);
    const status: TaxCalendarEvent['status'] =
      daysUntil < 0 ? 'overdue' : daysUntil <= 30 ? 'due_soon' : 'upcoming';
    const dueYear = Number(dueDate.slice(0, 4));
    const provisionalHolidayShift = shifted && dueYear > officialUntil;

    const uid = `${item.key}-${scope.entityId}@nobitax.vn`;
    events.push({
      uid,
      obligation: item.obligation,
      form: item.form,
      period: item.period,
      statutoryDate: item.statutory,
      dueDate,
      shifted,
      provisionalHolidayShift,
      status,
    });

    builder.add({
      field: `calendar.due.${item.key}`,
      role: 'rule',
      period: { taxYear: y, part: item.period },
      value: dueDate,
      unit: 'date',
      qualifiers: provisionalHolidayShift ? ['provisional'] : ['final'],
      legalBasis: bundle.holidays.provision,
      ruleVersion: bundle.holidays.version,
      citationId: bundle.holidays.citationId,
      required: false,
    });
  }

  // Deterministic RFC 5545 .ics (frozen DTSTAMP from scope.asOfDate; neutral calendar title without personal names)
  const dtstamp = `${toIcsDate(scope.asOfDate)}T000000Z`;
  const calName = `Lich thue Nobitax ${y}`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Nobitax//Vietnam Tax Calendar//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Ho_Chi_Minh',
  ];

  for (const ev of events) {
    const dtStart = toIcsDate(ev.dueDate);
    const dtEnd = toIcsDate(addDays(ev.dueDate, 1));
    const descParts = [
      `Mau to khai: ${ev.form}`,
      `Ky: ${ev.period}`,
      ev.shifted ? `Han goc ${ev.statutoryDate} doi sang ngay lam viec ke tiep theo ND 252/2026 D3.7` : `Han nop theo quy dinh: ${ev.statutoryDate}`,
      `BAN NHAP THAM KHAO - NOBITAX (Cap nhat luat den ${scope.asOfDate})`,
    ];
    lines.push(
      'BEGIN:VEVENT',
      `UID:${ev.uid}`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${dtStart}`,
      `DTEND;VALUE=DATE:${dtEnd}`,
      `SUMMARY:${escapeIcsText(ev.obligation)}`,
      `DESCRIPTION:${escapeIcsText(descParts.join(' | '))}`,
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  const icsContent = `${lines.join('\r\n')}\r\n`;

  return {
    status: 'ok',
    data: { events, icsContent },
    missing: [],
    asOfDate: scope.asOfDate,
    versionSet: scope.versionSet,
    claims: builder.build(),
    trace: [
      {
        ruleId: bundle.holidays.id,
        domain: bundle.holidays.domain,
        version: bundle.holidays.version,
        provision: bundle.holidays.provision,
        citationId: bundle.holidays.citationId,
        roundingPolicy: bundle.holidays.roundingPolicy,
        tier: bundle.holidays.tier,
      },
    ],
    warnings: [],
  };
}
