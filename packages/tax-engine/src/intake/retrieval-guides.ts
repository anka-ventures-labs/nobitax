/**
 * Curated Document Retrieval Guides (Bureaucracy Navigator) & Locked HR Copy-Paste Template.
 * Copy aligned verbatim to nobi-copy-pack.md v0.5 §5.
 * Zero clock calls: stale-UI (>90 days) check uses explicit asOfDate.
 */

import { daysBetween } from '../math/exact.js';
import type { CivilDate } from '../types.js';

export type RetrievalGuideSource =
  | 'misa'
  | 'kiotviet'
  | 'sapo'
  | 'shopee'
  | 'tiktok_shop'
  | 'etax_mobile'
  | 'bank'
  | 'hr';

export interface RetrievalGuide {
  readonly guideId: RetrievalGuideSource;
  readonly softwareName: string;
  readonly header: string;
  readonly subtitle: string;
  readonly steps: readonly string[];
  readonly expectedFile: string;
  readonly avoid: string;
  readonly staleUiCaution: string;
  readonly ctaLabel: string;
  readonly verifiedAt: CivilDate;
  readonly appVersion: string;
  readonly stale: boolean;
  readonly hrCopyPasteTemplate?: string;
}

export const GUIDE_LOCKED_COPY = {
  subtitle: 'Mất khoảng 2 phút · Chọn đúng file bên dưới để Nobi đọc chính xác',
  filePreviewLabel: 'File đúng trông như thế này:',
  commonMistakeLabel: 'Lưu ý tránh nhầm:',
  staleUiCaution:
    'Giao diện ứng dụng có thể thay đổi sau bản cập nhật gần nhất — nếu vị trí nút khác, cứ chụp màn hình gửi Nobi chỉ tiếp nhé.',
  ctaLabel: 'Mở khung tải file lên Nobi',
  hrButtonLabel: 'Chép mẫu tin nhắn gửi HR xin Chứng từ khấu trừ',
  hrTemplate:
    'Chào anh/chị phòng Nhân sự, em là {HoTen} (MST/CCCD: ...). Để làm quyết toán thuế TNCN năm {Nam}, nhờ anh/chị gửi giúp em Chứng từ khấu trừ thuế TNCN điện tử (file PDF/XML) và Thư xác nhận thu nhập năm {Nam} ạ. Em cảm ơn anh/chị nhiều!',
} as const;

interface RawGuideRecord {
  readonly guideId: RetrievalGuideSource;
  readonly softwareName: string;
  readonly steps: readonly string[];
  readonly expectedFile: string;
  readonly avoid: string;
  readonly verifiedAt: CivilDate;
  readonly appVersion: string;
  readonly hrCopyPasteTemplate?: string;
}

const CURATED_GUIDES: Readonly<Record<RetrievalGuideSource, RawGuideRecord>> = {
  misa: {
    guideId: 'misa',
    softwareName: 'MISA eShop / meInvoice',
    steps: [
      '1. Mở MISA eShop → Báo cáo → Bán hàng → Tổng hợp doanh thu theo kỳ',
      '2. Chọn khoảng thời gian đủ 4 quý (01/01–31/12)',
      '3. Bấm Xuất khẩu → chọn Excel (.xlsx) và tải lên Nobi',
    ],
    expectedFile: 'Bao_cao_doanh_thu_MISA_2026.xlsx — có cột Ngày chứng từ, Doanh thu, Thuế GTGT',
    avoid: 'Không tải "Báo cáo lãi lỗ ước tính" vì thiếu mã hóa đơn và kỳ đối soát.',
    verifiedAt: '2026-11-15',
    appVersion: 'MISA eShop Web 2026.11',
  },
  kiotviet: {
    guideId: 'kiotviet',
    softwareName: 'KiotViet',
    steps: [
      '1. Vào KiotViet Quản lý → Báo cáo → Bán hàng → chọn kiểu hiển thị Báo cáo',
      '2. Lọc thời gian theo từng quý hoặc cả năm (01/01–31/12) và chọn mối quan tâm Doanh thu',
      '3. Bấm Xuất file (.xlsx) và tải lên Nobi',
    ],
    expectedFile: 'BaoCaoBanHang_KiotViet_2026.xlsx — có cột Thời gian, Mã hóa đơn, Doanh thu thuần',
    avoid: 'Không tải "Danh sách đặt hàng" vì chứa cả đơn hủy chưa ghi nhận doanh thu.',
    verifiedAt: '2026-11-15',
    appVersion: 'KiotViet 2026.11',
  },
  sapo: {
    guideId: 'sapo',
    softwareName: 'Sapo',
    steps: [
      '1. Mở Sapo Admin → Báo cáo → Báo cáo bán hàng → Doanh thu theo thời gian',
      '2. Chọn đầy đủ kỳ đối soát (theo từng quý hoặc cả năm)',
      '3. Bấm Xuất báo cáo → định dạng Excel (.xlsx) và tải lên Nobi',
    ],
    expectedFile: 'Bao_cao_ban_hang_Sapo_2026.xlsx — có cột Ngày, Mã đơn, Doanh thu thực nhận',
    avoid: 'Không xuất báo cáo tổng hợp không có ngày chứng từ chi tiết theo kỳ.',
    verifiedAt: '2026-11-15',
    appVersion: 'Sapo Retail 2026.11',
  },
  shopee: {
    guideId: 'shopee',
    softwareName: 'Shopee Seller Center',
    steps: [
      '1. Vào Kênh Người Bán → Tài chính → Thu nhập của tôi',
      '2. Chọn tab Đã thanh toán → lọc đủ từng quý hoặc cả năm',
      '3. Tải Báo cáo thu nhập (.xlsx) và mục Chứng từ khấu trừ thuế sàn',
    ],
    expectedFile: 'Income_released_2026.xlsx — có cột Tổng tiền sàn thanh toán, Thuế GTGT/TNCN sàn đã khấu trừ',
    avoid: 'Không tải "Danh sách đơn hàng" (Order List) — file này không thể hiện phần sàn đã khấu trừ thuế hộ.',
    verifiedAt: '2026-11-15',
    appVersion: 'Shopee Seller Center VN 2026.11',
  },
  tiktok_shop: {
    guideId: 'tiktok_shop',
    softwareName: 'TikTok Shop Seller Center',
    steps: [
      '1. Vào TikTok Shop Seller Center → Tài chính → Sao kê / Quyết toán (Statements)',
      '2. Lọc đầy đủ các kỳ đã quyết toán trong năm thuế',
      '3. Bấm Export (.xlsx/.csv) kèm Chứng từ khấu trừ thuế sàn (nếu có) và tải lên Nobi',
    ],
    expectedFile: 'TikTokShop_Statements_2026.xlsx — có cột Settlement Date, Settlement Amount, Tax Withheld',
    avoid: 'Không chỉ tải danh sách đơn đang giao (Unsettled) vì chưa chốt doanh thu và thuế khấu trừ.',
    verifiedAt: '2026-11-15',
    appVersion: 'TikTok Shop Seller Center VN 2026.11',
  },
  bank: {
    guideId: 'bank',
    softwareName: 'Ngân hàng (Techcombank / Vietcombank)',
    steps: [
      '1. Mở app ngân hàng → chọn tài khoản nhận tiền kinh doanh → Sao kê tài khoản',
      '2. Chọn kỳ sao kê theo từng quý hoặc cả năm → Xuất file Excel/CSV (ưu tiên hơn PDF)',
      '3. Tải lên Nobi — hệ thống sẽ tự che số tài khoản trước khi phân tích',
    ],
    expectedFile: 'SaoKe_TCB_Q1_Q4_2026.xlsx — có cột Ngày giao dịch, Nội dung chuyển khoản, Phát sinh Có',
    avoid: 'Không chụp từng màn hình lẻ khi có trên 20 giao dịch — rất dễ sót dòng và sai tổng doanh thu.',
    verifiedAt: '2026-11-15',
    appVersion: 'Techcombank Mobile / VCB Digibank 2026.11',
  },
  etax_mobile: {
    guideId: 'etax_mobile',
    softwareName: 'eTax Mobile',
    steps: [
      '1. Mở ứng dụng eTax Mobile (đăng nhập bằng VNeID) → Tra cứu thông tin quyết toán / Tra cứu nghĩa vụ thuế',
      '2. Chọn năm thuế cần kiểm tra để xem tổng hợp các tổ chức chi trả và khoản thuế đã nộp',
      '3. Lưu PDF hoặc chụp rõ bảng tổng hợp nghĩa vụ thuế (che thông tin cá nhân nếu cần) rồi tải lên Nobi',
    ],
    expectedFile: 'TraCuuNghiaVuThue_eTax_2026.pdf — có danh sách tờ khai đã nộp, số thuế đã khấu trừ và số thuế còn phải nộp',
    avoid: 'Không gửi mật khẩu eTax hoặc mã OTP cho bất kỳ ai — Nobi không bao giờ yêu cầu thông tin đăng nhập.',
    verifiedAt: '2026-11-15',
    appVersion: 'eTax Mobile 3.2 (2026)',
  },
  hr: {
    guideId: 'hr',
    softwareName: 'Phòng Nhân sự (Chứng từ khấu trừ thuế TNCN)',
    steps: [
      '1. Sao chép mẫu tin nhắn bên dưới và điền tên của bạn + năm thuế',
      '2. Gửi cho phòng Nhân sự / Kế toán tiền lương của từng công ty đã chi trả thu nhập trong năm',
      '3. Khi nhận được Chứng từ khấu trừ thuế TNCN điện tử (PDF/XML) và Thư xác nhận thu nhập, tải lên Nobi',
    ],
    expectedFile: 'Chung_tu_khau_tru_TNCN_2026.pdf hoặc .xml — có MST tổ chức chi trả, tổng thu nhập chịu thuế và số thuế TNCN đã khấu trừ',
    avoid: 'Không dùng bảng lương tháng (payslip) rời thay cho Chứng từ khấu trừ thuế TNCN khi tự quyết toán.',
    verifiedAt: '2026-11-15',
    appVersion: 'Chuẩn TT 89/2026 & NĐ 253/2026',
    hrCopyPasteTemplate: GUIDE_LOCKED_COPY.hrTemplate,
  },
};

export function renderHrRequestMessage(params: { readonly fullName: string; readonly taxYear: number }): string {
  return GUIDE_LOCKED_COPY.hrTemplate
    .replaceAll('{HoTen}', params.fullName)
    .replaceAll('{Nam}', String(params.taxYear));
}

export function getRetrievalGuide(
  source: RetrievalGuideSource,
  asOfDate: CivilDate,
  bankName?: string,
): RetrievalGuide | null {
  const raw = CURATED_GUIDES[source];
  if (!raw) return null;

  const softwareName =
    source === 'bank' && bankName ? `Ngân hàng (${bankName})` : raw.softwareName;
  const ageDays = daysBetween(raw.verifiedAt, asOfDate);
  const stale = ageDays > 90;

  return {
    guideId: raw.guideId,
    softwareName,
    header: `Hướng dẫn lấy chứng từ — ${softwareName}`,
    subtitle: GUIDE_LOCKED_COPY.subtitle,
    steps: raw.steps,
    expectedFile: raw.expectedFile,
    avoid: raw.avoid,
    staleUiCaution: GUIDE_LOCKED_COPY.staleUiCaution,
    ctaLabel: GUIDE_LOCKED_COPY.ctaLabel,
    verifiedAt: raw.verifiedAt,
    appVersion: raw.appVersion,
    stale,
    hrCopyPasteTemplate: raw.hrCopyPasteTemplate,
  };
}
