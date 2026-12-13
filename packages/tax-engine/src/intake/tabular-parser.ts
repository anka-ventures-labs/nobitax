/**
 * Deterministic CSV / Normalized XLSX Tabular Row Parser for:
 * - Shopee Seller Center settlement exports
 * - TikTok Shop settlement exports
 * - MISA eShop / meInvoice sales exports
 * - Bank statements (Techcombank, Vietcombank, generic VN format)
 * Classifies counterparty classes locally with deterministic rule lists (zero LLM calls).
 */

import { isValidCivilDate } from '../math/exact.js';
import type { CivilDate, Money } from '../types.js';

export type TabularSourceKind =
  | 'shopee_settlement'
  | 'tiktok_settlement'
  | 'misa_sales'
  | 'bank_statement';

export type CounterpartyClass =
  | 'platform_shopee'
  | 'platform_tiktok'
  | 'salary_employer'
  | 'rental_tenant'
  | 'customer_sales'
  | 'internal_transfer'
  | 'loan_or_refund'
  | 'unclassified';

export interface NormalizedLedgerEntry {
  readonly rowIndex: number;
  readonly date: CivilDate;
  readonly amount: Money; // exact integer VND (positive magnitude)
  readonly direction: 'inflow' | 'outflow';
  readonly sourceKind: TabularSourceKind;
  readonly counterpartyClass: CounterpartyClass;
  readonly counterpartyKey: string; // e.g. 'SHOPEE', 'EMPLOYER_2', 'CUSTOMER'
  readonly taxWithheldVat?: Money;
  readonly taxWithheldPit?: Money;
  readonly rawDescription?: string; // stays in vault ONLY, never sent to LLM
}

export interface TabularParseResult {
  readonly sourceKind: TabularSourceKind;
  readonly entries: readonly NormalizedLedgerEntry[];
  readonly totalInflow: Money;
  readonly totalOutflow: Money;
  readonly totalTaxWithheldVat: Money;
  readonly totalTaxWithheldPit: Money;
  readonly dateRange: { readonly min: CivilDate; readonly max: CivilDate } | null;
  readonly rejectedRows: readonly { readonly rowIndex: number; readonly reason: string }[];
  readonly selfCheckPassed: boolean;
}

/**
 * Parse RFC 4180 CSV text into rows of string cells (supports quoted commas & escaped quotes).
 */
export function parseCsvText(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const text = csvText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }

  return rows;
}

/**
 * Parse VN or ISO date strings: YYYY-MM-DD or DD/MM/YYYY or DD-MM-YYYY.
 */
export function parseTabularDate(raw: string): CivilDate | null {
  const trimmed = raw.trim().split(/\s+/)[0] ?? '';
  if (isValidCivilDate(trimmed)) return trimmed;
  const dmY = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(trimmed);
  if (dmY) {
    const d = dmY[1]!.padStart(2, '0');
    const m = dmY[2]!.padStart(2, '0');
    const y = dmY[3]!;
    const iso = `${y}-${m}-${d}`;
    return isValidCivilDate(iso) ? iso : null;
  }
  return null;
}

/**
 * Parse exact integer VND from spreadsheet/CSV cell (handles thousand separators `.` or `,` and currency suffixes).
 */
export function parseTabularMoney(raw: string | number | undefined): Money | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) ? raw : null;
  }
  const s = raw.trim().replace(/[đ₫\s]|VND/gi, '');
  if (s === '' || s === '-') return 0;

  // Check negative sign
  const negative = s.startsWith('-');
  const unsigned = negative ? s.slice(1) : s;

  // Reject decimal fractions other than .00 or ,00
  const dotGroups = /^\d{1,3}(?:\.\d{3})+(?:,0+)?$/.test(unsigned);
  const commaGroups = /^\d{1,3}(?:,\d{3})+(?:\.0+)?$/.test(unsigned);
  const plainInt = /^\d+(?:[.,]0+)?$/.test(unsigned);

  if (!dotGroups && !commaGroups && !plainInt) {
    return null;
  }

  let digits: string;
  if (dotGroups) {
    digits = unsigned.split(',')[0]!.replace(/\./g, '');
  } else if (commaGroups) {
    digits = unsigned.split('.')[0]!.replace(/,/g, '');
  } else {
    digits = unsigned.split(/[.,]/)[0]!;
  }

  const num = Number(digits) * (negative ? -1 : 1);
  return Number.isSafeInteger(num) ? num : null;
}

export function classifyBankNarration(description: string): {
  readonly counterpartyClass: CounterpartyClass;
  readonly counterpartyKey: string;
} {
  const upper = description.normalize('NFC').toUpperCase();
  if (/\bSHOPEE\b|SHOPEEPAY|SPX/.test(upper)) {
    return { counterpartyClass: 'platform_shopee', counterpartyKey: 'SHOPEE' };
  }
  if (/\bTIKTOK\b|TIKTOKSHOP|BYTEDANCE/.test(upper)) {
    return { counterpartyClass: 'platform_tiktok', counterpartyKey: 'TIKTOK_SHOP' };
  }
  if (/CHUYEN TIEN NOI BO|CHUYEN KHOAN NOI BO|INTERNAL TRANSFER|NAP TIEN TU TK/.test(upper)) {
    return { counterpartyClass: 'internal_transfer', counterpartyKey: 'INTERNAL' };
  }
  if (/HOAN TIEN|TRA NO|VAY MUON|GIAI NGAN/.test(upper)) {
    return { counterpartyClass: 'loan_or_refund', counterpartyKey: 'LOAN_REFUND' };
  }
  if (/LUONG|SALARY|PAYROLL|TRA LUONG/.test(upper)) {
    // Extract payer token if present, e.g. "CTY TNHH BETA TRA LUONG" -> "EMPLOYER:BETA"
    const companyMatch =
      /(?:CONG TY|CTY)\s+(?:(?:TNHH|CO PHAN|CP|MTV)\s+)*([A-Z0-9]+(?:\s+[A-Z0-9]+){0,3}?)(?=\s+(?:TRA\s+LUONG|LUONG|SALARY|PAYROLL|THANG)|$)/.exec(
        upper,
      );
    const key = companyMatch
      ? `EMPLOYER:${companyMatch[1]!.trim().replace(/\s+/g, '_')}`
      : 'EMPLOYER:UNKNOWN';
    return { counterpartyClass: 'salary_employer', counterpartyKey: key };
  }
  if (/TIEN THUE NHA|TIEN THUE MAT BANG|RENTAL/.test(upper)) {
    return { counterpartyClass: 'rental_tenant', counterpartyKey: 'TENANT' };
  }
  if (/THANH TOAN DON HANG|MUA HANG|POS|QR PAY/.test(upper)) {
    return { counterpartyClass: 'customer_sales', counterpartyKey: 'CUSTOMER' };
  }
  return { counterpartyClass: 'unclassified', counterpartyKey: 'UNCLASSIFIED' };
}

function normalizeHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function findColumn(headers: readonly string[], candidates: readonly string[]): number {
  const normHeaders = headers.map(normalizeHeader);
  for (const cand of candidates) {
    const idx = normHeaders.findIndex((h) => h === cand || h.includes(cand));
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * Parse normalized rows (from CSV text or XLSX sheet matrix) for a given source kind.
 */
export function parseTabularRows(
  rows: readonly (readonly (string | number)[])[],
  sourceKind: TabularSourceKind,
  declaredExpectedTotal?: Money,
): TabularParseResult {
  if (rows.length < 2) {
    return {
      sourceKind,
      entries: [],
      totalInflow: 0,
      totalOutflow: 0,
      totalTaxWithheldVat: 0,
      totalTaxWithheldPit: 0,
      dateRange: null,
      rejectedRows: [{ rowIndex: 0, reason: 'Tệp không có dữ liệu hoặc thiếu dòng tiêu đề.' }],
      selfCheckPassed: false,
    };
  }

  const headers = rows[0]!.map((c) => String(c));
  const dateCol = findColumn(headers, ['ngay_giao_dich', 'ngay_chung_tu', 'ngay_thanh_toan', 'payout_date', 'settlement_date', 'date', 'ngay']);
  const descCol = findColumn(headers, ['noi_dung_chuyen_khoan', 'noi_dung', 'dien_giai', 'description', 'memo', 'order_id']);
  const creditCol = findColumn(headers, ['phat_sinh_co', 'doanh_thu', 'tong_tien_san_thanh_toan', 'settlement_amount', 'total_released_amount', 'credit', 'amount', 'so_tien']);
  const debitCol = findColumn(headers, ['phat_sinh_no', 'debit']);
  const vatWithheldCol = findColumn(headers, ['thue_gtgt_san_da_khau_tru', 'vat_withheld', 'thue_gtgt']);
  const pitWithheldCol = findColumn(headers, ['thue_tncn_san_da_khau_tru', 'pit_withheld', 'thue_tncn']);

  const entries: NormalizedLedgerEntry[] = [];
  const rejectedRows: { rowIndex: number; reason: string }[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i]!;
    const rawDate = dateCol >= 0 ? String(r[dateCol] ?? '') : '';
    const date = parseTabularDate(rawDate);
    if (!date) {
      rejectedRows.push({ rowIndex: i + 1, reason: `Ngày không hợp lệ: "${rawDate}"` });
      continue;
    }

    const rawCredit = creditCol >= 0 ? r[creditCol] : undefined;
    const rawDebit = debitCol >= 0 ? r[debitCol] : undefined;
    const creditVal = parseTabularMoney(rawCredit);
    const debitVal = debitCol >= 0 ? parseTabularMoney(rawDebit) : 0;

    if (creditVal === null || debitVal === null) {
      rejectedRows.push({ rowIndex: i + 1, reason: 'Số tiền không hợp lệ hoặc có phần thập phân lẻ.' });
      continue;
    }

    let amount: Money;
    let direction: 'inflow' | 'outflow';
    if (debitCol >= 0 && debitVal > 0 && creditVal === 0) {
      amount = debitVal;
      direction = 'outflow';
    } else if (creditVal < 0) {
      amount = Math.abs(creditVal);
      direction = 'outflow';
    } else {
      amount = creditVal;
      direction = 'inflow';
    }

    const rawDesc = descCol >= 0 ? String(r[descCol] ?? '') : '';
    const taxWithheldVat = vatWithheldCol >= 0 ? (parseTabularMoney(r[vatWithheldCol]) ?? 0) : undefined;
    const taxWithheldPit = pitWithheldCol >= 0 ? (parseTabularMoney(r[pitWithheldCol]) ?? 0) : undefined;

    let counterpartyClass: CounterpartyClass;
    let counterpartyKey: string;
    if (sourceKind === 'shopee_settlement') {
      counterpartyClass = 'platform_shopee';
      counterpartyKey = 'SHOPEE';
    } else if (sourceKind === 'tiktok_settlement') {
      counterpartyClass = 'platform_tiktok';
      counterpartyKey = 'TIKTOK_SHOP';
    } else if (sourceKind === 'misa_sales') {
      counterpartyClass = 'customer_sales';
      counterpartyKey = 'MISA_SALES';
    } else {
      const classified = classifyBankNarration(rawDesc);
      counterpartyClass = classified.counterpartyClass;
      counterpartyKey = classified.counterpartyKey;
    }

    entries.push({
      rowIndex: i + 1,
      date,
      amount,
      direction,
      sourceKind,
      counterpartyClass,
      counterpartyKey,
      taxWithheldVat,
      taxWithheldPit,
      rawDescription: rawDesc,
    });
  }

  const totalInflow = entries
    .filter((e) => e.direction === 'inflow')
    .reduce((acc, e) => acc + e.amount, 0);
  const totalOutflow = entries
    .filter((e) => e.direction === 'outflow')
    .reduce((acc, e) => acc + e.amount, 0);
  const totalTaxWithheldVat = entries.reduce((acc, e) => acc + (e.taxWithheldVat ?? 0), 0);
  const totalTaxWithheldPit = entries.reduce((acc, e) => acc + (e.taxWithheldPit ?? 0), 0);

  let dateRange: { min: CivilDate; max: CivilDate } | null = null;
  for (const e of entries) {
    if (!dateRange) {
      dateRange = { min: e.date, max: e.date };
    } else {
      if (e.date < dateRange.min) dateRange = { min: e.date, max: dateRange.max };
      if (e.date > dateRange.max) dateRange = { min: dateRange.min, max: e.date };
    }
  }

  const selfCheckPassed =
    rejectedRows.length === 0 &&
    (declaredExpectedTotal === undefined || totalInflow === declaredExpectedTotal);

  return {
    sourceKind,
    entries,
    totalInflow,
    totalOutflow,
    totalTaxWithheldVat,
    totalTaxWithheldPit,
    dateRange,
    rejectedRows,
    selfCheckPassed,
  };
}

export function parseCsvLedger(
  csvText: string,
  sourceKind: TabularSourceKind,
  declaredExpectedTotal?: Money,
): TabularParseResult {
  const rows = parseCsvText(csvText);
  return parseTabularRows(rows, sourceKind, declaredExpectedTotal);
}
