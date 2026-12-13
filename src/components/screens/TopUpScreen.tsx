"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { PayosSheet } from "../PayosSheet";
import { useShell } from "../ShellContext";
import { ApiError, getCatalog, type CatalogItemView, type CatalogView } from "../client/api";
import { DRAFT_UI, LOCKED_CATALOG, fill } from "../copy/ui-copy";
import { formatDate, formatVnd } from "../format";

/**
 * `/nap-tin-nhan` — Dedicated message top-up page (Moon `/messages` parity).
 * Strictly enforces Moon's pack separation:
 * - First-time (un-unlocked) users see `Mở khóa nhanh` (20 tin, 70k) + `Nobi Đồng Hành 30 Ngày` (200 tin, 350k).
 * - Returning users (already unlocked once) see `Gói 40 tin nhắn` (70k first regular top-up / 150k repeat) + `Nobi Đồng Hành 30 Ngày`.
 * `msg_pack_unlock_mini` (20 tin, 70k) and `msg_pack_s` (40 tin, 70k first-time) NEVER appear side-by-side.
 */
export function TopUpScreen() {
  const { activeEntity, entityEpoch } = useShell();
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<CatalogItemView | null>(null);

  const load = useCallback(async () => {
    try {
      setCatalog(await getCatalog(activeEntity?.id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : DRAFT_UI.genericError);
    }
  }, [activeEntity?.id]);

  useEffect(() => {
    void load();
  }, [load, entityEpoch]);

  if (error && !catalog) {
    return (
      <PageColumn>
        <h1 className="nx-h1 mb-4">Nạp tin nhắn</h1>
        <div className="nx-banner risk" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
        <button type="button" className="nx-btn nx-btn-o mt-3" onClick={() => void load()}>
          {DRAFT_UI.retry}
        </button>
      </PageColumn>
    );
  }

  if (!catalog) {
    return (
      <PageColumn>
        <h1 className="nx-h1 mb-4">Nạp tin nhắn</h1>
        <span className="nx-cap flex items-center gap-2">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.loading}
        </span>
      </PageColumn>
    );
  }

  if (catalog.commerceFree) {
    return (
      <PageColumn>
        <h1 className="nx-h1 mb-4">Nạp tin nhắn</h1>
        <div className="nx-card">
          <p className="nx-sub">{catalog.neutralReaderCard ?? CHAT_COPY.commerceFreeReaderCard}</p>
        </div>
      </PageColumn>
    );
  }

  const unlockActive = Boolean(catalog.unlockGateActive);
  const visiblePacks = catalog.items.filter((i) => {
    if (i.kind === "anchor") return false;
    if (unlockActive) return i.sku === "msg_pack_unlock_mini" || i.sku === "monthly_pass";
    return i.sku === "msg_pack_s" || i.sku === "monthly_pass";
  });
  const balance = catalog.paidBalance;

  return (
    <PageColumn>
      <h1 className="nx-h1">Nạp tin nhắn</h1>
      <p className="nx-sub mt-1">
        Thanh toán xong, tin nhắn được cộng tự động để bạn tiếp tục hỏi Nobi.
      </p>

      {balance.totalPaidRemaining > 0 || balance.passExpiresAt ? (
        <div className="nx-banner info mt-4">
          <Icon name="chat" />
          <span className="tabular-nums">
            {fill(DRAFT_UI.offersBalance, { n: balance.totalPaidRemaining })}
            {balance.passExpiresAt ? ` · ${fill(DRAFT_UI.offersPassUntil, { date: formatDate(balance.passExpiresAt) })}` : ""}
          </span>
        </div>
      ) : null}

      <div className="mt-4 grid gap-3">
        {visiblePacks.map((item, idx) => (
          <article key={item.sku} className="nx-card" style={{ marginTop: 0 }}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <b style={{ fontSize: 16 }}>{item.name}</b>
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
            <p className="nx-cap mt-1">{item.tagline}</p>
            <button
              type="button"
              className={`nx-btn ${idx === 0 ? "nx-btn-p" : "nx-btn-o"} block sm mt-3`}
              onClick={() => setPaying(item)}
            >
              {fill(DRAFT_UI.offersBuy, { price: formatVnd(item.finalPriceVnd) })}
            </button>
          </article>
        ))}
      </div>

      <div className="nx-card mt-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <b style={{ fontSize: 15 }}>Cần rà soát rủi ro hoặc bộ hồ sơ khai thuế?</b>
            <p className="nx-cap mt-0.5">Các gói hồ sơ đều tặng kèm sẵn 20–30 tin nhắn hỏi Nobi.</p>
          </div>
          <Link href="/goi-ho-so" className="nx-btn nx-btn-o sm flex-none">
            Xem gói dịch vụ
          </Link>
        </div>
      </div>

      <p className="nx-cap mt-4 text-center">{LOCKED_CATALOG.reassurance}</p>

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
