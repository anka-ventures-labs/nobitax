/**
 * Guarded Public Business / MST Lookup Host Action (`lookupPublicBusinessTaxId`).
 * Implements ARCHITECTURE_PLAN.md §4.3, PRODUCT_AND_TOOLS.md §3.6, and nobi-copy-pack.md v0.5 §4:
 * - Flagged host action (NEVER a model tool).
 * - Refuses 12-digit personal CCCD / personal HKD-MST BEFORE any request leaves.
 * - Passes input through `scrubOutboundQuery` (zero vault data, zero emails/phones).
 * - Discards any owner personal IDs from provider output.
 * - Emits locked copy-pack v0.5 confirmation card, inactive warning, and abandoned-address red-flag warning.
 * - Confirmed result is a `declared` fact (`source: 'public_lookup'`), NEVER evidence!
 */

import type { CivilDate } from '../types.js';
import { scrubOutboundQuery } from './pii-scrubber.js';

export type BusinessOperatingStatus = 'active' | 'inactive' | 'abandoned_address';

export interface RawPublicBusinessRecord {
  readonly legalName: string;
  readonly taxCode: string; // 10-digit or 10-3 enterprise MST
  readonly operatingStatus: BusinessOperatingStatus;
  readonly managingTaxAuthority: string;
  readonly sourceUrl: string;
  // Sensitive fields that a raw provider might return — MUST be discarded!
  readonly ownerCccd?: string;
  readonly ownerIdNumber?: string;
  readonly ownerPhone?: string;
}

export interface SanitizedPublicBusinessRecord {
  readonly legalName: string;
  readonly taxCode: string;
  readonly operatingStatus: BusinessOperatingStatus;
  readonly operatingStatusLabelVi: string;
  readonly managingTaxAuthority: string;
  readonly sourceUrl: string;
  readonly lookupDate: CivilDate;
  readonly declaredFactSource: 'public_lookup';
  readonly countsAsEvidence: false;
  readonly warningBanner?: string;
}

export interface PublicBusinessLookupProvider {
  lookup(query: string): Promise<readonly RawPublicBusinessRecord[]>;
}

export const MST_LOOKUP_LOCKED_COPY = {
  cardTitle: 'Nobi tìm thấy thông tin công khai — bạn xác nhận đúng đơn vị này không?',
  fields: {
    legalName: 'Tên pháp lý',
    taxCode: 'Mã số thuế (MST)',
    operatingStatus: 'Tình trạng hoạt động',
    managingTaxAuthority: 'Cơ quan thuế quản lý',
  },
  statusLabels: {
    active: 'Đang hoạt động',
    inactive: 'Ngừng hoạt động',
    abandoned_address: 'Bỏ địa chỉ',
  },
  inactiveWarning:
    'Lưu ý: Đơn vị này đang ở trạng thái Ngừng hoạt động trên dữ liệu công khai. Bạn kiểm tra lại trước khi hạch toán hóa đơn nhé.',
  abandonedAddressWarning:
    'Cảnh báo rủi ro hóa đơn: Đơn vị này ghi nhận trạng thái Không hoạt động tại địa chỉ đã đăng ký (bỏ địa chỉ). Hóa đơn từ nhà cung cấp này có nguy cơ bị loại chi phí khi kiểm tra thuế — bạn nên đối chiếu lại trên tracuunnt.gdt.gov.vn.',
  confirmButton: 'Đúng đơn vị này',
  rejectButton: 'Không phải, để mình nhập MST',
} as const;

export interface PublicBusinessLookupResult {
  readonly status: 'ok' | 'not_found' | 'multiple_matches' | 'refused_personal_id' | 'refused_pii' | 'disabled';
  readonly cardTitle?: string;
  readonly record?: SanitizedPublicBusinessRecord;
  readonly candidates?: readonly SanitizedPublicBusinessRecord[];
  readonly reason?: string;
}

const PERSONAL_12_DIGIT_RE = /^\s*\d{12}\s*$/;

function sanitizeRecord(raw: RawPublicBusinessRecord, lookupDate: CivilDate): SanitizedPublicBusinessRecord {
  const statusLabel = MST_LOOKUP_LOCKED_COPY.statusLabels[raw.operatingStatus];
  let warningBanner: string | undefined;
  if (raw.operatingStatus === 'inactive') {
    warningBanner = MST_LOOKUP_LOCKED_COPY.inactiveWarning;
  } else if (raw.operatingStatus === 'abandoned_address') {
    warningBanner = MST_LOOKUP_LOCKED_COPY.abandonedAddressWarning;
  }

  // Deliberately construct an allowlisted object — ownerCccd / ownerIdNumber / ownerPhone are NEVER copied!
  return {
    legalName: raw.legalName.trim(),
    taxCode: raw.taxCode.trim(),
    operatingStatus: raw.operatingStatus,
    operatingStatusLabelVi: statusLabel,
    managingTaxAuthority: raw.managingTaxAuthority.trim(),
    sourceUrl: raw.sourceUrl,
    lookupDate,
    declaredFactSource: 'public_lookup',
    countsAsEvidence: false,
    warningBanner,
  };
}

export async function lookupPublicBusinessTaxId(params: {
  readonly query: string;
  readonly lookupDate: CivilDate;
  readonly featureEnabled: boolean;
  readonly provider?: PublicBusinessLookupProvider;
}): Promise<PublicBusinessLookupResult> {
  if (!params.featureEnabled || !params.provider) {
    return {
      status: 'disabled',
      reason: 'Tính năng tra cứu MST công khai đang tắt (chưa chọn nguồn hợp lệ); bạn nhập trực tiếp thông tin đơn vị.',
    };
  }

  const trimmed = params.query.normalize('NFC').trim();
  if (!trimmed) {
    return { status: 'not_found', reason: 'Truy vấn trống.' };
  }

  // Strictly refuse 12-digit personal CCCD / personal HKD-MST BEFORE any request leaves!
  if (PERSONAL_12_DIGIT_RE.test(trimmed)) {
    return {
      status: 'refused_personal_id',
      reason:
        'Từ chối tra cứu dãy 12 chữ số (CCCD / mã số thuế cá nhân) để bảo vệ dữ liệu cá nhân. Chỉ hỗ trợ tra cứu tên doanh nghiệp hoặc MST doanh nghiệp 10 chữ số công khai.',
    };
  }

  // Egress PII scrub (allow 10-digit enterprise MST only)
  const scrub = scrubOutboundQuery(trimmed, { allowEnterpriseTaxCode10Digit: true });
  if (!scrub.allowed) {
    return {
      status: 'refused_pii',
      reason: `Truy vấn bị chặn bởi bộ lọc dữ liệu cá nhân: ${scrub.blockedReasons.join(' ')}`,
    };
  }

  const rawMatches = await params.provider.lookup(trimmed);
  if (rawMatches.length === 0) {
    return {
      status: 'not_found',
      reason: 'Không tìm thấy đơn vị phù hợp trên nguồn tra cứu công khai.',
    };
  }

  const sanitized = rawMatches.map((r) => sanitizeRecord(r, params.lookupDate));
  if (sanitized.length === 1) {
    return {
      status: 'ok',
      cardTitle: MST_LOOKUP_LOCKED_COPY.cardTitle,
      record: sanitized[0]!,
    };
  }

  return {
    status: 'multiple_matches',
    cardTitle: MST_LOOKUP_LOCKED_COPY.cardTitle,
    candidates: sanitized,
  };
}

/**
 * Deterministic in-memory fixture provider for testing without live network access.
 */
export function createFixtureBusinessLookupProvider(
  fixtures: readonly RawPublicBusinessRecord[],
): PublicBusinessLookupProvider {
  return {
    async lookup(query: string): Promise<readonly RawPublicBusinessRecord[]> {
      const q = query.normalize('NFC').trim().toLowerCase();
      return fixtures.filter(
        (f) => f.taxCode.toLowerCase() === q || f.legalName.toLowerCase().includes(q),
      );
    },
  };
}
