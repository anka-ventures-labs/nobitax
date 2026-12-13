/**
 * Source Authority Classifier for outbound legal & public business search.
 * Adapted from MIT tndvnn/tncn official-source allowlist & SEO-site blacklist.
 */

export type SourceAuthorityClass =
  | 'official_gov'
  | 'public_registry'
  | 'seo_legal_blocked'
  | 'general_web';

export interface SourceAuthorityVerdict {
  readonly hostname: string;
  readonly classification: SourceAuthorityClass;
  readonly mayFeedRuleTables: boolean;
  readonly mayCiteAsAuthority: boolean;
  readonly reason: string;
}

const OFFICIAL_GOV_DOMAINS: readonly string[] = [
  'vbpl.vn',
  'chinhphu.vn',
  'mof.gov.vn',
  'gdt.gov.vn',
  'dangkykinhdoanh.gov.vn',
  'thuedientu.gdt.gov.vn',
  'tracuunnt.gdt.gov.vn',
  'quochoi.vn',
  'congbao.chinhphu.vn',
];

const PUBLIC_REGISTRY_DOMAINS: readonly string[] = [
  'masothue.com',
  'hosocongty.vn',
];

const SEO_LEGAL_BLOCKED_DOMAINS: readonly string[] = [
  'thuvienphapluat.vn',
  'luatvietnam.vn',
  'luatminhkhue.vn',
  'accgroup.vn',
  'luatsux.vn',
  'fastca.vn',
  'easyinvoice.vn',
  'einvoice.vn',
];

function matchesDomain(hostname: string, domains: readonly string[]): boolean {
  const h = hostname.toLowerCase().replace(/^www\./, '');
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

export function classifySourceAuthority(urlOrHost: string): SourceAuthorityVerdict {
  const trimmed = urlOrHost.trim().toLowerCase();
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  const authorityPart = withoutScheme.split(/[/?#]/)[0] ?? '';
  const withoutAuth = authorityPart.includes('@') ? authorityPart.split('@').pop() ?? '' : authorityPart;
  const hostname = withoutAuth.split(':')[0] ?? '';

  if (matchesDomain(hostname, OFFICIAL_GOV_DOMAINS)) {
    return {
      hostname,
      classification: 'official_gov',
      mayFeedRuleTables: true,
      mayCiteAsAuthority: true,
      reason: 'Cổng thông tin chính thức của cơ quan nhà nước Việt Nam.',
    };
  }

  if (matchesDomain(hostname, PUBLIC_REGISTRY_DOMAINS)) {
    return {
      hostname,
      classification: 'public_registry',
      mayFeedRuleTables: false,
      mayCiteAsAuthority: false,
      reason: 'Nguồn tra cứu đăng ký doanh nghiệp công khai — chỉ dùng điền nháp xác nhận, không làm căn cứ pháp lý hay chứng từ.',
    };
  }

  if (matchesDomain(hostname, SEO_LEGAL_BLOCKED_DOMAINS)) {
    return {
      hostname,
      classification: 'seo_legal_blocked',
      mayFeedRuleTables: false,
      mayCiteAsAuthority: false,
      reason: 'Trang tổng hợp/bình luận pháp luật bên thứ ba (SEO) — bị chặn làm căn cứ tính thuế và trích dẫn.',
    };
  }

  return {
    hostname,
    classification: 'general_web',
    mayFeedRuleTables: false,
    mayCiteAsAuthority: false,
    reason: 'Nguồn web thông thường — không đủ thẩm quyền làm căn cứ pháp lý.',
  };
}
