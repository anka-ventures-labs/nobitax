/**
 * The 4 mandatory public policy pages (`/chinh-sach/[slug]`).
 *
 * Wherever a locked string exists in `@/lib/copy/nobi-copy` (non-advice, sole user responsibility,
 * non-liability, scoped document processing, retention & erasure), it is used verbatim so the
 * policy text can never be weaker than the consent the user accepted.
 */
import {
  CONSENT_COPY,
  CONSENT_NOTICE_VERSION,
  PRIVACY_COPY,
  PRIVACY_POLICY_VERSION,
  TERMS_VERSION,
} from "@/lib/copy/nobi-copy";

export interface PolicySection {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  /** Renders the locked catalog block (pricing page). */
  catalog?: boolean;
}

export interface PolicyPage {
  slug: "chinh-sach-bao-mat" | "quyen-va-nghia-vu" | "giai-quyet-khieu-nai" | "chinh-sach-ve-gia";
  title: string;
  version: string;
  sections: PolicySection[];
}

const vi = CONSENT_COPY.vi;

export const POLICY_PAGES: readonly PolicyPage[] = [
  {
    slug: "chinh-sach-bao-mat",
    title: vi.policyLinks[0],
    version: PRIVACY_POLICY_VERSION,
    sections: [
      {
        heading: "1. Đơn vị vận hành & phạm vi áp dụng",
        paragraphs: [
          "Chính sách bảo mật này áp dụng cho ứng dụng và trang web Nobitax tại địa chỉ https://nobitax.atumplatform.com, do CÔNG TY TNHH ANKA VENTURES VIETNAM vận hành.",
          "Chính sách mô tả rõ loại dữ liệu cá nhân Nobitax thu thập, cách dữ liệu được xử lý bằng máy tính thuế và mô hình trí tuệ nhân tạo (AI), các nhà cung cấp hạ tầng liên quan, thời gian lưu trữ và quyền của bạn theo Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 và Nghị định 356/2025/NĐ-CP.",
        ],
      },
      {
        heading: "2. Dữ liệu Nobitax thu thập",
        bullets: [
          "Thông tin tài khoản: địa chỉ email, tên hiển thị, trạng thái xác nhận email và phương thức đăng nhập (email/mật khẩu hoặc tài khoản Google).",
          "Hồ sơ chủ thể thuế: tên hồ sơ do bạn đặt, phân loại chủ thể (làm công ăn lương, freelancer, hộ kinh doanh, cho thuê nhà, doanh nghiệp nhỏ), kỳ thuế và thông tin kinh doanh công khai bạn xác nhận.",
          "Chứng từ & nội dung trò chuyện: chứng từ thuế, hóa đơn, sao kê hoặc ảnh chụp bạn chủ động tải lên kho hồ sơ (chỉ khi bạn bật quyền xử lý chứng từ riêng), câu hỏi bạn gửi và câu trả lời của Nobi.",
          "Thông tin thanh toán: mã đơn hàng, gói dịch vụ, số tiền, nội dung chuyển khoản và biên nhận xác thực giao dịch từ PayOS.",
          "Nhật ký đồng thuận & vận hành: phiên bản điều khoản bạn đồng ý, thời điểm xác nhận và nhật ký lỗi kỹ thuật để bảo đảm an toàn hệ thống.",
        ],
      },
      {
        heading: "3. Đọc chứng từ & xử lý bằng AI",
        paragraphs: [
          vi.checkpoints[2],
          vi.controls.sensitive_doc_processing,
          "Mọi con số thuế, mức giảm trừ, ngưỡng doanh thu và khung phạt được tính bằng bảng quy tắc thuế chuẩn của Nobitax. Mô hình AI chỉ soạn câu giải thích, đối chiếu trích dẫn luật và tóm tắt hồ sơ từ kết quả đã tính; các số tài khoản nhạy cảm trong sao kê được che trước khi phân tích.",
        ],
      },
      {
        heading: "4. Nhà cung cấp hạ tầng & chuyển dữ liệu ra nước ngoài",
        paragraphs: [
          "Để vận hành dịch vụ, Nobitax chỉ chuyển phần dữ liệu cần thiết tới các nhà cung cấp hạ tầng dưới đây theo điều khoản bảo mật của từng đơn vị:",
        ],
        bullets: [
          "OpenRouter, Inc. (Hoa Kỳ) và các nhà cung cấp mô hình ngôn ngữ kết nối qua OpenRouter: soạn câu trả lời, giải thích luật và tổng hợp tóm tắt hồ sơ từ ngữ cảnh phiên hỏi đáp.",
          "Google LLC (Hoa Kỳ): xác thực đăng nhập OAuth nếu bạn chọn nút Tiếp tục với Google.",
          "Cloudflare, Inc. (Hoa Kỳ): định tuyến kết nối bảo mật HTTPS và chống tấn công mạng cho tên miền nobitax.atumplatform.com.",
          "Resend, Inc. (Hoa Kỳ): gửi email xác nhận địa chỉ email và đặt lại mật khẩu.",
          "PayOS (Việt Nam): tạo mã VietQR và gửi thông báo xác thực chuyển khoản tự động về hệ thống.",
          "Nền tảng Atum: chỉ trao đổi dữ liệu khi bạn chủ động liên kết tài khoản Nobitax với Atum.",
        ],
      },
      {
        heading: "5. Những điều Nobitax không làm",
        bullets: [
          "Không bán dữ liệu cá nhân hoặc chứng từ thuế của bạn cho bên thứ ba.",
          "Không chia sẻ dữ liệu của bạn cho mục đích quảng cáo hoặc tiếp thị ngoài phạm vi bạn cho phép.",
          "Không dùng chứng từ hay lịch sử trò chuyện của bạn để trả lời cho người dùng khác; từng hồ sơ chủ thể thuế được tách biệt độc lập.",
        ],
      },
      {
        heading: "6. Lưu trữ & tự động xóa",
        paragraphs: [
          PRIVACY_COPY.retentionDefaultPill,
          PRIVACY_COPY.purgeDialog.body,
          PRIVACY_COPY.erasureDialog.body,
          "Riêng chứng từ giao dịch thanh toán và nhật ký đồng thuận pháp lý được lưu giữ theo thời hạn bắt buộc của pháp luật Việt Nam về kế toán và bảo vệ dữ liệu cá nhân.",
        ],
      },
      {
        heading: "7. Quyền & tùy chọn của bạn",
        paragraphs: [
          "Bạn có thể tự quản lý tùy chọn đồng thuận, thay đổi thời hạn tự động xóa file gốc, tải xuống toàn bộ dữ liệu (.json) hoặc gửi yêu cầu xóa vĩnh viễn tài khoản ngay tại trang Quyền riêng tư & Dữ liệu (/profile/privacy).",
        ],
        bullets: [vi.controls.memory, vi.controls.deadline_alerts, PRIVACY_COPY.memoryHelper],
      },
      {
        heading: "8. Liên hệ về bảo vệ dữ liệu cá nhân",
        paragraphs: [
          "CÔNG TY TNHH ANKA VENTURES VIETNAM · Email hỗ trợ: nobitax@atumplatform.com (hoặc atum-support@googlegroups.com).",
        ],
      },
    ],
  },
  {
    slug: "quyen-va-nghia-vu",
    title: vi.policyLinks[1],
    version: TERMS_VERSION,
    sections: [
      {
        heading: "1. Bản chất dịch vụ Nobitax",
        paragraphs: [
          vi.checkpoints[0],
          "Nobitax cung cấp công cụ tra cứu quy định thuế Việt Nam có trích dẫn văn bản, kiểm tra nhanh dấu hiệu rủi ro tuân thủ và tạo bản nháp bộ hồ sơ thuế để bạn tự rà soát.",
        ],
      },
      {
        heading: "2. Điều kiện sử dụng & độ tuổi",
        paragraphs: [
          vi.controls.adult,
          "Bạn chỉ được tạo hồ sơ và tải lên chứng từ cho chính mình hoặc hộ kinh doanh/đơn vị mà bạn có toàn quyền hợp pháp để xử lý dữ liệu. Không sử dụng Nobitax để cung cấp dịch vụ đại lý thuế cho bên thứ ba.",
        ],
      },
      {
        heading: "3. Quyền và trách nhiệm của bạn",
        paragraphs: [
          "Bạn có quyền sử dụng các tính năng tương ứng với gói dịch vụ đã mở, tải về các file bản nháp đã tạo và kiểm soát toàn bộ dữ liệu cá nhân của mình trong Kho hồ sơ.",
          "Bạn chịu trách nhiệm cung cấp thông tin, chứng từ đầy đủ, trung thực và tự đối chiếu lại toàn bộ số liệu trên bản nháp trước khi tự khai, tự ký và tự nộp trên eTax Mobile, Thuedientu hoặc HTKK.",
          vi.controls.core,
        ],
      },
      {
        heading: "4. Giới hạn trách nhiệm",
        paragraphs: [
          vi.checkpoints[1],
          "Quy định thuế và thực tiễn áp dụng tại từng cơ quan thuế địa phương có thể thay đổi theo thời điểm. Nobitax luôn ghi rõ ngày cập nhật văn bản pháp luật trên từng kết quả để bạn đối chiếu với văn bản gốc trước khi quyết định.",
        ],
      },
      {
        heading: "5. Quyền và nghĩa vụ của Nobitax",
        bullets: [
          "Vận hành hệ thống ổn định, bảo vệ kho chứng từ bằng cơ chế phân quyền theo từng tài khoản và công bố rõ ngày hiệu lực văn bản pháp lý được tra cứu.",
          "Không thay mặt bạn nộp tờ khai, không giữ tài khoản thuế điện tử và không thực hiện giao dịch với cơ quan thuế thay bạn.",
          "Có quyền tạm ngưng hoặc từ chối phục vụ nếu phát hiện hành vi gian lận, lạm dụng hệ thống hoặc tải lên dữ liệu trái phép.",
        ],
      },
    ],
  },
  {
    slug: "giai-quyet-khieu-nai",
    title: vi.policyLinks[2],
    version: CONSENT_NOTICE_VERSION,
    sections: [
      {
        heading: "1. Kênh tiếp nhận hỗ trợ & khiếu nại",
        paragraphs: [
          "Khi cần hỗ trợ kỹ thuật, đối soát giao dịch PayOS hoặc gửi khiếu nại về dịch vụ, bạn vui lòng liên hệ CÔNG TY TNHH ANKA VENTURES VIETNAM qua email nobitax@atumplatform.com (hoặc atum-support@googlegroups.com).",
          "Để xử lý nhanh nhất, vui lòng đính kèm email tài khoản Nobitax, mã đơn hàng (nếu liên quan thanh toán) hoặc mã bộ hồ sơ gặp sự cố.",
        ],
      },
      {
        heading: "2. Quy trình và thời hạn xử lý",
        bullets: [
          "Tiếp nhận và gửi xác nhận trong vòng 1 ngày làm việc kể từ khi nhận được yêu cầu.",
          "Kiểm tra nhật ký giao dịch / nhật ký tạo hồ sơ và phản hồi phương án giải quyết đầy đủ trong tối đa 7 ngày làm việc.",
          "Với giao dịch chuyển khoản VietQR chưa tự động kích hoạt ngay, bạn có thể bấm nút Tôi đã chuyển khoản trên màn hình thanh toán; hệ thống cũng tự động đối soát mỗi phút với PayOS.",
        ],
      },
      {
        heading: "3. Chính sách hoàn tiền",
        paragraphs: [
          "Nobitax hoàn lại 100% giá trị đơn hàng qua chuyển khoản ngân hàng trong vòng 5–7 ngày làm việc đối với các trường hợp:",
        ],
        bullets: [
          "Giao dịch bị trừ tiền hai lần cho cùng một gói dịch vụ do lỗi kỹ thuật.",
          "Bộ hồ sơ đã thanh toán không thể khởi tạo được do lỗi hệ thống của Nobitax và không thể khắc phục sau khi đội ngũ kỹ thuật kiểm tra.",
        ],
      },
      {
        heading: "4. Bảo lưu lượt tạo hồ sơ khi chứng từ gián đoạn",
        paragraphs: [
          "Nếu quá trình xử lý chứng từ bị gián đoạn, chứng từ thay đổi hoặc chưa đọc rõ số liệu sau khi bạn đã thanh toán, lượt tạo hồ sơ vẫn được bảo lưu nguyên vẹn (chưa tính hoàn tất) để bạn bổ sung hoặc xác nhận lại và tiếp tục tạo hồ sơ mà không mất thêm phí; trường hợp này áp dụng cơ chế bảo lưu lượt sử dụng thay vì hoàn tiền.",
        ],
      },
      {
        heading: "5. Yêu cầu về quyền dữ liệu cá nhân",
        paragraphs: [
          "Các yêu cầu truy cập, xuất dữ liệu hoặc xóa vĩnh viễn tài khoản được thực hiện trực tiếp tại mục Quyền riêng tư & Dữ liệu (/profile/privacy) và xử lý đúng thời hạn theo quy định pháp luật hiện hành.",
        ],
        bullets: [PRIVACY_COPY.exportCta, PRIVACY_COPY.erasureCta],
      },
    ],
  },
  {
    slug: "chinh-sach-ve-gia",
    title: vi.policyLinks[3],
    version: CONSENT_NOTICE_VERSION,
    sections: [
      { heading: "1. Bảng giá niêm yết (đã bao gồm mọi khoản phí sử dụng dịch vụ)", catalog: true },
      {
        heading: "2. Phương thức thanh toán & kích hoạt",
        paragraphs: [
          "Nobitax hỗ trợ thanh toán chuyển khoản nhanh qua mã VietQR (PayOS) theo từng lần mua lẻ — không lưu thẻ, không tự động gia hạn định kỳ.",
          "Sau khi ngân hàng xác nhận chuyển khoản thành công, lượt tin nhắn hoặc lượt tạo bộ hồ sơ được mở tự động trên tài khoản của bạn (thường dưới 10 giây).",
        ],
      },
      {
        heading: "3. Tin nhắn tặng kèm & thời hạn sử dụng",
        paragraphs: [
          "Mỗi tài khoản mới có 5 tin nhắn trải nghiệm miễn phí để hỏi Nobi và chạy kiểm tra nhanh 4 rủi ro chính.",
          "Mỗi gói hồ sơ chuyên sâu tặng kèm lượt tin nhắn hỏi đáp cùng Nobi; lượt tin nhắn mua theo gói lẻ hoặc tặng kèm từ gói hồ sơ không hết hạn. Riêng gói Nobi Đồng Hành 30 Ngày có hiệu lực 30 ngày kể từ thời điểm kích hoạt.",
        ],
      },
      {
        heading: "4. Quy định ưu đãi lần đầu",
        paragraphs: [
          "Mua gói Mở khóa nhanh (20 tin nhắn) không làm mất quyền hưởng ưu đãi lần đầu của Gói 40 tin nhắn (70.000đ thay vì 150.000đ).",
          "Giá có thể được điều chỉnh theo từng giai đoạn vận hành; mọi thay đổi chỉ áp dụng cho đơn hàng mới phát sinh sau thời điểm công bố trên trang này.",
        ],
      },
    ],
  },
];

export function findPolicy(slug: string): PolicyPage | undefined {
  return POLICY_PAGES.find((p) => p.slug === slug);
}

export function policyHref(index: number): string {
  return `/chinh-sach/${POLICY_PAGES[index]?.slug ?? ""}`;
}
