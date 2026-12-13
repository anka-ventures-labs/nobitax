"""Authoritative copy, risk catalog, brand tokens, and policy constants.

Aligned verbatim with `docs/design/nobi-copy-pack.md` (v0.5) and
`docs/ARCHITECTURE_PLAN.md` (§4.1–§4.5, §10.4–§10.6).
"""

from __future__ import annotations

from typing import Final

WORKER_NAME: Final[str] = "nobitax-jobs"
RISK_CATALOG_VERSION: Final[str] = "2026-12-v3"
COPY_PACK_VERSION: Final[str] = "v0.5"

# Exact draft watermark and cell markers (nobi-copy-pack.md v0.5 §7)
DRAFT_WATERMARK_TEMPLATE: Final[str] = (
    "BẢN NHÁP THAM KHẢO — NOBITAX (Cập nhật luật đến {as_of_date} · Kiểm tra lại trước khi nộp)"
)
UNFILLED_ADMIN_CELL_MARKER: Final[str] = "[CẦN BẠN ĐIỀN]"
BLURRY_FIELD_MARKER: Final[str] = "[?]"

# Exact upload / OCR refusal copy (nobi-copy-pack.md v0.5 §5)
REFUSED_UNREDACTABLE_PHOTO_MESSAGE: Final[str] = (
    "Ảnh này quá mờ hoặc bố cục phức tạp nên Nobi chưa thể che tự động số CCCD/tài khoản "
    "một cách an toàn. Bạn vui lòng che tay phần CCCD rồi chụp rõ hơn, hoặc tải file PDF/Excel gốc nhé."
)

# Exact non-legal-advice & user responsibility disclaimer (nobi-copy-pack.md v0.5 §2)
NON_LEGAL_ADVICE_DISCLAIMER: Final[str] = (
    "Nobitax (Nobi) là công cụ hỗ trợ tra cứu văn bản pháp luật, tính toán và soạn nháp hồ sơ thuế. "
    "Nobi không phải luật sư, không phải Đại lý thuế được cấp phép, và không thay mặt bạn ký hay nộp tờ khai. "
    "Kết quả kiểm tra rủi ro và bản nháp hồ sơ chỉ mang tính tham khảo dựa trên chứng từ bạn cung cấp và quy định "
    "tại thời điểm tra cứu. Bạn tự chịu hoàn toàn trách nhiệm đối chiếu với văn bản gốc, quyết định kê khai và nộp thuế."
)

# Stale legal data banner (nobi-copy-pack.md v0.5 §8)
STALE_LEGAL_DATA_BANNER_TEMPLATE: Final[str] = (
    "Cơ sở dữ liệu hiệu lực văn bản cập nhật lần cuối ngày {date}. "
    "Nobi đang tự động đối chiếu nguồn chính thức (vbpl.vn / chinhphu.vn) để bổ sung văn bản mới nhất."
)

RULE_UNDER_REVIEW_BANNER_TEMPLATE: Final[str] = (
    'Văn bản {doc_number} đang được đội ngũ rà soát cập nhật vào bảng tính. '
    'Mục liên quan được đánh dấu "Chưa xác nhận" — các hạng mục khác vẫn hoạt động bình thường.'
)

# Traffic-light banners & Atum short badges (nobi-copy-pack.md v0.5 §6)
SEVERITY_BANNERS: Final[dict[str, dict[str, str]]] = {
    "green": {
        "full": "KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA",
        "short": "Chưa ghi nhận rủi ro",
        "color": "#1F7A4C",
        "bg": "#E9F7EF",
        "border": "#8CD3AD",
    },
    "yellow": {
        "full": "CẦN XỬ LÝ SỚM TRƯỚC HẠN",
        "short": "Cần xử lý trước hạn",
        "color": "#946200",
        "bg": "#FFF6DB",
        "border": "#F6C445",
    },
    "red": {
        "full": "CÓ NGUY CƠ PHẠT — NÊN GỠ NGAY",
        "short": "Có nguy cơ phạt",
        "color": "#A62626",
        "bg": "#FDECEC",
        "border": "#E89B9B",
    },
    "insufficient_evidence": {
        "full": "CHƯA ĐỦ CHỨNG TỪ ĐỂ KẾT LUẬN",
        "short": "Chưa đủ dữ liệu",
        "color": "#4A5568",
        "bg": "#F1F4F8",
        "border": "#CBD5E1",
    },
    "not_applicable": {
        "full": "KHÔNG ÁP DỤNG CHO HỒ SƠ NÀY",
        "short": "Không áp dụng",
        "color": "#64748B",
        "bg": "#F8FAFC",
        "border": "#E2E8F0",
    },
    "hypothetical": {
        "full": "GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)",
        "short": "Giả định tạm",
        "color": "#946200",
        "bg": "#FFF6DB",
        "border": "#F6C445",
    },
}

GREEN_SUBCOPY_TEMPLATE: Final[str] = (
    "Đã đối chiếu 14 hạng mục theo quy định hiệu lực đến {as_of_date} trên hồ sơ bạn cung cấp. "
    "Chưa kiểm tra được các tài khoản ngân hàng hoặc tiền mặt ngoài bộ chứng từ đã tải lên."
)

# Exact 14 Risk Check Categories (verbatim from nobi-copy-pack.md v0.5 §6)
RISK_CATEGORIES: Final[tuple[tuple[str, str], ...]] = (
    ("R01", "R01 · Ngưỡng doanh thu miễn thuế (HKD)"),
    ("R02", "R02 · Đăng ký thuế cho hoạt động kinh doanh"),
    ("R03", "R03 · Hạn nộp tờ khai & nguy cơ phạt trễ hạn"),
    ("R04", "R04 · Tiền chậm nộp thuế (0,03%/ngày)"),
    ("R05", "R05 · Nghĩa vụ hóa đơn điện tử & hạn đăng ký"),
    ("R06", "R06 · Đối soát dòng tiền ngân hàng, sàn & sổ sách"),
    ("R07", "R07 · Thông báo tài khoản ngân hàng / ví điện tử"),
    ("R08", "R08 · Chế độ sổ sách kế toán theo nhóm doanh thu"),
    ("R09", "R09 · Phương pháp tính thuế & nhóm ngành suất thuế"),
    ("R10", "R10 · Thuế sàn TMĐT đã khấu trừ & đối chiếu hoàn thuế"),
    ("R11", "R11 · Nghĩa vụ tự quyết toán thuế TNCN"),
    ("R12", "R12 · Chứng từ khấu trừ thuế TNCN theo từng nguồn thu"),
    ("R13", "R13 · Hồ sơ người phụ thuộc & các khoản giảm trừ hợp lệ"),
    ("R14", "R14 · Phân loại nguồn thu & khoản thu nhập chưa kê khai"),
)

RISK_CATEGORY_MAP: Final[dict[str, str]] = dict(RISK_CATEGORIES)

# Disabled internal rules that must NEVER appear in any output (ARCHITECTURE_PLAN §4.1, F1.6-02)
DISABLED_RULE_IDS: Final[frozenset[str]] = frozenset({"X2", "x2"})

# Brand palette tokens (nobi-copy-pack.md v0.5 §1)
BRAND_TOKENS: Final[dict[str, str]] = {
    "sunflower": "#F6C445",
    "paper": "#FBF8F0",
    "card": "#FFFFFF",
    "navy": "#26386B",
    "navy_deep": "#16224A",
    "ink": "#20232B",
    "muted": "#5C6475",
    "border": "#E6DEC8",
}

# Forbidden guarantee phrases that must never be emitted (nobi-copy-pack.md v0.5 §1)
FORBIDDEN_GUARANTEE_PHRASES: Final[tuple[str, ...]] = (
    "nobi đảm bảo bạn không bị phạt",
    "đảm bảo không bị phạt",
    "100% an toàn pháp lý",
    "nobi thay mặt bạn kê khai",
    "tư vấn pháp lý chính thức",
)

# Official Vietnamese government legal domains (allowlist only, adapted from tndvnn/tncn)
OFFICIAL_LEGAL_DOMAINS: Final[frozenset[str]] = frozenset(
    {
        "vbpl.vn",
        "chinhphu.vn",
        "mof.gov.vn",
        "gdt.gov.vn",
    }
)

# Explicitly blacklisted SEO legal blogs & secondary aggregators
BLACKLISTED_SEO_LEGAL_DOMAINS: Final[frozenset[str]] = frozenset(
    {
        "thuvienphapluat.vn",
        "luatvietnam.vn",
        "lawnet.vn",
        "vanbanphapluat.co",
        "thukyluat.vn",
        "luatminhkhue.vn",
        "luatduonggia.vn",
        "accgroup.vn",
        "ketoananpha.vn",
        "easyinvoice.vn",
        "meinvoice.vn",
        "amis.misa.vn",
        "misa.vn",
        "ebh.vn",
        "einvoice.vn",
    }
)

# Required signed-manifest fields for rule promotion (ARCHITECTURE_PLAN §4.2, F1.6-03)
REQUIRED_MANIFEST_FIELDS: Final[tuple[str, ...]] = (
    "source_sha256",
    "provision",
    "effective_interval",
    "applicability_interval",
    "rounding_policy",
    "reviewer",
    "test_run",
    "tier",
)


def format_draft_watermark(as_of_date: str) -> str:
    """Format the exact locked Nobitax draft watermark string."""
    cleaned = str(as_of_date or "").strip()
    if not cleaned:
        raise ValueError("as_of_date is required to format draft watermark")
    return DRAFT_WATERMARK_TEMPLATE.format(as_of_date=cleaned)
