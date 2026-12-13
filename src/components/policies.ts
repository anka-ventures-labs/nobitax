/**
 * The 4 mandatory policy pages (`/chinh-sach/[slug]`).
 *
 * Section structure follows the approved mockup M27 reader. Wherever a locked string exists in
 * `@/lib/copy/nobi-copy` (non-advice, sole user responsibility, non-liability, scoped document
 * processing, retention & erasure), it is used verbatim so the policy text can never be weaker
 * than the consent the user accepted. Remaining body text is the mockup's structural placeholder
 * for counsel and is labelled as such on the page.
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
        heading: "Dữ liệu Nobitax thu thập",
        paragraphs: [
          "Thông tin tài khoản, hồ sơ chủ thể thuế, chứng từ bạn chủ động tải lên và lịch sử trò chuyện với Nobi.",
        ],
      },
      {
        heading: "Đọc chứng từ & xử lý AI",
        paragraphs: [vi.checkpoints[2], vi.controls.sensitive_doc_processing],
      },
      {
        heading: "Lưu trữ & xóa",
        paragraphs: [PRIVACY_COPY.retentionDefaultPill, PRIVACY_COPY.purgeDialog.body, PRIVACY_COPY.erasureDialog.body],
      },
      {
        heading: "Tùy chọn của bạn",
        bullets: [vi.controls.memory, vi.controls.deadline_alerts, PRIVACY_COPY.memoryHelper],
      },
    ],
  },
  {
    slug: "quyen-va-nghia-vu",
    title: vi.policyLinks[1],
    version: TERMS_VERSION,
    sections: [
      {
        heading: "Nobitax là công cụ tra cứu & chuẩn bị hồ sơ",
        paragraphs: [vi.checkpoints[0]],
      },
      {
        heading: "Trách nhiệm của bạn",
        paragraphs: [
          "Cung cấp chứng từ trung thực và tự kiểm tra bản nháp trước khi nộp lên eTax Mobile, Thuedientu hoặc HTKK.",
          vi.controls.core,
        ],
      },
      {
        heading: "Giới hạn trách nhiệm",
        paragraphs: [vi.checkpoints[1]],
      },
      {
        heading: "Độ tuổi sử dụng",
        paragraphs: [vi.controls.adult],
      },
    ],
  },
  {
    slug: "giai-quyet-khieu-nai",
    title: vi.policyLinks[2],
    version: CONSENT_NOTICE_VERSION,
    sections: [
      {
        heading: "Kênh tiếp nhận",
        paragraphs: [
          "Gửi phản hồi ngay trong ứng dụng hoặc qua email hỗ trợ, kèm mã bộ hồ sơ.",
        ],
      },
      {
        heading: "Thời hạn phản hồi",
        paragraphs: [
          "Xác nhận đã nhận trong 1 ngày làm việc; trả lời đầy đủ trong tối đa 7 ngày làm việc.",
        ],
      },
      {
        heading: "Hoàn tiền",
        paragraphs: [
          "Áp dụng khi bộ hồ sơ không được tạo do lỗi hệ thống sau khi đã thanh toán.",
        ],
      },
      {
        heading: "Yêu cầu về dữ liệu cá nhân",
        bullets: [PRIVACY_COPY.exportCta, PRIVACY_COPY.erasureCta],
      },
    ],
  },
  {
    slug: "chinh-sach-ve-gia",
    title: vi.policyLinks[3],
    version: CONSENT_NOTICE_VERSION,
    sections: [
      { heading: "Bảng giá", catalog: true },
      {
        heading: "Tin nhắn tặng kèm",
        paragraphs: [
          "Mỗi gói hồ sơ tặng kèm tin nhắn hỏi đáp cùng Nobi; tin nhắn từ gói không hết hạn.",
        ],
      },
      {
        heading: "Ưu đãi lần đầu",
        paragraphs: [
          "Mua gói mở khóa 20 tin không làm mất ưu đãi lần đầu của gói 40 tin.",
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
