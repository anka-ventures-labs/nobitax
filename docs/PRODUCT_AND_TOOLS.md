# Nobitax — Product, Tools and Brand Specification (pre-build)

| | |
|---|---|
| Status | **Draft v0.2** for Round 2 plan review (Codex Astra) and for the mockup build (Claude Opus). Revises v0.1 (`468d0a69…`) against [`reviews/ASTRA_PLAN_REVIEW_R1.md`](reviews/ASTRA_PLAN_REVIEW_R1.md) and the owner's locked decisions. No application code exists yet. |
| Author | Planning & Architecture sub-agent (Claude Fable 5.2), 2026-12-13 |
| Companion | [`ARCHITECTURE_PLAN.md`](ARCHITECTURE_PLAN.md) v0.2 (systems, engines, data, models, roadmap). Its §10 holds the invariants and acceptance fixtures for P1.1–P1.6; this document describes the same contracts from the user's side and never restates them differently. |
| Copy authority | [`design/nobi-copy-pack.md`](design/nobi-copy-pack.md) **v0.4**, SHA-256 `ccc2222c1abbe7646977daeb3c5102dc8e6eac86ff1345d618daa2a8e7b29c8d` (33,560 bytes) |

**How copy is handled in this document.** Text in `code style` inside a journey step is quoted verbatim from copy pack v0.4 and must be used exactly. Where a screen needs a string the copy pack does not contain, this document writes `[COPY NEEDED: what it must say]` and never supplies the wording. A quoted string that ends in `…` is shortened here only to save space; the full string in the copy pack is the one to build. All gaps are collected in §5. The copy pack has English for the consent screen and the welcome message; every other English string is a gap, and English replies stay disabled until the English fallback exists.

Platform limits used throughout come from the Atum protocol source: chip label ≤ 40 UTF-16 units; card title ≤ 120, subtitle ≤ 240, eyebrow ≤ 40, footer ≤ 120; field label ≤ 40 and value ≤ 120; badge ≤ 24, and a badge must have text; button text ≤ 64; ≤ 6 cards, ≤ 6 fields and ≤ 3 buttons per card; 4 starter chips and 4 dynamic chips. Every v0.4 short badge and all four starter-chip glyphs pass; the tone-only badge workaround of v0.1 is deleted.

## 0. What v0.2 changes for the product

| Topic | v0.2 |
|---|---|
| Free messages | **5 starter messages** per account (owner decision 1). The four-rule snapshot, guides, upload receipts and the checklist stay free and use no message. |
| Whose taxes | **The account holder's own entities only** (owner decision 2). Several entities per account; no spouse or relative entity until v1.1. |
| What is sold, in order | `risk_audit` on its supported subset; then `filing_pack` (HKD, then PIT) after its gates; `tax_rescue` has no offer or checkout until its legal sign-off (owner decision 3). No free re-run. |
| Atum link | A match never links. The first link is an explicit choice (S1). |
| Entity switch | A button in a host picker; the conversation starts fresh for the new entity (S6). |
| Replies | Nothing Nobi writes is shown until it has been verified and saved. The user sees status pills, then the finished reply. |
| Consent | Two boxes before chat; the document box appears at the first upload; privacy rights are always reachable (S2, S2b, S14). |
| Photos | Read on Nobitax's own worker. No image goes to an AI model. Every figure read from a photo is confirmed by the user. |
| Commerce in Atum | The Bot chat never shows a price or a purchase action. Buying happens on the web and in eligible panel pages. |
| Paying for a report or filing pack | **Intake first** (copy pack v0.4). The purchase button and checkout exist only when the required items for that product are complete; until then the checklist is the action. A hold after payment is a rare safety case (S10). |
| Public business lookup | A host card lets the user confirm a business's public registration details instead of typing them. Public business records only, never a personal identity number; staged until a source is chosen (S3, §3.6). |
| Tools | 15 native tools instead of 26 (§3), followed by the app actions of §3.8. |

## 1. End-to-end user journey

### 1.1 Surfaces and routes

| Surface | What it is | Used for |
|---|---|---|
| Atum private chat | Bot API conversation: text and photos in; text, cards, buttons and chips out. **Commerce-free on every device.** | The main conversation with Nobi |
| Atum side panel | Signed launch of a Nobitax web page inside Atum | Consent, onboarding, uploads, full scorecard, files, settings; checkout only in an eligible context |
| Web companion | The same pages and the same chat executor in a browser | Email or Google users; desktop work on files; checkout |

Atum native intake (`app-intake-direct`) is **not used**: it has no multi-select and no step model. Consent and onboarding (S2–S3) are one shared signed panel page, the same page the web serves.

Routes. Names marked *locked* come from the copy pack; the others are proposals. Each locked menu path maps to exactly one signed route id.

| Page | Web path | Atum panel `route_id` | Reader variant (iOS inside Atum, no commerce) |
|---|---|---|---|
| Chat | `/chat` | — (chat is native) | — |
| Account link | `/atum/lien-ket` | — (opened from the Connect card) | same |
| Consent | `/consent` | `consent` | same |
| Onboarding | `/onboard` | `onboarding` | same |
| Upload | `/tai-lieu` *(locked)* | `vault-upload` *(locked)* | same |
| Vault, two tabs | `/kho-ho-so` *(locked)* | `kho-ho-so` | `reader-kho-ho-so` |
| Entity detail and checklist | `/kho-ho-so/chu-the/[id]` | `entity` | reader tree |
| Risk scorecard | `/rui-ro` *(locked; latest run of the active entity)* and `/rui-ro/[runId]` | `rui-ro` | `reader-rui-ro` |
| Deliverable and downloads | `/kho-ho-so/ho-so/[runId]` | `deliverable` | reader tree |
| Products and checkout | `/goi` and `/thanh-toan/[purchaseId]` | `checkout` | **not served** |
| Privacy and data | `/profile/privacy` *(locked)* | `privacy` | same; reachable in every consent state |
| Policies | `/chinh-sach/[slug]` | `policy` | `/reader/chinh-sach/[slug]` |

A launch whose **signed** route id is a reader id marks the browser session commerce-free (Moon `lib/atum/commerce-free.ts` parity). Pages in reader trees link only inside them: direct visits, detail pages and policy navigation stay in the tree. The restriction is enforced by the server, not by hiding a button.

Atum placements declared by the app: the 4 starter chips; a composer action that opens `vault-upload`; a panel menu with the four locked labels `Kho hồ sơ` · `Tải chứng từ` · `Đèn giao thông rủi ro` · `Quyền riêng tư & Dữ liệu`.

### 1.2 Screen by screen

Each step lists what the user sees, what the system does, and the states the mockups must cover.

#### S1 — Sign-in and explicit Atum link

- **Sees.** Banner title `Kết nối Nobitax với Atum`, body `Chat trực tiếp với Nobi ngay trong Atum, mở kho chứng từ và tải bộ hồ sơ Excel/PDF mà không cần đăng nhập lại.`, primary button `Tiếp tục với Atum`, secondary `Đăng nhập bằng email / Google (Web)`. Linking: `Đang kết nối tài khoản Atum của bạn...`. Failed: `Chưa kết nối được với Atum lần này. Bạn thử lại hoặc đăng nhập tạm bằng email nhé.` with `Thử kết nối lại`.
- **System.** **A match is discovery only.** When Atum reports that a member may already have a Nobitax account, the only effect is that the Connect card is offered. Nothing is linked, no vault data or entity name is shown, and no session exists. The first link happens on `/atum/lien-ket`: the user signs in to Nobitax, sees which Nobitax account is current, and **chooses** to continue with it or to sign out and use another `[COPY NEEDED: account-choice screen: "continue as {account}" / "use another account"]`. Nobitax then asks Atum for a claim, Atum redeems it and confirms the binding; only after that confirmation is the link live. A user who is already linked skips this. The Bot identity, the specialist identity and the Nobitax account are three different things and each has its own binding. No tax question is answered and no model is called at this step.
- **Later, silently.** Before every access, every delivery and every replay the server checks that the link is still current. If the link was withdrawn or re-made while a reply was being prepared, the reply is **not delivered** to Atum; it stays with the account and the user sees the Connect card again.
- **States.** Default; Connect card after a match; account choice; linking; failed with retry; already linked (skipped); link withdrawn while a reply was pending.

#### S2 — Consent before chat (baseline gate)

- **Sees.** Title `Trước khi mình bắt đầu nhé`, subtitle `Nobi giúp bạn tra cứu luật thuế, rà soát rủi ro và chuẩn bị hồ sơ — nhưng có 3 điều quan trọng bạn cần xác nhận.`; the three checkpoints of the notice body, each with its locked paragraph; then:
  - Required checkbox 1: `Tôi đã đọc Chính sách bảo mật, đồng ý với Quyền & nghĩa vụ của các bên (ghi nhận riêng), hiểu Nobitax là công cụ tra cứu & chuẩn bị hồ sơ dùng mô hình AI đặt tại máy chủ nước ngoài — không phải tư vấn pháp lý hay Đại lý thuế — và tôi tự chịu hoàn toàn trách nhiệm về việc kê khai, nộp thuế; Nobitax không chịu trách nhiệm đối với các khoản thuế hay tiền phạt phát sinh.`
  - Required checkbox 2: `Tôi xác nhận mình từ đủ 18 tuổi trở lên.`
  - Optional toggle 1, off: `Cho phép Nobi ghi nhớ hồ sơ thuế (loại hình, năm thuế, phần mềm đang dùng) để khỏi phải hỏi lại`
  - Optional toggle 2, off: `Nhận thông báo nhắc hạn nộp thuế và cập nhật nghị định/thông tư mới liên quan đến hồ sơ của bạn`
  - Primary button `Đồng ý và gặp Nobi`; links `Chính sách bảo mật` · `Quyền & nghĩa vụ` · `Giải quyết khiếu nại` · `Chính sách về giá`.
  - English variant: `Before we begin`, its subtitle, the three English paragraphs, the English checkbox and toggle labels, `I understand — meet Nobi`. All exist in v0.4.
- **System.** Nothing is pre-ticked. The button is disabled until **both** required boxes are ticked. Pressing it records `core` and `adult` (notice `2026-12-v3`) with the digest of the exact notice, controls and locale shown, and records the terms version separately. The document checkbox is **not** on this screen. A message sent in Atum before consent gets one deterministic card that opens this screen `[COPY NEEDED: pre-consent card, one line and one button]`; it costs nothing, calls no model, and a photo sent at that point is not fetched.
- **Always reachable.** A user who declines, or whose notice version expired, can still open `Quyền riêng tư & Dữ liệu`, withdraw, and file an export or erasure request.
- **States.** Untouched; one box ticked (button disabled); both ticked; saving; saved; error; declined (with the privacy link); **re-consent** when the notice version changes (same screen, previous optional choices shown as paused); English.

#### S2b — Document consent (scoped, at the first upload)

- **Sees.** A sheet on the upload page, on the first photo sent in chat, or on first vault access, with scoped checkbox 3: `Tôi đồng ý cho Nobitax lưu trữ tạm thời và trích xuất chứng từ tài chính/thuế của chính tôi bằng bộ đọc cục bộ trên máy chủ xử lý. Hệ thống chỉ gửi các con số đã được bạn xác nhận (đã lọc ẩn CCCD và số tài khoản ngân hàng) sang mô hình AI nước ngoài, không gửi ảnh gốc, và sẽ từ chối ảnh không thể che thông tin nhạy cảm an toàn.` (English label exists.) Sheet title, confirm and decline buttons `[COPY NEEDED]`.
- **System.** Records `sensitive_doc_processing` as its own grant. Required only for retrieving, uploading, parsing and using documents. **It never blocks** law questions, calculators on typed figures, the free snapshot or privacy rights. Declining returns the user to chat with everything else working.
- **Withdrawal.** From S14. It stops the next document step of any job in progress, starts the purge of original files, and a later re-grant does not restart old jobs `[COPY NEEDED: withdrawal dialog stating these consequences]`.
- **States.** Sheet unticked; ticked; granted; declined; withdrawn (upload page shows the sheet again).

#### S3 — Onboarding: create the first tax entity (3 steps, one shared signed page)

- **Step 1.** Question `Bạn muốn Nobi hỗ trợ cho hồ sơ nào của bạn trước?` with subcopy `Mỗi nguồn thu hay cơ sở kinh doanh của bạn là một hồ sơ riêng trong Kho hồ sơ — giúp tách bạch số liệu giữa lương công ty, freelance, Hộ kinh doanh và nhà cho thuê trên từng ngữ cảnh trò chuyện riêng.` Five choices with their locked labels and descriptions: `salaried`, `freelancer`, `hkd`, `rental`, `sme`. Name field with the locked placeholder. Scope note `Bản hiện tại hỗ trợ các hồ sơ thuế đứng tên chính bạn (lương, freelance, một hoặc nhiều HKD, nhà cho thuê). Tính năng quản lý hồ sơ hộ người thân sẽ mở sau khi có luồng ủy quyền riêng.` Link `+ Mình có nhiều hơn 1 hồ sơ (tạo thêm ngay sau bước này)`. **There is no owner selector**: the v0.1 "Của mình | Vợ / Chồng | Người thân" control is removed.
- **Step 2.** Question `Hồ sơ này đang giữ số liệu ở đâu?`, multi-select: `KiotViet` · `Sapo` · `MISA (eShop / AMIS / meInvoice)` · `Shopee / TikTok Shop` · `eTax Mobile / Chứng từ HR` · `Chỉ có sao kê ngân hàng` · `Ghi sổ tay / Chưa có sổ gì cả`, helper `Chưa có sổ sách gì cũng không sao cả — Nobi sẽ chỉ bạn từng bước lấy đúng file từ ngân hàng hoặc app bán hàng.`
- **Step 3.** `Mục tiêu gấp nhất cho hồ sơ này?`, single choice among the four locked options; the first carries `(Khuyên dùng)`. Submit `Tạo hồ sơ & gặp Nobi`, saving `Đang tạo hồ sơ cho bạn...`.
- **Optional public lookup (`hkd` and `sme` only; staged, §3.6).** Beside the name field the user may type a business name or a business tax code. The host shows the locked confirmation card: title `Nobi tìm thấy thông tin công khai — bạn xác nhận đúng đơn vị này không?`; fields `Tên pháp lý` · `Mã số thuế (MST)` · `Tình trạng hoạt động` · `Cơ quan thuế quản lý`; buttons `Đúng đơn vị này` · `Không phải, để mình nhập MST`. Nothing is saved until the user confirms. A confirmed result is kept as a fact from a public source with its lookup date; it never counts as evidence. If the lookup is unavailable the card is skipped and onboarding continues. A 12-digit personal identity number is refused. Not-found, several-matches, unavailable and refused-number states `[COPY NEEDED]`.
- **System.** One versioned schema, one page, served by signed panel launch in Atum and directly on the web. Submitting creates the entity under the account holder's own taxpayer record and its tax year (default: the current year), and stores the sources and goal. The goal decides Nobi's first move in S4; the sources pre-select retrieval guides in S7. Choosing "late or received a notice" leads to the late-filing guidance in chat and, where eligible, `risk_audit`; `tax_rescue` is not offered.
- **States.** Each step empty, filled and invalid; back navigation keeps answers; submit in progress; resume after an interruption; "add another entity" re-enters step 1 with a fresh form; `sme` chosen (limited-scope description visible).

#### S4 — Chat home

- **Sees.** Header pill `Đang xét: {EntityName} · {EntityTypeBadge} · Kỳ {TaxYear} ▾`. Welcome message `Chào bạn, mình là Nobi 👓 …` (or the English one). The four starter chips, exactly, with their glyphs:
  1. `Kiểm tra rủi ro phạt thuế của mình` (`shield-check`)
  2. `Tải sao kê / chứng từ để Nobi rà soát` (`upload-simple`; opens `vault-upload`)
  3. `Tính thuế 2026 & so cách tính lợi nhất` (`coins`)
  4. `Hỏi luật & thông tư thuế mới nhất` (`book-open`)
- **System.** The welcome message is deterministic and free. If step 3 of onboarding chose the risk check, Nobi's first turn begins the quick snapshot (S5). **While Nobi works, the transcript shows only the locked status pills**, each chosen by code; the reply appears once, complete, after it has been verified and saved. Text does not stream in word by word. The same saved text is what the web, the Bot chat and the specialist surface show, and what a reconnect replays.
- **States.** First visit; returning with history for the active entity; tool running (pill); stale legal data banner (S15); out of starter messages (S12); entity pill open (the account's own entities plus add).

#### S5 — Free quick risk snapshot (chip 1)

- **Sees.** Pill `Đang kiểm tra nhanh 4 rủi ro chính...`. Nobi asks only what the four snapshot rules need: revenue so far this year **across all of the user's own business activities**, whether and when the last return was filed, e-invoice status, number of income sources. Then a card with the overall status, up to four findings under their locked labels (`R01 · …`, `R03 · …`, `R05 · …`, `R11 · …`), the disclaimer `Rà soát nhanh theo thông tin bạn tự khai (chưa đối chiếu chứng từ gốc)`, and what was not checked.
- **System.** `run_risk_snapshot` (§3) evaluates R01, R03, R05 and R11 on self-declared answers. The result can be amber, red, not enough data or not applicable. It can **never** be green. With missing answers Nobi uses the locked refusal: `Mình chưa kết luận vội ở bước này vì thiếu dữ liệu quan trọng có thể làm sai hẳn mức thuế hoặc khung phạt của bạn. Cụ thể đang thiếu: {MissingList}. Bạn lấy giúp mình theo hướng dẫn 2 phút bên dưới để Nobi tính chuẩn nhé.` The status, the disclaimer and the scope are rendered by code; Nobi's words can explain but cannot change them.
- **Next step offered.** On the web and in eligible panel contexts: chips `Chạy Kiểm Tra Rủi Ro Toàn Diện ({price})` (with the compact price `190k`, which fits the 40-unit limit; `190.000đ` does not) · `Xem chi tiết khung phạt hiện hành`. **In the Bot chat: only** `Xem chi tiết khung phạt hiện hành` and the upload path; no price chip.
- **Copy gaps.** The snapshot card's title and its "not checked" line are `[COPY NEEDED]`.
- **States.** Asking; amber; red; not enough data; not applicable (`sme`).

#### S6 — Law questions, calculators and the entity prompt (chips 3 and 4)

- **Law question.** Pill `Đang kiểm tra hiệu lực văn bản pháp luật...`, then `Đang xác thực trích dẫn Điều/Khoản...`. The answer is short, ends with one next step, and cites document, article and clause in full official form. Each citation is built by the server and opens the article text with its effective dates. Status, caveats and the scope line with the as-of date are added by code.
- **Calculator.** Nobi collects the inputs in conversation, calls the calculator, and replies with a result card: the amount due or refundable, and separate lines for base tax, relief, withholding and credits, each with its legal basis. For a household business Nobi first asks whether the user has other business activities, because thresholds count the person's total. Between the two method thresholds the card shows both methods side by side with the cheaper one marked. Card titles and line labels are `[COPY NEEDED]`.
- **Every figure comes from a tool.** Amounts, rates, dates and form codes in a reply are rendered by code from the tool's record, with their label. A figure the user typed is shown back only as "you said". If Nobi's draft cannot be verified, the user gets the honest fallback (S15), not a partly edited answer.
- **Hypotheticals.** Only when the user explicitly asks for a what-if. The card carries `GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)`; Atum badge `Giả định tạm`.
- **Wrong entity.** When the user starts talking about another of their hats, the **host** shows the locked prompt (`Mình thấy bạn đang nhắc tới phần lương công ty, trong khi khung chat hiện gắn với **HKD Tiệm Cà Phê Mây**. Bạn muốn mình chuyển sang hồ sơ **Cá nhân — Lương & Freelance** (hoặc tạo hồ sơ mới) để tránh trộn số liệu nhé?`, names filled in by code from the account's own entity list) with buttons `Chuyển sang Cá nhân (Lương)` · `+ Tạo hồ sơ mới` · `Giữ nguyên HKD`. Nothing switches until a button is pressed. **After a switch the conversation is fresh for that entity**: Nobi does not carry amounts over, and "use that same amount" makes Nobi ask for it again. A short line tells the user the context changed `[COPY NEEDED: "now looking at {EntityName}; figures from the other profile are not carried over"]`.
- **States.** Answer with citations; answer naming a document under review; "not found in official sources"; calculator needs input; result; method comparison; hypothetical; entity prompt; after switching.

#### S7 — Guided retrieval and upload (chip 2)

- **Guide card.** Title `Hướng dẫn lấy chứng từ — {SoftwareName}`; subtitle `Mất khoảng 2 phút · Chọn đúng file bên dưới để Nobi đọc chính xác`; numbered steps; `File đúng trông như thế này:`; `Lưu ý tránh nhầm:`; caution `Giao diện ứng dụng có thể thay đổi sau bản cập nhật gần nhất — nếu vị trí nút khác, cứ chụp màn hình gửi Nobi chỉ tiếp nhé.`; button `Mở khung tải file lên Nobi`. The three sample playbooks of copy pack §5 (MISA, Shopee, bank) are the mockup content. The button is placed by the host whenever a guide is shown; it is not a tool.
- **Upload page.** S2b first, if not yet granted. Drop zone and file picker; accepted types and the 25 MB limit; a list of files with per-file state. Files go from the browser straight to storage. Photos can also be sent in the Atum chat (up to 10 MB each); other file types cannot, and the card says to use the upload page.
- **System.** Each file is sniffed, classified, parsed and self-checked in the background (pill `Đang kiểm tra độ đầy đủ chứng từ theo kỳ...`). **Photos and scans are read on Nobitax's own worker; no image is sent to an AI model.** Figures read from a photo wait for the user's confirmation (S8). If the reader cannot keep identity numbers apart from the figures, the photo is refused.
- **Errors, all locked.** Unsupported or corrupt: `Nobi chưa đọc được file này (hỗ trợ PDF, Excel .xlsx/.xls, CSV, hóa đơn XML, ảnh JPG/PNG tối đa 25 MB). …` Too large: `File này lớn hơn 25 MB. …` Password-protected: `File PDF này đang đặt mật khẩu …` Duplicate: `File này trùng với chứng từ bạn đã tải lên ngày {date}. …` Refused photo: `Ảnh này quá mờ hoặc bố cục phức tạp nên Nobi chưa thể che tự động số CCCD/tài khoản một cách an toàn. …`
- **States.** Guide for each source; stale-guide caution; scoped consent sheet; upload empty; uploading; processing; done; each of the five errors.

#### S8 — Evidence checklist and gap detection

- **Checklist card.** Title `Hồ sơ của bạn — Đã đủ {done}/{total} hạng mục`. Each item shows one of five statuses (full text on web and panel, short badge in Atum):
  - `Đã nhận & đối khớp` / `Đã đối khớp`
  - `Thiếu kỳ dữ liệu` / `Thiếu kỳ`
  - `Phát hiện nguồn thu chưa có chứng từ` / `Thiếu chứng từ nguồn`
  - `Ảnh hơi mờ — cần bạn xác nhận [?]` / `Cần xác nhận [?]`, with an inline input showing the candidate values
  - `Đã xác nhận không phát sinh` / `Không phát sinh`
- **Actions, all placed by the host on the checklist, none of them a model tool.** Chips `Hướng dẫn lấy file trên MISA` · `Cách tải báo cáo Shopee` · `Đánh dấu không phát sinh kỳ này`. Button `Chép mẫu tin nhắn gửi HR xin Chứng từ khấu trừ` copies the locked HR template with its slots filled by code. Inline confirm for a `[?]` value. Button `Xác nhận kỳ này không phát sinh giao dịch`.
- **Zero-activity is narrow.** The button and its chip appear **only** on an eligible empty source-period: a known source with nothing in that period and no sign of activity for it anywhere else in the evidence. It never appears for a missing certificate, a figure in dispute or an unexplained deposit. When pressed, the server checks again; if evidence arrived in between, the confirmation is refused `[COPY NEEDED: "this period now shows transactions"]`. A later upload that contradicts a confirmation cancels it and the item returns to a gap. A confirmed period is shown as the user's declaration in every report.
- **What "complete" means.** Not a percentage. Every required item for the entity, year and product, **per source and per period**, must be matched or validly declared empty; totals must reconcile; every photo-read figure must be confirmed; no unexplained deposit above the materiality limit may remain. If the same person has two shops, a gap in one keeps threshold-dependent results on hold for both `[COPY NEEDED: line naming the entity that blocks the result]`.
- **Stale buttons.** A confirm button from before an entity switch or a newer upload is refused and the card refreshes `[COPY NEEDED: refresh line]`.
- **States.** Nothing uploaded; partly complete; complete; with a `[?]` field; with an unmatched source and the HR button; zero-activity offered; zero-activity confirmed; confirmation refused; confirmation cancelled by a later upload.

#### S9 — Risk scorecard (`Đèn giao thông rủi ro`)

- **Sees.** Pill while running `Đang rà soát 14 hạng mục rủi ro thuế...`. One overall banner, then the 14 categories under their locked labels `R01 · …` to `R14 · …` (copy pack §6; identical to architecture §4.1), each with a status badge, a one-line finding, and an expandable detail: evidence used, the rule and its legal basis with effective dates, the estimated penalty range where relevant, and the next step. Banners and Atum badges:
  - `KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA` / `Chưa ghi nhận rủi ro`, with subcopy `Đã đối chiếu 14 hạng mục theo quy định hiệu lực đến {asOfDate} trên hồ sơ bạn cung cấp. Chưa kiểm tra được các tài khoản ngân hàng hoặc tiền mặt ngoài bộ chứng từ đã tải lên.`
  - `CẦN XỬ LÝ SỚM TRƯỚC HẠN` / `Cần xử lý trước hạn`
  - `CÓ NGUY CƠ PHẠT — NÊN GỠ NGAY` / `Có nguy cơ phạt`
  - `CHƯA ĐỦ CHỨNG TỪ ĐỂ KẾT LUẬN` / `Chưa đủ dữ liệu`
  - `KHÔNG ÁP DỤNG CHO HỒ SƠ NÀY` / `Không áp dụng`
- **System.** The page renders the frozen result of one run: entity, tax year, as-of date and version. A finding of rule Rnn always appears under label Rnn. Categories that do not apply are shown as not applicable, never hidden. A category without enough evidence shows what is missing and never shows green; a scorecard with such a row and no red or amber row is "not enough data" overall, not green. A rule that is switched off is not listed and not counted. Green wording exists only here, rendered by code from a completed run on complete evidence. A banner appears if the legal data is stale (S15) or if the vault changed after the run `[COPY NEEDED: evidence-changed banner]`. Scope lines for non-green results are `[COPY NEEDED]`.
- **Atum.** A summary card: short badge with text, up to three findings as fields, buttons to open the full scorecard and the calendar. No price or purchase button.
- **States.** Green; amber; red; not enough data; rows not applicable; stale; "evidence changed since this report".

#### S10 — Offer and checkout (web and eligible panel contexts only)

- **Where.** On the web, and in a panel page opened by a verified launch that is not a reader launch. **Never in the Bot chat**, in its history, chips or pushes, on any device. In a reader context the offer area shows the locked neutral card `Các báo cáo và bộ hồ sơ đã kích hoạt trên tài khoản của bạn sẽ hiển thị đầy đủ tại đây.`
- **Offer card.** Rendered by the host from the server's eligibility decision; it is not a model tool, and Nobi never states a price. Product name, price, bonus messages, tagline, the three deliverable bullets and the button from copy pack §7 (for example `Kiểm tra rủi ro ngay · 190.000đ`), plus the evidence line `Hồ sơ hiện tại: đã đủ {done}/{total} chứng từ cho {EntityName}`.
- **Eligibility.** The server decides per entity, year, method and form (§2.1). An unsupported case has no button and no checkout, with a reason `[COPY NEEDED: three reason lines: method not supported yet; classify income first; rule under review]`. `tax_rescue` has no card at all.
- **Intake first (default).** `risk_audit` and `filing_pack` can be bought only when the required items for that product, entity and tax year are complete (architecture §4.5.1). Until then the offer card has **no purchase button and no checkout exists**: it shows the evidence line and the locked gate text `Hồ sơ hiện mới đủ {X}/{Y} mục cần thiết để làm báo cáo chuẩn xác. Bạn bổ sung nốt (hoặc xác nhận mục không phát sinh) trước — khi đủ dữ liệu Nobi mới mở bước thanh toán để tránh bạn tốn phí mà chưa ra được bộ hồ sơ hoàn chỉnh.`, and its one button opens the checklist (S8). The server refuses a checkout request for an incomplete case, whatever the page shows. Message packs have no such condition. The gate text mentions payment, so it is never shown in the Bot chat or a reader context.
- **Payment sheet.** Title `Quét mã VietQR để kích hoạt ngay`; QR, amount and transfer note; `Đang chờ xác nhận thanh toán tự động (thường dưới 10 giây)...`; paid `Đã nhận thanh toán! Đang chuyển bạn sang hồ sơ của mình...`; expired `Mã QR này đã hết hạn sau 15 phút. Bạn tạo mã mới nhé — không bị trừ tiền hai lần.`; reassurance `Tự động mở hồ sơ ngay sau khi chuyển khoản · Không cần gửi ảnh chụp biên lai.`
- **System.** The payment provider's signed notification is the only thing that marks a purchase paid. Payment grants the bonus messages once, and the work starts at once, because the evidence was complete when checkout was created. **Rare safety hold after payment:** if evidence changes or proves unreadable between checkout and the start of the work, or before publishing, the purchase is held, not failed: `Phát hiện chứng từ vừa thay đổi hoặc chưa đọc được ở mục {MissingList}. Lượt tạo hồ sơ bạn đã thanh toán vẫn được giữ nguyên (chưa tính hoàn tất) cho đến khi bạn bổ sung hoặc xác nhận lại.` Nothing is lost, nothing is counted as delivered, and the work resumes by itself when the item is supplied or confirmed again. The refund rule for a held purchase the user abandons is on the pricing policy page (owner decision pending, §5.5).
- **States.** Offer ready to buy; offer waiting for intake (no purchase button); ineligible with reason; QR waiting; paid; expired; paid late (reconciled automatically); held after payment (rare); reader neutral card.

#### S11 — Deliverable: in progress and ready

- **In progress.** A progress card with the four locked stages: `1/4 · Đang kiểm tra và chuẩn hóa chứng từ` · `2/4 · Đang đối chiếu luật thuế & tính toán chi tiết` · `3/4 · Đang tạo báo cáo, bảng Excel và lịch thuế` · `4/4 · Đang hoàn tất và lưu vào Kho hồ sơ`. The user can leave; the work continues. A technical retry shows `Nobi đang tự động chạy lại một bước xử lý để kiểm tra đầy đủ số liệu — bạn không cần thao tác lại và không bị tính thêm phí.` This banner is **only** for a technical retry. A hold that needs the user (missing evidence, a confirmation, withdrawn consent) shows the checklist and the locked post-payment hold message of S10 instead.
- **Ready.** `Bộ hồ sơ của bạn đã sẵn sàng! Kiểm tra nhanh tóm tắt bên dưới hoặc tải toàn bộ file về máy.` with a button to the deliverable page. A download opens the modal: `Xác nhận trước khi tải bản nháp`; the locked body with `{asOfDate}`; checkbox `Tôi đã hiểu đây là bản nháp tham khảo và sẽ tự kiểm tra trước khi nộp.`; button `Tải bộ hồ sơ`.
- **System.** Every file carries the watermark `BẢN NHÁP THAM KHẢO — NOBITAX (Cập nhật luật đến {asOfDate} · Kiểm tra lại trước khi nộp)`. A cell left for the user is marked `[CẦN BẠN ĐIỀN]` and is only ever administrative (a name, an address, a date of signature), never a number a tax total depends on. Before publishing, the system checks consent, that the evidence has not changed, and that no blocking law change arrived; the finished files are checked for citation validity. Each download is recorded with the confirmation. The deliverable is frozen; the page says so when the vault or the law has changed since.
- **States.** Held after payment (rare); queued; each stage; technical retry; needs operator attention `[COPY NEEDED: "we are checking this run; nothing is charged again"]`; ready; modal unticked and ticked; downloaded; superseded by newer law.

#### S12 — Messages, packs and follow-up

- **Starter allowance.** `5 lượt hỏi khởi đầu miễn phí`. One is used per Nobi reply to something the user typed. Cards produced by code, uploads, button presses, replays and fallback replies use none.
- **Follow-up.** After a deliverable, chips offer questions about it. Nobi answers from the frozen findings of that run.
- **Out of messages (web and eligible panel).** The composer is replaced by an unlock card with heading `Bạn đã dùng hết 5 lượt hỏi khởi đầu — chọn gói để tiếp tục cùng Nobi nhé`, offering `msg_pack_unlock_mini` at `70.000đ` with `Mở khóa trò chuyện cùng Nobi · Không ảnh hưởng ưu đãi lần đầu cho gói 40 tin`, and a link to all packs.
- **Out of messages (Bot chat).** No price and no pack. A neutral line and a button that opens the vault page `[COPY NEEDED: commerce-free line for the Bot chat when starter messages are used up]`.
- **Pack list.** `msg_pack_s` with badge `-53% Lần đầu`, struck price `150.000đ` and final `70.000đ` for a first purchase, or `150.000đ` afterwards. `Nobi Đồng Hành 30 Ngày (200 tin nhắn)` at `350.000đ` with `~1.750đ/lượt hỏi · Nhắc hạn thuế, rà hóa đơn và hỏi Nobi suốt tháng`.
- **Connection drop.** `Kết nối vừa chập chờn — Nobi đã lưu sẵn câu trả lời của bạn, đang tải lại mà không tính thêm lượt tin nhắn.` The replayed reply is byte-for-byte the saved one.
- **States.** Balance indicator normal, low and zero; unlock card; Bot neutral variant; pack list first-time and repeat; pass active with days left; pass expired.

#### S13 — Vault and entities (`/kho-ho-so`)

- **Tab 1** `Bộ hồ sơ & báo cáo`: saved risk audits and filing packs, newest first, each with entity, tax year, date and status. Empty: `Chưa có báo cáo hay bộ hồ sơ nào. Khi bạn chạy Kiểm Tra Rủi Ro hoặc tạo Bộ Hồ Sơ Khai Thuế, mọi bản lưu và file tải về sẽ nằm gọn ở đây.`
- **Tab 2** `Chủ thể thuế`: the account holder's own entities with type badge and current risk badge, and `+ Thêm chủ thể thuế`. Empty: `Bạn chưa tạo chủ thể thuế nào. Bấm "+ Thêm chủ thể thuế" để tách riêng từng cửa hàng hoặc nguồn thu nhé.` An entity opens its checklist, documents and runs. No owner column: every entity is the user's own.
- **States.** Empty tabs; one entity; several entities (for example salary, two HKD, a rental); an `sme` entity with its limited-scope note.

#### S14 — Privacy and data (`/profile/privacy`, `Quyền riêng tư & Dữ liệu`)

Reachable from the panel menu and the consent screen in **every** consent state.

- **Section 1, consent.** `Phiên bản thông báo: {version} · Đã xác nhận ngày {date}`; toggles `Ghi nhớ hồ sơ thuế (Memory)` and `Nhắc hạn & cập nhật luật`; paused badge `Đang tạm dừng — cần xác nhận bản cập nhật`; helper `Tắt ghi nhớ sẽ chặn ngay mọi thao tác lưu thông tin mới; các ghi chú cũ chỉ xóa khi bạn bấm Xóa dữ liệu bên dưới.` A control to withdraw the document consent `[COPY NEEDED: label]`.
- **Section 2, vault retention.** Pill `Tự động xóa file sao kê / hóa đơn gốc sau 30 ngày` with options `Xóa ngay sau khi tải hồ sơ` · `30 ngày` · `90 ngày`; button `Xóa ngay toàn bộ chứng từ gốc đã tải lên`; dialog `Xóa toàn bộ file chứng từ gốc?` with its locked body, `Xóa ngay file gốc` · `Giữ lại`.
- **Section 3, rights.** `Yêu cầu xuất toàn bộ dữ liệu của tôi (.zip)` and `Yêu cầu xóa vĩnh viễn dữ liệu & tài khoản`, each with its locked explanatory line; dialog `Gửi yêu cầu xóa vĩnh viễn dữ liệu?` with its locked body, `Gửi yêu cầu xóa` · `Hủy`. **Five** request statuses: `Đã tiếp nhận` · `Đã xác minh` · `Đang xử lý` · `Hoàn tất` · `Cần kiểm tra thêm`.
- **System: three different outcomes.**
  1. *Purging original files* removes the files, anything temporary made from them, the text read from them and any figure not already inside a saved report. Figures inside a saved report stay, as the dialog says.
  2. *Derived data expires*: each kind of data kept after a purge has a stated purpose and an end date (architecture §5.5).
  3. *Full erasure* is a tracked request. It is answered within the legal deadline, and it shows `Hoàn tất` only when every store has been swept and checked; if a sweep stalls or something remains, it shows `Cần kiểm tra thêm`. Minimal payment receipts are kept separately under accounting rules, as the dialog says, and nothing else.
- **States.** Defaults; toggles on; paused; each retention option; both dialogs; document consent withdrawn; a request at each of the five statuses.

#### S15 — Cross-cutting states

| State | Copy | Behaviour |
|---|---|---|
| Stale legal data | `Cơ sở dữ liệu hiệu lực văn bản cập nhật lần cuối ngày {date}. Nobi đang tự động đối chiếu nguồn chính thức (vbpl.vn / chinhphu.vn) để bổ sung văn bản mới nhất.` | Banner on chat, scorecard and deliverable pages. Green verdicts are withheld while it shows. |
| A rule is under review | `Văn bản {docNumber} đang được đội ngũ rà soát cập nhật vào bảng tính. Mục liên quan được đánh dấu "Chưa xác nhận" — các hạng mục khác vẫn hoạt động bình thường.` | The affected line shows as unconfirmed; products that need it are not offered. |
| Honest fallback | `Lần này Nobi chưa xác thực được đầy đủ căn cứ pháp lý cho câu trả lời nên không gửi bản ước đoán. Lượt hỏi này không bị trừ vào gói tin nhắn của bạn — bạn thử nêu rõ năm thuế hoặc tải thêm chứng từ liên quan nhé.` | The **only** outcome when a reply cannot be verified, including when a draft contains a promise or guarantee. No message is used. It never contains a verdict, and never a "no risk found" sentence. English version `[COPY NEEDED]`. |
| Out of scope | `Hiện tại Nobi chuyên sâu về thuế Hộ kinh doanh (HKD) và Thuế TNCN đa nguồn tại Việt Nam. Với nghiệp vụ {topic}, mình chỉ hỗ trợ tra cứu văn bản tham khảo và khuyên bạn trao đổi trực tiếp với kế toán trưởng hoặc Đại lý thuế chuyên ngành.` | No model-written tax advice outside the corpus. |
| Replay after a dropped connection | Locked string in S12 | The saved reply is shown; no message is used. |
| Unsupported file | Locked strings in S7 | The file is rejected; nothing is stored. |
| Refusal to guess | Locked string in S5 | Used whenever evidence is insufficient for a verdict. |
| Link no longer current | Connect card (S1) | A pending reply is not delivered to Atum. |

## 2. Product catalog and paid deliverables

### 2.1 Catalog and staged rollout

| SKU | Name (locked) | Price | Messages | Kind | Rollout (owner decision 3) |
|---|---|---|---|---|---|
| `risk_audit` | Kiểm Tra Rủi Ro Thuế Toàn Diện | 190.000đ | +20 | Anchor (durable work) | **First.** Supported subset below. Public sale after gate AG-3. |
| `filing_pack` | Bộ Hồ Sơ Khai & Quyết Toán Thuế | 390.000đ | +30 | Anchor | **Staged.** HKD variant, then PIT variant, each after the P1.5 fixtures pass and counsel clears filing drafts (AG-4). Until then `not_yet_sold`. |
| `tax_rescue` | Hồ Sơ Gỡ Rối & Giải Trình Thuế | 590.000đ | +50 | Anchor (flagship) | In the schema with **`sellable = false`**: no offer card, no purchase intent, no checkout, until the phase 9 legal sign-off (AG-5). |
| `msg_pack_unlock_mini` | Gói mở khóa 20 tin nhắn | 70.000đ | 20 | Pack, offered only at the unlock gate | Sold |
| `msg_pack_s` | Gói 40 tin nhắn | 70.000đ first time, then 150.000đ | 40 | Pack | Sold |
| `monthly_pass` | Nobi Đồng Hành 30 Ngày (200 tin nhắn) | 350.000đ | 200, valid 30 days | Pass | Sold |

Relation to Moon: packs are exactly twice Moon's; the starter allowance is Moon's `message_pack` gate mode (5). Checked arithmetic in the copy: 150.000 → 70.000 is 53%; 350.000 ÷ 200 is 1.750đ.

**Who can buy what. Decided by the server** at offer, at checkout and again when the work is admitted (architecture §4.5.2, fixture F1.5-08). An ineligible case has no checkout. Eligibility has two parts: the table below (entity, method and form), and **intake completeness** for that product, entity and tax year (`evidence_incomplete` until it passes; fixture F1.5-09). Checkout exists only when both hold.

| Entity | `risk_audit` | `filing_pack` | `tax_rescue` |
|---|---|---|---|
| `hkd`, at or below the exemption threshold on **person-year** revenue | Yes | HKD variant: S1a ledger and the annual revenue notice | No |
| `hkd`, percentage method | Yes | HKD variant: S2a ledger and the quarterly return | No |
| `hkd`, **profit method** (chosen, or mandatory for the band) | Yes | **No**: needs ledgers S2b–S2e, which v1 does not produce (`unsupported_method`) | No |
| `salaried` | Yes | PIT variant | No |
| `freelancer`, income classified as salary-type | Yes | PIT variant | No |
| `freelancer`, income classified as business income | Yes | No: directed to create an `hkd` entity (`needs_business_entity`) | No |
| `freelancer`, not yet classified | Yes (classification is itself finding R14) | No (`needs_classification`) | No |
| `rental` | Yes (the rules that apply) | Not in v1 | No |
| `sme` | No | No | No |

A product is also unavailable for a tax year in which a rule row it needs is under review (`rule_under_review`).

**Message rules.**

- One message is used per Nobi reply to something the user typed. Cards produced by code, uploads, button presses, replays after a dropped connection and fallback replies use none.
- Each turn **reserves** one message at admission and consumes it only when a verified reply is saved. A fallback releases it.
- Order of use: the 5 starter messages, then the pass (it expires), then pack and bonus messages (they do not expire).
- First-time price for `msg_pack_s`: Moon's rule. A purchase made at the unlock gate does not use up the first-time offer; a paid `monthly_pass` does. If the eligibility lookup fails, the user gets the lower price.
- Anchor purchases are per entity and tax year. A deliverable is a snapshot and does not update.
- Bonus messages are granted **once** per purchase, at payment, whatever happens to the work afterwards (hold, retry, duplicate payment notice).
- **There is no free re-run** of `risk_audit` (owner decision 3). The v0.1 proposal is withdrawn.

### 2.2 `risk_audit` — what the buyer gets

| Promised (locked bullet) | Delivered as | Contents |
|---|---|---|
| `Báo cáo Đèn Giao Thông (14 hạng mục rủi ro HKD & TNCN 2026)` | Scorecard page (S9), frozen, plus a PDF | Overall banner and subcopy; the 14 rows under their locked `R01`–`R14` labels with status, finding, evidence used, legal basis with effective dates; a "what was not checked" section; the user's declarations (for example empty periods); version and as-of date |
| `Ước tính khung phạt hành chính hiện hành & tiền chậm nộp 0,03%/ngày (nếu có)` | A section of the report and a sheet in the workbook | Per late or missing obligation: days late, penalty band, interest to the report date. Marked as an estimate by code. Omitted when nothing is late. |
| `Kế hoạch xử lý gọn trong 30 ngày + Lịch thuế cá nhân (.ics)` | A section of the report, a `.ics` file | Ordered steps, most urgent first, each with a date, the retrieval guide or form it needs, and what "done" looks like. The calendar holds the entity's filing and payment dates for the next 12 months with weekend and holiday shifts applied. |
| `Tặng kèm 20 tin nhắn hỏi sâu cùng Nobi` | Balance | Available on payment, once |

Files: `Bao_cao_rui_ro_{entity}_{year}.pdf`, `Bang_uoc_tinh_phat_{entity}_{year}.xlsx` (only when there is something to estimate), `Lich_thue_{entity}_{year}.ics`.

In Atum: the summary card (S9) and a ready message, neither with a price. Follow-up: chips to ask about the most severe findings; Nobi answers from the frozen run.

What the model writes: the plain-language explanation of each finding and the wording of the plan. What code produces: every status, label, number, date, citation, caveat, scope line and the order of steps.

### 2.3 `filing_pack` — what the buyer gets (staged)

**HKD variant** (eligible `hkd` rows of §2.1 only):

| Promised (locked bullet) | Delivered as | Contents |
|---|---|---|
| `Sổ doanh thu S1a/S2a-HKD (Excel có công thức, TT 152/2025) hoặc Bảng tổng hợp TNCN đa nguồn` | `So_doanh_thu_{S1a or S2a}_{entity}_{year}.xlsx` | The ledger in the prescribed layout, filled from the reconciled entries, with working formulas for period and year totals. S1a at or below the exemption threshold; S2a for the percentage method. The pack is never sold when the method needs another ledger. |
| `So sánh cách tính lợi nhất (% doanh thu vs 15% lợi nhuận / tối ưu miễn thuế & hoàn thuế)` | A sheet in the workbook and a page in the PDF | Both methods computed on the same **person-year** figures; separate lines for base tax, relief, platform withholding to offset or reclaim, and amount due; the break-even profit; the lock-in and the heavier bookkeeping the profit method brings. The 2026–27 relief on business PIT appears under PIT only, when the eligibility facts are met. A relief or rule under review is shown as unconfirmed, and the pack is not offered while a row it needs is under review. |
| `Bản nháp tờ khai đúng mẫu hiện hành + Hướng dẫn điền từng ô trên eTax Mobile / HTKK` | `Ban_nhap_to_khai_{form}_{period}.pdf` and `Huong_dan_dien_{form}.pdf` | The draft return in the form the active rule row names for the revenue band and period, and a guide that maps each box to the screen where it is entered. Every tax figure is filled. `[CẦN BẠN ĐIỀN]` marks administrative fields only. |
| `Tặng kèm 30 tin nhắn hỏi đáp cùng Nobi` | Balance | Once |

**PIT variant** (`salaried`, and `freelancer` classified as salary-type):

| Promised | Delivered as | Contents |
|---|---|---|
| `… hoặc Bảng tổng hợp TNCN đa nguồn` | `Tong_hop_TNCN_{entity}_{year}.xlsx` | One row per payer and month: income, insurance, tax withheld, certificate received. Totals with formulas. A payer without a certificate holds the run; it is never filled with zero. |
| `… tối ưu miễn thuế & hoàn thuế` | A sheet and a PDF page | Whether the user must finalize, may authorize the employer, or need not; deductions that apply with their caps and the documents each needs; the resulting refund or amount due, as separate lines. |
| `Bản nháp tờ khai đúng mẫu hiện hành + Hướng dẫn điền từng ô …` | Draft PDF and guide PDF | As above, for the annual finalization return and its dependent schedule. |

Not in v1: an import file for HTKK or eTax. No XML is produced and no XML button is built.

`filing_pack` cannot be bought while any required item is missing (S10, intake first). If evidence changes after payment, the purchase is **held**, not failed and not counted as delivered. Unknown values are never estimated into a return. The finished files are checked for citation validity before they are published.

### 2.4 `tax_rescue` — designed now, not sellable

The three locked bullets (calculation workbook, supplementary-return route with a checklist of mitigating circumstances, draft explanation letter from fixed reviewed templates) stay as the design target. Nothing of this product is reachable by a user before AG-5: `sellable = false` means the server returns no offer, creates no purchase intent and serves no checkout for it. The copy pack still describes it as "previewed / unlocked in Phase 2"; that note conflicts with the owner's decision and is listed in §5.

A user who is late or has received a notice is helped today by the `late-filing-and-rescue` skill in chat (what is most urgent, ranges not promises, when to see a licensed professional) and, where eligible, by `risk_audit`.

### 2.5 Message products

| SKU | What the user sees | After purchase |
|---|---|---|
| `msg_pack_unlock_mini` | Only on the unlock card when the balance is zero (web and eligible panel) | 20 messages; the composer returns; first-time offer on the 40 pack is untouched |
| `msg_pack_s` | Pack list, with or without the first-time badge | 40 messages |
| `monthly_pass` | Pack list | 200 messages for 30 days from payment. The subcopy mentions deadline reminders: buying the pass does not switch them on; the user decides with toggle 2 (`deadline_alerts`). It mentions invoice review: that is the `check_invoice` tool, available in any message. |

None of these is shown, priced or linked in the Bot chat.

## 3. Nobi's tools and compiled skills

v0.1 had 25 domain tools plus `load_skill`: 26 callable schemas. v0.2 had **16**, following Astra R1's simplification table exactly. Since 2026-12-22 there are **15**: `propose_declared_fact` never saved anything and is replaced by the app action `record_declared_fact` (§3.8).

| Change | Callable count |
|---|---|
| `open_upload_panel`, `draft_hr_request`, `propose_entity_switch` and `get_offers` become deterministic host actions | 26 → 22 |
| `confirm_blurry_field` and `mark_zero_activity` become checklist actions; one typed declaration proposal stays (`propose_declared_fact`) | 22 → 20 |
| `lookup_external_legal` becomes a controlled fallback inside `search_legal_corpus`; `get_legal_article` and `check_legal_validity` merge into `lookup_legal_provision` with a tagged mode | 20 → 18 |
| `compare_hkd_methods` becomes a mode of `calc_hkd_tax`; `get_risk_scorecard` becomes an optional expansion of `get_deliverable_status` | 18 → 16 |

The 15, sorted by name as they appear in the prompt: `calc_hkd_tax`, `calc_late_penalty`, `calc_pit_finalization`, `calc_rental_tax`, `calc_salary_pit`, `check_invoice`, `get_deliverable_status`, `get_evidence_checklist`, `get_reconciliation`, `get_retrieval_guide`, `get_tax_calendar`, `load_skill`, `lookup_legal_provision`, `run_risk_snapshot`, `search_legal_corpus`.

There is no generic dispatcher. The native list is fixed per released build and always comes first, so the prompt prefix stays byte-stable (architecture §6.2). The app actions after it depend on the surface (§3.8).

### 3.1 Rules common to every tool

1. **Tools return typed claims; the model never computes and never writes a figure.** Every amount, rate, date, count, form code and citation in a reply is a claim issued by a tool in that turn and rendered by code (architecture §6.3). What the user typed is echoed only as the user's statement.
2. **The server sets the scope.** No tool accepts an entity, taxpayer or account id. Handles a tool does accept (`document_ref`, `run_ref`) are resolved inside the scope `(account, taxpayer, entity, tax period, revision)`; a handle from another entity answers `not_found`.
3. **Native tools never write.** A change goes through an app action (§3.8). Saving a fact commits only when the user presses the button, and the server revalidates at that moment.
4. **Tools never do these things:** take payment, show a price, start a paid run, switch entity, open a panel, confirm a `[?]` value, declare an empty period, download a file, change consent, erase data. Those are host actions or page buttons (§3.6).
5. **Schemas are stable and sorted by name.**

Common result envelope (type notation is specification, not source):

```ts
type ToolResult<T> = {
  status: "ok" | "needs_input" | "insufficient_evidence" | "uncertain"
        | "not_found" | "wrong_entity" | "error";
  data?: T;
  missing?: MissingItem[];          // why it is not "ok"
  as_of: string;                    // YYYY-MM-DD, Vietnam civil date
  version_set: string;              // the one set pinned at admission
  claims: Claim[];                  // the only facts and citations the writer may use this turn
  card?: { kind: string; ref: string };  // deterministic card shown with the reply
  hypothetical?: true;              // only when the user asked for a what-if
  trace_id: string;
};
type Money = number;                // integer VND; rates are rationals { num, den, basis }
type Claim = {                      // full definition: architecture §6.3
  claim_id: string; field: string;
  role: "input" | "hypothetical" | "rule" | "result";
  period: { tax_year: number; part?: string };
  polarity: "due" | "refund" | "credit" | "neutral";
  operator: "=" | ">" | "≥" | "<" | "≤" | "range";
  value: unknown; units: string; qualifiers: string[];
  citation?: CitationRef; required: boolean; group?: string;
};
type CitationRef = {
  citation_id: string;              // minted by the server, never by the model
  act_id: string;                   // canonical act id resolved by the validity library
  article?: string; clause?: string; point?: string;   // suffixes preserved ("4a", "a1")
  tier: 1 | 2 | 3;                  // statute | official guidance | secondary lookup
  document_status: string;          // upstream value kept verbatim: in force, ended, forthcoming,
                                    // not_issued, not_yet, conflict, ambiguous, absent, superseded, partial
  provision_status: string;         // verified, amended, repealed, unverified, absent
  authority: "supports" | "held" | "historical_only";
  on: string;                       // the date or tax period the status was evaluated for
  data_as_of: string;               // freshness of the source behind the verdict
  successor?: string; url: string;
};
type MissingItem = {
  key: string; kind: "document" | "period" | "source" | "declared_fact" | "blurry_field" | "sibling_entity";
  detail: string; guide_id?: string;
};
```

Meaning of each status for the writer:

| Status | Nobi must |
|---|---|
| `ok` | Answer from the claims |
| `needs_input` | Ask for the items in `missing`, one clear question |
| `insufficient_evidence` | Decline to conclude, using the locked refusal message with `{MissingList}`, and offer the guide |
| `uncertain` | Give the part that is confirmed and name the document under review |
| `not_found` | Say it was not found in official sources; invent nothing |
| `wrong_entity` | Say nothing about figures; the host shows the entity prompt (S6) |
| `error` | Say the step failed and what the user can do; no partial figures |

A claim whose citation has `authority: "held"` cannot support a figure or a verdict; the tool returns `uncertain` or `not_found` instead of `ok`. `historical_only` may be used only for the period the provision governed.

Status pills, chosen by code: `Đang kiểm tra hiệu lực văn bản pháp luật...` → legal tools; `Đang đối chiếu sao kê ngân hàng & báo cáo sàn...` → `get_reconciliation`; `Đang kiểm tra nhanh 4 rủi ro chính...` → `run_risk_snapshot`; `Đang rà soát 14 hạng mục rủi ro thuế...` → the paid risk run; `Đang kiểm tra độ đầy đủ chứng từ theo kỳ...` → `get_evidence_checklist`; `Đang xác thực trích dẫn Điều/Khoản...` → the private verification step after the writer.

### 3.2 Legal tools (2)

**`search_legal_corpus`** — find the articles that answer a question, valid for a given period.

```ts
input:  { query: string; period: { tax_year: number } | { on: string }; tiers?: (1 | 2)[]; limit?: number /* ≤ 8 */ }
output: { hits: { citation_id: string; title: string; article: string; clause?: string;
                  excerpt: string; effective: [string, string | null];
                  applies_to_periods: [string, string | null]; tier: 1 | 2 }[];
          external?: { citation_id: string; title: string; summary: string; url: string; tier: 3 }[] }
```
UI: validity pill; citations in the reply open the article. **Controlled external fallback:** only when the corpus has no hit **and** the query contains a well-formed document number. The server then sends the third-party index (GIDocs) **only that normalized number**, never the user's words. `external` results are tier 3: Nobi may say a document was found in a secondary source and is not yet verified, must not present it as authority, and no figure may rest on it. Failure: no hit and no fallback → `not_found`.

**`lookup_legal_provision`** — one tool, two tagged modes.

```ts
input:  { mode: "text"; doc: string; article: string; clause?: string; point?: string; on: string }
      | { mode: "status"; docs: string[] /* 1–10 */; on: string }
output: { mode: "text"; citation_id: string; text: string; effective: [string, string | null];
          amended_by?: string[] }
      | { mode: "status"; results: { citation_id: string; successors: string[]; partial: boolean }[] }
```
`doc` is resolved by the server to a canonical act; if one number maps to several acts the tool returns `needs_input` with the candidates' titles. UI: article sheet (`text`), validity pill (`status`). Failure: document or provision absent → `not_found`; a made-up number ends here. An absent, conflicting, ambiguous, not-yet-effective or repealed provision is reported as such with `authority: "held"`, never as in force. An empty match is never reported as verified.

### 3.3 Calculators (6)

All take an explicit period, read rows from the pinned version set, and return each line as a claim with its citation. None reads the clock. None accepts an implicit value: a missing input is `needs_input`.

```ts
type CalcLine = { claim_id: string; kind: "base" | "relief" | "withholding" | "credit" | "due" | "refund";
                  state: "final" | "unconfirmed" };
```

**`calc_salary_pit`** — monthly or annual tax on salary, gross to net.

```ts
input:  { tax_year: number; month?: number; gross: Money; region: 1 | 2 | 3 | 4; dependents: number;
          insurance_base?: Money; other_deductions?: { kind: string; amount: Money }[] }
output: { insurance: CalcLine[]; deductions: CalcLine[]; taxable_income: CalcLine;
          bracket_lines: CalcLine[]; tax: CalcLine; net: CalcLine }
```

**`calc_pit_finalization`** — annual finalization across several income sources.

```ts
input:  { tax_year: number;
          sources: { payer_ref: string; kind: "contract_salary" | "casual" | "foreign";
                     income: Money; insurance: Money; tax_withheld: Money; months: number }[];
          dependents: { months: number }[];
          claims?: { kind: "medical" | "education" | "pension" | "charity"; amount: Money }[] }
output: { duty: "must_self_finalize" | "may_authorize_employer" | "not_required"; duty_reasons: string[];
          lines: CalcLine[]; balance: CalcLine /* due or refund, polarity explicit */;
          form: string; deadline: string }
```

**`calc_hkd_tax`** — VAT and PIT for a household business, **computed on the person's year**, with a comparison mode.

```ts
input:  { mode: "compute" | "compare"; tax_year: number; period: "Q1" | "Q2" | "Q3" | "Q4" | "year";
          method?: "percentage" | "profit";          // required for "compute"
          source: "vault" | "stated";
          lines?: { activity: string /* rate class */; revenue: Money; expenses?: Money }[];   // "stated" only
          other_business_activity?: "none_declared" | "included";                            // "stated" only, required
          resident?: boolean;                        // needed for the relief line
          platform_withheld?: { vat: Money; pit: Money } }
output: { band: string; method_allowed: boolean;
          vat: CalcLine[]; pit: CalcLine[] /* base, relief, withholding, due as separate lines */;
          form: string; deadline: string;
          compare?: { percentage: CalcLine[]; profit: CalcLine[]; cheaper: "percentage" | "profit" | "equal";
                      difference: CalcLine; break_even_profit: CalcLine; conditions: string[] } }
```
With `source: "vault"` the server builds the lines from the **person-year ledger** across all of the taxpayer's own business entities; an incomplete sibling entity returns `needs_input` with a `sibling_entity` item. With `source: "stated"` the user's figures are `input` claims, the result is qualified `self_declared`, and the tool refuses (`needs_input`) until the user has said whether other business activities exist. There is no single "prior revenue" argument. The relief line exists only under PIT, only when the eligibility facts are present, and never under VAT. `expenses` has no default.

**`calc_rental_tax`** — tax on rental income.

```ts
input:  { tax_year: number; contracts: { annual_rent: Money; months: number }[] }
output: { total_rent: CalcLine; vat: CalcLine[]; pit: CalcLine[]; form: string; deadline: string }
```

**`calc_late_penalty`** — late-filing band and late-payment interest.

```ts
input:  { obligation: string /* form or return id */; due_date: string; filed_date?: string;
          tax_amount?: Money; paid_date?: string; as_of: string }
output: { days_late: CalcLine; band: CalcLine | null /* range, qualifier "estimate" */;
          interest: CalcLine | null; past_threshold_days: boolean; notes: string[] }
```

**`get_tax_calendar`** — the entity's obligations and dates.

```ts
input:  { from: string; to: string }
output: { items: { obligation: string; form?: string; period: string; due: CalcLine; shifted_from?: string;
                   status: "upcoming" | "due_soon" | "overdue" | "done_declared" }[] }
```

UI for all calculators: a result card with the lines and the legal basis; the comparison card for `mode: "compare"`. Failure: missing input → `needs_input`; a row under review → the affected line is `unconfirmed` and the result `uncertain`; a method not allowed for the band → `ok` with `method_allowed: false` and the reason; a salary question asked while an `hkd` entity is active (or the reverse) → `wrong_entity`. A what-if on stated assumptions sets `hypothetical` and the card carries the locked badge.

### 3.4 Evidence and document tools (5)

All of them need the scoped document consent; without it they return `needs_input` with the consent sheet as the next step, and read nothing.

**`get_evidence_checklist`** — completeness cells and gaps for the active entity and year.

```ts
input:  { sku?: "risk_audit" | "filing_pack" }
output: { complete: boolean; done: number; total: number;
          cells: { cell_ref: string; obligation: string; source: string; period: string;
                   state: "matched" | "missing_period" | "unmatched_source" | "needs_confirmation" | "zero_declared";
                   zero_eligible: boolean; detail: string; guide_id?: string }[];
          blockers: { kind: "unreconciled_totals" | "unclassified_inflow" | "pending_parse"
                          | "rule_under_review" | "sibling_entity"; detail: string }[] }
```
UI: checklist card (S8). `complete` is true only when every condition of architecture §4.5.1 holds; it is not `done == total`. Failure: nothing uploaded → `ok` with zero done; Nobi offers the guides.

**`get_retrieval_guide`** — step-by-step instructions to export one file from one app.

```ts
input:  { source: "misa" | "kiotviet" | "sapo" | "shopee" | "tiktok_shop" | "etax_mobile" | "bank" | "hr";
          bank?: string; goal: string }
output: { guide_id: string; title_source: string; steps: string[]; expected_file: string;
          avoid: string; verified_at: string; app_version: string; stale: boolean }
```
UI: guide card (S7); the host adds the upload button. Failure: no verified guide for that source → `not_found`; Nobi says so and offers the bank-statement route.

**`get_reconciliation`** — books against bank against platform.

```ts
input:  { period: string }
output: { totals: CalcLine[] /* books, bank inflows, platform */;
          unbooked_inflows: CalcLine; booked_not_seen: CalcLine; platform_vs_books: CalcLine;
          excluded: CalcLine[] /* internal transfers, loans, platform payouts */;
          unclassified: CalcLine; material: boolean }
```
UI: reconciliation card with three lists, opening the entries in the vault. Counterparties appear to the model as classes and ordinals, never names. Failure: one of the three sources absent → `insufficient_evidence` naming it.

**`check_invoice`** — check one uploaded e-invoice file.

```ts
input:  { document_ref: string }
output: { checks: { key: "structure" | "seller_tax_code_format" | "totals_arithmetic" | "vat_rate_vs_class"
                       | "date_in_period" | "duplicate";
                    result: "pass" | "fail" | "not_checked"; detail?: string }[] }
```
UI: a check list card. It does not query the tax authority and says so. Failure: not an invoice XML → `error`; a reference from another entity → `not_found`.

### 3.5 Risk, deliverable and skill tools (3)

**`run_risk_snapshot`** — the free four-rule check on what the user has said.

```ts
input:  { answers: { business_revenue_ytd_all_activities?: Money; last_return_filed?: string;
                     einvoice_registered?: boolean; income_sources?: number; crossed_threshold_on?: string } }
output: { basis: "self_declared"; overall: "yellow" | "red" | "insufficient_evidence" | "not_applicable";
          findings: { rule: "R01" | "R03" | "R05" | "R11";
                      severity: "yellow" | "red" | "insufficient_evidence" | "not_applicable";
                      claim_ids: string[]; next_step: string }[];
          not_checked: string[] }
```
UI: snapshot card (S5) with the locked disclaimer. `green` is not in its type. Failure: missing answers → `needs_input`; `sme` entity → `not_applicable`.

**`get_deliverable_status`** — where a paid purchase stands, what it contains, and optionally its scorecard.

```ts
input:  { run_ref?: string; expand?: "scorecard" }
output: { sku: string;
          state: "held_for_evidence" | "queued" | "running" | "retrying" | "needs_operator" | "ready" | "failed";
          stage?: "prepare" | "interpret" | "render" | "publish";
          hold?: { reason: "evidence_incomplete" | "needs_confirmation" | "legal_under_review" | "consent_withdrawn";
                   missing: MissingItem[] };
          files?: { name: string; kind: "pdf" | "xlsx" | "docx" | "ics" }[];
          scorecard?: { as_of: string; overall: "green" | "yellow" | "red" | "insufficient_evidence";
                        categories: { id: string /* R01–R14 */; severity: "green" | "yellow" | "red"
                                          | "insufficient_evidence" | "not_applicable";
                                      claim_ids: string[]; next_step?: string }[];
                        not_checked: string[]; declarations: string[]; evidence_changed_since: boolean } }
```
UI: progress, hold or ready card; with `expand: "scorecard"` the scorecard page or the Atum summary card. Nobi never says a deliverable is ready, paid or sent unless this tool says so, and never states a price. Nobi may explain a finding but cannot change its severity or its label. Failure: no purchase → `not_found`; Nobi offers the free snapshot and says the full check is on the scorecard page (no price in chat).

**`load_skill`** — fetch the body of one compiled skill.

```ts
input:  { name: string }
output: { name: string; body: string }
```
The skill index is part of the fixed prompt prefix; bodies arrive as tool results so the prefix never changes.

### 3.6 Deterministic host actions (not callable by the model)

| Action | Trigger | What the host does |
|---|---|---|
| Open the upload panel | A guide card is shown, the checklist has a gap, or the user taps the composer action | Adds the button `Mở khung tải file lên Nobi` (route `vault-upload`); shows the scoped consent sheet first if needed |
| HR request template | A checklist cell is an unmatched payer source | Button `Chép mẫu tin nhắn gửi HR xin Chứng từ khấu trừ` copies the locked template with slots filled by code |
| Entity switch | The hint or a `wrong_entity` result says the user means another hat, or the user opens the pill | Shows the locked prompt with candidates from the account's own entity list in an authenticated picker; on a button press calls `switch_active_entity` and starts a fresh context |
| Offers | After a snapshot, when gaps are resolved, when messages run out, or when the user asks to buy; **only on the web and in eligible panel contexts** | Renders the offer card from the server's eligibility and price decision; in a reader context renders the locked neutral card; in the Bot chat renders nothing commercial |
| Confirm a `[?]` field | The user edits or accepts a candidate on the checklist | `confirm_blurry_field` after revalidating scope and evidence revision |
| Declare an empty period | The user presses `Xác nhận kỳ này không phát sinh giao dịch` on a cell with `zero_eligible: true` | `declare_zero_activity`, revalidated at press, idempotent, invalidated by a later conflicting upload |
| Public business lookup (staged) | The user types a business name or business tax code on the entity form (S3, S13) | `lookup_public_business_tax_id` sends that one value to the selected public registry source, shows the locked confirmation card, and saves the result only on `Đúng đơn vị này`, as a declared fact with source "public lookup" and its date. A 12-digit personal identity number is refused before any request leaves; nothing from the vault is sent. The form action itself is not callable by the model; in chat the app action `lookup_business_mst` (§3.8) runs the same lookup behind the same flag. Ships only when a lawful source is selected (architecture §4.3, R-20). |

Every button carries the scope key and the evidence revision it was rendered for. A stale button is refused and the card refreshes.

### 3.7 Compiled skills

Skills are Markdown files compiled at build time (Moon's `scripts/build-skills.mjs`). **A skill holds procedure and judgement, never a number, rate, threshold, date or article reference.** Those come from tools. The 12 short procedures are indexed in the prompt; non-discretionary boundaries (no guarantee, no filing for the user, no credentials, no price in chat) live in the fixed core, not in a skill.

| Skill | Use when | Tools it directs | Source grafted (MIT) | Key rules |
|---|---|---|---|---|
| `hkd-thresholds-and-methods` | Revenue bands, which taxes apply, method choice | `calc_hkd_tax` (both modes), `search_legal_corpus` | `skill-ho-kinh-doanh`: `tinh-thue-hkd`, shared rules file | Ask about other business activities and residence before computing; state the method's lock-in and ledger duties with any comparison |
| `hkd-filing-and-forms` | Which return, when, how to enter it | `get_tax_calendar`, `lookup_legal_provision`, `get_retrieval_guide` | `khai-bao-thue-hkd`, `lich-thue-hkd` | Take the form from the tool; never describe a screen not in a verified guide |
| `hkd-books-and-reconciliation` | Ledgers, matching bank and platform to books | `get_reconciliation`, `get_evidence_checklist` | `ghi-so-hkd`, `doi-soat-doanh-thu` | Unclassified entries are asked about, never counted as revenue and never ignored |
| `e-invoice` | Obligation, registration, checking an invoice | `check_invoice`, `calc_late_penalty`, legal tools | `hoa-don-dien-tu-hkd`, `kiem-tra-hoa-don` | A consistent file is not proof of registration |
| `pit-salary-and-deductions` | Salary tax, dependents, deductions, a household that pays staff | `calc_salary_pit`, legal tools | `tncn`: overview reference; `thue-nhan-vien-hkd` | Use the rules of the tax year asked about, not today's |
| `pit-finalization` | Must I finalize, refunds, several payers | `calc_pit_finalization`, `get_evidence_checklist` | `tncn`: finalization reference | Decide the duty first, then compute; a missing certificate is a gap, not zero |
| `platform-sellers-and-creators` | Marketplaces, affiliates, content income | `calc_hkd_tax`, `record_declared_fact` (app action), legal tools | `tncn`: sellers and creators reference | Label guidance from official letters as guidance; classify income before anything else |
| `rental-income` | Rent | `calc_rental_tax`, `get_tax_calendar` | `cho-thue-nha` | — |
| `late-filing-and-rescue` | Missed deadlines, notices, self-correction | `calc_late_penalty`, legal tools | `xu-ly-cham-nop-phat` | Lead with the single most urgent action; ranges not promises; suggest a licensed professional for an inspection or a long delay; never mention a rescue product |
| `document-retrieval-coach` | The user does not have or cannot find a file | `get_retrieval_guide`, `get_evidence_checklist` | Original | One file at a time; start with whatever the user already has; an empty period is declared by the user's own button, never suggested for a missing certificate |
| `risk-explainer` | Explaining a snapshot or scorecard | `run_risk_snapshot`, `get_deliverable_status` with `expand` | Original | Never upgrade or downgrade a severity; say what was not checked |
| `nobi-boundaries` | Requests to guarantee, to file on the user's behalf, to hide income, or for a password | none | `skill-ho-kinh-doanh` shared principles | Decline plainly; offer what Nobi can do; never ask for or use credentials; never answer a guarantee request with reassurance |

The voice (pronouns `mình` / `Nobi` and `bạn`, one clear next step, no legalese) and the never-say list live in the fixed core prompt, so they apply to every turn.

### 3.8 App actions and self-guidance

One registry, `src/lib/nobi/capabilities.ts`, lists the app's screens and everything Nobi may do in chat. The prompt, tools, buttons, execution and confirmation all read the same filtered view of it, so they cannot disagree. Bot, panel and reader surfaces are always commerce-free: packages and top-ups are absent there, not just refused. A shared room gets guidance only, with no actions.

| Policy | Actions | What happens |
|---|---|---|
| Runs at once | `request_document_upload`; `lookup_business_mst` (only while `NOBITAX_PUBLIC_MST_LOOKUP_ENABLED` is on; current data is a fixture and is shown as test data) | Shows an upload button, or a server-written result card |
| Runs at once, opt-out only | `turn_off_long_term_memory`, `turn_off_deadline_reminders` | Runs only when the user's own words in this message ask for it. Quotes, questions and negations do not count |
| Needs the user's button | `record_declared_fact`, `request_data_export` | Saves a proposal. The change happens on Confirm, after the server rechecks the account, consent, active profile and stored value |
| Opens a page | `turn_on_*`, `request_data_deletion`, `switch_tax_profile`, `add_tax_profile`, `manage_atum_link`, `purchase_package`, `top_up_messages` | A button to the page. Nobi never gives consent, deletes, switches profile or pays for the user |

- **Confirmation.** On the web, `POST /api/chat/actions` takes `{ confirmationId, decision }` from the same session. In the Atum bot the button sends `Xác nhận <code>` or `Hủy <code>`; it is handled before any model call and the code never enters a prompt. A proposal works once, for one account, profile and session or chat. Relinking, a newer proposal, expiry or five wrong codes retire it. A bare "đồng ý" is an ordinary message.
- **Tax codes.** The model sees a masked number. `lookup_business_mst` reads the 10-digit code from the user's own message on the server.
- **Honest replies.** Before a reply is stored, the server-truth guard removes sentences that claim an action no receipt supports. Results are written by the server in their own card.
- **To add an action,** add it to the registry with claim patterns, then extend `tests/app-capabilities-and-actions.test.ts`.

## 4. UI, UX and brand bridge for the mockup build

### 4.1 Principles

1. Moon-level calm: white cards on warm paper, generous space, **one filled button per screen**.
2. Nobitax differs from Moon in hue only where the brand asks for it. Structure, spacing, type and card anatomy follow Moon. Copy pack v0.4 asks for the chat screen to match Moon exactly: layout, composer, the `+` menu and the liquid-glass treatment.
3. Status is never carried by colour alone: every traffic-light state has an icon and a text label.
4. Numbers are the content. Amounts use tabular figures, Vietnamese grouping (`1.250.000đ`), and are never truncated.
5. No character art. The only brand figure is the geometric round-glasses emblem.

### 4.2 Colour tokens

| Token | Hex | Role |
|---|---|---|
| `paper` | `#FBF8F0` | Page ground (light) |
| `card` | `#FFFFFF` | Cards, sheets, inputs |
| `cream` | `#FFFDF7` | Composer fill, text on navy |
| `hairline` | `#E8E2D3` | Decorative dividers and card edges only (1.22:1 on paper; never the only boundary of a control) |
| `ink` | `#20232B` | Primary text |
| `ink-2` | `#4A5060` | Secondary text |
| `ink-3` | `#667085` | Tertiary text, input borders |
| `navy` | `#26386B` | Brand, headings, links on tints, secondary buttons |
| `navy-deep` | `#16224A` | Label on sunflower; dark chat ground family |
| `navy-hi` | `#3A4F8F` | Links, focus ring (light) |
| `sun` | `#F6C445` | Primary button fill, panel ground, highlights. **Never text.** |
| `sun-soft` | `#FFF3C4` | Soft highlight, the `[?]` status fill |
| `sun-deep` | `#8A5A00` | Text on `sun-soft` and on paper when a yellow accent must be text |
| `sun-dark` | `#FFD666` | Accent and primary fill in dark mode |
| `ok-text` / `ok-tint` / `ok-solid` | `#1B6B3A` / `#E3F4E8` / `#1F7A43` | Green status |
| `warn-text` / `warn-tint` / `warn-solid` / `warn-icon` | `#7A4F00` / `#FFF0CC` / `#F2B01E` / `#B87400` | Amber status |
| `risk-text` / `risk-tint` / `risk-solid` | `#A32020` / `#FDE7E4` / `#B3261E` | Red status |
| `dark-chat` | `#141E3C` | Chat ground (dark) |
| `dark-card` | `#1E2A52` | Cards (dark) |
| `dark-ink` / `dark-ink-2` | `#F4EFE2` / `#C3C9DA` | Text (dark) |
| `dark-ok` / `dark-warn` / `dark-risk` | `#7FD8A0` / `#FFD666` / `#FF9E94` | Status text on `dark-card` |

### 4.3 Contrast pairs (computed, WCAG 2.x relative luminance)

All text pairs meet 4.5:1. Pairs under 4.5 are listed at the end as forbidden or non-text.

| Use | Foreground / background | Ratio |
|---|---|---|
| Body text on page | `ink` / `paper` | 14.80 |
| Body text on card | `ink` / `card` | 15.71 |
| Secondary text | `ink-2` / `paper`, `card` | 7.59, 8.05 |
| Tertiary text | `ink-3` / `paper`, `card` | 4.69, 4.97 |
| Brand text | `navy` / `paper`, `card`, `cream` | 10.64, 11.29, 11.10 |
| Link | `navy-hi` / `paper`, `card` | 7.34, 7.79 |
| **Primary button** | `navy-deep` / `sun` | 9.47 |
| Primary button, alt label | `ink` / `sun`; `navy` / `sun` | 9.65, 6.93 |
| Secondary button | `card` / `navy`; `cream` / `navy` | 11.29, 11.10 |
| Hover on secondary | `card` / `navy-hi` | 7.79 |
| Highlight text | `sun-deep` / `paper`, `card`, `sun-soft` | 5.58, 5.93, 5.33 |
| Text on soft highlight | `navy-deep` / `sun-soft`; `ink-2` / `sun-soft` | 13.86, 7.24 |
| Composer | `ink` / `cream` | 15.44 |
| Green badge (tint) | `ok-text` / `ok-tint` | 5.72 |
| Green badge (solid) | `card` / `ok-solid` | 5.35 |
| Amber badge (tint) | `warn-text` / `warn-tint` | 6.31 |
| Amber badge (solid) | `ink` / `warn-solid` | 8.23 |
| Red badge (tint) | `risk-text` / `risk-tint` | 6.37 |
| Red badge (solid) | `card` / `risk-solid` | 6.54 |
| Body text inside a status tint | `ink` / `ok-tint`, `warn-tint`, `risk-tint` | 13.74, 13.91, 13.26 |
| Dark: text on chat | `dark-ink` / `dark-chat`; `dark-ink-2` / `dark-chat` | 14.28, 9.91 |
| Dark: text on card | `dark-ink` / `dark-card`; `dark-ink-2` / `dark-card` | 12.13, 8.41 |
| Dark: primary button | `navy-deep` / `sun-dark` | 11.06 |
| Dark: accent text | `sun-dark` / `dark-chat`; `sun` / `dark-chat` | 11.76, 10.07 |
| Dark: status text on card | `dark-ok`, `dark-warn`, `dark-risk` / `dark-card` | 8.11, 9.99, 7.01 |

Non-text graphics (3:1 needed): `ok-solid` on paper 5.04; `risk-solid` on paper 6.16; `warn-icon` on paper 3.57; focus ring `navy-hi` on paper 7.34 and `sun` on `dark-chat` 10.07.

Forbidden: `sun` as text on paper (1.53); white on `sun` (1.63); `warn-solid` as an icon or text on paper (1.80; use `warn-icon` or `warn-text`); `ink-3` on `sun-soft` (4.47).

### 4.4 The three grounds

| Ground | Light | Dark | Pattern |
|---|---|---|---|
| Web and panel pages | `paper` with `card` surfaces | `dark-chat` with `dark-card` | None; flat |
| Atum chat | `paper` | `dark-chat` | Faint round-glasses lattice: `navy` strokes in light, `cream` in dark |
| Atum side panel base | `sun` | `sun` | Round-glasses lattice in `cream` strokes. Deliberately different from the chat ground, as Moon's orange panel differs from its navy chat. |

Look-pack tokens for the Atum submission (format in Moon's `docs/atum-look-pack/`): composer fill `cream`, composer ink `ink`, composer action `navy`. The platform measures contrast on the worst pixel, pattern included. At Moon's stroke treatment (opacity 0.85 × 0.30), computed worst cases: light chat `#C5C7CE` against `navy-deep` 9.30; dark chat `#50576C` against `dark-ink` 6.26; panel `#F8D372` against `navy-deep` 10.69. All pass with margin; the pattern can be drawn stronger if it reads too faint, down to 4.5.

### 4.5 Traffic-light badges

| State | Full banner (web, panel) | Atum badge text | Tint badge | Solid badge | Icon (Atum glyph) | Atum card tone |
|---|---|---|---|---|---|---|
| Green | `KHÔNG GHI NHẬN RỦI RO TRONG PHẠM VI KIỂM TRA` | `Chưa ghi nhận rủi ro` | `ok-text` on `ok-tint` | `card` on `ok-solid` | `check-circle` | `positive` |
| Amber | `CẦN XỬ LÝ SỚM TRƯỚC HẠN` | `Cần xử lý trước hạn` | `warn-text` on `warn-tint` | `ink` on `warn-solid` | `warning` | `warning` |
| Red | `CÓ NGUY CƠ PHẠT — NÊN GỠ NGAY` | `Có nguy cơ phạt` | `risk-text` on `risk-tint` | `card` on `risk-solid` | `warning-circle` | `critical` |
| Not enough evidence | `CHƯA ĐỦ CHỨNG TỪ ĐỂ KẾT LUẬN` | `Chưa đủ dữ liệu` | `ink-2` on `paper` with `ink-3` outline | — | `info` | `neutral` |
| Not applicable | `KHÔNG ÁP DỤNG CHO HỒ SƠ NÀY` | `Không áp dụng` | `ink-3` on `paper` | — | — | `neutral` |
| Hypothetical | `GIẢ ĐỊNH TẠM — CHƯA ĐỦ CHỨNG TỪ (không thay thế kết quả kiểm tra rủi ro)` | `Giả định tạm` | `navy` on `sun-soft`, dashed `navy` outline | — | `lightbulb` | `neutral` |
| `[?]` needs confirmation | `Ảnh hơi mờ — cần bạn xác nhận [?]` | `Cần xác nhận [?]` | `sun-deep` on `sun-soft` | — | `question` | `warning` |

The overall scorecard banner uses the solid style; category rows use the tint style. The full locked strings are set in capitals as written. **An Atum card badge always carries its short text**: every short label above, and the five checklist labels in S8, fit the badge limit. The tone-only badge of v0.1 is removed, and the protocol rejects a badge without text in any case. Badges are rendered by code from the engine's record; the model never chooses one.

### 4.6 The glasses motif

- **Emblem.** Two equal circles joined by a short bridge, with short temple strokes. Stroke weight constant. Navy on paper, cream on navy, navy-deep on sunflower. The existing `assets/icon.svg` is the starting point.
- **Where it appears.** App icon; the avatar next to Nobi's messages; the loader (the two lenses fill in turn); empty states (the emblem above one line of text); the lattice pattern on the chat and panel grounds.
- **Where it does not.** No eyes, face, hair, body, clothing or expression. No pairing with a blue round figure, bells, pockets or any manga reference. Never inside a status badge. Never used to mean "search" or "view".
- **Emoji.** The welcome message contains 👓 as locked copy. It is not the emblem and is not used elsewhere in the interface.

### 4.7 Typography

| Role | Face | Size / line height | Weight |
|---|---|---|---|
| Display (page titles, report titles, the consent title) | Literata | 28 / 36 | 600 |
| Heading | Literata | 22 / 30 | 600 |
| Card title | Be Vietnam Pro | 17 / 24 | 600 |
| Body | Be Vietnam Pro | 16 / 26 | 400 |
| Secondary | Be Vietnam Pro | 14 / 22 | 400 |
| Caption, legal basis | Be Vietnam Pro | 13 / 20 | 400 |
| Button | Be Vietnam Pro | 16 / 24 | 600 |
| Amounts | Be Vietnam Pro, tabular figures | as context | 600 for totals |
| Status badge | Be Vietnam Pro, capitals as locked, letter spacing +2% | 12 / 16 | 700 |

Vietnamese diacritics stack two marks high: no line height under 1.5 for body, no clipping in capitals. Minimum touch target 44 px. Body never under 16 px on mobile. Both faces load with the Vietnamese subset, as Moon's layout does.

### 4.8 Component anatomy

| Component | Notes |
|---|---|
| Entity pill | Header, single line, truncates the name before the type and year; opens the entity list |
| Message bubble | Nobi: card surface with the emblem avatar. The reply appears **complete, once**; there is no word-by-word streaming. User: `sun-soft` (light), `navy-hi` (dark). Citations as inline chips that open the article sheet. Amounts inside a reply are code-rendered with their label |
| Status pill | One line, loader emblem, the locked text; the only thing visible while Nobi works; replaced by the finished reply |
| Result card | Lines for base tax, relief, withholding and credits, then the amount due or refundable in tabular figures; legal basis as caption; code-rendered status, caveats and scope line last |
| Method comparison card | Two columns, cheaper one marked with a tint and a label; conditions below |
| Guide card | Numbered steps, file preview block, callout with `warn-tint`, one button |
| Checklist card | Progress title, rows per source and period with a text badge and detail line, inline confirm for `[?]`, the zero-activity button only on eligible rows |
| Scorecard | Overall solid banner, subcopy, 14 rows under their locked `R01`–`R14` labels, expandable detail |
| Offer card | Name, price, bonus line, tagline, three bullets, the evidence line, one button. While intake is incomplete there is no purchase button: the locked intake-gate text and one button to the checklist. **Web and eligible panel contexts only**; reader contexts show the neutral card; the Bot chat shows no offer |
| Payment sheet | QR centred, amount and note with copy buttons, status pill, reassurance |
| Public lookup card | Locked title, four labelled fields, two buttons; web and panel pages; saved only on confirmation |
| Confirmation modal | Title, body, checkbox, button disabled until ticked |
| Banner | Full width, `sun-soft` fill for information, `warn-tint` for stale data |
| Article sheet | Document number, title, effective dates, article text, link to the official source |

### 4.9 Mockup gallery: screens and states to build

Surfaces: **W** web light (mobile and desktop widths), **A** Atum chat (light and dark), **P** Atum side panel. Use locked copy wherever it exists and a visible `[COPY NEEDED]` marker elsewhere.

| # | Screen | Surfaces | States |
|---|---|---|---|
| M01 | Sign-in and Atum link | W, P | default; Connect card after a match (no account data visible); account choice; linking; failed; link withdrawn while a reply was pending |
| M02 | Consent (baseline) | W, P | untouched; one box ticked; ready; saving; declined with privacy link; English; re-consent with paused toggles |
| M03 | Onboarding step 1 | W, P | empty; type chosen with name; scope note visible; `sme` chosen. **No owner selector** |
| M04 | Onboarding step 2 | W, P | empty; several chosen; "no books" chosen |
| M05 | Onboarding step 3 | W, P | recommended option; submitting |
| M06 | Chat home | W, A | welcome with 4 starter chips and glyphs; returning user; entity pill open (own entities only); starter-message counter |
| M07 | Chat, law answer | W, A | pill running, no partial text; finished answer with citations and code-rendered scope line; document under review; not found; article sheet open |
| M08 | Chat, calculator | W, A | needs input (asks about other business activities); result card with separate base, relief, withholding and due lines; method comparison; hypothetical badge |
| M09 | Chat, entity prompt | W, A | locked prompt with three buttons; after switching: fresh context line, earlier figures absent |
| M10 | Quick snapshot | W, A | questions; amber card; red card; not-enough-data card; refusal with missing list; locked disclaimer; web chips with compact price, Bot chips without price |
| M11 | Guide card | W, A | one marketplace; one accounting app; one bank; stale note |
| M12 | Upload page | W, P | scoped consent sheet; empty; uploading; processing; done; unsupported; too large; password-protected; duplicate; refused photo |
| M13 | Checklist card and entity page | W, A, P | none uploaded; partly complete; complete; `[?]` inline confirm; unmatched source with HR button; zero-activity offered; confirmed; refused on revalidation; cancelled by a later upload; blocked by a sibling entity |
| M14 | Reconciliation card | W, A | matched; mismatches in three lists |
| M15 | Scorecard page | W, P | green; amber; red; not enough data overall; rows not applicable; stale banner; evidence changed |
| M16 | Scorecard summary card | A | amber; red; green; not enough data. Text badges; no price or purchase button |
| M17 | Offer card | W, P | `risk_audit` eligible; with incomplete evidence (checklist primary); ineligible with reason; `filing_pack` variants as staged; reader neutral card. **No `tax_rescue` card. No Atum chat variant.** |
| M18 | Payment sheet | W, P | waiting; paid; expired |
| M19 | Intake gate and post-payment hold | W, P | offer card waiting for intake (locked gate text, no purchase button, button to the checklist); the rare post-payment hold with the checklist. Neither string appears in the Bot chat or a reader context |
| M20 | Deliverable progress | W, A | held after payment; queued; four locked stages; technical retry banner; needs operator attention |
| M21 | Deliverable page | W, P | `risk_audit` ready; `filing_pack` HKD ready; `filing_pack` PIT ready; superseded by newer law |
| M22 | Confirmation modal | W, P | unticked; ticked |
| M23 | Report (first page of the PDF as HTML) | W | risk report; filing guide |
| M24 | Out of messages | W, P, A | unlock card with the 5-starter heading; pack list first-time and repeat; pass active. Atum chat: commerce-free neutral variant only |
| M25 | Vault | W, P | tab 1 empty and filled; tab 2 empty and with several of the user's own entities. No owner column |
| M26 | Privacy and data | W, P | defaults; toggles on; paused; retention options; both locked dialogs; document consent withdrawn; a request at each of the **five** statuses; reachable with consent declined |
| M27 | Policy page | W, P | one page; reader variant |
| M28 | System states | W, A | stale legal banner; rule under review; replay recovery; honest fallback (never with a verdict); out of scope; link no longer current |
| M29 | Brand sheet | — | tokens, contrast table, emblem construction, pattern tiles for the three grounds, badge set |
| M30 | Document consent sheet | W, P, A | scoped checkbox unticked; ticked; granted; declined; photo in chat before the grant (card, photo not fetched) |

## 5. Gaps and conflicts for the copy authority, counsel and the owner

Nothing below was resolved by inventing copy.

### 5.1 Closed by copy pack v0.4 (no action)

Short Atum badges for every status; valid chip glyphs; the snapshot and paid-audit pills as separate strings; no internal library name and no decree number in pills or chips; `R01`–`R14` labels identical to the architecture plan; the four deliverable stage labels; ready and retry banners; upload errors for password-protected, duplicate and refused files; both deletion dialogs; five request statuses; empty states; the HR template; the rule-under-review banner; the honest fallback and out-of-scope lines (Vietnamese); the reader neutral card; English consent controls; the self-only scope note; the 5-starter heading; the generic form wording in `filing_pack`; the unfilled-cell marker and the draft watermark. Added by v0.4: the intake-first gate line, the post-payment hold line, the public lookup card (title, fields, buttons), and the stronger responsibility wording in checkpoint 2 and required checkbox 1.

### 5.2 Still needed from the copy authority

Items 1–5 block mockups; the rest block build or activation.

| # | Item | Detail |
|---|---|---|
| 1 | Account-choice screen and Connect card (S1) | "Continue as {account}" / "use another account"; the card shown after a match and when a link is no longer current |
| 2 | Pre-consent card, document-consent sheet chrome, withdrawal dialog (S2, S2b, S14) | One line and one button for a message before consent; the sheet's title and buttons; the label of the "withdraw document consent" control; a dialog that states what withdrawal does |
| 3 | Entity-switch context line and stale-button refresh (S6, S8) | "Now looking at {EntityName}; figures from the other profile are not carried over"; the line shown when an old button is refused |
| 4 | Snapshot card title and "not checked" line; scope lines for amber, red and not-enough-data results; evidence-changed banner (S5, S9) | Rendered by code on every path, so they must exist as locked strings |
| 5 | Calculator card title and line labels (S6) | Base tax, relief, withholding and credits, amount due, amount refundable; the question about other business activities |
| 6 | **English honest fallback** and the rest of English | Required before English replies are enabled: a failed English reply must end in an English no-charge fallback. Most screens other than consent and the welcome message still have no English |
| 7 | Commerce-free Bot line when starter messages run out (S12) | No price, no pack name; one button to the vault page |
| 8 | Ineligible-offer reasons (S10) | Method not supported yet; classify income first; rule under review |
| 9 | Zero-activity refusal and sibling-entity blocker lines (S8) | "This period now shows transactions"; the line naming the entity that blocks a threshold-dependent result |
| 10 | Needs-operator-attention line on a deliverable (S11); reminder messages; failed-job recovery | Reminders are needed before `deadline_alerts` can send anything |
| 11 | Retrieval guides beyond the three samples | Steps verified on actual app versions before each guide is offered |
| 12 | Public lookup card states (S3) | Not found; several matches; source unavailable; a personal identity number typed (refused, with the reason) |
| 13 | Commerce-free variants of the intake-gate and post-payment hold lines (S8, S11) | Both locked lines mention payment, so neither is shown in the Bot chat or a reader context; a neutral line is needed there (items ready out of items required, and what to add) |

### 5.3 Conflicts and observations in copy pack v0.4

The plan follows the owner's decisions and the review where they differ from a note in the copy pack; the locked strings themselves are used unchanged.

| # | Location in the copy pack | Observation | Handling in the plan |
|---|---|---|---|
| 1 | §7, `tax_rescue` heading note "previewed / unlocked in Phase 2" | Conflicts with owner decision 3: not sellable, no checkout or purchase intent, until the phase 9 legal sign-off | No `tax_rescue` card is built or shown. Copy authority to correct the note. |
| 2 | §2, subtitle "có 3 điều quan trọng bạn cần xác nhận" / "confirm 3 things" | The screen now has two required boxes; the third control is asked later at the first upload. The three "things" are the notice's three checkpoints | Used as written. Copy authority to confirm the count reads correctly beside two boxes. |
| 3 | §2, raw-purge dialog "sẽ bị xóa vĩnh viễn ngay lập tức"; checkpoint 3 "xóa ngay file gốc" | Deletion is issued at once, but Storage sweeps and provider backups complete later | The policy page states the backup window. Counsel and copy authority to confirm the dialog is not an over-promise. |
| 4 | §2, erasure line and dialog: only minimal payment receipts are kept | The plan therefore deletes consent receipts with the account and keeps only a digest in the request record | Counsel to confirm. If receipts must be retained as evidence, the copy must change first. |
| 5 | §6 label `R04 · … (0,03%/ngày)`; §7 bullets with `0,03%/ngày`, `15% lợi nhuận`, `TT 152/2025`, `S1a/S2a-HKD` | Legal figures and instrument names fixed in copy | A copy-constant lint holds any rule promotion that would make a locked string false, until the copy is updated. |
| 6 | §4 chip `Chạy Kiểm Tra Rủi Ro Toàn Diện ({price})` | Fits 40 units only with the compact price (`190k`, 37 units); `190.000đ` gives 41 | Compact price in the chip; full price on the offer card. The chip never appears in the Bot chat. |
| 7 | §7 `monthly_pass` subcopy "Nhắc hạn thuế…" | Reads as if the pass includes reminders | Reminders stay behind toggle 2; the pass does not switch them on. |
| 8 | §3 step 3 option "Mới nhận thông báo thuế hoặc lỡ trễ hạn, cần gỡ rối" | The matching product is not sellable | The option leads to late-filing guidance in chat and, where eligible, `risk_audit`. |
| 9 | §5 bank guide "hệ thống sẽ tự che số tài khoản trước khi phân tích" | True for structured exports parsed on the worker; for photos the mechanism is refusal when masking is unsafe | Consistent with scoped checkbox 3; no change requested. |
| 10 | §4, the card labelled `lookup_public_business_tax_id` | Written like a callable tool; the approved inventory is 16 tools | Built as a host action (§3.6), not a native tool. Since 2026-12-22 the app action `lookup_business_mst` (§3.8) offers the same gated lookup in chat. |
| 11 | §4, same card: "public company/HKD names only, never private CCCD" | A household business's tax code can be its owner's personal identity number (to verify at corpus build; the plan does not certify it). A lookup by that number would send a personal identifier to an outside registry | 12-digit numbers are refused before any request; household lookups are by name; no owner identity number is stored from a result. The source and its terms of use are not chosen (architecture R-20). |
| 12 | §2, checkpoint 2 and required checkbox 1: "tự chịu hoàn toàn trách nhiệm … Nobitax không chịu trách nhiệm" | A blanket exclusion of liability in a consumer contract may be limited by consumer-protection law. The notice text changed while its version stayed `2026-12-v3` | Used verbatim. Counsel question 9 (§5.4). No receipt exists yet, so no re-consent is needed now; after the first real receipt, any text change needs a new notice version. |
| 13 | Version note: "Moon-exact chat layout/composer/`+` menu/liquid-glass parity" | The note has no section and no strings | Recorded in §4.1 principle 2. The reference is Moon's own chat screen, as a pattern until the graft is confirmed (§5.5 item 2). |
| 14 | §4 intake-gate line beside §7 offer buttons | Checkout opens only when the data is complete, for every anchor product | A server precondition of checkout (architecture §4.5.2, fixture F1.5-09), not only a hidden button. |

### 5.4 For counsel (engineering gates, not legal conclusions)

| # | Question | Gate |
|---|---|---|
| 1 | Tax Administration Law Art. 40(5): how this operator and each service (individualized guidance, paid audit, filing drafts, explanation letters) are classified | AG-3, AG-4, AG-5 |
| 2 | Domestic-storage applicability and the cross-border assessment for documents stored and processed in Singapore and for model calls abroad | AG-1 |
| 3 | Rights deadlines and exceptions as implemented (2 working days; 20 and 30 days) | AG-1 |
| 4 | Retention values marked *proposed*; statutory period for payment receipts; whether consent receipts must outlive erasure | AG-1 |
| 5 | Whether withdrawal of the document consent must purge originals automatically (plan default: yes) | AG-1 |
| 6 | The wording of scoped checkbox 3 against the mechanism (local reading, confirmed figures only, refusal) | AG-1 |
| 7 | The authority flow for a spouse's or relative's entity | v1.1 |
| 8 | Trademark and IP clearance for "Nobitax", "Nobi" and the glasses-and-palette mark in Vietnam | AG-6 |
| 9 | Whether the liability exclusion in checkpoint 2 and required checkbox 1 is permitted and enforceable in a consumer standard-form contract, and whether it needs separate prominence | AG-3 |
| 10 | Lawful source, terms of use and personal-data status of public business and household registration lookups | Before the lookup ships |

### 5.5 For the owner

| # | Decision | Needed by |
|---|---|---|
| 1 | Refund rule for the rare purchase held after payment and then abandoned, and what happens to bonus messages already used | Before the first charge (AG-3) |
| 2 | Written confirmation that Moon source may be grafted across organisations; until then Moon is pattern-only | Before phase 1 code that copies Moon |
| 3 | A qualified reviewer for the signed rule manifest | AG-2 |
| 4 | Repository owner and hosting stack, both provisional | Before the repository is created |