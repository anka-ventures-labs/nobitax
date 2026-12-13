/**
 * Deterministic Vietnam E-Invoice XML Parser (Circular 78/2021/TT-BTC & QĐ 1450/QĐ-TCT).
 * Zero external LLM calls, zero clock calls, exact integer VND arithmetic.
 */

import { isValidCivilDate } from '../math/exact.js';
import type { CivilDate, Money } from '../types.js';

export interface ParsedEInvoiceLine {
  readonly lineNumber: number;
  readonly itemName: string;
  readonly unit?: string;
  readonly quantity?: number;
  readonly unitPrice?: Money;
  readonly lineTotalBeforeVat: Money;
  readonly vatRateLabel: string; // e.g., '8%', '10%', '5%', '0%', 'KCT'
  readonly vatAmount?: Money;
}

export interface ParsedEInvoice {
  readonly formSymbol: string;       // KHMSHDon (e.g. '1')
  readonly invoiceSymbol: string;    // KHHDon (e.g. 'C26TAA')
  readonly invoiceNumber: string;    // SHDon (e.g. '00001234')
  readonly issueDate: CivilDate;     // NLap (YYYY-MM-DD)
  readonly currency: string;         // DVTTe (e.g. 'VND')
  readonly sellerName: string;       // NBan/Ten
  readonly sellerTaxCode: string;    // NBan/MST
  readonly buyerName: string;        // NMua/Ten
  readonly buyerTaxCode?: string;    // NMua/MST
  readonly totalBeforeVat: Money;    // TgTCThue
  readonly totalVat: Money;          // TgTThue
  readonly totalPayment: Money;      // TgTTTBSo
  readonly taxAuthorityCode?: string; // MCCQT
  readonly lines: readonly ParsedEInvoiceLine[];
}

export type InvoiceCheckKey =
  | 'structure'
  | 'seller_tax_code_format'
  | 'totals_arithmetic'
  | 'vat_rate_vs_class'
  | 'date_in_period'
  | 'duplicate';

export interface InvoiceCheckItem {
  readonly key: InvoiceCheckKey;
  readonly result: 'pass' | 'fail' | 'not_checked';
  readonly detail: string;
}

export interface InvoiceCheckReport {
  readonly valid: boolean;
  readonly parsed?: ParsedEInvoice;
  readonly checks: readonly InvoiceCheckItem[];
  readonly note: string;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function extractTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(xml);
  return m ? decodeXmlEntities(m[1]!) : undefined;
}

function extractAllTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const results: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    results.push(m[1]!);
  }
  return results;
}

function parseXmlIntegerVnd(raw: string | undefined): Money | null {
  if (raw === undefined || raw.trim() === '') return null;
  const cleaned = raw.trim().replace(/\s+/g, '');
  // Accept exact integer or integer with .0 / .00 decimal zeros
  if (!/^-?\d+(?:\.0+)?$/.test(cleaned)) return null;
  const intPart = cleaned.split('.')[0]!;
  const num = Number(intPart);
  return Number.isSafeInteger(num) ? num : null;
}

const VALID_VN_MST_RE = /^\d{10}(?:-\d{3})?$|^\d{12}$/;

/**
 * Parse a standard Circular 78 / QĐ 1450 XML invoice (<HDon><DLHDon>...</DLHDon></HDon>).
 */
export function parseVnEInvoiceXml(xml: string): { readonly ok: true; readonly invoice: ParsedEInvoice } | { readonly ok: false; readonly error: string } {
  const dlhdon = extractTag(xml, 'DLHDon') ?? extractTag(xml, 'HDon');
  if (!dlhdon) {
    return { ok: false, error: 'Không tìm thấy thẻ gốc <HDon>/<DLHDon> theo chuẩn QĐ 1450/Thông tư 78.' };
  }

  const ttChung = extractTag(dlhdon, 'TTChung') ?? dlhdon;
  const ndHDon = extractTag(dlhdon, 'NDHDon') ?? dlhdon;
  const nBan = extractTag(ndHDon, 'NBan') ?? '';
  const nMua = extractTag(ndHDon, 'NMua') ?? '';
  const tToan = extractTag(ndHDon, 'TToan') ?? ndHDon;

  const formSymbol = extractTag(ttChung, 'KHMSHDon') ?? '';
  const invoiceSymbol = extractTag(ttChung, 'KHHDon') ?? '';
  const invoiceNumber = extractTag(ttChung, 'SHDon') ?? '';
  const issueDate = extractTag(ttChung, 'NLap') ?? '';
  const currency = extractTag(ttChung, 'DVTTe') ?? 'VND';

  const sellerName = extractTag(nBan, 'Ten') ?? '';
  const sellerTaxCode = extractTag(nBan, 'MST') ?? '';
  const buyerName = extractTag(nMua, 'Ten') ?? '';
  const buyerTaxCode = extractTag(nMua, 'MST');

  const totalBeforeVat = parseXmlIntegerVnd(extractTag(tToan, 'TgTCThue'));
  const totalVat = parseXmlIntegerVnd(extractTag(tToan, 'TgTThue')) ?? 0;
  const totalPayment = parseXmlIntegerVnd(extractTag(tToan, 'TgTTTBSo'));
  const taxAuthorityCode = extractTag(xml, 'MCCQT');

  if (!invoiceNumber || !issueDate || !isValidCivilDate(issueDate)) {
    return { ok: false, error: 'Thiếu số hóa đơn (<SHDon>) hoặc ngày lập (<NLap>) hợp lệ.' };
  }
  if (totalBeforeVat === null || totalPayment === null) {
    return { ok: false, error: 'Thiếu hoặc sai định dạng tổng tiền (<TgTCThue> / <TgTTTBSo>).' };
  }

  const rawLines = extractAllTags(ndHDon, 'HHDVu');
  const lines: ParsedEInvoiceLine[] = rawLines.map((chunk, idx) => {
    const stt = Number(extractTag(chunk, 'STT') ?? idx + 1);
    const itemName = extractTag(chunk, 'THHDVu') ?? '';
    const unit = extractTag(chunk, 'DVTinh');
    const qtyRaw = extractTag(chunk, 'SLuong');
    const quantity = qtyRaw !== undefined && qtyRaw !== '' ? Number(qtyRaw) : undefined;
    const unitPrice = parseXmlIntegerVnd(extractTag(chunk, 'DGia')) ?? undefined;
    const lineTotalBeforeVat = parseXmlIntegerVnd(extractTag(chunk, 'ThTien')) ?? 0;
    const vatRateLabel = extractTag(chunk, 'TSuat') ?? '';
    const vatAmount = parseXmlIntegerVnd(extractTag(chunk, 'TThue')) ?? undefined;

    return {
      lineNumber: Number.isFinite(stt) ? stt : idx + 1,
      itemName,
      unit,
      quantity,
      unitPrice,
      lineTotalBeforeVat,
      vatRateLabel,
      vatAmount,
    };
  });

  return {
    ok: true,
    invoice: {
      formSymbol,
      invoiceSymbol,
      invoiceNumber,
      issueDate,
      currency,
      sellerName,
      sellerTaxCode,
      buyerName,
      buyerTaxCode,
      totalBeforeVat,
      totalVat,
      totalPayment,
      taxAuthorityCode,
      lines,
    },
  };
}

export function checkVnEInvoiceXml(
  xml: string,
  options: {
    readonly expectedTaxYear?: number;
    readonly existingInvoiceKeys?: ReadonlySet<string>;
  } = {},
): InvoiceCheckReport {
  const parsedRes = parseVnEInvoiceXml(xml);
  const note =
    'Kiểm tra cấu trúc và số học cục bộ trên file XML — công cụ này không truy vấn trực tiếp cổng Tổng cục Thuế.';

  if (!parsedRes.ok) {
    return {
      valid: false,
      checks: [
        { key: 'structure', result: 'fail', detail: parsedRes.error },
        { key: 'seller_tax_code_format', result: 'not_checked', detail: 'Chưa kiểm tra do lỗi cấu trúc.' },
        { key: 'totals_arithmetic', result: 'not_checked', detail: 'Chưa kiểm tra do lỗi cấu trúc.' },
        { key: 'vat_rate_vs_class', result: 'not_checked', detail: 'Chưa kiểm tra do lỗi cấu trúc.' },
        { key: 'date_in_period', result: 'not_checked', detail: 'Chưa kiểm tra do lỗi cấu trúc.' },
        { key: 'duplicate', result: 'not_checked', detail: 'Chưa kiểm tra do lỗi cấu trúc.' },
      ],
      note,
    };
  }

  const inv = parsedRes.invoice;
  const checks: InvoiceCheckItem[] = [];

  checks.push({
    key: 'structure',
    result: 'pass',
    detail: `Đọc thành công hóa đơn ${inv.formSymbol}${inv.invoiceSymbol} số ${inv.invoiceNumber}.`,
  });

  const mstValid = VALID_VN_MST_RE.test(inv.sellerTaxCode);
  checks.push({
    key: 'seller_tax_code_format',
    result: mstValid ? 'pass' : 'fail',
    detail: mstValid
      ? 'Định dạng mã số thuế người bán hợp lệ (10, 10-3 hoặc 12 chữ số).'
      : 'Mã số thuế người bán không đúng định dạng chuẩn.',
  });

  const lineSum = inv.lines.reduce((acc, l) => acc + l.lineTotalBeforeVat, 0);
  const linesMatch = inv.lines.length === 0 || lineSum === inv.totalBeforeVat;
  const totalMatches = inv.totalBeforeVat + inv.totalVat === inv.totalPayment;
  checks.push({
    key: 'totals_arithmetic',
    result: linesMatch && totalMatches ? 'pass' : 'fail',
    detail:
      linesMatch && totalMatches
        ? 'Cộng tiền hàng, thuế GTGT và tổng tiền thanh toán khớp chính xác.'
        : `Sai lệch cộng số học: tổng dòng=${lineSum}, TgTCThue=${inv.totalBeforeVat}, TgTThue=${inv.totalVat}, TgTTTBSo=${inv.totalPayment}.`,
  });

  const allowedRates = new Set(['0%', '5%', '8%', '10%', 'KCT', 'KKKNT', '']);
  const badRateLine = inv.lines.find((l) => !allowedRates.has(l.vatRateLabel.toUpperCase()));
  checks.push({
    key: 'vat_rate_vs_class',
    result: badRateLine ? 'fail' : 'pass',
    detail: badRateLine
      ? `Thuế suất dòng ${badRateLine.lineNumber} không hợp lệ: "${badRateLine.vatRateLabel}".`
      : 'Thuế suất các dòng hàng hóa/dịch vụ thuộc danh mục hợp lệ.',
  });

  if (options.expectedTaxYear !== undefined) {
    const invYear = Number(inv.issueDate.slice(0, 4));
    const inPeriod = invYear === options.expectedTaxYear;
    checks.push({
      key: 'date_in_period',
      result: inPeriod ? 'pass' : 'fail',
      detail: inPeriod
        ? `Ngày lập ${inv.issueDate} nằm trong kỳ thuế năm ${options.expectedTaxYear}.`
        : `Ngày lập ${inv.issueDate} nằm ngoài kỳ thuế năm ${options.expectedTaxYear}.`,
    });
  } else {
    checks.push({
      key: 'date_in_period',
      result: 'not_checked',
      detail: 'Chưa truyền kỳ thuế đối chiếu.',
    });
  }

  const dedupKey = `${inv.sellerTaxCode}|${inv.formSymbol}|${inv.invoiceSymbol}|${inv.invoiceNumber}`;
  if (options.existingInvoiceKeys) {
    const isDup = options.existingInvoiceKeys.has(dedupKey);
    checks.push({
      key: 'duplicate',
      result: isDup ? 'fail' : 'pass',
      detail: isDup
        ? `Hóa đơn ${inv.invoiceSymbol}-${inv.invoiceNumber} đã tồn tại trong hồ sơ (trùng lặp).`
        : 'Không trùng lặp với các hóa đơn đã tải lên.',
    });
  } else {
    checks.push({
      key: 'duplicate',
      result: 'pass',
      detail: 'Chưa có danh sách hóa đơn trùng lặp.',
    });
  }

  const valid = checks.every((c) => c.result !== 'fail');
  return { valid, parsed: inv, checks, note };
}
