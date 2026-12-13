/**
 * Pure exact integer VND math, reduced rational arithmetic, and civil calendar date functions.
 * ZERO Date() / Date.now() clock calls anywhere in this module.
 */

import type { CivilDate, Money, RationalRate, RoundingPolicy } from '../types.js';

export function assertSafeIntegerVnd(value: number, label = 'amount'): Money {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected exact safe integer VND for ${label}, received: ${value}`);
  }
  return value;
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0 ? 1 : x;
}

export function makeRational(
  num: number,
  den: number,
  basis: RationalRate['basis'] = 'percent',
): RationalRate {
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || den <= 0) {
    throw new RangeError(`Invalid rational rate: ${num}/${den}`);
  }
  const d = gcd(num, den);
  return { num: num / d, den: den / d, basis };
}

/**
 * Multiply exact integer VND by a rational (num / den) using BigInt with named rounding policy.
 * No floating-point arithmetic is used.
 */
export function mulRationalVnd(
  amount: Money,
  rate: Pick<RationalRate, 'num' | 'den'>,
  policy: RoundingPolicy = 'half_up_vnd',
): Money {
  assertSafeIntegerVnd(amount, 'amount');
  if (!Number.isSafeInteger(rate.num) || !Number.isSafeInteger(rate.den) || rate.den <= 0) {
    throw new RangeError(`Invalid rational rate: ${rate.num}/${rate.den}`);
  }
  return divIntBigInt(BigInt(amount) * BigInt(rate.num), BigInt(rate.den), policy);
}

/**
 * Divide exact integer numerator by positive integer denominator using BigInt with named rounding policy.
 */
export function divIntVnd(
  numerator: number,
  denominator: number,
  policy: RoundingPolicy = 'half_up_vnd',
): Money {
  assertSafeIntegerVnd(numerator, 'numerator');
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError(`Invalid denominator: ${denominator}`);
  }
  return divIntBigInt(BigInt(numerator), BigInt(denominator), policy);
}

function divIntBigInt(num: bigint, den: bigint, policy: RoundingPolicy): Money {
  const negative = num < 0n;
  const absNum = negative ? -num : num;
  const q = absNum / den;
  const r = absNum % den;

  let rounded = q;
  if (r !== 0n) {
    if (policy === 'exact_vnd') {
      throw new RangeError(`Non-exact VND division: ${num}/${den}`);
    } else if (policy === 'half_up_vnd') {
      if (r * 2n >= den) {
        rounded = q + 1n;
      }
    } else if (policy === 'ceil_vnd') {
      if (!negative) {
        rounded = q + 1n;
      }
    } else if (policy === 'floor_vnd') {
      if (negative) {
        rounded = q + 1n;
      }
    }
  }

  const signed = negative ? -rounded : rounded;
  const asNum = Number(signed);
  if (!Number.isSafeInteger(asNum)) {
    throw new RangeError(`VND result exceeds safe integer range: ${signed.toString()}`);
  }
  return asNum;
}

export function formatVndVi(amount: Money): string {
  assertSafeIntegerVnd(amount, 'formatVndVi');
  const sign = amount < 0 ? '-' : '';
  const digits = String(Math.abs(amount));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${grouped}đ`;
}

// ===== Pure Gregorian Civil Calendar Math (Zero Date() usage) =====

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CivilDateParts {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number;   // 1..31
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      throw new RangeError(`Invalid month: ${month}`);
  }
}

export function parseCivilDate(input: string): CivilDateParts {
  const m = ISO_DATE_RE.exec(input);
  if (!m) {
    throw new RangeError(`Invalid ISO civil date: ${input}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`Impossible civil date: ${input}`);
  }
  return { year, month, day };
}

export function isValidCivilDate(input: string): boolean {
  try {
    parseCivilDate(input);
    return true;
  } catch {
    return false;
  }
}

export function formatCivilDate(parts: CivilDateParts): CivilDate {
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Howard Hinnant's civil-to-days algorithm: days since 1970-01-01 (pure integer arithmetic).
 */
export function civilToEpochDay(date: CivilDate): number {
  const { year, month, day } = parseCivilDate(date);
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400; // [0, 399]
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1; // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // [0, 146096]
  return era * 146097 + doe - 719468;
}

/**
 * Howard Hinnant's days-to-civil algorithm: inverse of civilToEpochDay.
 */
export function epochDayToCivil(z: number): CivilDate {
  const shifted = z + 719468;
  const era = Math.floor(shifted / 146097);
  const doe = shifted - era * 146097; // [0, 146096]
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return formatCivilDate({ year, month, day });
}

export function compareCivilDates(a: CivilDate, b: CivilDate): -1 | 0 | 1 {
  const da = civilToEpochDay(a);
  const db = civilToEpochDay(b);
  if (da < db) return -1;
  if (da > db) return 1;
  return 0;
}

export function addDays(date: CivilDate, days: number): CivilDate {
  return epochDayToCivil(civilToEpochDay(date) + days);
}

export function daysBetween(from: CivilDate, to: CivilDate): number {
  return civilToEpochDay(to) - civilToEpochDay(from);
}

/**
 * Day of week: 0 = Sunday, 1 = Monday, ..., 6 = Saturday.
 * 1970-01-01 was Thursday (4).
 */
export function dayOfWeek(date: CivilDate): number {
  const z = civilToEpochDay(date);
  return (((z + 4) % 7) + 7) % 7;
}

export function isWeekend(date: CivilDate): boolean {
  const dow = dayOfWeek(date);
  return dow === 0 || dow === 6;
}

export function endOfMonth(year: number, month: number): CivilDate {
  return formatCivilDate({ year, month, day: daysInMonth(year, month) });
}

export function endOfQuarter(year: number, quarter: 1 | 2 | 3 | 4): CivilDate {
  return endOfMonth(year, quarter * 3);
}

export function quarterOfDate(date: CivilDate): 1 | 2 | 3 | 4 {
  const { month } = parseCivilDate(date);
  if (month <= 3) return 1;
  if (month <= 6) return 2;
  if (month <= 9) return 3;
  return 4;
}

export function shiftToNextWorkingDay(
  date: CivilDate,
  holidays: ReadonlySet<CivilDate>,
): { readonly effectiveDate: CivilDate; readonly shifted: boolean } {
  let cursor = date;
  while (isWeekend(cursor) || holidays.has(cursor)) {
    cursor = addDays(cursor, 1);
  }
  return { effectiveDate: cursor, shifted: cursor !== date };
}

export function addWorkingDays(
  startDate: CivilDate,
  workingDays: number,
  holidays: ReadonlySet<CivilDate>,
): CivilDate {
  let cursor = startDate;
  let remaining = workingDays;
  while (remaining > 0) {
    cursor = addDays(cursor, 1);
    if (!isWeekend(cursor) && !holidays.has(cursor)) {
      remaining -= 1;
    }
  }
  return cursor;
}
