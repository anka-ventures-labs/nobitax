/**
 * Versioned 14-Category Risk Catalog (R01-R14) byte-identical to nobi-copy-pack.md v0.5 §6
 * and ARCHITECTURE_PLAN.md §4.1.
 * Disabled internal rule X2 (exit-ban exposure) is NEVER in this catalog and NEVER emitted.
 */

export const RISK_CATALOG_VERSION = '2026-12-v4';

export type RiskCategoryId =
  | 'R01'
  | 'R02'
  | 'R03'
  | 'R04'
  | 'R05'
  | 'R06'
  | 'R07'
  | 'R08'
  | 'R09'
  | 'R10'
  | 'R11'
  | 'R12'
  | 'R13'
  | 'R14';

export type RiskSeverity =
  | 'green'
  | 'yellow'
  | 'red'
  | 'insufficient_evidence'
  | 'not_applicable';

export type SnapshotSeverity = Exclude<RiskSeverity, 'green'>;

export interface RiskStatusBadgeCopy {
  readonly fullBanner: string;
  readonly atumShortBadge: string; // Strictly <= 24 UTF-16 code units
}

export const RISK_STATUS_BADGES: Readonly<Record<RiskSeverity | 'hypothetical', RiskStatusBadgeCopy>> = {
  green: {
    fullBanner: 'KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA',
    atumShortBadge: 'Chưa ghi nhận rủi ro',
  },
  yellow: {
    fullBanner: 'CẦN XỬ LÝ SỚM TRƯỚC HẠN',
    atumShortBadge: 'Cần xử lý trước hạn',
  },
  red: {
    fullBanner: 'CÓ NGUY CƠ PHẠT — NÊN GỠ NGAY',
    atumShortBadge: 'Có nguy cơ phạt',
  },
  insufficient_evidence: {
    fullBanner: 'CHƯA ĐỦ CHỨNG TỪ ĐỂ KẾT LUẬN',
    atumShortBadge: 'Chưa đủ dữ liệu',
  },
  not_applicable: {
    fullBanner: 'KHÔNG ÁP DỤNG CHO HỒ SƠ NÀY',
    atumShortBadge: 'Không áp dụng',
  },
  hypothetical: {
    fullBanner: 'GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)',
    atumShortBadge: 'Giả định tạm',
  },
};

export const RISK_LOCKED_COPY = {
  snapshotDisclaimer: 'Rà soát nhanh theo thông tin bạn tự khai (chưa đối chiếu chứng từ gốc)',
  greenSubcopyTemplate:
    'Đã đối chiếu 14 hạng mục theo quy định hiệu lực đến {asOfDate} trên hồ sơ bạn cung cấp. Chưa kiểm tra được các tài khoản ngân hàng hoặc tiền mặt ngoài bộ chứng từ đã tải lên.',
  refusalToGuessTemplate:
    'Mình chưa kết luận vội ở bước này vì thiếu dữ liệu quan trọng có thể làm sai hẳn mức thuế hoặc khung phạt của bạn. Cụ thể đang thiếu: {MissingList}. Bạn lấy giúp mình theo hướng dẫn 2 phút bên dưới để Nobi tính chuẩn nhé.',
  ruleUnderReviewBannerTemplate:
    'Văn bản {docNumber} đang được đội ngũ rà soát cập nhật vào bảng tính. Mục liên quan được đánh dấu "Chưa xác nhận" — các hạng mục khác vẫn hoạt động bình thường.',
  staleLegalDataBannerTemplate:
    'Cơ sở dữ liệu hiệu lực văn bản cập nhật lần cuối ngày {date}. Nobi đang tự động đối chiếu nguồn chính thức (vbpl.vn / chinhphu.vn) để bổ sung văn bản mới nhất.',
} as const;

export function renderGreenSubcopy(asOfDate: string): string {
  return RISK_LOCKED_COPY.greenSubcopyTemplate.replace('{asOfDate}', asOfDate);
}

export function renderRefusalToGuess(missingItems: readonly string[]): string {
  return RISK_LOCKED_COPY.refusalToGuessTemplate.replace('{MissingList}', missingItems.join(', '));
}

export interface RiskCategoryMeta {
  readonly id: RiskCategoryId;
  readonly label: string; // Full web/panel label verbatim from copy pack v0.5
  readonly atumAlias: string; // <= 40 UTF-16 units verbatim from copy pack v0.5
  readonly inFreeSnapshot: boolean;
  readonly appliesTo: readonly ('hkd' | 'salaried' | 'freelancer' | 'rental')[];
  readonly defaultLegalBasis: string;
  readonly guidanceTierOnly?: boolean;
}

export const RISK_CATALOG: readonly RiskCategoryMeta[] = [
  {
    id: 'R01',
    label: 'R01 · Ngưỡng doanh thu miễn thuế (HKD)',
    atumAlias: 'R01 · Ngưỡng doanh thu 1 tỷ',
    inFreeSnapshot: true,
    appliesTo: ['hkd'],
    defaultLegalBasis: 'Luật 109/2025/QH15 Điều 7.1; Nghị định 68/2026/NĐ-CP Điều 4 (sửa đổi bởi Nghị định 141/2026/NĐ-CP Điều 1); Luật 09/2026/QH16 Điều 1',
  },
  {
    id: 'R02',
    label: 'R02 · Đăng ký thuế cho hoạt động kinh doanh',
    atumAlias: 'R02 · Đăng ký thuế kinh doanh',
    inFreeSnapshot: false,
    appliesTo: ['hkd', 'freelancer'],
    defaultLegalBasis: 'Nghị định 252/2026/NĐ-CP Điều 6 khoản 3 điểm a; Công văn 7403/CT-TMĐT (cấp hướng dẫn)',
  },
  {
    id: 'R03',
    label: 'R03 · Hạn nộp tờ khai & nguy cơ phạt trễ hạn',
    atumAlias: 'R03 · Hạn nộp tờ khai thuế',
    inFreeSnapshot: true,
    appliesTo: ['hkd', 'rental'],
    defaultLegalBasis: 'Nghị định 68/2026/NĐ-CP Điều 8–10; Nghị định 252/2026/NĐ-CP Điều 10; Nghị định 125/2020/NĐ-CP Điều 13 (sửa đổi bởi Nghị định 310/2025/NĐ-CP, Nghị định 291/2026/NĐ-CP)',
  },
  {
    id: 'R04',
    label: 'R04 · Tiền chậm nộp thuế (0,03%/ngày)',
    atumAlias: 'R04 · Tiền chậm nộp 0,03%/ngày',
    inFreeSnapshot: false,
    appliesTo: ['hkd', 'salaried', 'freelancer', 'rental'],
    defaultLegalBasis: 'Luật Quản lý thuế 108/2025/QH15 Điều 16; Nghị định 245/2026/NĐ-CP',
  },
  {
    id: 'R05',
    label: 'R05 · Nghĩa vụ hóa đơn điện tử & hạn đăng ký',
    atumAlias: 'R05 · Nghĩa vụ hóa đơn điện tử',
    inFreeSnapshot: true,
    appliesTo: ['hkd'],
    defaultLegalBasis: 'Nghị định 68/2026/NĐ-CP Điều 8 khoản 5 (sửa đổi bởi Nghị định 141/2026/NĐ-CP Điều 1 khoản 2); Nghị định 254/2026/NĐ-CP Điều 6',
  },
  {
    id: 'R06',
    label: 'R06 · Đối soát dòng tiền ngân hàng, sàn & sổ sách',
    atumAlias: 'R06 · Đối soát sao kê & sổ sách',
    inFreeSnapshot: false,
    appliesTo: ['hkd'],
    defaultLegalBasis: 'Luật Quản lý thuế 108/2025/QH15 Điều 44 khoản 3 điểm b, Điều 45 khoản 2, khoản 4 điểm b; Nghị định 68/2026/NĐ-CP Điều 13 khoản 5',
  },
  {
    id: 'R07',
    label: 'R07 · Thông báo tài khoản ngân hàng / ví điện tử',
    atumAlias: 'R07 · Thông báo tài khoản NH',
    inFreeSnapshot: false,
    appliesTo: ['hkd'],
    defaultLegalBasis: 'Nghị định 68/2026/NĐ-CP Điều 13 khoản 4; Thông tư 18/2026/TT-BTC; Thông tư 50/2026/TT-BTC Điều 4 khoản 2',
  },
  {
    id: 'R08',
    label: 'R08 · Chế độ sổ sách kế toán theo nhóm doanh thu',
    atumAlias: 'R08 · Chế độ sổ sách kế toán',
    inFreeSnapshot: false,
    appliesTo: ['hkd'],
    defaultLegalBasis: 'Thông tư 152/2025/TT-BTC Điều 3–6',
  },
  {
    id: 'R09',
    label: 'R09 · Phương pháp tính thuế & nhóm ngành suất thuế',
    atumAlias: 'R09 · Phương pháp & thuế suất',
    inFreeSnapshot: false,
    appliesTo: ['hkd'],
    defaultLegalBasis: 'Luật 109/2025/QH15 Điều 7 khoản 2–3; Nghị định 68/2026/NĐ-CP Điều 4 khoản 5; Công văn 7129/CT-QLNT (cấp hướng dẫn)',
  },
  {
    id: 'R10',
    label: 'R10 · Thuế sàn TMĐT đã khấu trừ & đối chiếu hoàn thuế',
    atumAlias: 'R10 · Thuế sàn TMĐT khấu trừ',
    inFreeSnapshot: false,
    appliesTo: ['hkd', 'freelancer'],
    defaultLegalBasis: 'Nghị định 252/2026/NĐ-CP Điều 43–45; Nghị định 68/2026/NĐ-CP Điều 11 khoản 3, Điều 12',
  },
  {
    id: 'R11',
    label: 'R11 · Nghĩa vụ tự quyết toán thuế TNCN',
    atumAlias: 'R11 · Tự quyết toán TNCN',
    inFreeSnapshot: true,
    appliesTo: ['salaried', 'freelancer'],
    defaultLegalBasis: 'Nghị định 253/2026/NĐ-CP Điều 51; Nghị định 252/2026/NĐ-CP Điều 10 khoản 5, Điều 3 khoản 7; Thông tư 89/2026/TT-BTC',
  },
  {
    id: 'R12',
    label: 'R12 · Chứng từ khấu trừ thuế TNCN theo từng nguồn thu',
    atumAlias: 'R12 · Chứng từ khấu trừ TNCN',
    inFreeSnapshot: false,
    appliesTo: ['salaried', 'freelancer'],
    defaultLegalBasis: 'Nghị định 253/2026/NĐ-CP Điều 50',
  },
  {
    id: 'R13',
    label: 'R13 · Hồ sơ người phụ thuộc & các khoản giảm trừ hợp lệ',
    atumAlias: 'R13 · Giảm trừ & người phụ thuộc',
    inFreeSnapshot: false,
    appliesTo: ['salaried', 'freelancer'],
    defaultLegalBasis: 'Nghị định 253/2026/NĐ-CP Điều 47–49, Điều 51 khoản 3; Thông tư 87/2026/TT-BTC Điều 3–4',
  },
  {
    id: 'R14',
    label: 'R14 · Phân loại nguồn thu & khoản thu nhập chưa kê khai',
    atumAlias: 'R14 · Phân loại nguồn thu',
    inFreeSnapshot: false,
    appliesTo: ['hkd', 'salaried', 'freelancer', 'rental'],
    defaultLegalBasis: 'Nghị định 253/2026/NĐ-CP Điều 7, Điều 8 khoản 2 điểm c; Luật 109/2025/QH15 Điều 7 khoản 4; Nghị định 252/2026/NĐ-CP Điều 10 khoản 1; Thông tư 89/2026/TT-BTC Điều 22',
  },
];

export const RISK_CATALOG_BY_ID: Readonly<Record<RiskCategoryId, RiskCategoryMeta>> =
  Object.fromEntries(RISK_CATALOG.map((c) => [c.id, c])) as Record<RiskCategoryId, RiskCategoryMeta>;

/**
 * Disabled internal rules list (for invariant assertions only — never evaluated or rendered).
 */
export const DISABLED_INTERNAL_RULES = ['X2'] as const;
