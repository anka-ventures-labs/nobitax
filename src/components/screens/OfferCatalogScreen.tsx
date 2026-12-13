"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { PayosSheet } from "../PayosSheet";
import { useShell } from "../ShellContext";
import { ApiError, getCatalog, type CatalogItemView, type CatalogView } from "../client/api";
import { DRAFT_UI, LOCKED_ANCHOR_CTA, LOCKED_CATALOG, fill } from "../copy/ui-copy";
import { formatDate, formatVnd } from "../format";

type AnchorSku = keyof typeof LOCKED_ANCHOR_CTA;

function lockedProduct(sku: string) {
  return LOCKED_CATALOG.products.find((p) => p.sku === sku);
}

function lockedPack(sku: string) {
  return LOCKED_CATALOG.packs.find((p) => p.sku === sku);
}

/**
 * `/goi-ho-so` — Anchor offers with the live pre-pay intake gate (M17), the message pack store
 * (M24) and the PayOS VietQR sheet (M18). Prices, eligibility and evidence completeness all come
 * from `GET /api/commerce/catalog`; copy comes from the locked v0.5 catalog.
 */
export function OfferCatalogScreen() {
  const { activeEntity, entityEpoch } = useShell();
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<CatalogItemView | null>(null);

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

  // Hash deep link (`/goi-ho-so#goi-tin-nhan`) once content exists.
  useEffect(() => {
    if (!catalog || typeof window === "undefined" || !window.location.hash) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [catalog]);

  const header = (
    <div className="mb-4">
      {activeEntity ? (
        <div className="nx-crumb tabular-nums">
          {activeEntity.customName} · Kỳ {activeEntity.taxYear}
        </div>
      ) : null}
      <h1 className="nx-h1">{DRAFT_UI.offersTitle}</h1>
    </div>
  );

  if (error && !catalog) {
    return (
      <PageColumn>
        {header}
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
      <PageColumn>
        {header}
        <span className="nx-cap flex items-center gap-2" aria-live="polite">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.loading}
        </span>
      </PageColumn>
    );
  }

  // Commerce-free reader surface: neutral card only — no prices, no checkout, no steering.
  if (catalog.commerceFree) {
    return (
      <PageColumn>
        {header}
        <div className="nx-card">
          <p className="nx-sub">{catalog.neutralReaderCard ?? CHAT_COPY.commerceFreeReaderCard}</p>
          <Link href="/kho-ho-so?tab=reports" className="nx-btn nx-btn-o block mt-3">
            <Icon name="archive" />
            {DRAFT_UI.vaultTitle}
          </Link>
        </div>
      </PageColumn>
    );
  }

  const anchors = catalog.items.filter((i) => i.kind === "anchor");
  const unlockActive = Boolean(catalog.unlockGateActive);
  // Moon parity: NEVER show 20-msg unlock mini pack next to 40-msg first-topup discount pack.
  const packs = catalog.items.filter((i) => {
    if (i.kind === "anchor") return false;
    if (unlockActive) return i.sku === "msg_pack_unlock_mini" || i.sku === "monthly_pass";
    return i.sku === "msg_pack_s" || i.sku === "monthly_pass";
  });
  // One filled sunflower CTA per screen: the first payable anchor, otherwise the first gate's upload link.
  const primarySku =
    anchors.find((a) => a.checkoutAllowed)?.sku ?? anchors.find((a) => a.intakeGateMessage)?.sku ?? null;
  const primaryIsPay = anchors.some((a) => a.checkoutAllowed);
  const rescue = lockedProduct("tax_rescue");
  const balance = catalog.paidBalance;

  return (
    <PageColumn>
      {header}

      {balance.totalPaidRemaining > 0 || balance.passExpiresAt ? (
        <div className="nx-banner info mb-4">
          <Icon name="chat" />
          <span className="tabular-nums">
            {fill(DRAFT_UI.offersBalance, { n: balance.totalPaidRemaining })}
            {balance.passExpiresAt ? ` · ${fill(DRAFT_UI.offersPassUntil, { date: formatDate(balance.passExpiresAt) })}` : ""}
          </span>
        </div>
      ) : null}

      <h2 className="nx-h2">{DRAFT_UI.offersAnchorsTitle}</h2>
      <div className="mt-3 grid gap-3">
        {anchors.map((item, idx) => {
          const locked = lockedProduct(item.sku);
          const ctaText = fill(LOCKED_ANCHOR_CTA[item.sku as AnchorSku] ?? DRAFT_UI.offersBuy, {
            price: formatVnd(item.finalPriceVnd),
          });
          const isPrimary = item.sku === primarySku;
          const gated = !item.checkoutAllowed && Boolean(item.intakeGateMessage);
          return (
            <article key={item.sku} className="nx-card lift" aria-labelledby={`offer-${item.sku}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 id={`offer-${item.sku}`} className="nx-h3">
                  {locked?.name ?? item.name}
                </h3>
                {idx === 0 ? <span className="nx-bdg navy">{DRAFT_UI.offersRecommended}</span> : null}
              </div>
              <div className="mt-1 tabular-nums" style={{ font: "700 24px/30px var(--font-be-vietnam-pro)" }}>
                {formatVnd(item.finalPriceVnd)}
              </div>
              {locked?.includes ? (
                <span className="nx-bdg q mt-1">
                  <Icon name="chat" />
                  {locked.includes}
                </span>
              ) : null}
              <p className="nx-sub mt-2">{locked?.tagline ?? item.tagline}</p>
              {item.evidenceSummary ? (
                <p
                  className="nx-cap mt-2 flex items-center gap-1.5 tabular-nums"
                  style={{ color: item.evidenceSummary.complete ? "var(--okT)" : "var(--tx)" }}
                >
                  <Icon name={item.evidenceSummary.complete ? "check-circle" : "file"} size="sm" />
                  {item.evidenceSummary.evidenceLine}
                </p>
              ) : null}
              <ul className="mt-2 grid gap-1.5" style={{ fontSize: 14.5, lineHeight: "22px" }}>
                {(locked?.bullets ?? item.bullets).map((b) => (
                  <li key={b} className="flex items-start gap-2">
                    <Icon name="check" size="sm" className="mt-1 text-[var(--okT)]" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>

              {item.checkoutAllowed ? (
                <button
                  type="button"
                  className={`nx-btn ${isPrimary ? "nx-btn-p" : "nx-btn-s"} block mt-4`}
                  onClick={() => setPaying(item)}
                >
                  {ctaText}
                </button>
              ) : gated ? (
                <div className="mt-4">
                  <div className="nx-banner warn">
                    <Icon name="warning" />
                    <span className="tabular-nums">{item.intakeGateMessage}</span>
                  </div>
                  <button type="button" className="nx-btn block mt-3" disabled aria-disabled="true">
                    {ctaText}
                  </button>
                  <Link
                    href="/tai-lieu"
                    className={`nx-btn ${isPrimary && !primaryIsPay ? "nx-btn-p" : "nx-btn-o"} block mt-2`}
                  >
                    <Icon name="upload-simple" />
                    {DRAFT_UI.offersUploadMissing}
                  </Link>
                  <p className="nx-cap mt-2 text-center">{DRAFT_UI.offersNotCharged}</p>
                </div>
              ) : (
                <div className="mt-4">
                  <div className="nx-banner info">
                    <Icon name="info" />
                    <span>{item.blockDetail ?? DRAFT_UI.offersIneligible}</span>
                  </div>
                  <button type="button" className="nx-btn block mt-3" disabled aria-disabled="true">
                    {ctaText}
                  </button>
                </div>
              )}
            </article>
          );
        })}

        {rescue ? (
          <article className="nx-card" aria-labelledby="offer-tax_rescue" style={{ opacity: 0.85 }}>
            <h3 id="offer-tax_rescue" className="nx-h3">
              {rescue.name}
            </h3>
            <div className="mt-1 tabular-nums" style={{ font: "700 22px/28px var(--font-be-vietnam-pro)" }}>
              {rescue.price}
            </div>
            <p className="nx-sub mt-2">{rescue.tagline}</p>
            <button type="button" className="nx-btn nx-btn-o block mt-3" disabled aria-disabled="true">
              {fill(LOCKED_ANCHOR_CTA.tax_rescue, { price: rescue.price })}
            </button>
            <p className="nx-cap mt-2 text-center">{DRAFT_UI.offersPreview}</p>
          </article>
        ) : null}
      </div>

      <h2 id="goi-tin-nhan" className="nx-h2 mt-8" style={{ scrollMarginTop: 90 }}>
        {DRAFT_UI.offersPacksTitle}
      </h2>
      <ul className="mt-3 grid gap-3">
        {packs.map((item) => {
          const locked = lockedPack(item.sku);
          return (
            <li key={item.sku} className="nx-card" style={{ marginTop: 0 }}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <b style={{ fontSize: 16 }}>{locked?.name ?? item.name}</b>
                <span className="flex items-baseline gap-2">
                  {item.firstTimeApplied && item.discountBadge ? (
                    <span className="nx-bdg warn">{item.discountBadge}</span>
                  ) : null}
                  {item.firstTimeApplied && item.basePriceVnd > item.finalPriceVnd ? (
                    <s className="nx-cap tabular-nums">{formatVnd(item.basePriceVnd)}</s>
                  ) : null}
                  <b className="tabular-nums" style={{ fontSize: 19 }}>
                    {formatVnd(item.finalPriceVnd)}
                  </b>
                </span>
              </div>
              {locked && "sub" in locked && locked.sub ? <p className="nx-cap mt-1">{locked.sub}</p> : null}
              <button type="button" className="nx-btn nx-btn-o block sm mt-3" onClick={() => setPaying(item)}>
                {fill(DRAFT_UI.offersBuy, { price: formatVnd(item.finalPriceVnd) })}
              </button>
            </li>
          );
        })}
      </ul>

      <p className="nx-cap mt-4 text-center">{LOCKED_CATALOG.reassurance}</p>
      <p className="mt-2 text-center">
        <Link href="/chinh-sach/chinh-sach-ve-gia" className="nx-btn nx-btn-q sm">
          {DRAFT_UI.pricingLink}
        </Link>
      </p>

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
