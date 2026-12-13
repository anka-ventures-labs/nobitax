/**
 * Exact Numeric, Rate, Date, Range, Form Code & Comparison Canonicalizer.
 * Implements ARCHITECTURE_PLAN.md §6.3 and acceptance fixture F1.3-09:
 * - Unicode NFC, NBSP & dash normalization without dropping signs
 * - Declared locale (VI vs EN) money parsing with exact BigInt scale math (no float tolerance!)
 * - Rejects bare decimals without scale (e.g., "15,5"), malformed grouping, fractional VND, unsafe integers
 * - Rational rates (0,03%/ngày = 3/10000 per_day; rejects 0,3% or unitless)
 * - Vietnam civil dates & ordered ranges (2,5–4 triệu; 01/04–30/06/2026), rejects impossible & reversed dates
 * - Preserves > vs ≥, < vs ≤, refund vs due, and form codes verbatim (case/whitespace normalized only)
 */

import type {
  CivilDate,
  ClaimOperator,
  TypedClaimValue,
} from '../types.js';

export type CanonicalLocale = 'vi' | 'en';

export type CanonicalResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function normalizeCanonicalText(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F\u2007]/g, ' ')
    .replace(/[\u2212]/g, '-') // Unicode minus -> ASCII minus
    .replace(/\s+/g, ' ')
    .trim();
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0n ? 1n : x;
}

const VI_SCALES: Readonly<Record<string, bigint>> = {
  nghìn: 1_000n,
  ngàn: 1_000n,
  k: 1_000n,
  triệu: 1_000_000n,
  tr: 1_000_000n,
  tỷ: 1_000_000_000n,
  tỉ: 1_000_000_000n,
};

const EN_SCALES: Readonly<Record<string, bigint>> = {
  thousand: 1_000n,
  k: 1_000n,
  million: 1_000_000n,
  m: 1_000_000n,
  billion: 1_000_000_000n,
  b: 1_000_000_000n,
};

function parseDecimalCoefficient(
  numStr: string,
  locale: CanonicalLocale,
  hasScaleOrCurrency: boolean,
): { readonly ok: true; readonly intCoeff: bigint; readonly denom: bigint } | { readonly ok: false; readonly error: string } {
  const s = numStr.trim();
  const negative = s.startsWith('-');
  const unsigned = negative ? s.slice(1).trim() : s;
  if (!unsigned) return { ok: false, error: 'empty_number' };

  const groupSep = locale === 'vi' ? '.' : ',';
  const decSep = locale === 'vi' ? ',' : '.';

  // Check space-grouped integer: "1 000 000"
  const spaceGroupedRe = /^\d{1,3}(?: \d{3})+$/;
  if (spaceGroupedRe.test(unsigned)) {
    const digits = unsigned.replace(/ /g, '');
    const val = BigInt(digits) * (negative ? -1n : 1n);
    return { ok: true, intCoeff: val, denom: 1n };
  }

  // Reject mixed/ambiguous separator misuse: e.g. in VI "1,000,000" or in EN "1.000.000"
  const decParts = unsigned.split(decSep);
  if (decParts.length > 2) {
    return { ok: false, error: `ambiguous_or_multiple_decimal_separators:${numStr}` };
  }

  const intPartRaw = decParts[0]!;
  const fracPartRaw = decParts[1];

  // Validate integer grouping
  let intDigits: string;
  if (intPartRaw.includes(groupSep)) {
    const groups = intPartRaw.split(groupSep);
    if (
      groups.length < 2 ||
      !/^\d{1,3}$/.test(groups[0]!) ||
      groups.slice(1).some((g) => !/^\d{3}$/.test(g))
    ) {
      return { ok: false, error: `malformed_grouping:${numStr}` };
    }
    intDigits = groups.join('');
  } else {
    if (!/^\d+$/.test(intPartRaw)) {
      return { ok: false, error: `invalid_integer_digits:${numStr}` };
    }
    intDigits = intPartRaw;
  }

  if (fracPartRaw !== undefined) {
    if (!/^\d+$/.test(fracPartRaw)) {
      return { ok: false, error: `invalid_fraction_digits:${numStr}` };
    }
    // Bare decimal with no scale or currency (e.g. "15,5" in VI) has no implied scale -> REJECT!
    if (!hasScaleOrCurrency) {
      return { ok: false, error: `bare_decimal_no_implied_scale:${numStr}` };
    }
    const denom = 10n ** BigInt(fracPartRaw.length);
    const combined = BigInt(intDigits) * denom + BigInt(fracPartRaw);
    return { ok: true, intCoeff: negative ? -combined : combined, denom };
  }

  const val = BigInt(intDigits) * (negative ? -1n : 1n);
  return { ok: true, intCoeff: val, denom: 1n };
}

/**
 * Parse a localized monetary string into exact integer VND (F1.3-09).
 */
export function parseCanonicalMoney(
  raw: string,
  locale: CanonicalLocale,
): CanonicalResult<number> {
  const norm = normalizeCanonicalText(raw);
  if (!norm) return { ok: false, error: 'empty_money' };

  // Strip trailing currency markers: đ, ₫, VND, đồng
  let work = norm;
  let hasCurrency = false;
  const currencyRe = /\s*(?:đồng|vnd|đ|₫)\s*$/i;
  if (currencyRe.test(work)) {
    hasCurrency = true;
    work = work.replace(currencyRe, '').trim();
  }
  const leadingVndRe = /^vnd\s+/i;
  if (leadingVndRe.test(work)) {
    hasCurrency = true;
    work = work.replace(leadingVndRe, '').trim();
  }

  // Extract scale word
  const scaleMap = locale === 'vi' ? VI_SCALES : EN_SCALES;
  let scale = 1n;
  let hasScale = false;
  const tokens = work.split(' ');
  const lastTok = tokens[tokens.length - 1]?.toLowerCase() ?? '';
  if (tokens.length >= 2 && lastTok in scaleMap) {
    scale = scaleMap[lastTok]!;
    hasScale = true;
    work = tokens.slice(0, -1).join(' ').trim();
  } else {
    // Handle compact suffix like "190k" or "15,5tr"
    const compactMatch = /^(-?[\d.,]+)\s*(nghìn|ngàn|triệu|tỷ|tỉ|thousand|million|billion|tr|k|m|b)$/i.exec(work);
    if (compactMatch) {
      const unit = compactMatch[2]!.toLowerCase();
      if (unit in scaleMap) {
        scale = scaleMap[unit]!;
        hasScale = true;
        work = compactMatch[1]!;
      }
    }
  }

  // Bare decimal without scale word and without currency -> reject (e.g., "15,5")
  const parsed = parseDecimalCoefficient(work, locale, hasScale);
  if (!parsed.ok) return parsed;

  if (!hasScale && !hasCurrency && parsed.denom > 1n) {
    return { ok: false, error: `bare_decimal_no_implied_scale:${raw}` };
  }

  const scaledNum = parsed.intCoeff * scale;
  if (scaledNum % parsed.denom !== 0n) {
    return { ok: false, error: `fractional_vnd_rejected:${raw}` };
  }
  const exactVnd = scaledNum / parsed.denom;
  const asNum = Number(exactVnd);
  if (!Number.isSafeInteger(asNum)) {
    return { ok: false, error: `unsafe_integer_vnd:${raw}` };
  }
  return { ok: true, value: asNum };
}

/**
 * Parse a localized rate into an exact reduced rational + basis (F1.3-09).
 * `0,03%/ngày` = `0.03% per day` = `{ num: 3, den: 10000, basis: 'per_day' }`.
 */
export function parseCanonicalRate(
  raw: string,
  locale: CanonicalLocale,
): CanonicalResult<{ readonly num: number; readonly den: number; readonly basis: 'percent' | 'per_day' | 'percentage_points' }> {
  const norm = normalizeCanonicalText(raw).toLowerCase();
  if (!norm) return { ok: false, error: 'empty_rate' };

  let basis: 'percent' | 'per_day' | 'percentage_points' = 'percent';
  let work = norm;

  if (/(?:điểm phần trăm|percentage points?|pp)$/.test(work)) {
    basis = 'percentage_points';
    work = work.replace(/\s*(?:điểm phần trăm|percentage points?|pp)$/, '').trim();
  } else if (/(?:%\s*\/\s*ngày|%\s*mỗi ngày|%\s*per\s*day|%\s*\/\s*day)$/.test(work)) {
    basis = 'per_day';
    work = work.replace(/\s*(?:%\s*\/\s*ngày|%\s*mỗi ngày|%\s*per\s*day|%\s*\/\s*day)$/, '').trim();
  } else if (work.endsWith('%')) {
    basis = 'percent';
    work = work.slice(0, -1).trim();
  } else {
    return { ok: false, error: `missing_rate_unit:${raw}` };
  }

  const coeff = parseDecimalCoefficient(work, locale, true);
  if (!coeff.ok) return coeff;

  const numBig = coeff.intCoeff;
  const denBig = coeff.denom * 100n;
  const g = gcdBigInt(numBig, denBig);
  const num = Number(numBig / g);
  const den = Number(denBig / g);
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den)) {
    return { ok: false, error: `unsafe_rational:${raw}` };
  }
  return { ok: true, value: { num, den, basis } };
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  if ([4, 6, 9, 11].includes(m)) return 30;
  if (m >= 1 && m <= 12) return 31;
  return 0;
}

function buildIsoIfValid(y: number, m: number, d: number): CivilDate | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12) return null;
  if (d < 1 || d > daysInMonth(y, m)) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const EN_MONTHS: Readonly<Record<string, number>> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

/**
 * Parse a Vietnam civil date with strict locale validation (F1.3-09).
 */
export function parseCanonicalDate(
  raw: string,
  locale?: CanonicalLocale,
  scopedYear?: number,
): CanonicalResult<CivilDate> {
  const norm = normalizeCanonicalText(raw);

  // ISO YYYY-MM-DD (unambiguous in any locale)
  const isoM = /^(\d{4})-(\d{2})-(\d{2})$/.exec(norm);
  if (isoM) {
    const iso = buildIsoIfValid(Number(isoM[1]), Number(isoM[2]), Number(isoM[3]));
    return iso ? { ok: true, value: iso } : { ok: false, error: `impossible_date:${raw}` };
  }

  // Slash date D/M/YYYY: ONLY accepted when locale is explicitly 'vi'
  const slashFull = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(norm);
  if (slashFull) {
    if (locale !== 'vi') {
      return { ok: false, error: `ambiguous_slash_date_without_vi_locale:${raw}` };
    }
    const iso = buildIsoIfValid(Number(slashFull[3]), Number(slashFull[2]), Number(slashFull[1]));
    return iso ? { ok: true, value: iso } : { ok: false, error: `impossible_date:${raw}` };
  }

  // Slash date D/M with omitted year: ONLY when locale === 'vi' AND explicit scopedYear provided
  const slashShort = /^(\d{1,2})\/(\d{1,2})$/.exec(norm);
  if (slashShort) {
    if (locale !== 'vi' || scopedYear === undefined) {
      return { ok: false, error: `omitted_year_without_scoped_period:${raw}` };
    }
    const iso = buildIsoIfValid(scopedYear, Number(slashShort[2]), Number(slashShort[1]));
    return iso ? { ok: true, value: iso } : { ok: false, error: `impossible_date:${raw}` };
  }

  // Unambiguous EN month name: "April 30, 2027" or "30 April 2027"
  if (locale === 'en' || locale === undefined) {
    const en1 = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(norm);
    if (en1) {
      const m = EN_MONTHS[en1[1]!.toLowerCase()];
      if (m) {
        const iso = buildIsoIfValid(Number(en1[3]), m, Number(en1[2]));
        return iso ? { ok: true, value: iso } : { ok: false, error: `impossible_date:${raw}` };
      }
    }
    const en2 = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(norm);
    if (en2) {
      const m = EN_MONTHS[en2[2]!.toLowerCase()];
      if (m) {
        const iso = buildIsoIfValid(Number(en2[3]), m, Number(en2[1]));
        return iso ? { ok: true, value: iso } : { ok: false, error: `impossible_date:${raw}` };
      }
    }
  }

  return { ok: false, error: `unrecognized_date:${raw}` };
}

/**
 * Parse an ordered money range sharing trailing unit (e.g., "2,5–4 triệu" -> [2_500_000, 4_000_000]).
 * Rejects reversed endpoints (F1.3-09).
 */
export function parseCanonicalMoneyRange(
  raw: string,
  locale: CanonicalLocale,
): CanonicalResult<{ readonly min: number; readonly max: number }> {
  const norm = normalizeCanonicalText(raw);
  // Split on en-dash, em-dash, or hyphen between numbers, or "đến" / "to"
  const rangeRe = /^(.+?)\s*(?:–|—|-|đến|to)\s*(.+)$/i;
  const m = rangeRe.exec(norm);
  if (!m) return { ok: false, error: `not_a_money_range:${raw}` };

  const leftRaw = m[1]!.trim();
  const rightRaw = m[2]!.trim();

  const rightParsed = parseCanonicalMoney(rightRaw, locale);
  if (!rightParsed.ok) return rightParsed;

  const hasOwnUnitRe = /(?:nghìn|ngàn|triệu|tỷ|tỉ|thousand|million|billion|đồng|vnd|đ|₫|tr|k|m|b)\s*$/i;
  const suffixMatch = /((?:\s*(?:nghìn|ngàn|triệu|tỷ|tỉ|thousand|million|billion|tr|k|m|b))?(?:\s*(?:đồng|vnd|đ|₫))?)$/i.exec(rightRaw);
  const sharedSuffix = suffixMatch?.[1]?.trim();

  const leftParsed =
    !hasOwnUnitRe.test(leftRaw) && sharedSuffix
      ? parseCanonicalMoney(`${leftRaw} ${sharedSuffix}`, locale)
      : parseCanonicalMoney(leftRaw, locale);
  if (!leftParsed.ok) return leftParsed;

  if (leftParsed.value > rightParsed.value) {
    return { ok: false, error: `reversed_money_range:${leftParsed.value}>${rightParsed.value}` };
  }

  return { ok: true, value: { min: leftParsed.value, max: rightParsed.value } };
}

/**
 * Parse an ordered date range sharing trailing year (e.g., "01/04–30/06/2026" -> ["2026-04-01", "2026-06-30"]).
 * Rejects reversed endpoints and impossible dates (F1.3-09).
 */
export function parseCanonicalDateRange(
  raw: string,
  locale: CanonicalLocale,
): CanonicalResult<{ readonly start: CivilDate; readonly end: CivilDate }> {
  const norm = normalizeCanonicalText(raw);
  const m = /^(.+?)\s*(?:–|—|đến|to)\s*(.+)$/i.exec(norm);
  if (!m) return { ok: false, error: `not_a_date_range:${raw}` };

  const leftRaw = m[1]!.trim();
  const rightRaw = m[2]!.trim();

  const endRes = parseCanonicalDate(rightRaw, locale);
  if (!endRes.ok) return endRes;

  const trailingYear = Number(endRes.value.slice(0, 4));
  const startRes = parseCanonicalDate(leftRaw, locale, trailingYear);
  if (!startRes.ok) return startRes;

  if (startRes.value > endRes.value) {
    return { ok: false, error: `reversed_date_range:${startRes.value}>${endRes.value}` };
  }

  return { ok: true, value: { start: startRes.value, end: endRes.value } };
}

export function normalizeFormCode(raw: string): string {
  return normalizeCanonicalText(raw).toUpperCase();
}

export function parseComparisonOperator(raw: string): CanonicalResult<ClaimOperator> {
  const s = normalizeCanonicalText(raw);
  if (s === '=' || s === 'bằng' || s === 'equals') return { ok: true, value: '=' };
  if (s === '>' || s === 'trên' || s === 'lớn hơn' || s === 'greater than') return { ok: true, value: '>' };
  if (s === '≥' || s === '>=' || s === 'từ trở lên' || s === 'ít nhất' || s === 'at least') {
    return { ok: true, value: '≥' };
  }
  if (s === '<' || s === 'dưới' || s === 'nhỏ hơn' || s === 'less than') return { ok: true, value: '<' };
  if (s === '≤' || s === '<=' || s === 'không quá' || s === 'tối đa' || s === 'at most') {
    return { ok: true, value: '≤' };
  }
  return { ok: false, error: `unknown_comparison_operator:${raw}` };
}

/**
 * Exact structural equality between two TypedClaimValues — ZERO float tolerance!
 */
export function areCanonicalValuesEqual(a: TypedClaimValue, b: TypedClaimValue): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'money':
      return a.vnd === (b as typeof a).vnd;
    case 'rate': {
      const rb = b as typeof a;
      return a.basis === rb.basis && BigInt(a.num) * BigInt(rb.den) === BigInt(rb.num) * BigInt(a.den);
    }
    case 'date':
      return a.date === (b as typeof a).date;
    case 'money_range': {
      const rb = b as typeof a;
      return a.min === rb.min && a.max === rb.max;
    }
    case 'date_range': {
      const rb = b as typeof a;
      return a.start === rb.start && a.end === rb.end;
    }
    case 'form_code':
      return normalizeFormCode(a.code) === normalizeFormCode((b as typeof a).code);
    case 'count': {
      const rb = b as typeof a;
      return a.unit === rb.unit && a.value === rb.value;
    }
    case 'text':
      return normalizeCanonicalText(a.text) === normalizeCanonicalText((b as typeof a).text);
  }
}

export function formatMoneyForLocale(vnd: number, locale: CanonicalLocale): string {
  const sign = vnd < 0 ? '-' : '';
  const digits = String(Math.abs(vnd));
  if (locale === 'vi') {
    return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}đ`;
  }
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')} VND`;
}

export function formatDateForLocale(iso: CivilDate, locale: CanonicalLocale): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  if (locale === 'vi') return `${d}/${m}/${y}`;
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return `${months[Number(m) - 1]} ${Number(d)}, ${y}`;
}

export function formatRateForLocale(
  rate: { readonly num: number; readonly den: number; readonly basis: 'percent' | 'per_day' | 'percentage_points' },
  locale: CanonicalLocale,
): string {
  // Exact decimal expansion for powers-of-10 denominators
  const pctNum = rate.num * 100;
  const pctStr = String(pctNum / rate.den);
  const localized = locale === 'vi' ? pctStr.replace('.', ',') : pctStr;
  if (rate.basis === 'per_day') {
    return locale === 'vi' ? `${localized}%/ngày` : `${localized}% per day`;
  }
  if (rate.basis === 'percentage_points') {
    return locale === 'vi' ? `${localized} điểm phần trăm` : `${localized} percentage points`;
  }
  return `${localized}%`;
}
