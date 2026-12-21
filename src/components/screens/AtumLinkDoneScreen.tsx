"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageColumn } from "../AppShell";
import { BrandTile } from "../GlassesMark";
import { Icon } from "../Icon";
import { fetchAtumStatus, type AtumStatusView } from "../ProfileAtumCard";
import { DRAFT_UI } from "../copy/ui-copy";

type Outcome = "completed" | "in_progress" | "expired";

const POLL_DELAYS_MS = [2500, 5000];

function outcomeOf(status: AtumStatusView | null): Outcome {
  if (status?.linked) return "completed";
  if (status && (status.latestClaimState === "pending" || status.latestClaimState === "issued")) return "in_progress";
  return "expired";
}

const COPY: Record<Outcome, { title: string; body: string }> = {
  completed: {
    title: "Đã liên kết với Atum",
    body: "Từ giờ bạn trò chuyện với Nobi trong Atum bằng đúng tài khoản Nobitax này.",
  },
  in_progress: {
    title: "Đang hoàn tất liên kết",
    body: "Atum đang xác nhận liên kết. Bạn tải lại trang sau một lát nhé — Nobitax sẽ cập nhật khi nhận được xác nhận.",
  },
  expired: {
    title: "Phiên liên kết đã hết hạn",
    body: "Nobitax chưa xác nhận liên kết mới. Bạn hãy quay lại Atum và bắt đầu kết nối lại.",
  },
};

/**
 * `/atum/lien-ket/hoan-tat` — Atum's `return_uri` landing. The link becomes real on Nobitax only
 * when Atum's `claim.redeemed` event is applied, so this reads Nobitax's own link state (never
 * anything in the URL) and briefly re-checks while the claim is still in flight.
 */
export function AtumLinkDoneScreen() {
  const [status, setStatus] = useState<AtumStatusView | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const polls = useRef(0);

  const check = useCallback(async () => {
    setChecking(true);
    setStatus(await fetchAtumStatus());
    setChecking(false);
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const outcome = status === undefined ? null : outcomeOf(status);

  useEffect(() => {
    if (outcome !== "in_progress" || polls.current >= POLL_DELAYS_MS.length) return;
    const delay = POLL_DELAYS_MS[polls.current];
    polls.current += 1;
    const t = setTimeout(() => void check(), delay);
    return () => clearTimeout(t);
  }, [outcome, status, check]);

  if (outcome === null) {
    return (
      <PageColumn>
        <div className="nx-cap flex items-center gap-2 pt-10" aria-live="polite">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.loading}
        </div>
      </PageColumn>
    );
  }

  const copy = COPY[outcome];
  const icon = outcome === "completed" ? "check-circle" : outcome === "in_progress" ? "clock" : "warning-circle";

  return (
    <PageColumn>
      <div className="mx-auto pt-2" style={{ maxWidth: 520 }}>
        <BrandTile size={60} />
        <section className="nx-card lift nx-atum-card mt-5" aria-live="polite" data-outcome={outcome}>
          <div className={`nx-atum-state ${outcome}`} aria-hidden>
            <Icon name={icon} />
          </div>
          <p className="nx-eyebrow mb-2 mt-4">Nobitax &amp; Atum</p>
          <h1 className="nx-h2 nx-atum-title">{copy.title}</h1>
          <p className="nx-sub mt-3">{copy.body}</p>
          <div className="mt-6 grid gap-2">
            {outcome === "in_progress" ? (
              <button type="button" className="nx-btn nx-btn-s block" disabled={checking} onClick={() => void check()}>
                {checking ? <span className="nx-spin" aria-hidden /> : <Icon name="refresh" size="sm" />}
                Kiểm tra lại
              </button>
            ) : null}
            <Link href="/chat" className={`nx-btn block ${outcome === "completed" ? "nx-btn-p" : "nx-btn-o"}`}>
              {DRAFT_UI.atumBackToChat}
            </Link>
          </div>
        </section>
      </div>
    </PageColumn>
  );
}
