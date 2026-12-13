import type { VisualWalkthroughSpec } from "@anka-ventures/expert-react";
import type { TaxEntityRecord } from "@/lib/db";
import type { FilingProfile } from "./state";

function fmtVnd(n: number): string {
  return `${Math.round(n).toLocaleString("vi-VN")}đ`;
}

export interface VisualGuideContext {
  readonly userText: string;
  readonly replyText: string;
  readonly entity: TaxEntityRecord;
  readonly filingProfile: FilingProfile | null;
  readonly totalRevenueVnd: number;
}

/**
 * Selects & populates a parametric annotated external-app visual walkthrough
 * (phone/desktop screen mockups with red callout boxes + pre-filled entity figures + 1-tap Copy)
 * whenever the user is guided through eTax Mobile, HTKK, thuedientu, Shopee, or TikTok Shop.
 */
export function selectVisualWalkthroughForTurn(
  ctx: VisualGuideContext,
): VisualWalkthroughSpec | null {
  const combined = `${ctx.userText}\n${ctx.replyText}`.toLowerCase();
  const mst = ctx.filingProfile?.taxCode || "(Điền MST 10 số của bạn)";
  const owner = ctx.filingProfile?.taxpayerName || ctx.entity.customName;
  const rev = ctx.totalRevenueVnd > 0 ? fmtVnd(ctx.totalRevenueVnd) : "Theo tổng Sổ doanh thu S2a-HKD";
  const exemption = ctx.entity.taxYear >= 2026 ? 1_000_000_000 : 100_000_000;
  const vat =
    ctx.totalRevenueVnd > exemption
      ? fmtVnd(Math.round(ctx.totalRevenueVnd * 0.03))
      : "0đ";
  const pitBase = Math.max(0, ctx.totalRevenueVnd - exemption);
  const pitRaw = Math.round(pitBase * 0.015);
  const pitAfterRelief =
    ctx.entity.taxYear >= 2026 ? Math.round(pitRaw * 0.7) : pitRaw;
  const pit = pitBase > 0 ? fmtVnd(pitAfterRelief) : "0đ";

  // 1. HTKK + thuedientu.gdt.gov.vn (Khai bổ sung 01/KHBS / nộp chậm)
  if (/01\/khbs|khai bổ sung|htkk|thuedientu|nộp chậm|giải trình/i.test(combined)) {
    return {
      id: "htkk_khbs_thuedientu",
      portalName: "HTKK & Thuế điện tử",
      title: "Nộp tờ khai bổ sung 01/KHBS & Công văn giải trình",
      steps: [
        {
          id: "htkk_1",
          stepNumber: 1,
          title: "Mở 01/CNKD trên HTKK",
          appBarTitle: "Phần mềm HTKK · Tổng cục Thuế",
          screenFrame: "desktop",
          breadcrumb: "Kê khai → Hộ kinh doanh, cá nhân kinh doanh → [01/CNKD]",
          highlightedButton: {
            label: "Chọn kỳ bị sai → Bấm [Khai bổ sung]",
            calloutNumber: 1,
            note: "HTKK sẽ tự động sinh phụ lục 01-1/KHBS so sánh số chênh lệch.",
          },
          fields: [
            { boxCode: "MST", label: "Mã số thuế đăng nhập HTKK", value: mst, highlight: true, calloutNumber: 2 },
            { boxCode: "[28]", label: "Doanh thu điều chỉnh đúng", value: rev, highlight: true, calloutNumber: 3 },
          ],
          caption: "Sửa lại doanh thu đúng trên kỳ cũ nhất bị sai, bấm Ghi rồi bấm Kết xuất XML.",
        },
        {
          id: "htkk_2",
          stepNumber: 2,
          title: "Nộp XML lên thuedientu",
          appBarTitle: "thuedientu.gdt.gov.vn · Phân hệ Cá nhân",
          screenFrame: "desktop",
          breadcrumb: "Khai thuế → Nộp tờ khai XML",
          highlightedButton: {
            label: "Chọn tệp XML → Ký điện tử → Nộp tờ khai",
            calloutNumber: 1,
            note: "Tải đúng file XML 01/CNKD bổ sung kèm 01-1/KHBS vừa kết xuất từ HTKK.",
          },
          caption: "Sau khi nộp thành công, lưu Thông báo tiếp nhận hồ sơ điện tử.",
        },
        {
          id: "htkk_3",
          stepNumber: 3,
          title: "Đính kèm Công văn & Nộp tiền",
          appBarTitle: "thuedientu.gdt.gov.vn · Phụ lục rời",
          screenFrame: "desktop",
          breadcrumb: "Tra cứu hồ sơ → Nộp phụ lục rời / eTax Mobile → Nộp thuế",
          highlightedButton: {
            label: "Nộp phụ lục rời (PDF Công văn đã ký)",
            calloutNumber: 1,
            note: "Đồng thời vào eTax Mobile → Nộp thuế để nộp ngay tiền thuế thiếu + tiền chậm nộp 0,03%/ngày.",
          },
          caption: "Chủ động nộp đủ tiền thuế gốc + tiền chậm nộp trước khi có quyết định kiểm tra.",
        },
      ],
    };
  }

  // 2. eTax Mobile — Quyết toán TNCN 02/QTT-TNCN
  if (/02\/qtt|quyết toán tncn|hoàn thuế tncn|quyết toán thuế thu nhập cá nhân/i.test(combined)) {
    return {
      id: "etax_02_qtt",
      portalName: "eTax Mobile",
      title: "Tự quyết toán & hoàn thuế TNCN (02/QTT-TNCN)",
      steps: [
        {
          id: "qtt_1",
          stepNumber: 1,
          title: "Mở Hỗ trợ quyết toán",
          appBarTitle: "eTax Mobile · Trang chủ",
          screenFrame: "phone",
          breadcrumb: "Đăng nhập bằng VNeID mức 2 → Trang chủ",
          highlightedButton: {
            label: "Hỗ trợ quyết toán thuế TNCN → Lập tờ khai",
            calloutNumber: 1,
          },
          caption: `Chọn năm quyết toán ${ctx.entity.taxYear} rồi bấm Tra cứu để hệ thống tổng hợp dữ liệu thu nhập.`,
        },
        {
          id: "qtt_2",
          stepNumber: 2,
          title: "Tạo tờ khai gợi ý",
          appBarTitle: "eTax Mobile · 02/QTT-TNCN",
          screenFrame: "phone",
          highlightedButton: {
            label: "Tạo tờ khai 02/QTT-TNCN (gợi ý)",
            calloutNumber: 1,
            note: "Nếu số liệu công ty báo lên bị lệch, báo HR sửa tờ khai 05/QTT-TNCN trước khi bấm nộp.",
          },
          fields: [
            { boxCode: "MST", label: "Mã số thuế cá nhân", value: mst, highlight: true, calloutNumber: 2 },
            { boxCode: "NNT", label: "Họ và tên người nộp thuế", value: owner, highlight: false },
          ],
          caption: "Điền số tài khoản ngân hàng chính chủ nếu phát sinh thuế nộp thừa đề nghị hoàn.",
        },
        {
          id: "qtt_3",
          stepNumber: 3,
          title: "Đính phụ lục & Nhập OTP",
          appBarTitle: "eTax Mobile · Xác nhận nộp",
          screenFrame: "phone",
          highlightedButton: {
            label: "Thêm mới phụ lục → Nộp tờ khai → Nhập OTP",
            calloutNumber: 1,
            note: "Đính kèm ảnh/PDF Chứng từ khấu trừ thuế TNCN do công ty cấp.",
          },
          caption: "Tích cam kết chính xác và nhập mã OTP SMS gửi về số điện thoại đã đăng ký.",
        },
      ],
    };
  }

  // 3. eTax Mobile — Khai thuế HKD 01/CNKD
  if (/01\/cnkd|etax mobile|khai thuế hộ kinh doanh|nộp tờ khai|kê khai thuế/i.test(combined)) {
    return {
      id: "etax_01_cnkd",
      portalName: "eTax Mobile",
      title: `Khai thuế Hộ kinh doanh 01/CNKD (${ctx.entity.taxYear})`,
      steps: [
        {
          id: "cnkd_1",
          stepNumber: 1,
          title: "Vào phân hệ HKD",
          appBarTitle: "eTax Mobile · Trang chủ",
          screenFrame: "phone",
          breadcrumb: "Đăng nhập VNeID mức 2 → Trang chủ",
          highlightedButton: {
            label: "Hộ, cá nhân kinh doanh → Chính thức → Khai thuế",
            calloutNumber: 1,
          },
          caption: "Chọn Kê khai thuế đối với hộ, cá nhân kinh doanh → chọn kỳ Quý/Tháng rồi bấm Tiếp tục.",
        },
        {
          id: "cnkd_2",
          stepNumber: 2,
          title: "Điền chỉ tiêu 01/CNKD",
          appBarTitle: "eTax Mobile · Tờ khai 01/CNKD",
          screenFrame: "phone",
          breadcrumb: "Mục A · Doanh thu & Thuế theo nhóm ngành",
          fields: [
            { boxCode: "[04]", label: "Mã số thuế HKD", value: mst, highlight: true, calloutNumber: 1 },
            { boxCode: "[28]", label: "Doanh thu tính thuế GTGT", value: rev, highlight: true, calloutNumber: 2 },
            { boxCode: "[29]", label: "Thuế GTGT dự kiến", value: vat, highlight: true, calloutNumber: 3 },
            { boxCode: "[31]", label: "Thuế TNCN dự kiến (sau giảm NĐ 398)", value: pit, highlight: true, calloutNumber: 4 },
          ],
          caption: "Nhấn Chép từng dòng ở trên để đối chiếu & nhập khớp vào đúng mã chỉ tiêu trên eTax Mobile.",
        },
        {
          id: "cnkd_3",
          stepNumber: 3,
          title: "Khai TK ngân hàng & OTP",
          appBarTitle: "eTax Mobile · Nộp tờ khai",
          screenFrame: "phone",
          highlightedButton: {
            label: "Thêm TK ngân hàng giao dịch → Nộp tờ khai (OTP)",
            calloutNumber: 1,
            note: "Sau khi nộp tờ khai, quay lại Trang chủ → Nộp thuế để thanh toán bằng QR ngân hàng.",
          },
          caption: "Nhập OTP SMS để gửi tờ khai và lưu biên lai điện tử ít nhất 5 năm.",
        },
      ],
    };
  }

  // 4. eTax Mobile — Tra cứu nghĩa vụ thuế / nợ thuế
  if (/tra cứu nghĩa vụ thuế|nợ thuế|kiểm tra nợ thuế/i.test(combined)) {
    return {
      id: "etax_debt_check",
      portalName: "eTax Mobile",
      title: "Kiểm tra nhanh tình trạng nợ thuế & thông báo thuế",
      steps: [
        {
          id: "debt_1",
          stepNumber: 1,
          title: "Tra cứu nghĩa vụ thuế",
          appBarTitle: "eTax Mobile · Trang chủ",
          screenFrame: "phone",
          highlightedButton: {
            label: "Tra cứu nghĩa vụ thuế → Số thuế còn phải nộp",
            calloutNumber: 1,
          },
          caption: "Đăng nhập bằng VNeID mức 2, vào Tra cứu nghĩa vụ thuế và nhấn Tra cứu để kiểm tra xem có khoản nợ ẩn nào không.",
        },
      ],
    };
  }

  // 5. Shopee / TikTok Shop export
  if (/shopee|tiktok shop|xuất báo cáo sàn|chứng từ khấu trừ sàn/i.test(combined)) {
    return {
      id: "shopee_tiktok_export",
      portalName: "Shopee & TikTok Shop",
      title: "Xuất báo cáo doanh thu & thuế sàn đã khấu trừ",
      steps: [
        {
          id: "sp_1",
          stepNumber: 1,
          title: "Shopee Seller Centre",
          appBarTitle: "Kênh Người Bán Shopee",
          screenFrame: "desktop",
          breadcrumb: "Menu trái → Tài chính → Doanh thu",
          highlightedButton: {
            label: "Chọn khoảng thời gian → [Xuất báo cáo] (Excel/CSV)",
            calloutNumber: 1,
            note: "Để lấy Chứng từ khấu trừ thuế PIT: App Shopee → Tôi → Trung tâm trợ giúp → tìm 'Chứng từ khấu trừ thuế'.",
          },
          caption: "Tải file Excel/CSV rồi nhấn nút 'Tải báo cáo Shopee lên ngay' ngay trong chat để Nobi đối soát tự động.",
        },
        {
          id: "tt_2",
          stepNumber: 2,
          title: "TikTok Shop Seller Center",
          appBarTitle: "TikTok Shop Seller Center",
          screenFrame: "desktop",
          breadcrumb: "Tài chính (Finance) → Giao dịch (Transactions) → Đã quyết toán (Settled)",
          highlightedButton: {
            label: "Nhấn [Xuất / Export] → Tải tại [Lịch sử xuất dữ liệu]",
            calloutNumber: 1,
          },
          caption: "Chọn đúng kỳ Quý cần đối chiếu rồi tải file lên Nobitax để tách riêng phần sàn đã khấu trừ thay.",
        },
      ],
    };
  }

  return null;
}
