"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { EntityReadinessRing } from "../EntityReadinessRing";
import { FilingProfileForm } from "../FilingProfileForm";
import { Icon } from "../Icon";
import { PayosSheet } from "../PayosSheet";
import { useShell } from "../ShellContext";
import { ApiError, getCatalog, type CatalogItemView, type CatalogView } from "../client/api";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI, LOCKED_CATALOG } from "../copy/ui-copy";
import { formatVnd } from "../format";

type ProductKey = "risk_audit" | "filing_pack" | "tax_rescue";

interface ProductPresentation {
  sku: ProductKey;
  bandLabel: string;
  badge: string;
  title: string;
  kicker: string;
  previewSrc: string;
  previewAlt: string;
  sampleHref: string;
  sampleLabel: string;
  bullets: readonly string[];
  deliverables: readonly { name: string; desc: string }[];
  featured?: boolean;
}

const PRODUCTS: readonly ProductPresentation[] = [
  {
    sku: "risk_audit",
    bandLabel: "RÀ SOÁT RỦI RO",
    badge: "Phổ biến",
    title: "Rà Soát Rủi Ro 14 Hạng Mục",
    kicker: "Đối chiếu chứng từ thực tế, chấm mức độ rủi ro 14 hạng mục & lập kế hoạch xử lý 30 ngày.",
    previewSrc: "/samples/risk-audit-preview.png",
    previewAlt: "Ảnh xem trước Báo cáo Rà soát rủi ro 14 hạng mục",
    sampleHref: "/samples/risk-audit-sample.html",
    sampleLabel: "Xem mẫu báo cáo",
    bullets: [
      "Bảng kiểm tra 14 hạng mục tuân thủ thuế (R01–R14) kèm trích dẫn Điều/Khoản 2026",
      "Ước tính khung phạt hành chính & tiền chậm nộp 0,03%/ngày nếu có kỳ nộp trễ",
      "Kế hoạch xử lý 30 ngày & file lịch thuế 12 tháng (.ics) nhập thẳng vào lịch điện thoại",
    ],
    deliverables: [
      { name: "Bản nhận định & phân tích cá nhân hóa của Nobi", desc: "Phân tích rủi ro trọng yếu trên chính số liệu của bạn + góc nhìn rà soát thực tế của cơ quan thuế" },
      { name: "Báo cáo phân loại 14 hạng mục (.pdf & .html)", desc: "14 hạng mục đầy đủ R01–R14 có dẫn nguồn văn bản pháp luật, khung phạt & lộ trình xử lý 30 ngày" },
      { name: "Lịch nhắc hạn thuế 12 tháng (.ics) + 20 tin nhắn Nobi", desc: "Tự động điều chỉnh ngày nghỉ lễ 2026–2027" },
    ],
  },
  {
    sku: "filing_pack",
    bandLabel: "BỘ HỒ SƠ KHAI THUẾ",
    badge: "Trọn gói",
    title: "Bộ Hồ Sơ Khai & Quyết Toán Thuế",
    kicker: "Bảng kê Excel điền sẵn 100% có công thức sống + hình minh họa từng màn hình eTax Mobile + nhận định tối ưu thuế.",
    previewSrc: "/samples/filing-pack-preview.png",
    previewAlt: "Ảnh xem trước Bộ Hồ Sơ Khai & Quyết Toán Thuế",
    sampleHref: "/samples/filing-pack-sample.html",
    sampleLabel: "Xem mẫu bộ hồ sơ",
    featured: true,
    bullets: [
      "Bảng kê doanh thu (định dạng Nobitax, Excel công thức sống) hoặc Bảng tổng hợp TNCN đa nguồn",
      "So sánh % doanh thu vs lợi nhuận & tính đúng giảm 30% TNCN theo NĐ 398/2026 (không giảm GTGT)",
      "Bảng đối chiếu từng trường thông tin + hình minh họa từng màn hình eTax Mobile có số liệu của bạn",
    ],
    deliverables: [
      { name: "Bảng kê Excel công thức sống (.xlsx) + dữ liệu đối chiếu (.json/.csv)", desc: "Tính đúng theo nhóm ngành nghề thực tế & điền sẵn 100% thông tin hành chính" },
      { name: "Hướng dẫn trực quan eTax Mobile & Bảng đối chiếu (.pdf & .html)", desc: "Hình minh họa từng màn hình có khung đỏ chỉ chỗ nhập + danh sách lưu giữ chứng từ 5 năm" },
      { name: "Tặng kèm 30 tin nhắn hỏi Nobi", desc: "Hỗ trợ rà lại từng trường thông tin trước khi bạn tự bấm nộp" },
    ],
  },
  {
    sku: "tax_rescue",
    bandLabel: "GỠ RỐI & GIẢI TRÌNH",
    badge: "Chuyên sâu",
    title: "Hồ Sơ Gỡ Rối & Giải Trình Thuế",
    kicker: "Đối soát tồn đọng 2025–2026 theo từng kỳ, tính tiền chậm nộp 0,03%/ngày loại trừ ngày nộp & văn bản giải trình điền sẵn.",
    previewSrc: "/samples/tax-rescue-preview.png",
    previewAlt: "Ảnh xem trước Hồ Sơ Gỡ Rối & Giải Trình Thuế",
    sampleHref: "/samples/tax-rescue-sample.html",
    sampleLabel: "Xem mẫu hồ sơ gỡ rối",
    bullets: [
      "Bảng Excel đối soát 2025–2026 công thức sống — tự tính lại tiền chậm nộp khi đổi ngày nộp tiền",
      "Phân loại đúng thủ tục từng kỳ (nộp lần đầu quá hạn, điều chỉnh HKD theo kỳ hoặc khai bổ sung)",
      "Dự thảo văn bản giải trình điền sẵn có ô ký tên + bộ câu hỏi chuẩn bị khi cơ quan thuế liên hệ",
    ],
    deliverables: [
      { name: "Bảng Excel đối soát nhiều kỳ (.xlsx)", desc: "Công thức sống tính thuế chênh lệch, số ngày tính lãi loại trừ ngày nộp & khung phạt cá nhân 50%" },
      { name: "Hồ sơ đối soát & hướng dẫn xử lý (.pdf) + Văn bản giải trình Word (.docx)", desc: "File Word (.docx) điền sẵn để bạn chỉnh sửa, in & ký nếu cơ quan thuế yêu cầu + bộ Q&A chuẩn bị" },
      { name: "Lịch xử lý (.ics) + 50 tin nhắn hỏi Nobi", desc: "Đồng hành xử lý từng kỳ từ cũ nhất đến mới nhất" },
    ],
  },
];

/**
 * `/goi-ho-so` — Moon `/readings` (Luận Giải) parity hub + `?product=<sku>` detail pages.
 * Each product card carries a real deliverable preview screenshot, concise bullets,
 * `Mua ngay` (inline PayOS sheet), `Xem chi tiết` (product detail view), and `Xem mẫu` (full real sample HTML).
 */
export function OfferCatalogScreen() {
  const { activeEntity, entityEpoch } = useShell();
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<CatalogItemView | null>(null);
  const [selectedSku, setSelectedSku] = useState<ProductKey | null>(null);

  useEffect(() => {
    const p = readQueryParam("product");
    if (p === "risk_audit" || p === "filing_pack" || p === "tax_rescue") {
      setSelectedSku(p);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      setCatalog(await getCatalog(activeEntity?.id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError && err.message !== err.code ? err.message : DRAFT_UI.genericError);
    }
  }, [activeEntity?.id]);

  useEffect(() => {
    void load();
  }, [load, entityEpoch]);

  const openDetail = (sku: ProductKey) => {
    setSelectedSku(sku);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/goi-ho-so?product=${sku}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const closeDetail = () => {
    setSelectedSku(null);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "/goi-ho-so");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  if (error && !catalog) {
    return (
      <PageColumn wide>
        <h1 className="nx-h1 mb-4">Gói dịch vụ</h1>
        <div className="nx-banner risk" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
        <button type="button" className="nx-btn nx-btn-o mt-3" onClick={() => void load()}>
          <Icon name="refresh" size="sm" />
          {DRAFT_UI.retry}
        </button>
      </PageColumn>
    );
  }

  if (!catalog) {
    return (
      <PageColumn wide>
        <h1 className="nx-h1 mb-4">Gói dịch vụ</h1>
        <span className="nx-cap flex items-center gap-2" aria-live="polite">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.loading}
        </span>
      </PageColumn>
    );
  }

  const commerceFree = Boolean(catalog.commerceFree);
  const bySku = new Map(catalog.items.map((i) => [i.sku, i]));

  // ── Product Detail View (?product=risk_audit | filing_pack) ──
  if (selectedSku) {
    const pres = PRODUCTS.find((p) => p.sku === selectedSku)!;
    const item = bySku.get(pres.sku);
    const gated = Boolean(item && !item.checkoutAllowed && item.intakeGateMessage);

    return (
      <PageColumn>
        <button
          type="button"
          className="nx-btn nx-btn-q sm mb-3"
          style={{ paddingLeft: 0 }}
          onClick={closeDetail}
        >
          <Icon name="chev-left" size="sm" />
          Quay lại Gói dịch vụ
        </button>

        <article className="nx-card lift overflow-hidden" style={{ padding: 0 }}>
          <div
            className="flex items-center justify-between px-5 py-3.5"
            style={{ background: "var(--nobitax-navy)", color: "#fff" }}
          >
            <span className="text-[11px] font-bold tracking-wider uppercase" style={{ color: "var(--nobitax-sun)" }}>
              {pres.bandLabel}
            </span>
            <span className="nx-bdg warn">{pres.badge}</span>
          </div>

          <div className="p-4" style={{ background: "var(--surf2)", borderBottom: "1px solid var(--line)" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={pres.previewSrc}
              alt={pres.previewAlt}
              className="w-full rounded-xl border"
              style={{ borderColor: "var(--line)", display: "block" }}
            />
          </div>

          <div className="p-5">
            <h1 className="nx-h1" style={{ fontSize: 22 }}>{pres.title}</h1>
            <p className="nx-sub mt-1.5">{pres.kicker}</p>

            {!commerceFree && item ? (
              <div className="mt-4 flex flex-wrap items-baseline gap-3">
                <span className="tabular-nums font-bold" style={{ fontSize: 26, color: "var(--tx)" }}>
                  {formatVnd(item.finalPriceVnd)}
                </span>
                <span className="nx-bdg navy tabular-nums">Kèm {item.bonusMessages} tin nhắn</span>
              </div>
            ) : null}

            <div className="mt-5">
              <h2 className="nx-h3 mb-2">Bạn sẽ nhận được</h2>
              <div className="grid gap-2.5">
                {pres.deliverables.map((d) => (
                  <div
                    key={d.name}
                    className="rounded-xl p-3"
                    style={{ background: "var(--surf2)", border: "1px solid var(--line)" }}
                  >
                    <b style={{ fontSize: 14 }}>{d.name}</b>
                    <p className="nx-cap mt-0.5">{d.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            {activeEntity ? (
              <div className="mt-5 grid gap-4">
                <EntityReadinessRing
                  entityId={activeEntity.id}
                  entityType={activeEntity.entityType}
                  entityName={activeEntity.customName}
                  compact
                />
                {pres.sku === "filing_pack" || pres.sku === "tax_rescue" ? (
                  <FilingProfileForm
                    entityId={activeEntity.id}
                    entityType={activeEntity.entityType}
                    defaultName={activeEntity.customName}
                    showDelayReason={pres.sku === "tax_rescue"}
                    onSaved={() => void load()}
                  />
                ) : null}
              </div>
            ) : null}

            {!commerceFree && item ? (
              <div className="mt-5 grid gap-2.5">
                {item.checkoutAllowed ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn-p block"
                    onClick={() => setPaying(item)}
                  >
                    Mua ngay · {formatVnd(item.finalPriceVnd)}
                  </button>
                ) : gated ? (
                  <>
                    <div className="nx-banner warn">
                      <Icon name="warning" />
                      <span className="tabular-nums">{item.intakeGateMessage}</span>
                    </div>
                    <Link href="/tai-lieu" className="nx-btn nx-btn-p block">
                      <Icon name="upload-simple" size="sm" />
                      Bổ sung chứng từ để mở gói
                    </Link>
                  </>
                ) : (
                  <div className="nx-banner info">
                    <Icon name="info" />
                    <span>{item.blockDetail ?? DRAFT_UI.offersIneligible}</span>
                  </div>
                )}
              </div>
            ) : null}

            <div className="mt-3 text-center">
              <a
                href={pres.sampleHref}
                target="_blank"
                rel="noopener noreferrer"
                className="nx-btn nx-btn-q sm"
              >
                {pres.sampleLabel} đầy đủ ↗
              </a>
            </div>
          </div>
        </article>

        <PayosSheet
          item={paying}
          onClose={() => {
            setPaying(null);
            void load();
          }}
          onRefused={() => void load()}
        />
      </PageColumn>
    );
  }

  // ── Hub View (/goi-ho-so) ──
  return (
    <PageColumn wide>
      <div className="mb-5">
        {activeEntity ? (
          <div className="nx-crumb tabular-nums">
            {activeEntity.customName} · Kỳ {activeEntity.taxYear}
          </div>
        ) : null}
        <h1 className="nx-h1">Gói dịch vụ</h1>
        <p className="nx-sub mt-1">
          Chọn báo cáo hoặc bộ hồ sơ theo nhu cầu — xem mẫu thực tế trước khi mua.
        </p>
      </div>

      {commerceFree ? (
        <div className="nx-banner info mb-5">
          <Icon name="info" />
          <span>{catalog.neutralReaderCard ?? CHAT_COPY.commerceFreeReaderCard}</span>
        </div>
      ) : null}

      <div className="grid gap-5 md:grid-cols-2">
        {PRODUCTS.map((pres) => {
          const item = bySku.get(pres.sku);
          const gated = Boolean(item && !item.checkoutAllowed && item.intakeGateMessage);

          return (
            <article
              key={pres.sku}
              className="nx-card lift flex flex-col overflow-hidden"
              style={{ padding: 0, marginTop: 0 }}
            >
              {/* Header band */}
              <div
                className="flex items-center justify-between px-5 py-3"
                style={{ background: "var(--nobitax-navy)", color: "#fff" }}
              >
                <span className="text-[11px] font-bold tracking-wider uppercase" style={{ color: "var(--nobitax-sun)" }}>
                  {pres.bandLabel}
                </span>
                <span className="nx-bdg warn">{pres.badge}</span>
              </div>

              {/* Real preview screenshot */}
              <div
                className="p-3.5"
                style={{ background: "var(--surf2)", borderBottom: "1px solid var(--line)" }}
              >
                <button
                  type="button"
                  onClick={() => openDetail(pres.sku)}
                  className="block w-full overflow-hidden rounded-xl border text-left"
                  style={{ borderColor: "var(--line)", padding: 0, background: "transparent", cursor: "pointer" }}
                  aria-label={`Xem chi tiết ${pres.title}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={pres.previewSrc}
                    alt={pres.previewAlt}
                    className="w-full"
                    style={{ display: "block", aspectRatio: "16/10", objectFit: "cover", objectPosition: "top" }}
                  />
                </button>
              </div>

              {/* Body */}
              <div className="flex flex-1 flex-col p-5">
                <h2 className="nx-h2" style={{ fontSize: 19 }}>{pres.title}</h2>
                <p className="nx-sub mt-1.5" style={{ fontSize: 14 }}>{pres.kicker}</p>

                <ul className="mt-4 flex-1 grid gap-2">
                  {pres.bullets.map((b) => (
                    <li key={b} className="flex items-start gap-2 text-[13.5px]">
                      <Icon name="check" size="sm" className="mt-0.5 flex-none text-[var(--okT)]" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>

                {!commerceFree && item ? (
                  <div className="mt-5">
                    <div className="mb-3 flex flex-wrap items-baseline gap-2.5">
                      <span className="tabular-nums font-bold" style={{ fontSize: 22 }}>
                        {formatVnd(item.finalPriceVnd)}
                      </span>
                      <span className="nx-cap tabular-nums">· Kèm {item.bonusMessages} tin nhắn</span>
                    </div>

                    {gated ? (
                      <p className="nx-cap mb-2.5" style={{ color: "var(--wT)" }}>
                        {item.intakeGateMessage}
                      </p>
                    ) : !item.eligible && item.blockDetail ? (
                      <p className="nx-cap mb-2.5" style={{ color: "var(--tx2)" }}>
                        {item.blockDetail}
                      </p>
                    ) : null}

                    <div className="flex gap-2">
                      {item.checkoutAllowed ? (
                        <button
                          type="button"
                          className="nx-btn nx-btn-p sm flex-1"
                          onClick={() => setPaying(item)}
                        >
                          Mua ngay
                        </button>
                      ) : gated ? (
                        <Link href="/tai-lieu" className="nx-btn nx-btn-p sm flex-1">
                          Bổ sung chứng từ
                        </Link>
                      ) : (
                        <button type="button" className="nx-btn sm flex-1" disabled>
                          Chưa áp dụng
                        </button>
                      )}
                      <button
                        type="button"
                        className="nx-btn nx-btn-o sm"
                        onClick={() => openDetail(pres.sku)}
                      >
                        Xem chi tiết
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="mt-3 text-center">
                  <a
                    href={pres.sampleHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="nx-cap font-semibold"
                    style={{ color: "var(--link)", textDecoration: "none" }}
                  >
                    {pres.sampleLabel} ↗
                  </a>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {!commerceFree ? (
        <p className="nx-cap mt-6 text-center">{LOCKED_CATALOG.reassurance}</p>
      ) : null}

      <PayosSheet
        item={paying}
        onClose={() => {
          setPaying(null);
          void load();
        }}
        onRefused={() => void load()}
      />
    </PageColumn>
  );
}
