"use client";

import Image from "next/image";
import Link from "next/link";
import { useState, type MouseEvent, type ReactNode } from "react";
import { PRODUCT_CATALOG } from "@/lib/commerce/catalog";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { GlassesMark } from "../GlassesMark";
import { Icon } from "../Icon";
import { POLICY_PAGES } from "../policies";

/* ─────────────────────────── content ─────────────────────────── */

const NAV_LINKS = [
  { href: "#tinh-nang", label: "Tính năng" },
  { href: "#goi-dich-vu", label: "Gói dịch vụ" },
  { href: "#bao-mat", label: "Bảo mật" },
] as const;

interface SampleQa {
  key: string;
  tab: string;
  question: string;
  answer: ReactNode;
  cites: readonly string[];
}

/**
 * Hero proof. Every figure and article below is taken from the 2026 rule tables in
 * `@nobitax/tax-engine` (`rules-2026.ts`) — keep them in sync if those rows change.
 */
const SAMPLE_QA: readonly SampleQa[] = [
  {
    key: "hkd",
    tab: "Hộ kinh doanh",
    question: "Mình bán hàng online, doanh thu cả năm 2026 dự kiến khoảng 850 triệu. Có phải nộp thuế không?",
    answer: (
      <>
        <p>
          Doanh thu năm 2026 của bạn <strong>dưới ngưỡng 1 tỷ đồng</strong>, nên hộ, cá nhân kinh doanh thuộc diện
          không phải nộp thuế GTGT và thuế TNCN.
        </p>
        <p>
          Bạn vẫn nên ghi sổ doanh thu đều đặn. Nếu doanh thu thực tế vượt 1 tỷ, nghĩa vụ kê khai và hóa đơn điện tử
          sẽ thay đổi — Nobi sẽ nhắc bạn.
        </p>
      </>
    ),
    cites: ["Luật 109/2025/QH15 · Điều 7", "NĐ 141/2026 · Điều 1", "Luật 48/2024/QH15 · Điều 12.2"],
  },
  {
    key: "luong",
    tab: "Làm công ăn lương",
    question: "Lương mình 20 triệu/tháng, nuôi 1 con nhỏ. Mình có phải đóng thuế TNCN không?",
    answer: (
      <>
        <p>
          Sau khi trừ bảo hiểm bắt buộc (khoảng 2,1 triệu), giảm trừ bản thân <strong>15,5 triệu</strong> và người
          phụ thuộc <strong>6,2 triệu</strong>, thu nhập tính thuế của bạn bằng 0.
        </p>
        <p>Bạn chưa phải nộp thuế TNCN từ tiền lương ở mức này.</p>
      </>
    ),
    cites: ["Luật 109/2025/QH15 · Điều 10", "Luật 109/2025/QH15 · Điều 9"],
  },
  {
    key: "thue-nha",
    tab: "Cho thuê nhà",
    question: "Mình cho thuê căn hộ 15 triệu/tháng. Năm 2026 có phải kê khai thuế không?",
    answer: (
      <>
        <p>
          Doanh thu cho thuê cả năm là <strong>180 triệu</strong>, dưới ngưỡng 1 tỷ đồng/năm, nên bạn không phải nộp
          thuế GTGT và thuế TNCN cho khoản này.
        </p>
        <p>Bạn nhớ lưu hợp đồng thuê và chứng từ nhận tiền để đối chiếu khi cần nhé.</p>
      </>
    ),
    cites: ["Luật 109/2025/QH15 · Điều 7.4", "Luật 48/2024/QH15 · Điều 12.2"],
  },
];

const PROFILES = [
  {
    icon: "store",
    title: "Hộ kinh doanh (HKD)",
    body: "Ngưỡng 1 tỷ, chọn cách tính theo % doanh thu hay theo thu nhập, sổ S1a/S2a-HKD và hóa đơn điện tử.",
  },
  {
    icon: "briefcase",
    title: "Người làm công ăn lương",
    body: "Giảm trừ gia cảnh, người phụ thuộc, quyết toán cuối năm và khoản được hoàn thuế.",
  },
  {
    icon: "laptop",
    title: "Freelancer · làm tự do",
    body: "Thu nhập từ nhiều nguồn, khấu trừ 10% thu nhập vãng lai và khi nào phải tự quyết toán.",
  },
  {
    icon: "house",
    title: "Cho thuê nhà, tài sản",
    body: "Ngưỡng doanh thu cho thuê, thuế trên phần vượt ngưỡng và mẫu tờ khai 01/TTS.",
  },
  {
    icon: "building",
    title: "Doanh nghiệp nhỏ (SME)",
    body: "Tra cứu điều khoản luật có trích dẫn. Phiên bản đầu chưa lập hồ sơ cho doanh nghiệp.",
    note: "Tra cứu luật",
  },
] as const;

const STEPS = [
  {
    title: "Tạo hồ sơ thuế",
    body: "Mỗi chủ thể — bạn, hộ kinh doanh, căn nhà cho thuê — có hồ sơ riêng, không trộn số liệu với nhau.",
  },
  {
    title: "Hỏi hoặc tải chứng từ",
    body: "Gõ câu hỏi hoặc gửi hóa đơn, sao kê. Ảnh chụp được đọc chữ ngay trên hệ thống và che thông tin cá nhân trước khi phân tích.",
  },
  {
    title: "Nhận câu trả lời có căn cứ",
    body: "Mỗi kết luận đều kèm Điều, Khoản đã đối chiếu — hoặc tải bộ hồ sơ mẫu để bạn kiểm tra và tự nộp.",
  },
] as const;

const fmtPrice = (vnd: number) => `${vnd.toLocaleString("vi-VN")}đ`;
const risk = PRODUCT_CATALOG.risk_audit;
const filing = PRODUCT_CATALOG.filing_pack;

const DELIVERABLES = [
  {
    sku: risk.sku,
    eyebrow: "Rà soát 14 hạng mục",
    title: risk.name,
    price: fmtPrice(risk.basePriceVnd),
    body: "Đánh giá rủi ro theo từng hạng mục trên chính hóa đơn, sao kê và sổ sách của bạn.",
    bullets: [
      "Bảng phân loại rủi ro 14 hạng mục HKD & TNCN 2026",
      "Ước tính tiền chậm nộp 0,03%/ngày và khung phạt hành chính hiện hành (nếu có)",
      "Kế hoạch xử lý 30 ngày + lịch nhắc hạn thuế (.ics)",
      `Tặng kèm ${risk.bonusMessages} tin nhắn hỏi Nobi`,
    ],
    preview: "/samples/risk-audit-preview.png",
    previewAlt: "Ảnh xem trước báo cáo rà soát rủi ro thuế 14 hạng mục",
    sample: "/samples/risk-audit-sample.html",
  },
  {
    sku: filing.sku,
    eyebrow: "Sẵn sàng đối chiếu & tự nộp",
    title: filing.name,
    price: fmtPrice(filing.basePriceVnd),
    body: "Bộ hồ sơ để bạn tự kê khai: số liệu đã tính, công thức minh bạch, hướng dẫn điền từng ô.",
    bullets: [
      "Sổ doanh thu S1a/S2a-HKD bằng Excel có công thức sống",
      "So sánh cách tính theo % doanh thu và theo thu nhập (lợi nhuận)",
      "Hướng dẫn điền từng ô trên eTax · bản in HTML/PDF + lịch hạn nộp (.ics)",
      `Tặng kèm ${filing.bonusMessages} tin nhắn hỏi Nobi`,
    ],
    preview: "/samples/filing-pack-preview.png",
    previewAlt: "Ảnh xem trước bộ hồ sơ khai thuế với sổ doanh thu và hướng dẫn eTax",
    sample: "/samples/filing-pack-sample.html",
  },
] as const;

const TRUST = [
  {
    icon: "table",
    title: "Tính thuế bằng công thức, không để AI nhẩm",
    body: "Mọi con số được tính bằng bảng quy tắc thuế chuẩn theo từng năm — không để mô hình AI tự ước lượng hay cộng nhẩm.",
  },
  {
    icon: "book-open",
    title: "Trích dẫn có đối chiếu nguồn luật",
    body: "Từng Điều, Khoản đều được kiểm tra khớp với văn bản gốc và tình trạng còn hiệu lực trước khi gửi tới bạn.",
  },
  {
    icon: "lock",
    title: "Đọc chứng từ nội bộ, che thông tin trước",
    body: "Ảnh chứng từ không gửi ra ngoài cho mô hình AI. Số CCCD, tài khoản ngân hàng và số điện thoại được che trước khi phân tích.",
  },
  {
    icon: "shield-check",
    title: "Đồng ý rõ ràng, theo mục đích",
    body: "Bật, tắt từng quyền (ghi nhớ, nhắc hạn) bất cứ lúc nào — theo Luật Bảo vệ dữ liệu cá nhân và Nghị định 356/2025/NĐ-CP.",
  },
  {
    icon: "download",
    title: "Xuất và xóa trong một chạm",
    body: "Tải toàn bộ dữ liệu của bạn, xóa chứng từ gốc hoặc yêu cầu xóa vĩnh viễn tài khoản ngay trong ứng dụng.",
  },
  {
    icon: "info",
    title: "Ranh giới rõ ràng",
    body: "Thông tin tham khảo, không phải tư vấn pháp lý. Nobi không nộp, không ký thay bạn và không cam kết kết quả với cơ quan thuế.",
  },
] as const;

const FAQ = [
  {
    q: "Nobitax có miễn phí không?",
    a: `Có. Tài khoản mới nhận ${CHAT_COPY.starterAllowanceLabel.toLowerCase()} cùng Nobi, không cần thẻ thanh toán. Khi cần hỏi sâu hơn, bạn nạp thêm tin nhắn hoặc chọn một gói hồ sơ — thanh toán một lần, không tự động gia hạn.`,
  },
  {
    q: "Nobi có nộp tờ khai hay ký thay mình không?",
    a: "Không. Nobi giúp bạn hiểu luật, tính toán và chuẩn bị hồ sơ; bạn tự kiểm tra và tự nộp trên eTax hoặc HTKK. Nobi không bao giờ hỏi mật khẩu eTax, ngân hàng hay mã OTP.",
  },
  {
    q: "Câu trả lời của Nobi dựa trên đâu?",
    a: "Dựa trên văn bản pháp luật thuế còn hiệu lực năm 2026 — Luật Thuế TNCN 109/2025/QH15, Luật Thuế GTGT 48/2024/QH15 và các nghị định, thông tư hướng dẫn. Mỗi kết luận đều kèm Điều, Khoản để bạn tự đối chiếu.",
  },
  {
    q: "Chứng từ của mình được xử lý thế nào?",
    a: "Ảnh chụp được đọc chữ ngay trên hệ thống Nobitax; thông tin định danh được che trước khi phân tích. File gốc mặc định tự xóa sau 30 ngày, và bạn có thể xóa ngay bất cứ lúc nào.",
  },
  {
    q: "Nobi có đảm bảo mình không bị phạt?",
    a: "Không ai có thể cam kết điều đó. Nobi chỉ ra rủi ro, ước tính khoản phạt và tiền chậm nộp có thể phát sinh và gợi ý thứ tự xử lý — quyết định cuối cùng thuộc về bạn và cơ quan thuế.",
  },
] as const;

/* ─────────────────────────── view ─────────────────────────── */

/** Primary action: the in-place sign-in view when anonymous, the app when signed in. */
function PrimaryCta({
  isAuthed,
  signInHref,
  onStart,
  className,
  children,
}: {
  isAuthed: boolean;
  signInHref: string;
  onStart: (event: MouseEvent<HTMLAnchorElement>) => void;
  className: string;
  children: ReactNode;
}) {
  return isAuthed ? (
    <Link href="/chat" className={className}>
      {children}
    </Link>
  ) : (
    <a href={signInHref} onClick={onStart} className={className}>
      {children}
    </a>
  );
}

export function LandingPageView({
  isAuthed,
  signInHref,
  onStart,
}: {
  isAuthed: boolean;
  signInHref: string;
  onStart: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [sampleKey, setSampleKey] = useState<string>(SAMPLE_QA[0].key);
  const sample = SAMPLE_QA.find((s) => s.key === sampleKey) ?? SAMPLE_QA[0];

  const cta = { isAuthed, signInHref, onStart };

  return (
    <div className="nxl">
      {/* ═══ NAV ═══ */}
      <nav className="nxl-nav" aria-label="Nobitax">
        <div className="nxl-nav-in">
          <a href="#top" className="nxl-logo" aria-label="Nobitax — về đầu trang">
            <GlassesMark size={32} />
            <span>Nobitax</span>
          </a>
          <div className="nxl-nav-links">
            {NAV_LINKS.map((l) => (
              <a key={l.href} href={l.href}>
                {l.label}
              </a>
            ))}
          </div>
          <div className="nxl-nav-cta">
            {isAuthed ? (
              <Link href="/chat" className="nx-btn nx-btn-p sm">
                Vào Chat
              </Link>
            ) : (
              <>
                <a href={signInHref} onClick={onStart} className="nx-btn nx-btn-q nxl-login">
                  Đăng nhập
                </a>
                <a href={signInHref} onClick={onStart} className="nx-btn nx-btn-p sm">
                  <span>
                    Hỏi Nobi<span className="nxl-wide"> miễn phí</span>
                  </span>
                </a>
              </>
            )}
          </div>
        </div>
      </nav>

      <main id="top">
        {/* ═══ HERO ═══ */}
        <section className="nxl-hero">
          <div className="nxl-wrap nxl-hero-grid">
            <div>
              <p className="nxl-eyebrow">
                <GlassesMark size={22} />
                Trợ lý thuế HKD · TNCN 2026
              </p>
              <h1 className="nxl-h1">
                Rõ luật thuế 2026.
                <br />
                <em>Không đoán mò.</em>
              </h1>
              <p className="nxl-lead">
                Nobi giúp bạn tra cứu thuế, kiểm tra rủi ro và chuẩn bị hồ sơ cho hộ kinh doanh và thuế thu nhập cá
                nhân — mỗi câu trả lời đều trích dẫn đúng Điều, Khoản.
              </p>
              <div className="nxl-cta-row">
                <PrimaryCta {...cta} className="nx-btn nx-btn-p nxl-btn-lg">
                  {isAuthed ? "Vào Chat với Nobi" : "Hỏi Nobi miễn phí"}
                  <Icon name="arrow-right" size="sm" />
                </PrimaryCta>
                <a href="/samples/risk-audit-sample.html" className="nx-btn nx-btn-o nxl-btn-lg">
                  <Icon name="file" size="sm" />
                  Xem báo cáo mẫu
                </a>
              </div>
              <p className="nxl-fine">
                {CHAT_COPY.starterAllowanceLabel} · Không cần thẻ thanh toán
              </p>
            </div>

            {/* Live-style chat proof, using the real chat bubble + citation styles */}
            <div className="nxl-proof">
              <div className="nxl-halo" aria-hidden>
                <GlassesMark size={132} />
              </div>
              <div className="nxl-chat">
                <div className="nxl-chat-h">
                  <GlassesMark size={34} />
                  <div className="min-w-0">
                    <b>Nobi</b>
                    <small>Trả lời có căn cứ pháp lý</small>
                  </div>
                  <span className="nxl-live">
                    <span aria-hidden /> Ví dụ minh họa
                  </span>
                </div>
                <div className="nxl-tabs" role="tablist" aria-label="Chọn ví dụ">
                  {SAMPLE_QA.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      role="tab"
                      aria-selected={s.key === sample.key}
                      aria-controls="nxl-qa"
                      onClick={() => setSampleKey(s.key)}
                    >
                      {s.tab}
                    </button>
                  ))}
                </div>
                <div id="nxl-qa" className="nxl-chat-b" role="tabpanel" aria-live="polite" key={sample.key}>
                  <div className="nx-msg me">
                    <div className="nx-bub">{sample.question}</div>
                  </div>
                  <div className="nx-msg">
                    <div className="nx-av" aria-hidden>
                      <GlassesMark size={30} />
                    </div>
                    <div className="col">
                      <div className="nx-bub">{sample.answer}</div>
                      <div className="nxl-cites">
                        {sample.cites.map((c) => (
                          <span key={c} className="nx-cite">
                            <Icon name="check-circle" size="sm" />
                            {c}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
                <p className="nxl-chat-f">
                  <Icon name="info" size="sm" />
                  Thông tin tham khảo, không phải tư vấn pháp lý.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ═══ WHO ═══ */}
        <section id="tinh-nang" className="nxl-sec">
          <div className="nxl-wrap">
            <p className="nxl-kicker">Dành cho ai</p>
            <h2 className="nxl-h2">Một trợ lý, năm hoàn cảnh thuế quen thuộc.</h2>
            <div className="nxl-profiles">
              {PROFILES.map((p) => (
                <article key={p.title} className="nxl-profile">
                  <span className="nxl-ic">
                    <Icon name={p.icon} />
                  </span>
                  <h3>
                    {p.title}
                    {"note" in p ? <span className="nx-bdg navy">{p.note}</span> : null}
                  </h3>
                  <p>{p.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ HOW ═══ */}
        <section className="nxl-sec nxl-sec-alt">
          <div className="nxl-wrap">
            <p className="nxl-kicker">Cách Nobi làm việc</p>
            <h2 className="nxl-h2">Ba bước, từ câu hỏi đến hồ sơ.</h2>
            <ol className="nxl-steps">
              {STEPS.map((s, i) => (
                <li key={s.title}>
                  <span className="nxl-step-n num">{String(i + 1).padStart(2, "0")}</span>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ═══ DELIVERABLES ═══ */}
        <section id="goi-dich-vu" className="nxl-sec">
          <div className="nxl-wrap">
            <p className="nxl-kicker">Gói hồ sơ chuyên sâu</p>
            <div className="nxl-head-row">
              <h2 className="nxl-h2">Khi cần nhiều hơn một câu trả lời.</h2>
              <p className="nxl-sub">
                Nobi làm việc trên chứng từ thật của bạn và giao bộ báo cáo bạn có thể mở, in và đối chiếu ngay.
              </p>
            </div>
            <div className="nxl-products">
              {DELIVERABLES.map((d) => (
                <article key={d.sku} className="nxl-product">
                  <a href={d.sample} className="nxl-thumb" aria-label={`Xem mẫu: ${d.title}`}>
                    <Image
                      src={d.preview}
                      alt={d.previewAlt}
                      width={1840}
                      height={1160}
                      sizes="(min-width: 960px) 520px, 100vw"
                    />
                  </a>
                  <div className="nxl-product-b">
                    <p className="nxl-kicker">{d.eyebrow}</p>
                    <h3>{d.title}</h3>
                    <p className="nxl-price">
                      <span className="num">{d.price}</span>
                      <small>Thanh toán một lần</small>
                    </p>
                    <p className="nxl-product-body">{d.body}</p>
                    <ul>
                      {d.bullets.map((b) => (
                        <li key={b}>
                          <Icon name="check" size="sm" />
                          {b}
                        </li>
                      ))}
                    </ul>
                    <div className="nxl-product-f">
                      <PrimaryCta {...cta} className="nx-btn nx-btn-s">
                        {isAuthed ? "Chọn gói" : "Bắt đầu miễn phí"}
                        <Icon name="arrow-right" size="sm" />
                      </PrimaryCta>
                      <a href={d.sample} className="nx-btn nx-btn-o">
                        Xem mẫu
                      </a>
                    </div>
                  </div>
                </article>
              ))}
            </div>
            <p className="nxl-fine center">
              Không tự động gia hạn. Nobi chuẩn bị hồ sơ để bạn tự kiểm tra và tự nộp — không nộp, không ký thay bạn.
            </p>
          </div>
        </section>

        {/* ═══ TRUST ═══ */}
        <section id="bao-mat" className="nxl-sec nxl-navy">
          <div className="nxl-wrap">
            <p className="nxl-kicker">Chính xác & riêng tư</p>
            <h2 className="nxl-h2">Con số do máy tính thuế tính. Câu chữ do luật nói.</h2>
            <div className="nxl-trust">
              {TRUST.map((t) => (
                <div key={t.title} className="nxl-trust-it">
                  <span className="nxl-ic">
                    <Icon name={t.icon} />
                  </span>
                  <div>
                    <h3>{t.title}</h3>
                    <p>{t.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ FAQ ═══ */}
        <section id="hoi-dap" className="nxl-sec">
          <div className="nxl-wrap nxl-faq-grid">
            <div>
              <p className="nxl-kicker">Hỏi đáp</p>
              <h2 className="nxl-h2">Trước khi bạn hỏi Nobi.</h2>
            </div>
            <div className="nxl-faq">
              {FAQ.map((f) => (
                <details key={f.q}>
                  <summary>
                    {f.q}
                    <Icon name="chev-down" size="sm" />
                  </summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ═══ FINAL CTA ═══ */}
        <section className="nxl-final">
          <div className="nxl-wrap nxl-final-in">
            <GlassesMark size={64} />
            <h2 className="nxl-h2">Hỏi Nobi câu hỏi thuế đầu tiên của bạn.</h2>
            <p className="nxl-sub">
              {CHAT_COPY.starterAllowanceLabel}. Rõ luật, có trích dẫn, không cần thẻ.
            </p>
            <PrimaryCta {...cta} className="nx-btn nx-btn-p nxl-btn-lg">
              {isAuthed ? "Vào Chat với Nobi" : "Bắt đầu miễn phí"}
              <Icon name="arrow-right" size="sm" />
            </PrimaryCta>
          </div>
        </section>
      </main>

      {/* ═══ FOOTER ═══ */}
      <footer className="nxl-foot">
        <div className="nxl-wrap">
          <div className="nxl-foot-top">
            <div className="nxl-foot-brand">
              <span className="nxl-logo">
                <GlassesMark size={28} />
                <span>Nobitax</span>
              </span>
              <p>Trợ lý tra cứu & chuẩn bị hồ sơ thuế HKD · TNCN 2026.</p>
            </div>
            <nav className="nxl-foot-links" aria-label="Chính sách">
              {POLICY_PAGES.map((p) => (
                <Link key={p.slug} href={`/chinh-sach/${p.slug}`}>
                  {p.title}
                </Link>
              ))}
              <Link href="/atum/lien-ket">Liên kết Atum</Link>
            </nav>
          </div>
          <p className="nxl-foot-legal">
            Thông tin tham khảo, không phải tư vấn pháp lý. Bạn tự chịu trách nhiệm kiểm tra và nộp hồ sơ với cơ quan
            thuế. © 2026 Nobitax · Atum Platform.
          </p>
        </div>
      </footer>
    </div>
  );
}
