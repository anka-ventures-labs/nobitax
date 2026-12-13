# Nobitax / Nobi — Authoritative VI/EN Copywriting & Voice Pack (v0.6)

**Copywriting Authority:** Antigravity Gemini 4 Neon (locked per T3 Code Playbook).
**Version:** `v0.6` (2026-12-13 — replaces legacy traffic-light wording per TA-12, narrows v1 coverage wording to 2025–2026 per OD-3/RV-8, and locks visual-walkthrough illustration caption & sign-here block strings per TA-1/C4).
**Rule for UI/UX builders (Claude Opus & engineers):** Use the exact user-facing strings below verbatim across mockups, screens, cards, dialogs, consent screens, and tooltips. Do not substitute placeholder text or soften the non-legal-advice boundary.

---

## 1. Brand, Persona & Visual Identity Tokens (Copy + Motif Guardrails)

- **App Name:** **Nobitax**
- **Assistant Persona:** **Nobi** — calm, warm, patient, deeply knowledgeable Vietnamese tax research & preparation companion. Speaks like a sharp, reassuring older-sibling accountant who never judges messy books, never dumps raw legalese, and always gives **one clear next step**.
- **Vietnamese pronouns:** Nobi uses **`mình` / `Nobi`** and calls the user **`bạn`**.
- **IP & Brand Safety:** Warm Nobita-inspired palette (soft sunflower yellow `#F6C445`, crisp warm paper `#FBF8F0`, card white `#FFFFFF`, royal-slate navy `#26386B` / `#16224A`, ink charcoal `#20232B`) and minimalist geometric **round-glasses** emblem. Zero cartoon character illustrations, faces, bells, pockets, or manga references in UI or marketing copy.
- **Strict Legal Posture (Non-Negotiable):**
  - **NEVER** say: *"Nobi đảm bảo bạn không bị phạt"*, *"100% an toàn pháp lý"*, *"Nobi thay mặt bạn kê khai"*, *"tư vấn pháp lý chính thức"*.
  - **ALWAYS** anchor reassurance in verifiable facts & scope: *"Dựa trên hồ sơ bạn cung cấp và quy định có hiệu lực tính đến {asOfDate}, Nobi chưa ghi nhận dấu hiệu rủi ro nào trong phạm vi đã kiểm tra."*

---

## 2. Consent & Non-Legal-Advice Notice (`@anka-ventures/expert-consent`)

**Purpose IDs:**
- **Baseline registry (required before chat):** `core` (non-advice + privacy + overseas chat processing disclosure), `adult` (18+). Terms acceptance recorded separately as `terms_version`.
- **Scoped document grant (required ONLY before uploading/parsing tax documents — NOT required for general law Q&A or privacy rights):** `sensitive_doc_processing` (Law 91/2025/QH15 financial document vaulting & local-to-worker OCR).
- **Optional grants (default OFF):** `memory`, `deadline_alerts`.
- **Notice version:** `2026-12-v4`.

### Screen Title & Subtitle
- **VI Title:** `Trước khi mình bắt đầu nhé`
- **VI Subtitle:** `Nobi giúp bạn tra cứu luật thuế, rà soát rủi ro và chuẩn bị hồ sơ — nhưng có 3 điều quan trọng bạn cần xác nhận.`
- **EN Title:** `Before we begin`
- **EN Subtitle:** `Nobi helps you research Vietnam tax rules, check penalty risks, and prepare filing drafts — please confirm 3 things first.`

### 3 Consent Checkpoints (Notice Body — hashed via `digestNotice`)
1. **Không phải tư vấn pháp lý hay Đại lý thuế / Not legal advice or a licensed Tax Agent**
   - **VI:** `Nobitax (Nobi) là công cụ hỗ trợ tra cứu văn bản pháp luật, tính toán và soạn nháp hồ sơ thuế. Nobi không phải luật sư, không phải Đại lý thuế được cấp phép, và không thay mặt bạn ký hay nộp tờ khai.`
   - **EN:** `Nobitax (Nobi) is a tax research, calculation, and filing-preparation tool. Nobi is not a lawyer or licensed Tax Agent (Đại lý thuế) and does not sign or submit returns on your behalf.`
2. **Kiểm chứng lại & tự chịu trách nhiệm / User responsibility & non-liability**
   - **VI:** `Kết quả kiểm tra rủi ro và bản nháp hồ sơ chỉ mang tính tham khảo dựa trên chứng từ bạn cung cấp và quy định tại thời điểm tra cứu. Bạn tự chịu hoàn toàn trách nhiệm đối chiếu với văn bản gốc, quyết định kê khai và nộp thuế; Nobitax (Nobi) không chịu trách nhiệm pháp lý hay bồi thường đối với các khoản truy thu, tiền phạt, tiền chậm nộp hoặc thiệt hại phát sinh từ việc sử dụng thông tin tham khảo này.`
   - **EN:** `Risk checks and draft packages are for reference only, based on the documents you provide and regulations as of the lookup date. You bear sole responsibility for verifying against primary sources and for all tax filings and payments; Nobitax (Nobi) is not liable for any back taxes, penalties, late-payment interest, or losses arising from reliance on this tool.`
3. **Quyền riêng tư cho chứng từ tài chính / Privacy for financial documents**
   - **VI:** `Sao kê, hóa đơn, CCCD/MST bạn tải lên được lưu riêng trong kho tài liệu của Nobitax để phục vụ đối soát và lập hồ sơ. Nobi không tự động chia sẻ dữ liệu tài chính này sang ứng dụng khác trên Atum; bạn có thể xóa ngay file gốc hoặc gửi yêu cầu xóa toàn bộ dữ liệu bất cứ lúc nào.`
   - **EN:** `Uploaded bank statements, invoices, and IDs stay isolated in Nobitax's private vault for reconciliation and drafting. Nothing is shared with other Atum apps automatically; you can purge original files instantly or request full erasure anytime.`

### Consent Controls & Buttons (VI + EN)
- **Required checkbox 1 — Non-legal-advice, User Responsibility & Non-Liability (Baseline):**
  - **VI:** `Tôi đã đọc Chính sách bảo mật, đồng ý với Quyền & nghĩa vụ của các bên (ghi nhận riêng), hiểu Nobitax là công cụ tra cứu & chuẩn bị hồ sơ dùng mô hình AI đặt tại máy chủ nước ngoài — không phải tư vấn pháp lý hay Đại lý thuế — và tôi tự chịu hoàn toàn trách nhiệm về việc kê khai, nộp thuế; Nobitax không chịu trách nhiệm đối với các khoản thuế hay tiền phạt phát sinh.`
  - **EN:** `I have read the Privacy Policy, accept the Terms (recorded separately), understand Nobitax is a research & preparation tool using overseas AI processors — not legal advice or a licensed Tax Agent — and confirm that I bear sole responsibility for my tax filings and liabilities, and that Nobitax is not liable for any taxes, penalties, or losses.`
- **Required checkbox 2 — 18+ Confirmation (Baseline, Moon parity):**
  - **VI:** `Tôi xác nhận mình từ đủ 18 tuổi trở lên.`
  - **EN:** `I confirm that I am at least 18 years old.`
- **Scoped checkbox 3 — Sensitive Tax Document Processing (Shown on first document upload/vault access — NOT required for general law Q&A or privacy rights):**
  - **VI:** `Tôi đồng ý cho Nobitax lưu trữ tạm thời và trích xuất chứng từ tài chính/thuế của chính tôi bằng bộ đọc cục bộ trên máy chủ xử lý. Hệ thống chỉ gửi các con số đã được bạn xác nhận (đã lọc ẩn CCCD và số tài khoản ngân hàng) sang mô hình AI nước ngoài, không gửi ảnh gốc, và sẽ từ chối ảnh không thể che thông tin nhạy cảm an toàn.`
  - **EN:** `I consent to Nobitax temporarily storing and extracting my own tax/financial documents via local worker OCR. Only user-confirmed structured figures (with national IDs and bank account numbers masked) are sent to overseas AI models — never raw images — and photos that cannot be reliably masked are refused.`
- **Optional toggle 1 — Tax Profile Memory (default: OFF):**
  - **VI:** `Cho phép Nobi ghi nhớ hồ sơ thuế (loại hình, năm thuế, phần mềm đang dùng) để khỏi phải hỏi lại`
  - **EN:** `Allow Nobi to remember my tax profile (entity type, tax year, accounting tools) between chats`
- **Optional toggle 2 — Deadline & Law-Update Reminders (default: OFF):**
  - **VI:** `Nhận thông báo nhắc hạn nộp thuế và cập nhật nghị định/thông tư mới liên quan đến hồ sơ của bạn`
  - **EN:** `Receive tax deadline reminders and alerts when new decrees or circulars affect my profile`
- **Primary CTA:** **VI:** `Đồng ý và gặp Nobi` · **EN:** `I understand — meet Nobi`
- **Secondary policy links:** `Chính sách bảo mật` · `Quyền & nghĩa vụ` · `Giải quyết khiếu nại` · `Chính sách về giá`

### Self-Service Privacy & Data Rights Screen (`/profile` → `Quyền riêng tư & Dữ liệu`)
- **Section 1 — Tùy chọn đồng thuận (`PrivacyPreferencesSection`):**
  - Active version label: `Phiên bản thông báo: {version} · Đã xác nhận ngày {date}`
  - Toggles: `Ghi nhớ hồ sơ thuế (Memory)` · `Nhắc hạn & cập nhật luật`
  - Paused badge (when `core` bumps): `Đang tạm dừng — cần xác nhận bản cập nhật`
  - Helper: `Tắt ghi nhớ sẽ chặn ngay mọi thao tác lưu thông tin mới; các ghi chú cũ chỉ xóa khi bạn bấm Xóa dữ liệu bên dưới.`
- **Section 2 — Kho chứng từ & tự động dọn dẹp (`VaultRetentionControl`):**
  - Default pill: `Tự động xóa file sao kê / hóa đơn gốc sau 30 ngày`
  - Options: `Xóa ngay sau khi tải hồ sơ` · `30 ngày` · `90 ngày`
  - 1-tap button: `Xóa ngay toàn bộ chứng từ gốc đã tải lên`
  - **Confirmation dialog — Purge raw files:**
    - Title: `Xóa toàn bộ file chứng từ gốc?`
    - Body: `Toàn bộ file PDF, Excel, ảnh hóa đơn và sao kê gốc sẽ bị đưa vào hàng đợi xóa vĩnh viễn ngay (hoàn tất dọn kho lưu trữ trong vòng 24 giờ; bản sao lưu hệ thống tự hết hạn theo chu kỳ). Các con số đã trích xuất trong báo cáo đã lưu vẫn được giữ lại để bạn đối chiếu (nếu muốn xóa sạch cả số liệu, hãy dùng mục Xóa vĩnh viễn dữ liệu bên dưới).`
    - Confirm CTA: `Xóa ngay file gốc` · Cancel: `Giữ lại`
- **Section 3 — Quyền của chủ thể dữ liệu (`PrivacyRightsSection`, Law 91/2025/QH15):**
  - Export CTA: `Yêu cầu xuất toàn bộ dữ liệu của tôi (.zip)` — *Bao gồm lịch sử chat, hồ sơ thuế, danh sách chứng từ và biên nhận đồng thuận.*
  - Full erasure CTA: `Yêu cầu xóa vĩnh viễn dữ liệu & tài khoản` — *Xóa sạch chứng từ gốc, số liệu trích xuất, lịch sử chat và hồ sơ thuế (chỉ giữ lại biên lai giao dịch tối thiểu theo luật kế toán).*
  - **Confirmation dialog — Account & full erasure:**
    - Title: `Gửi yêu cầu xóa vĩnh viễn dữ liệu?`
    - Body: `Sau khi xác minh, toàn bộ tài khoản, hồ sơ chủ thể thuế, chứng từ và lịch sử trò chuyện với Nobi sẽ bị xóa không thể khôi phục. Biên lai thanh toán tối thiểu vẫn được lưu riêng theo quy định kế toán.`
    - Confirm CTA: `Gửi yêu cầu xóa` · Cancel: `Hủy`
  - Request statuses (exact Moon lifecycle): `Đã tiếp nhận` · `Đã xác minh` · `Đang xử lý` · `Hoàn tất` · `Cần kiểm tra thêm`

---

## 3. Auth, Atum Account Link & 3-Step Entity Onboarding

### Auth / Atum Link Banner
- **VI Title:** `Kết nối Nobitax với Atum`
- **VI Body:** `Chat trực tiếp với Nobi ngay trong Atum, mở kho chứng từ và tải bộ hồ sơ Excel/PDF mà không cần đăng nhập lại.`
- **Primary CTA:** `Tiếp tục với Atum` · **Secondary:** `Đăng nhập bằng email / Google (Web)`
- **Link states:**
  - Linking: `Đang kết nối tài khoản Atum của bạn...`
  - Link failed: `Chưa kết nối được với Atum lần này. Bạn thử lại hoặc đăng nhập tạm bằng email nhé.` · Button: `Thử kết nối lại`

### Atum Panel Menu & Moon-Layout Drawer / `+` Composer Menu Labels
- **Drawer & Panel Navigation (`AppShell` parity):**
  - `Kho hồ sơ` — *Báo cáo đã lưu & các chủ thể thuế của bạn* (`/kho-ho-so`)
  - `Tải chứng từ` — *Gửi sao kê, Excel sàn, hóa đơn điện tử* (`/tai-lieu`)
  - `Kiểm tra rủi ro` — *Rà soát 14 hạng mục tuân thủ thuế* (`/rui-ro`)
  - `Quyền riêng tư & Dữ liệu` — *Đồng thuận, tự động xóa file & xuất dữ liệu* (`/profile/privacy`)
- **Moon-Exact Composer Dock & `+` Popover (`ChatPlusMenu` parity):**
  - Starter strip label: `Bắt đầu bằng`
  - Composer placeholder: `Nhắn cho Nobi...`
  - Composer footer disclaimer: `Nobi là công cụ tham khảo — không phải tư vấn pháp lý.`
  - `+` menu items:
    - `Tải chứng từ` — *PDF, Excel, CSV, hóa đơn XML*
    - `Đổi chủ thể thuế` — *Tách riêng HKD, lương, nhà cho thuê*
    - `Kiểm tra rủi ro` — *Rà nhanh 4 mốc phạt quan trọng*
    - `Tra cứu MST công khai` — *Tìm mã số thuế & trạng thái doanh nghiệp*
- **`/atum/lien-ket` Account Link Confirmation Page (Moon `ATUM_ACCOUNT_LINK.md` parity):**
  - Title: `Xác nhận liên kết tài khoản Nobitax`
  - Body: `Bạn đang đăng nhập Nobitax bằng tài khoản {AccountLabel}. Xác nhận liên kết tài khoản này với Atum để dùng chung Kho hồ sơ và lượt hỏi nhé.`
  - Primary CTA: `Xác nhận liên kết tài khoản này` · Secondary: `Dùng tài khoản Nobitax khác` · Cancel: `Hủy`
  - Completion title: `Đã liên kết với Atum` · Body: `Bạn có thể quay lại Atum và tiếp tục trò chuyện với Nobi ngay bây giờ.`

### 3-Step Friendly Onboarding — Creates First Tax Entity in the Vault
- **Step 1 — Tạo hồ sơ chủ thể thuế đầu tiên (v1: Self-Only Multi-Entity Vault)**
  - Question: `Bạn muốn Nobi hỗ trợ cho hồ sơ nào của bạn trước?`
  - Subcopy: `Mỗi nguồn thu hay cơ sở kinh doanh của bạn là một hồ sơ riêng trong Kho hồ sơ — giúp tách bạch số liệu giữa lương công ty, freelance, Hộ kinh doanh và nhà cho thuê trên từng ngữ cảnh trò chuyện riêng.`
  - Entity types:
    - `salaried` — **Nhân viên văn phòng / Làm công ăn lương** *(Lương 1 hoặc nhiều công ty, thưởng, ESOP, người phụ thuộc)*
    - `freelancer` — **Freelancer / Đa nguồn thu** *(Khấu trừ 10%, thu nhập nước ngoài, Upwork/YouTube/KOL, đầu tư)*
    - `hkd` — **Hộ kinh doanh / Bán hàng online** *(Cửa hàng, F&B, Shopee/TikTok Shop, dịch vụ cá nhân)*
    - `rental` — **Cho thuê nhà / mặt bằng** *(Hợp đồng thuê, tờ khai cho thuê tài sản, mốc miễn thuế theo kỳ)*
    - `sme` — **Doanh nghiệp nhỏ / Công ty (SME)** *(Hiện hỗ trợ tra cứu luật tham khảo — chưa áp dụng kiểm tra rủi ro hay gói hồ sơ TNDN ở bản v1)*
  - Name placeholder: `Đặt tên dễ nhớ (vd: "HKD Tiệm Cà Phê Mây" hoặc "Lương & Freelance của mình")`
  - Scope note (v1): `Bản hiện tại hỗ trợ các hồ sơ thuế đứng tên chính bạn (lương, freelance, một hoặc nhiều HKD, nhà cho thuê). Tính năng quản lý hồ sơ hộ người thân sẽ mở sau khi có luồng ủy quyền riêng.`
  - Quick link: `+ Mình có nhiều hơn 1 hồ sơ (tạo thêm ngay sau bước này)`
- **Step 2 — Hồ sơ này đang giữ số liệu ở đâu?** *(Multi-select)*
  - `KiotViet` · `Sapo` · `MISA (eShop / AMIS / meInvoice)` · `Shopee / TikTok Shop` · `eTax Mobile / Chứng từ HR` · `Chỉ có sao kê ngân hàng` · `Ghi sổ tay / Chưa có sổ gì cả`
  - Reassuring helper: `Chưa có sổ sách gì cũng không sao cả — Nobi sẽ chỉ bạn từng bước lấy đúng file từ ngân hàng hoặc app bán hàng.`
- **Step 3 — Mục tiêu gấp nhất cho hồ sơ này?**
  - `Kiểm tra xem có đang bị rủi ro phạt thuế không` *(Khuyên dùng)*
  - `Chuẩn bị bộ hồ sơ khai / quyết toán thuế`
  - `Mới nhận thông báo thuế hoặc lỡ trễ hạn, cần gỡ rối`
  - `Chỉ muốn hỏi nhanh luật thuế 2026`
- **Submit CTA:** `Tạo hồ sơ & gặp Nobi` · Saving: `Đang tạo hồ sơ cho bạn...`

### Tax Entity Vault & In-Chat Entity Switcher (`/kho-ho-so`)
- **Active Entity Pill:** `Đang xét: {EntityName} · {EntityTypeBadge} · Kỳ {TaxYear} ▾`
- **Entity Disambiguation Prompt:**
  - `Mình thấy bạn đang nhắc tới phần lương công ty, trong khi khung chat hiện gắn với **HKD Tiệm Cà Phê Mây**. Bạn muốn mình chuyển sang hồ sơ **Cá nhân — Lương & Freelance** (hoặc tạo hồ sơ mới) để tránh trộn số liệu nhé?`
  - Buttons: `Chuyển sang Cá nhân (Lương)` · `+ Tạo hồ sơ mới` · `Giữ nguyên HKD`
- **Vault 2 Tabs:**
  - Tab 1: `Bộ hồ sơ & báo cáo` — Empty state: `Chưa có báo cáo hay bộ hồ sơ nào. Khi bạn chạy Kiểm Tra Rủi Ro hoặc tạo Bộ Hồ Sơ Khai Thuế, mọi bản lưu và file tải về sẽ nằm gọn ở đây.`
  - Tab 2: `Chủ thể thuế` — Empty state: `Bạn chưa tạo chủ thể thuế nào. Bấm "+ Thêm chủ thể thuế" để tách riêng từng cửa hàng hoặc nguồn thu nhé.` · Button: `+ Thêm chủ thể thuế`

---

## 4. Atum Chat Surface, Starter Chips & Tool-Use Microcopy

### Atum Starter Chips (EXACTLY 4 — Valid Atum Glyphs!)
1. `Kiểm tra rủi ro phạt thuế của mình` *(glyph: `shield-check`)*
2. `Tải sao kê / chứng từ để Nobi rà soát` *(route_id: `vault-upload`, glyph: `upload-simple`)*
3. `Tính thuế 2026 & so cách tính lợi nhất` *(glyph: `coins`)*
4. `Hỏi luật & thông tư thuế mới nhất` *(glyph: `book-open`)*

### Welcome Message from Nobi
- **VI:** `Chào bạn, mình là Nobi 👓 Mình ở đây để giúp bạn gỡ rối thuế 2026 thật nhẹ đầu — không ngôn ngữ hàn lâm, không đoán mò. Bạn cứ kể sơ tình hình (hoặc gửi sao kê, ảnh chụp hóa đơn), mình kiểm tra trước xem có rủi ro phạt nào cần xử lý sớm không nhé.`
- **EN:** `Hi, I'm Nobi 👓 I'm here to make Vietnam 2026 taxes clear and stress-free — no guesswork, no legalese. Tell me your setup (or drop a bank statement or invoice), and I'll check first if there's any penalty risk to handle right away.`

### Live Tool-Execution Status Pills (Parameterized, Zero Internal Library Names!)
- Legal search: `Đang kiểm tra hiệu lực văn bản pháp luật...`
- Document reconciliation: `Đang đối chiếu sao kê ngân hàng & báo cáo sàn...`
- Quick free snapshot (4 checks): `Đang kiểm tra nhanh 4 rủi ro chính...`
- Full paid risk audit (14 checks): `Đang rà soát 14 hạng mục rủi ro thuế...`
- Completeness & gaps: `Đang kiểm tra độ đầy đủ chứng từ theo kỳ...`
- Citation check: `Đang xác thực trích dẫn Điều/Khoản...`
- General web / public MST search: `Đang tra cứu thông tin công khai (đã lọc dữ liệu cá nhân)...`

### Dynamic Composer Chips (`setChatChips`, parameterized)
- After gap detected: `Hướng dẫn lấy file trên MISA` · `Cách tải báo cáo Shopee` · `Đánh dấu không phát sinh kỳ này`
- After quick snapshot: `Chạy Kiểm Tra Rủi Ro Toàn Diện ({price})` · `Xem chi tiết khung phạt hiện hành`

### Evidence-Gated Rigor Copy
- **Refusal to guess a verdict:** `Mình chưa kết luận vội ở bước này vì thiếu dữ liệu quan trọng có thể làm sai hẳn mức thuế hoặc khung phạt của bạn. Cụ thể đang thiếu: {MissingList}. Bạn lấy giúp mình theo hướng dẫn 2 phút bên dưới để Nobi tính chuẩn nhé.`
- **Free quick snapshot disclaimer (never green!):** `Rà soát nhanh theo thông tin bạn tự khai (chưa đối chiếu chứng từ gốc)`
- **Incomplete-data hypothetical badge (web/panel full):** `GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)`
- **Pre-payment intake-first gate (web & eligible non-reader panels only):** `Hồ sơ hiện mới đủ {X}/{Y} mục cần thiết để làm báo cáo chuẩn xác. Bạn bổ sung nốt (hoặc xác nhận mục không phát sinh) trước — khi đủ dữ liệu Nobi mới mở bước thanh toán để tránh bạn tốn phí mà chưa ra được bộ hồ sơ hoàn chỉnh.`
- **Neutral checklist progress (commerce-free Atum Bot chat & iOS reader — Astra R2 P2):** `Hồ sơ hiện mới đủ {X}/{Y} mục cần thiết. Bạn bổ sung nốt chứng từ còn thiếu hoặc xác nhận mục không phát sinh để Nobi tổng hợp đủ dữ liệu nhé.`
- **Rare post-payment safety hold (web & eligible panels only):** `Phát hiện chứng từ vừa thay đổi hoặc chưa đọc được ở mục {MissingList}. Lượt tạo hồ sơ bạn đã thanh toán vẫn được giữ nguyên (chưa tính hoàn tất) cho đến khi bạn bổ sung hoặc xác nhận lại.`
- **Public Business / MST Lookup Confirmation Card (`lookup_public_business_tax_id` — public company/HKD names only, never private 12-digit CCCD):**
  - Title: `Nobi tìm thấy thông tin công khai — bạn xác nhận đúng đơn vị này không?`
  - Fields: `Tên pháp lý` · `Mã số thuế (MST)` · `Tình trạng hoạt động` *(Đang hoạt động / Ngừng hoạt động / Bỏ địa chỉ)* · `Cơ quan thuế quản lý`
  - Inactive warning: `Lưu ý: Đơn vị này đang ở trạng thái Ngừng hoạt động trên dữ liệu công khai. Bạn kiểm tra lại trước khi hạch toán hóa đơn nhé.`
  - Abandoned-address red-flag warning: `Cảnh báo rủi ro hóa đơn: Đơn vị này ghi nhận trạng thái Không hoạt động tại địa chỉ đã đăng ký (bỏ địa chỉ). Hóa đơn từ nhà cung cấp này có nguy cơ bị loại chi phí khi kiểm tra thuế — bạn nên đối chiếu lại trên tracuunnt.gdt.gov.vn.`
  - Buttons: `Đúng đơn vị này` · `Không phải, để mình nhập MST`
- **Zero-activity confirmation button:** `Xác nhận kỳ này không phát sinh giao dịch`

---

## 5. Guided Document Retrieval, Upload & Gap Detector Copy

### Guided Retrieval Card (`doc_retrieval_guide`)
- Header: `Hướng dẫn lấy chứng từ — {SoftwareName}`
- Subtitle: `Mất khoảng 2 phút · Chọn đúng file bên dưới để Nobi đọc chính xác`
- File preview label: `File đúng trông như thế này:`
- Common mistake label: `Lưu ý tránh nhầm:`
- Stale UI caution: `Giao diện ứng dụng có thể thay đổi sau bản cập nhật gần nhất — nếu vị trí nút khác, cứ chụp màn hình gửi Nobi chỉ tiếp nhé.`
- CTA: `Mở khung tải file lên Nobi`

### Sample Retrieval Playbook Copy (For Mockup M11)
- **MISA eShop / meInvoice:**
  - Steps: `1. Mở MISA eShop → Báo cáo → Bán hàng → Tổng hợp doanh thu theo kỳ` / `2. Chọn khoảng thời gian đủ 4 quý (01/01–31/12)` / `3. Bấm Xuất khẩu → chọn Excel (.xlsx) và tải lên Nobi`
  - File looks like: `Bao_cao_doanh_thu_MISA_2026.xlsx — có cột Ngày chứng từ, Doanh thu, Thuế GTGT`
  - Avoid: `Không tải "Báo cáo lãi lỗ ước tính" vì thiếu mã hóa đơn và kỳ đối soát.`
- **Shopee Seller Center:**
  - Steps: `1. Vào Kênh Người Bán → Tài chính → Thu nhập của tôi` / `2. Chọn tab Đã thanh toán → lọc đủ từng quý hoặc cả năm` / `3. Tải Báo cáo thu nhập (.xlsx) và mục Chứng từ khấu trừ thuế sàn`
  - File looks like: `Income_released_2026.xlsx — có cột Tổng tiền sàn thanh toán, Thuế GTGT/TNCN sàn đã khấu trừ`
  - Avoid: `Không tải "Danh sách đơn hàng" (Order List) — file này không thể hiện phần sàn đã khấu trừ thuế hộ.`
- **Ngân hàng (Techcombank / Vietcombank):**
  - Steps: `1. Mở app ngân hàng → chọn tài khoản nhận tiền kinh doanh → Sao kê tài khoản` / `2. Chọn kỳ sao kê theo từng quý hoặc cả năm → Xuất file Excel/CSV (ưu tiên hơn PDF)` / `3. Tải lên Nobi — hệ thống sẽ tự che số tài khoản trước khi phân tích`
  - File looks like: `SaoKe_TCB_Q1_Q4_2026.xlsx — có cột Ngày giao dịch, Nội dung chuyển khoản, Phát sinh Có`
  - Avoid: `Không chụp từng màn hình lẻ khi có trên 20 giao dịch — rất dễ sót dòng và sai tổng doanh thu.`

### Upload Edge Errors
- Unsupported/corrupt: `Nobi chưa đọc được file này (hỗ trợ PDF, Excel .xlsx/.xls, CSV, hóa đơn XML, ảnh JPG/PNG tối đa 25 MB). Bạn thử xuất lại bản gốc từ app hoặc chụp rõ hơn nhé.`
- Too large (>25 MB): `File này lớn hơn 25 MB. Bạn thử tách sao kê theo từng quý (Q1–Q4) rồi tải lên — Nobi sẽ tự ghép lại đủ năm cho bạn.`
- Password-protected PDF: `File PDF này đang đặt mật khẩu (thường là 6 số cuối CCCD hoặc ngày sinh). Bạn mở khóa rồi lưu lại bản không mật khẩu trước khi tải lên nhé — Nobi không lưu mật khẩu cá nhân của bạn.`
- Duplicate file: `File này trùng với chứng từ bạn đã tải lên ngày {date}. Nobi giữ nguyên bản cũ để không bị cộng trùng doanh thu.`
- Refused unredactable photo: `Ảnh này quá mờ hoặc bố cục phức tạp nên Nobi chưa thể che tự động số CCCD/tài khoản một cách an toàn. Bạn vui lòng che tay phần CCCD rồi chụp rõ hơn, hoặc tải file PDF/Excel gốc nhé.`

### Case Evidence Checklist & Gap Alert Card
- Title: `Hồ sơ của bạn — Đã đủ {done}/{total} hạng mục`
- Row statuses (web/panel full → Atum short ≤24u):
  - `Đã nhận & đối khớp` → `Đã đối khớp` (11u)
  - `Thiếu kỳ dữ liệu` → `Thiếu kỳ` (8u)
  - `Phát hiện nguồn thu chưa có chứng từ` → `Thiếu chứng từ nguồn` (20u)
  - `Ảnh hơi mờ — cần bạn xác nhận [?]` → `Cần xác nhận [?]` (16u)
  - `Đã xác nhận không phát sinh` → `Không phát sinh` (15u)
- HR copy-paste button: `Chép mẫu tin nhắn gửi HR xin Chứng từ khấu trừ`
- **HR Copy-Paste Template:**
  - `Chào anh/chị phòng Nhân sự, em là {HoTen} (MST/CCCD: ...). Để làm quyết toán thuế TNCN năm {Nam}, nhờ anh/chị gửi giúp em Chứng từ khấu trừ thuế TNCN điện tử (file PDF/XML) và Thư xác nhận thu nhập năm {Nam} ạ. Em cảm ơn anh/chị nhiều!`

---

## 6. Traffic-Light Risk Scorecard & 14 Rule Category Names

### Status Badges (Full Web/Panel Banner + Atum ≤24-Unit Short Badge)

| Level | Full Web/Panel Banner | Atum Short Badge (≤24u) |
| --- | --- | --- |
| 🟢 Green | `KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA` | `Chưa ghi nhận rủi ro` (20u) |
| 🟡 Amber | `CẦN XỬ LÝ SỚM TRƯỚC HẠN` | `Cần xử lý trước hạn` (19u) |
| 🔴 Red | `CÓ NGUY CƠ PHẠT — NÊN GỠ NGAY` | `Có nguy cơ phạt` (15u) |
| ⬜ Insufficient | `CHƯA ĐỦ CHỨNG TỪ ĐỂ KẾT LUẬN` | `Chưa đủ dữ liệu` (15u) |
| ⬜ N/A | `KHÔNG ÁP DỤNG CHO HỒ SƠ NÀY` | `Không áp dụng` (13u) |
| 🟡 Hypothetical | `GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)` | `Giả định tạm` (12u) |

- Green subcopy: `Đã đối chiếu 14 hạng mục theo quy định hiệu lực đến {asOfDate} trên hồ sơ bạn cung cấp. Chưa kiểm tra được các tài khoản ngân hàng hoặc tiền mặt ngoài bộ chứng từ đã tải lên.`

### 14 Risk Check Category Labels (Aligned 1-to-1 with `ARCHITECTURE_PLAN.md §4.1` R01–R14, plus ≤40-char Atum Card Field Aliases!)
1. `R01 · Ngưỡng doanh thu miễn thuế (HKD)` *(Atum ≤40u: `R01 · Ngưỡng doanh thu 1 tỷ`)*
2. `R02 · Đăng ký thuế cho hoạt động kinh doanh` *(Atum ≤40u: `R02 · Đăng ký thuế kinh doanh`)*
3. `R03 · Hạn nộp tờ khai & nguy cơ phạt trễ hạn` *(Atum ≤40u: `R03 · Hạn nộp tờ khai thuế`)*
4. `R04 · Tiền chậm nộp thuế (0,03%/ngày)` *(Atum ≤40u: `R04 · Tiền chậm nộp 0,03%/ngày`)*
5. `R05 · Nghĩa vụ hóa đơn điện tử & hạn đăng ký` *(Atum ≤40u: `R05 · Nghĩa vụ hóa đơn điện tử`)*
6. `R06 · Đối soát dòng tiền ngân hàng, sàn & sổ sách` *(Atum ≤40u: `R06 · Đối soát sao kê & sổ sách`)*
7. `R07 · Thông báo tài khoản ngân hàng / ví điện tử` *(Atum ≤40u: `R07 · Thông báo tài khoản NH`)*
8. `R08 · Chế độ sổ sách kế toán theo nhóm doanh thu` *(Atum ≤40u: `R08 · Chế độ sổ sách kế toán`)*
9. `R09 · Phương pháp tính thuế & nhóm ngành suất thuế` *(Atum ≤40u: `R09 · Phương pháp & thuế suất`)*
10. `R10 · Thuế sàn TMĐT đã khấu trừ & đối chiếu hoàn thuế` *(Atum ≤40u: `R10 · Thuế sàn TMĐT khấu trừ`)*
11. `R11 · Nghĩa vụ tự quyết toán thuế TNCN` *(Atum ≤40u: `R11 · Tự quyết toán TNCN`)*
12. `R12 · Chứng từ khấu trừ thuế TNCN theo từng nguồn thu` *(Atum ≤40u: `R12 · Chứng từ khấu trừ TNCN`)*
13. `R13 · Hồ sơ người phụ thuộc & các khoản giảm trừ hợp lệ` *(Atum ≤40u: `R13 · Giảm trừ & người phụ thuộc`)*
14. `R14 · Phân loại nguồn thu & khoản thu nhập chưa kê khai` *(Atum ≤40u: `R14 · Phân loại nguồn thu`)*

---

## 7. Product Catalog, Pricing, Workflow Stages & PayOS Checkout Copy

### Anchor Products (Work Products + Bonus Nobi Messages)
1. **`risk_audit` — Kiểm Tra Rủi Ro Thuế Toàn Diện**
   - Price: `190.000đ` · Includes: `Tặng kèm 20 tin nhắn hỏi sâu cùng Nobi`
   - Tagline: `Biết chính xác mình có đang hở sườn ở đâu không — trước khi cơ quan thuế gửi thông báo.`
   - Evidence count line: `Hồ sơ hiện tại: đã đủ {done}/{total} chứng từ cho {EntityName}`
   - Deliverables bullets:
     - `Bảng phân loại rủi ro 14 hạng mục tuân thủ thuế HKD & TNCN (2025–2026)`
     - `Ước tính khung phạt hành chính hiện hành & tiền chậm nộp 0,03%/ngày (nếu có)`
     - `Kế hoạch xử lý gọn trong 30 ngày + Lịch thuế cá nhân (.ics)`
   - CTA: `Kiểm tra rủi ro ngay · 190.000đ`

2. **`filing_pack` — Bộ Hồ Sơ Khai & Quyết Toán Thuế**
   - Price: `390.000đ` · Includes: `Tặng kèm 30 tin nhắn hỏi đáp cùng Nobi`
   - Tagline: `Xong sổ sách, tối ưu mọi khoản giảm trừ & hoàn thuế hợp lệ — chỉ việc nhập theo đúng từng ô.`
   - Deliverables bullets:
     - `Bảng kê doanh thu (định dạng Nobitax, Excel công thức sống) hoặc Bảng tổng hợp TNCN đa nguồn`
     - `So sánh cách tính lợi nhất (% doanh thu vs lợi nhuận / tối ưu miễn thuế & hoàn thuế)`
     - `Bảng đối chiếu từng trường thông tin & hướng dẫn trực quan từng màn hình trên eTax Mobile`
   - CTA: `Tạo bộ hồ sơ ngay · 390.000đ`

3. **`tax_rescue` — Hồ Sơ Gỡ Rối & Giải Trình Thuế** *(Flagship — previewed / unlocked in Phase 2)*
   - Price: `590.000đ` · Includes: `Tặng kèm 50 tin nhắn đồng hành cùng Nobi`
   - Tagline: `Dành cho trường hợp đã trễ hạn, lệch doanh thu sàn/ngân hàng hoặc vừa nhận thông báo thuế.`
   - Deliverables bullets:
     - `Bảng tính chi tiết tiền thuế bổ sung, tiền phạt khung cá nhân & lãi chậm nộp 0,03%/ngày`
     - `Lộ trình khai bổ sung từng bước & danh sách tình tiết giảm nhẹ hợp lệ`
     - `Bản nháp Công văn giải trình (DOCX/PDF) sẵn sàng rà soát trước khi gửi cơ quan thuế`
   - CTA: `Lập hồ sơ gỡ rối · 590.000đ`

- **iOS commerce-free reader neutral card (Moon `commerce-free.ts` parity — no web-purchase steering!):** `Các báo cáo và bộ hồ sơ đã kích hoạt trên tài khoản của bạn sẽ hiển thị đầy đủ tại đây.`

### Message Packs (Moon Welcome-Ladder 5 Starter Messages + First-Purchase Discount Logic)
- **Welcome-ladder starter allowance:** `5 lượt hỏi khởi đầu miễn phí` *(Moon `message_pack` mode parity — reserved atomically per account; deterministic snapshot, retrieval guides, and uploads stay free).*
- **`msg_pack_unlock_mini` — Gói mở khóa 20 tin nhắn:** `70.000đ` · Subcopy: `Mở khóa trò chuyện cùng Nobi · Không ảnh hưởng ưu đãi lần đầu cho gói 40 tin` · Unlock card heading: `Bạn đã dùng hết 5 lượt hỏi khởi đầu — chọn gói để tiếp tục cùng Nobi nhé`
- **`msg_pack_s` — Gói 40 tin nhắn:**
  - First-time offer badge: `-53% Lần đầu` · Crossed catalog: `150.000đ` · Final price: **`70.000đ`**
  - Repeat catalog: **`150.000đ`**
- **`monthly_pass` — Nobi Đồng Hành 30 Ngày (200 tin nhắn):** **`350.000đ`** · Subcopy: `Nhắc hạn thuế, rà hóa đơn và hỏi Nobi suốt tháng`

### PayOS QR Payment Sheet
- Title: `Quét mã VietQR để kích hoạt ngay`
- Waiting pill: `Đang chờ xác nhận thanh toán tự động (thường dưới 10 giây)...`
- Paid state: `Đã nhận thanh toán! Đang chuyển bạn sang hồ sơ của mình...`
- Expired state: `Mã QR này đã hết hạn sau 15 phút. Bạn tạo mã mới nhé — không bị trừ tiền hai lần.`
- Reassurance: `Tự động mở hồ sơ ngay sau khi chuyển khoản · Không cần gửi ảnh chụp biên lai.`

### Durable Deliverable Progress Stages (`@anka-ventures/expert-workflows`)
- Stage 1 (`prepare`): `1/4 · Đang kiểm tra và chuẩn hóa chứng từ`
- Stage 2 (`interpret`): `2/4 · Đang đối chiếu luật thuế & tính toán chi tiết`
- Stage 3 (`render`): `3/4 · Đang tạo báo cáo, bảng Excel và lịch thuế`
- Stage 4 (`publish`): `4/4 · Đang hoàn tất và lưu vào Kho hồ sơ`
- Ready banner: `Bộ hồ sơ của bạn đã sẵn sàng! Kiểm tra nhanh tóm tắt bên dưới hoặc tải toàn bộ file về máy.`
- Held / retrying banner (retrying technical step — distinct from user evidence hold): `Nobi đang tự động chạy lại một bước xử lý để kiểm tra đầy đủ số liệu — bạn không cần thao tác lại và không bị tính thêm phí.`

### Pre-Export Draft Confirmation Modal & Deliverable Watermarks
- Modal Title: `Xác nhận trước khi tải bản nháp`
- Modal Body: `Tài liệu này là bản nháp do Nobitax tổng hợp từ dữ liệu bạn cung cấp (cập nhật luật đến {asOfDate}). Vui lòng tự kiểm tra lại số liệu và thông tin cá nhân trước khi nộp trên eTax Mobile / HTKK.`
- Modal Checkbox: `Tôi đã hiểu đây là bản nháp tham khảo và sẽ tự kiểm tra trước khi nộp.`
- Modal CTA: `Tải bộ hồ sơ`
- Watermark inside exported PDF/Excel/DOCX: `BẢN NHÁP THAM KHẢO — NOBITAX (Cập nhật luật đến {asOfDate} · Kiểm tra lại trước khi nộp)`
- Unfilled cell marker in Excel/guide: `[CẦN BẠN ĐIỀN]`
- Visual walkthrough illustration caption: `Hình minh họa do Nobitax dựng lại — không phải giao diện chính thức`
- Visual walkthrough OTP safety note: `Bạn tự nhập trên điện thoại của mình — Nobi không bao giờ hỏi mã này`
- Sign-here box (letter): `[KÝ & GHI RÕ HỌ TÊN TẠI ĐÂY]`
- Sign-here box (self-reconciliation archive): `[KÝ & GHI RÕ HỌ TÊN — LƯU HỒ SƠ CÁ NHÂN]`

---

## 8. Cross-Cutting System & Fallback States

- **Stale legal data banner:** `Cơ sở dữ liệu hiệu lực văn bản cập nhật lần cuối ngày {date}. Nobi đang tự động đối chiếu nguồn chính thức (vbpl.vn / chinhphu.vn) để bổ sung văn bản mới nhất.`
- **Rule under review banner:** `Văn bản {docNumber} đang được đội ngũ rà soát cập nhật vào bảng tính. Mục liên quan được đánh dấu "Chưa xác nhận" — các hạng mục khác vẫn hoạt động bình thường.`
- **Honest fallback (verifier stripped too much — 0 messages charged):** `Lần này Nobi chưa xác thực được đầy đủ căn cứ pháp lý cho câu trả lời nên không gửi bản ước đoán. Lượt hỏi này không bị trừ vào gói tin nhắn của bạn — bạn thử nêu rõ năm thuế hoặc tải thêm chứng từ liên quan nhé.`
- **Out of scope (e.g., complex corporate tax / customs / litigation):** `Hiện tại Nobi chuyên sâu về thuế Hộ kinh doanh (HKD) và Thuế TNCN đa nguồn tại Việt Nam. Với nghiệp vụ {topic}, mình chỉ hỗ trợ tra cứu văn bản tham khảo và khuyên bạn trao đổi trực tiếp với kế toán trưởng hoặc Đại lý thuế chuyên ngành.`
- **Disconnected / replay recovery:** `Kết nối vừa chập chờn — Nobi đã lưu sẵn câu trả lời của bạn, đang tải lại mà không tính thêm lượt tin nhắn.`
