import type { VisualWalkthroughSpec } from "@anka-ventures/expert-react";
import type { TaxEntityRecord } from "@/lib/db";
import type { FilingProfile } from "./state";

type WalkthroughStep = VisualWalkthroughSpec["steps"][number];
type WalkthroughField = NonNullable<WalkthroughStep["fields"]>[number];

export const ILLUSTRATION_CAPTION_VI =
  "Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức";

export const OTP_SAFETY_NOTE_VI =
  "Bạn tự nhập trên điện thoại của mình — Nobi không bao giờ hỏi mã này";

export type VisualGuideId =
  | "etax_debt_check"
  | "etax_01_cnkd"
  | "etax_01_tkn_cnkd"
  | "etax_02_qtt"
  | "hkd_correction_flow"
  | "general_khbs_flow"
  | "shopee_tiktok_export";

export interface ScreenSpecMeta {
  readonly guideId: VisualGuideId;
  readonly version: string;
  readonly portal: string;
  readonly verifiedOn: string;
  readonly status: "active" | "inactive";
}

export const SCREEN_SPECS: Readonly<Record<VisualGuideId, ScreenSpecMeta>> = Object.freeze({
  etax_debt_check: {
    guideId: "etax_debt_check",
    version: "2026-12-v1",
    portal: "eTax Mobile",
    verifiedOn: "2026-12-13",
    status: "active",
  },
  etax_01_cnkd: {
    guideId: "etax_01_cnkd",
    version: "2026-12-v1",
    portal: "eTax Mobile",
    verifiedOn: "2026-12-13",
    status: "active",
  },
  etax_01_tkn_cnkd: {
    guideId: "etax_01_tkn_cnkd",
    version: "2026-12-v1",
    portal: "eTax Mobile",
    verifiedOn: "2026-12-13",
    status: "active",
  },
  etax_02_qtt: {
    guideId: "etax_02_qtt",
    version: "2026-12-v1",
    portal: "eTax Mobile",
    verifiedOn: "2026-12-13",
    status: "active",
  },
  hkd_correction_flow: {
    guideId: "hkd_correction_flow",
    version: "2026-12-v1",
    portal: "Cổng dịch vụ công thuế / eTax Mobile",
    verifiedOn: "2026-12-13",
    status: "active",
  },
  general_khbs_flow: {
    guideId: "general_khbs_flow",
    version: "2026-12-v1",
    portal: "HTKK & Thuế điện tử",
    verifiedOn: "2026-12-13",
    status: "active",
  },
  shopee_tiktok_export: {
    guideId: "shopee_tiktok_export",
    version: "2026-12-v1",
    portal: "Shopee & TikTok Shop",
    verifiedOn: "2026-12-13",
    status: "active",
  },
});

/**
 * Persisted sanitized card layout stored in `turns.canonical_cards_json`.
 * NEVER persists raw MST, personal ID, name, address, or bank account digits!
 * Admin fields use `valueRef` and are resolved at serve time inside the active scope
 * (omitted completely on commerce-free surfaces or when unresolved).
 */
export interface PersistedWalkthroughCard {
  readonly kind: "visual_walkthrough";
  readonly v: 1;
  readonly guideId: VisualGuideId;
  readonly screenSpecVersion: string;
  readonly taxYear: number;
  readonly formCode?: string;
  readonly filingPeriod?: string;
  /** Bound numeric/display values frozen strictly from verified engine claims or a frozen run. */
  readonly boundValues: Readonly<Record<string, string>>;
  /** Claim or run provenance identifiers for auditability. */
  readonly bindings: readonly {
    readonly fieldKey: string;
    readonly source: "claim" | "run";
    readonly refId: string;
  }[];
}

export interface WalkthroughBindingsInput {
  readonly taxYear: number;
  readonly formCode?: string;
  readonly filingPeriod?: string;
  readonly boundValues?: Readonly<Record<string, string>>;
  readonly profile?: FilingProfile | null;
  readonly includeProfileRefs?: boolean;
}

function fmtOptField(
  label: string,
  value: string | undefined,
  opts: { highlight?: boolean; calloutNumber?: number; copyable?: boolean } = {},
): WalkthroughField | null {
  if (!value || !value.trim()) return null;
  return {
    label,
    value: value.trim(),
    highlight: opts.highlight ?? false,
    ...(opts.calloutNumber !== undefined ? { calloutNumber: opts.calloutNumber } : {}),
    copyable: opts.copyable ?? true,
  };
}

function labelOnlyField(
  label: string,
  opts: { highlight?: boolean; calloutNumber?: number } = {},
): WalkthroughField {
  return {
    label,
    value: "",
    highlight: opts.highlight ?? false,
    ...(opts.calloutNumber !== undefined ? { calloutNumber: opts.calloutNumber } : {}),
    copyable: false,
  };
}

/**
 * Pure parametric walkthrough builder used by BOTH in-chat `<ExpertVisualWalkthrough />`
 * and Python worker HTML/PDF dossiers (`snapshot.visual_walkthroughs[]`).
 * Zero arithmetic, zero invented `[nn]` box codes (RV-1), zero fake placeholders (TA-7),
 * always captioned with ILLUSTRATION_CAPTION_VI, empty OTP fields, never mocked success receipts.
 */
export function buildVisualWalkthrough(
  guideId: VisualGuideId,
  input: WalkthroughBindingsInput,
): VisualWalkthroughSpec | null {
  const meta = SCREEN_SPECS[guideId];
  if (!meta || meta.status !== "active") return null;

  const vals = input.boundValues ?? {};
  const allowProfile = input.includeProfileRefs === true && input.profile != null;
  const taxCode = allowProfile ? input.profile?.taxCode?.trim() : undefined;
  const ownerName = allowProfile ? input.profile?.taxpayerName?.trim() : undefined;
  const taxAuthority = allowProfile ? input.profile?.taxAuthority?.trim() : undefined;
  const bankAcc = allowProfile ? input.profile?.bankAccountNumber?.trim() : undefined;
  const periodLabel = input.filingPeriod || `Kỳ thuế ${input.taxYear}`;

  if (guideId === "etax_debt_check") {
    const steps: WalkthroughStep[] = [
      {
        id: "debt_1",
        stepNumber: 1,
        title: "Mở mục Tra cứu",
        appBarTitle: "eTax Mobile · Trang chủ",
        screenFrame: "phone",
        breadcrumb: "Đăng nhập bằng VNeID mức 2 → Trang chủ",
        highlightedButton: {
          label: "Tra cứu nghĩa vụ thuế",
          calloutNumber: 1,
          note: "Kiểm tra toàn bộ khoản thuế còn phải nộp, nộp thừa và tiền chậm nộp đang ghi nhận.",
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "debt_2",
        stepNumber: 2,
        title: "Chọn cơ quan thuế & Tra cứu",
        appBarTitle: "eTax Mobile · Tra cứu nghĩa vụ thuế",
        screenFrame: "phone",
        breadcrumb: "Tra cứu → Tra cứu nghĩa vụ thuế",
        fields: [
          ...(taxAuthority
            ? [fmtOptField("Cơ quan thuế quản lý trực tiếp", taxAuthority, { highlight: true, calloutNumber: 1, copyable: false })!]
            : [labelOnlyField("Cơ quan thuế quản lý trực tiếp (hệ thống tự hiển thị)", { highlight: true, calloutNumber: 1 })]),
        ],
        highlightedButton: {
          label: "Bấm [Tra cứu]",
          calloutNumber: 2,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "debt_3",
        stepNumber: 3,
        title: "Đọc 3 dòng kết quả chính",
        appBarTitle: "eTax Mobile · Kết quả tra cứu",
        screenFrame: "phone",
        breadcrumb: "Kết quả nghĩa vụ thuế",
        fields: [
          { label: "Thuế còn phải nộp", value: "Số của bạn hiện ở đây", highlight: true, calloutNumber: 1, copyable: false },
          { label: "Thuế nộp thừa", value: "Số của bạn hiện ở đây", highlight: true, calloutNumber: 2, copyable: false },
          { label: "Tiền chậm nộp (nếu có)", value: "Số của bạn hiện ở đây", highlight: true, calloutNumber: 3, copyable: false },
        ],
        caption: `${ILLUSTRATION_CAPTION_VI}. Chụp lại màn hình kết quả nếu thấy khoản lạ để đối chiếu với chứng từ gốc.`,
      },
    ];
    return {
      id: "etax_debt_check",
      portalName: meta.portal,
      title: "Kiểm tra nhanh tình trạng nghĩa vụ & nợ thuế trên eTax Mobile",
      steps,
    };
  }

  if (guideId === "etax_01_tkn_cnkd") {
    const revField = fmtOptField("Tổng doanh thu thực tế trong năm", vals.totalRevenue, { highlight: true, calloutNumber: 1 });
    const idField = fmtOptField("Số định danh cá nhân / Mã số thuế", taxCode, { highlight: true, calloutNumber: 2 });
    const steps: WalkthroughStep[] = [
      {
        id: "tkn_1",
        stepNumber: 1,
        title: "Mở Khai thuế HKD",
        appBarTitle: "eTax Mobile · Trang chủ",
        screenFrame: "phone",
        breadcrumb: "Đăng nhập VNeID mức 2 → Hộ, cá nhân kinh doanh",
        highlightedButton: {
          label: "Khai thuế → Thông báo doanh thu (01/TKN-CNKD)",
          calloutNumber: 1,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "tkn_2",
        stepNumber: 2,
        title: "Chọn kỳ & đối chiếu số liệu",
        appBarTitle: "eTax Mobile · 01/TKN-CNKD",
        screenFrame: "phone",
        breadcrumb: `Kỳ áp dụng: ${periodLabel} · Diện doanh thu không vượt ngưỡng`,
        fields: [
          ...(revField ? [revField] : [labelOnlyField("Tổng doanh thu thực tế trong năm (lấy từ Bảng kê Nobitax)", { highlight: true, calloutNumber: 1 })]),
          ...(idField ? [idField] : []),
          { label: "Thuế GTGT / TNCN phát sinh", value: "0đ", highlight: false, copyable: false },
        ],
        caption: `${ILLUSTRATION_CAPTION_VI}. Kiểm tra kỹ tổng doanh thu tất cả cửa hàng cùng đứng tên trước khi xác nhận.`,
      },
      {
        id: "tkn_3",
        stepNumber: 3,
        title: "Xác nhận OTP trên điện thoại",
        appBarTitle: "eTax Mobile · Xác nhận gửi",
        screenFrame: "phone",
        fields: [
          { label: "Mã OTP SMS", value: "", highlight: true, calloutNumber: 1, copyable: false },
        ],
        highlightedButton: {
          label: "Kiểm tra lại thông tin → Bấm gửi thông báo",
          calloutNumber: 2,
          note: OTP_SAFETY_NOTE_VI,
        },
        caption: `${ILLUSTRATION_CAPTION_VI}. Lưu thông báo tiếp nhận từ cơ quan thuế vào hồ sơ lưu trữ.`,
      },
    ];
    return {
      id: "etax_01_tkn_cnkd",
      portalName: meta.portal,
      title: `Hướng dẫn gửi Thông báo doanh thu 01/TKN-CNKD (${input.taxYear})`,
      steps,
    };
  }

  if (guideId === "etax_01_cnkd") {
    const revField = fmtOptField("Doanh thu đối chiếu theo nhóm ngành", vals.totalRevenue, { highlight: true, calloutNumber: 1 });
    const vatField = fmtOptField("Thuế GTGT tham chiếu", vals.vatDue, { highlight: true, calloutNumber: 2 });
    const pitField = fmtOptField("Thuế TNCN tham chiếu", vals.pitDue, { highlight: true, calloutNumber: 3 });
    const idField = fmtOptField("Số định danh cá nhân / MST", taxCode, { highlight: false });
    const bankField = fmtOptField("Tài khoản ngân hàng kinh doanh", bankAcc, { highlight: true, calloutNumber: 1 });

    const steps: WalkthroughStep[] = [
      {
        id: "cnkd_1",
        stepNumber: 1,
        title: "Vào phân hệ HKD",
        appBarTitle: "eTax Mobile · Trang chủ",
        screenFrame: "phone",
        breadcrumb: "Đăng nhập VNeID mức 2 → Trang chủ",
        highlightedButton: {
          label: "Khai thuế → Hộ, cá nhân kinh doanh",
          calloutNumber: 1,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "cnkd_2",
        stepNumber: 2,
        title: "Chọn tờ khai & kỳ kê khai",
        appBarTitle: "eTax Mobile · Chọn tờ khai",
        screenFrame: "phone",
        breadcrumb: "Khai thuế HKD → Chọn mẫu & kỳ",
        fields: [
          { label: "Mẫu tờ khai", value: input.formCode || "01/CNKD", highlight: true, calloutNumber: 1, copyable: false },
          { label: "Kỳ kê khai", value: periodLabel, highlight: true, calloutNumber: 2, copyable: false },
          ...(idField ? [idField] : []),
        ],
        highlightedButton: {
          label: "Tờ khai chính thức → Tiếp tục",
          calloutNumber: 3,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "cnkd_3",
        stepNumber: 3,
        title: "Nhập số liệu từng nhóm ngành",
        appBarTitle: "eTax Mobile · Doanh thu & Thuế",
        screenFrame: "phone",
        breadcrumb: "Nhập theo đúng nhóm ngành nghề trên Bảng kê Nobitax",
        fields: [
          ...(revField ? [revField] : [labelOnlyField("Doanh thu tính thuế theo đúng nhóm ngành", { highlight: true, calloutNumber: 1 })]),
          ...(vatField ? [vatField] : [labelOnlyField("Thuế GTGT theo tỷ lệ nhóm ngành", { highlight: true, calloutNumber: 2 })]),
          ...(pitField ? [pitField] : [labelOnlyField("Thuế TNCN sau phần giảm hợp lệ (nếu có)", { highlight: true, calloutNumber: 3 })]),
        ],
        caption: `${ILLUSTRATION_CAPTION_VI}. Tên trường đối chiếu theo bảng kê đính kèm; kiểm tra khớp tổng số trên màn hình trước khi sang bước tiếp.`,
      },
      {
        id: "cnkd_4",
        stepNumber: 4,
        title: "Tài khoản, OTP & Nộp thuế",
        appBarTitle: "eTax Mobile · Xác nhận & Nộp thuế",
        screenFrame: "phone",
        fields: [
          ...(bankField ? [bankField] : []),
          { label: "Mã OTP SMS", value: "", highlight: true, calloutNumber: bankField ? 2 : 1, copyable: false },
        ],
        highlightedButton: {
          label: "Hoàn thành kê khai → sau đó vào mục [Nộp thuế]",
          calloutNumber: bankField ? 3 : 2,
          note: OTP_SAFETY_NOTE_VI,
        },
        caption: `${ILLUSTRATION_CAPTION_VI}. Giữ nguyên mục Đại lý thuế để trống (bạn tự khai). Sau khi gửi, lưu biên lai điện tử.`,
      },
    ];
    return {
      id: "etax_01_cnkd",
      portalName: meta.portal,
      title: `Hướng dẫn kê khai hộ kinh doanh ${input.formCode || "01/CNKD"} (${input.taxYear})`,
      steps,
    };
  }

  if (guideId === "etax_02_qtt") {
    const incomeField = fmtOptField("Tổng thu nhập chịu thuế đối chiếu", vals.totalRevenue, { highlight: true, calloutNumber: 1 });
    const withheldField = fmtOptField("Tổng thuế TNCN đã khấu trừ", vals.taxWithheld, { highlight: true, calloutNumber: 2 });
    const balanceField = fmtOptField(
      vals.balanceDirection === "refund"
        ? "Số thuế nộp thừa dự kiến đề nghị hoàn"
        : "Số thuế TNCN còn phải nộp dự kiến",
      vals.pitBalance,
      { highlight: true, calloutNumber: 3 },
    );
    const idField = fmtOptField("Số định danh cá nhân / MST", taxCode, { highlight: false });
    const nameField = fmtOptField("Họ và tên người nộp thuế", ownerName, { highlight: false, copyable: false });
    const bankField = fmtOptField("Tài khoản nhận hoàn thuế (chính chủ)", bankAcc, { highlight: true, calloutNumber: 1 });

    const steps: WalkthroughStep[] = [
      {
        id: "qtt_1",
        stepNumber: 1,
        title: "Mở Hỗ trợ quyết toán TNCN",
        appBarTitle: "eTax Mobile · Trang chủ",
        screenFrame: "phone",
        breadcrumb: "Đăng nhập VNeID mức 2 → Hỗ trợ quyết toán thuế TNCN",
        highlightedButton: {
          label: `Tra cứu thông tin quyết toán năm ${input.taxYear}`,
          calloutNumber: 1,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "qtt_2",
        stepNumber: 2,
        title: "So sánh Tờ khai gợi ý",
        appBarTitle: "eTax Mobile · 02/QTT-TNCN",
        screenFrame: "phone",
        breadcrumb: "Tạo tờ khai gợi ý → Đối chiếu từng nguồn chi trả",
        fields: [
          ...(idField ? [idField] : []),
          ...(nameField ? [nameField] : []),
          ...(incomeField ? [incomeField] : [labelOnlyField("Tổng thu nhập chịu thuế cả năm", { highlight: true, calloutNumber: 1 })]),
          ...(withheldField ? [withheldField] : [labelOnlyField("Tổng thuế TNCN đã khấu trừ theo chứng từ", { highlight: true, calloutNumber: 2 })]),
        ],
        caption: `${ILLUSTRATION_CAPTION_VI}. Nếu số liệu công ty kê khai lệch chứng từ khấu trừ, liên hệ bộ phận nhân sự điều chỉnh trước khi gửi.`,
      },
      {
        id: "qtt_3",
        stepNumber: 3,
        title: "Kiểm tra giảm trừ & kết quả",
        appBarTitle: "eTax Mobile · Giảm trừ & Hoàn thuế",
        screenFrame: "phone",
        fields: [
          ...(balanceField ? [balanceField] : [labelOnlyField("Số thuế còn phải nộp / đề nghị hoàn", { highlight: true, calloutNumber: 1 })]),
          ...(bankField ? [bankField] : []),
        ],
        caption: `${ILLUSTRATION_CAPTION_VI}. Số tiền hoàn thuế thực tế do cơ quan thuế giải quyết theo hồ sơ.`,
      },
      {
        id: "qtt_4",
        stepNumber: 4,
        title: "Đính chứng từ & nhập OTP",
        appBarTitle: "eTax Mobile · Gửi hồ sơ 02/QTT-TNCN",
        screenFrame: "phone",
        fields: [
          { label: "Mã OTP SMS", value: "", highlight: true, calloutNumber: 1, copyable: false },
        ],
        highlightedButton: {
          label: "Đính kèm chứng từ khấu trừ → Gửi tờ khai",
          calloutNumber: 2,
          note: OTP_SAFETY_NOTE_VI,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
    ];
    return {
      id: "etax_02_qtt",
      portalName: meta.portal,
      title: `Hướng dẫn tự quyết toán thuế TNCN 02/QTT-TNCN (${input.taxYear})`,
      steps,
    };
  }

  if (guideId === "hkd_correction_flow") {
    const revField = fmtOptField("Doanh thu điều chỉnh đúng theo kỳ", vals.totalRevenue, { highlight: true, calloutNumber: 1 });
    const diffField = fmtOptField("Thuế chênh lệch cần nộp thêm", vals.principalTax, { highlight: true, calloutNumber: 2 });
    const intField = fmtOptField("Tiền chậm nộp tạm tính", vals.lateInterest, { highlight: true, calloutNumber: 3 });

    const steps: WalkthroughStep[] = [
      {
        id: "hkd_corr_1",
        stepNumber: 1,
        title: "Xác định đúng loại hồ sơ theo kỳ",
        appBarTitle: "Cổng dịch vụ công thuế · Điều chỉnh HKD",
        screenFrame: "desktop",
        breadcrumb: "Thủ tục 1.008327 · Mục (i.2) điều chỉnh hồ sơ HKD",
        highlightedButton: {
          label: "Chọn kỳ cũ nhất → Nộp tờ khai điều chỉnh theo kỳ (hoặc tờ khai lần đầu nếu chưa từng nộp)",
          calloutNumber: 1,
          note: "Hộ kinh doanh đã kê khai theo TT 18/2026 nộp tờ khai điều chỉnh của chính kỳ đó, không mặc định dùng bộ 01/KHBS chung.",
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "hkd_corr_2",
        stepNumber: 2,
        title: "Đối chiếu số liệu điều chỉnh",
        appBarTitle: "Cổng thuế điện tử · Số liệu kỳ điều chỉnh",
        screenFrame: "desktop",
        fields: [
          ...(revField ? [revField] : [labelOnlyField("Doanh thu đối chiếu lại theo từng nhóm ngành", { highlight: true, calloutNumber: 1 })]),
          ...(diffField ? [diffField] : [labelOnlyField("Thuế chênh lệch tăng thêm theo kỳ", { highlight: true, calloutNumber: 2 })]),
          ...(intField ? [intField] : []),
        ],
        caption: `${ILLUSTRATION_CAPTION_VI}. Kiểm tra đúng thứ tự từ kỳ cũ nhất đến kỳ mới nhất trên sheet Trinh_Tu_Xu_Ly.`,
      },
      {
        id: "hkd_corr_3",
        stepNumber: 3,
        title: "Nộp thuế chênh lệch & tiền chậm nộp",
        appBarTitle: "eTax Mobile · Nộp thuế",
        screenFrame: "phone",
        breadcrumb: "Trang chủ → Nộp thuế → Chọn khoản phải nộp",
        fields: [
          { label: "Mã OTP ngân hàng / eTax", value: "", highlight: true, calloutNumber: 1, copyable: false },
        ],
        highlightedButton: {
          label: "Nộp đủ tiền thuế gốc + tiền chậm nộp theo thông báo eTax",
          calloutNumber: 2,
          note: OTP_SAFETY_NOTE_VI,
        },
        caption: `${ILLUSTRATION_CAPTION_VI}. Tiền chậm nộp chính xác được hệ thống thuế chốt theo ngày nộp thực tế.`,
      },
    ];
    return {
      id: "hkd_correction_flow",
      portalName: meta.portal,
      title: "Quy trình điều chỉnh hồ sơ HKD & nộp bổ sung nghĩa vụ thuế",
      steps,
    };
  }

  if (guideId === "general_khbs_flow") {
    const revField = fmtOptField("Doanh thu / thu nhập điều chỉnh", vals.totalRevenue, { highlight: true, calloutNumber: 1 });
    const diffField = fmtOptField("Số thuế chênh lệch theo kỳ", vals.principalTax, { highlight: true, calloutNumber: 2 });
    const intField = fmtOptField("Tiền chậm nộp tạm tính", vals.lateInterest, { highlight: true, calloutNumber: 3 });

    const steps: WalkthroughStep[] = [
      {
        id: "khbs_1",
        stepNumber: 1,
        title: "Lập hồ sơ khai bổ sung trên HTKK",
        appBarTitle: "Phần mềm HTKK · Khai bổ sung",
        screenFrame: "desktop",
        breadcrumb: "Chọn đúng mẫu tờ khai & kỳ gốc đã nộp → Trạng thái: Khai bổ sung",
        highlightedButton: {
          label: "Chọn kỳ cũ nhất đã nộp → Bấm [Khai bổ sung]",
          calloutNumber: 1,
          note: "HTKK tự tổng hợp bản giải trình khai bổ sung (01/KHBS và phụ lục 01-1/KHBS) khi áp dụng thủ tục khai bổ sung chung.",
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "khbs_2",
        stepNumber: 2,
        title: "Nhập số liệu đúng & xuất tệp",
        appBarTitle: "Phần mềm HTKK · Đối chiếu chênh lệch",
        screenFrame: "desktop",
        fields: [
          ...(revField ? [revField] : [labelOnlyField("Số liệu điều chỉnh đúng theo Bảng đối soát", { highlight: true, calloutNumber: 1 })]),
          ...(diffField ? [diffField] : [labelOnlyField("Số thuế chênh lệch tăng thêm", { highlight: true, calloutNumber: 2 })]),
          ...(intField ? [intField] : []),
        ],
        highlightedButton: {
          label: "Bấm [Ghi] → kiểm tra bảng giải trình → [Kết xuất XML]",
          calloutNumber: 4,
        },
        caption: ILLUSTRATION_CAPTION_VI,
      },
      {
        id: "khbs_3",
        stepNumber: 3,
        title: "Nộp hồ sơ lên Cổng thuế điện tử",
        appBarTitle: "Cổng dịch vụ công thuế điện tử",
        screenFrame: "desktop",
        breadcrumb: "Khai thuế → Nộp tờ khai XML (và phụ lục giải trình nếu cơ quan thuế yêu cầu)",
        fields: [
          { label: "Mã OTP / Chữ ký số", value: "", highlight: true, calloutNumber: 1, copyable: false },
        ],
        highlightedButton: {
          label: "Tải tệp XML từ HTKK → Xác thực nộp hồ sơ",
          calloutNumber: 2,
          note: OTP_SAFETY_NOTE_VI,
        },
        caption: `${ILLUSTRATION_CAPTION_VI}. Kiểm tra kênh tiếp nhận và bản đính kèm với cơ quan thuế quản lý trực tiếp.`,
      },
      {
        id: "khbs_4",
        stepNumber: 4,
        title: "Nộp tiền thuế & tiền chậm nộp",
        appBarTitle: "eTax Mobile · Nộp thuế",
        screenFrame: "phone",
        breadcrumb: "Trang chủ → Nộp thuế",
        highlightedButton: {
          label: "Nộp đủ số thuế chênh lệch + tiền chậm nộp",
          calloutNumber: 1,
        },
        caption: `${ILLUSTRATION_CAPTION_VI}. Số tiền chậm nộp cuối cùng tính theo thông báo thực tế trên hệ thống thuế.`,
      },
    ];
    return {
      id: "general_khbs_flow",
      portalName: meta.portal,
      title: "Hướng dẫn lập hồ sơ khai bổ sung (01/KHBS) & nộp nghĩa vụ thuế",
      steps,
    };
  }

  // shopee_tiktok_export
  const steps: WalkthroughStep[] = [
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
        note: "Để lấy chứng từ khấu trừ thuế từ sàn: mở mục Trung tâm trợ giúp trên Shopee tìm chứng từ khấu trừ thuế theo kỳ.",
      },
      caption: `${ILLUSTRATION_CAPTION_VI}. Sau khi tải tệp về máy, nhấn nút tải lên trong Nobitax để đối soát.`,
    },
    {
      id: "tt_2",
      stepNumber: 2,
      title: "TikTok Shop Seller Center",
      appBarTitle: "TikTok Shop Seller Center",
      screenFrame: "desktop",
      breadcrumb: "Tài chính (Finance) → Giao dịch (Transactions) → Đã quyết toán (Settled)",
      highlightedButton: {
        label: "Nhấn [Xuất / Export] → tải tại [Lịch sử xuất dữ liệu]",
        calloutNumber: 1,
      },
      caption: ILLUSTRATION_CAPTION_VI,
    },
  ];
  return {
    id: "shopee_tiktok_export",
    portalName: meta.portal,
    title: "Xuất báo cáo doanh thu & thuế sàn đã khấu trừ",
    steps,
  };
}

export interface DeterministicWalkthroughTriggerInput {
  readonly userText: string;
  readonly entity: TaxEntityRecord;
  readonly toolCallsUsed: readonly string[];
  readonly boundClaims?: Readonly<Record<string, { value: string; claimId: string }>>;
  readonly readyRunSummary?: {
    readonly runId: string;
    readonly sku: "filing_pack" | "tax_rescue";
    readonly guideId: VisualGuideId;
    readonly formCode?: string;
    readonly boundValues: Readonly<Record<string, string>>;
  } | null;
  readonly isFallbackTurn: boolean;
}

function foldVietnamese(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

/**
 * Deterministic walkthrough selector (TA-10 / G-16):
 * Reads ONLY tool calls, verified tool claims/runs, and sanitized user text.
 * NEVER reads model reply text! Returns a sanitized `PersistedWalkthroughCard` (ZERO PII!).
 */
export function selectPersistedWalkthroughForTurn(
  input: DeterministicWalkthroughTriggerInput,
): PersistedWalkthroughCard | null {
  if (input.isFallbackTurn) return null;

  const tools = new Set(input.toolCallsUsed);
  const foldedUser = foldVietnamese(input.userText);
  const claims = input.boundClaims ?? {};

  const wantsHowToFile =
    /\b(cach khai|huong dan khai|nop to khai|ke khai|etax|etax mobile|khai thue|quyet toan|hoan thue|01\/cnkd|01\/tkn|02\/qtt)\b/.test(
      foldedUser,
    );
  const wantsDebtCheck =
    /\b(no thue|tra cuu nghia vu|kiem tra no|co no thue)\b/.test(foldedUser);
  const wantsPlatformExport =
    /\b(shopee|tiktok|xuat bao cao san|chung tu khau tru san|tai bao cao san)\b/.test(
      foldedUser,
    );
  const wantsCorrection =
    /\b(khai bo sung|01\/khbs|htkk|nop cham|tre han|dieu chinh to khai)\b/.test(
      foldedUser,
    );

  // Priority 1: Ready filing_pack or tax_rescue run queried in this turn
  if (tools.has("get_deliverable_status") && input.readyRunSummary) {
    const r = input.readyRunSummary;
    const meta = SCREEN_SPECS[r.guideId];
    if (meta?.status === "active") {
      return {
        kind: "visual_walkthrough",
        v: 1,
        guideId: r.guideId,
        screenSpecVersion: meta.version,
        taxYear: input.entity.taxYear,
        formCode: r.formCode,
        boundValues: r.boundValues,
        bindings: Object.keys(r.boundValues).map((k) => ({
          fieldKey: k,
          source: "run" as const,
          refId: `${r.runId}:${k}`,
        })),
      };
    }
  }

  // Priority 2: Penalty calculator invoked -> correction / rescue walkthrough (HKD 2026+ uses hkd_correction_flow!)
  if (tools.has("calc_late_penalty") || wantsCorrection) {
    const guideId: VisualGuideId =
      input.entity.entityType === "hkd" && input.entity.taxYear >= 2026
        ? "hkd_correction_flow"
        : "general_khbs_flow";
    const meta = SCREEN_SPECS[guideId];
    const boundValues: Record<string, string> = {};
    const bindings: Array<{ fieldKey: string; source: "claim"; refId: string }> = [];
    for (const k of ["totalRevenue", "principalTax", "lateInterest"]) {
      if (claims[k]) {
        boundValues[k] = claims[k]!.value;
        bindings.push({ fieldKey: k, source: "claim", refId: claims[k]!.claimId });
      }
    }
    return {
      kind: "visual_walkthrough",
      v: 1,
      guideId,
      screenSpecVersion: meta.version,
      taxYear: input.entity.taxYear,
      boundValues,
      bindings,
    };
  }

  // Priority 3: HKD tax calculated + user asked how to file
  if (tools.has("calc_hkd_tax") && wantsHowToFile) {
    const formCode = claims.formCode?.value || "01/CNKD";
    const guideId: VisualGuideId =
      formCode === "01/TKN-CNKD" ? "etax_01_tkn_cnkd" : "etax_01_cnkd";
    const meta = SCREEN_SPECS[guideId];
    const boundValues: Record<string, string> = {};
    const bindings: Array<{ fieldKey: string; source: "claim"; refId: string }> = [];
    for (const k of ["totalRevenue", "vatDue", "pitDue"]) {
      if (claims[k]) {
        boundValues[k] = claims[k]!.value;
        bindings.push({ fieldKey: k, source: "claim", refId: claims[k]!.claimId });
      }
    }
    return {
      kind: "visual_walkthrough",
      v: 1,
      guideId,
      screenSpecVersion: meta.version,
      taxYear: input.entity.taxYear,
      formCode,
      boundValues,
      bindings,
    };
  }

  // Priority 4: PIT finalization calculated + user asked how to file
  if (tools.has("calc_pit_finalization") && wantsHowToFile) {
    const meta = SCREEN_SPECS.etax_02_qtt;
    const boundValues: Record<string, string> = {};
    const bindings: Array<{ fieldKey: string; source: "claim"; refId: string }> = [];
    for (const k of ["totalRevenue", "taxWithheld", "pitBalance", "balanceDirection"]) {
      if (claims[k]) {
        boundValues[k] = claims[k]!.value;
        bindings.push({ fieldKey: k, source: "claim", refId: claims[k]!.claimId });
      }
    }
    return {
      kind: "visual_walkthrough",
      v: 1,
      guideId: "etax_02_qtt",
      screenSpecVersion: meta.version,
      taxYear: input.entity.taxYear,
      formCode: "02/QTT-TNCN",
      boundValues,
      bindings,
    };
  }

  // Priority 5: Shopee / TikTok export retrieval guide or intent
  if (wantsPlatformExport) {
    return {
      kind: "visual_walkthrough",
      v: 1,
      guideId: "shopee_tiktok_export",
      screenSpecVersion: SCREEN_SPECS.shopee_tiktok_export.version,
      taxYear: input.entity.taxYear,
      boundValues: {},
      bindings: [],
    };
  }

  // Priority 6: Debt check intent
  if (wantsDebtCheck) {
    return {
      kind: "visual_walkthrough",
      v: 1,
      guideId: "etax_debt_check",
      screenSpecVersion: SCREEN_SPECS.etax_debt_check.version,
      taxYear: input.entity.taxYear,
      boundValues: {},
      bindings: [],
    };
  }

  // Priority 7: Closed user intent for eTax Mobile filing (label-only, ZERO unbound numbers!)
  if (wantsHowToFile) {
    const guideId: VisualGuideId =
      input.entity.entityType === "salaried" || input.entity.entityType === "freelancer"
        ? "etax_02_qtt"
        : "etax_01_cnkd";
    return {
      kind: "visual_walkthrough",
      v: 1,
      guideId,
      screenSpecVersion: SCREEN_SPECS[guideId].version,
      taxYear: input.entity.taxYear,
      formCode: guideId === "etax_02_qtt" ? "02/QTT-TNCN" : "01/CNKD",
      boundValues: {},
      bindings: [],
    };
  }

  return null;
}

/**
 * Resolve a persisted `PersistedWalkthroughCard` into a renderable `VisualWalkthroughSpec`
 * at serve time, binding active-scope profile refs ONLY on first-party non-commerce-free web.
 */
export function resolvePersistedWalkthroughCard(
  card: PersistedWalkthroughCard,
  options: {
    profile?: FilingProfile | null;
    commerceFree?: boolean;
  } = {},
): VisualWalkthroughSpec | null {
  return buildVisualWalkthrough(card.guideId, {
    taxYear: card.taxYear,
    formCode: card.formCode,
    filingPeriod: card.filingPeriod,
    boundValues: card.boundValues,
    profile: options.commerceFree ? null : (options.profile ?? null),
    includeProfileRefs: !options.commerceFree && Boolean(options.profile),
  });
}
