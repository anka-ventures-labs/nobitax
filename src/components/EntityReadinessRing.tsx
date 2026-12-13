"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { EntityType } from "@/lib/db/types";
import { Icon } from "./Icon";
import { getChecklist, type ChecklistView } from "./client/api";
import { DRAFT_UI } from "./copy/ui-copy";

const OPTIONAL_ITEMS_BY_TYPE: Record<EntityType, readonly string[]> = {
  hkd: [
    "Hóa đơn chi phí đầu vào (để so sánh lợi hơn giữa % doanh thu và 15% lợi nhuận)",
    "Chứng từ khấu trừ thuế sàn TMĐT Shopee/TikTok (tránh nộp trùng)",
  ],
  salaried: [
    "Giấy tờ đăng ký người phụ thuộc",
    "Biên lai y tế / giáo dục hợp lệ (tối ưu giảm trừ 2026)",
  ],
  freelancer: [
    "Hợp đồng dịch vụ / thỏa thuận với khách hàng",
    "Chứng từ khấu trừ 10% theo từng bên chi trả",
  ],
  rental: [
    "Hợp đồng cho thuê tài sản",
    "Biên lai nộp thuế các kỳ trước (nếu có)",
  ],
  sme: [
    "Tờ khai gần nhất hoặc thông báo thuế cần Nobi tra cứu luật tham khảo",
  ],
};

function sourceLabel(source: string): string {
  return DRAFT_UI.sourceKinds[source] ?? source;
}

/**
 * Moon-style circular progress ring + concise Required vs Optional data checklist
 * backed live by `GET /api/checklist`.
 */
export function EntityReadinessRing({
  entityId,
  entityType,
  entityName,
  refreshKey = 0,
  compact = false,
  actionHref = "/tai-lieu",
  actionLabel = "Bổ sung chứng từ",
  onAction,
}: {
  entityId?: string;
  entityType?: EntityType;
  entityName?: string;
  refreshKey?: number;
  compact?: boolean;
  actionHref?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const [view, setView] = useState<ChecklistView | null>(null);

  useEffect(() => {
    let cancelled = false;
    getChecklist(entityId)
      .then((res) => {
        if (!cancelled) setView(res);
      })
      .catch(() => {
        if (!cancelled) setView(null);
      });
    return () => {
      cancelled = true;
    };
  }, [entityId, refreshKey]);

  if (!view) return null;

  const resolvedType = (entityType ?? view.entityType ?? "hkd") as EntityType;
  if (resolvedType === "sme" || view.totalCount === 0) {
    return (
      <section
        className={compact ? "rounded-xl p-3" : "nx-card"}
        style={
          compact
            ? { border: "1px solid var(--line)", background: "var(--surf2)" }
            : undefined
        }
      >
        <div className="flex items-center gap-2.5">
          <span className="nx-bdg navy shrink-0">Tra cứu luật (v1)</span>
          <span className="nx-cap truncate">{entityName ?? view.entityName}</span>
        </div>
        <p className="nx-cap mt-1.5">
          Hồ sơ doanh nghiệp nhỏ hỗ trợ hỏi đáp &amp; tra cứu quy định thuế 2026 ngay trong chat.
        </p>
      </section>
    );
  }

  const total = Math.max(1, view.totalCount);
  const pct = Math.min(100, Math.round((view.doneCount / total) * 100));
  const r = 22;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct / 100);
  const missingCells = view.cells.filter(
    (c) => c.state !== "matched" && c.state !== "zero_declared",
  );
  const optionals = OPTIONAL_ITEMS_BY_TYPE[resolvedType] ?? [];

  return (
    <section
      className={compact ? "rounded-xl p-3" : "nx-card"}
      style={
        compact
          ? { border: "1px solid var(--line)", background: "var(--surf2)" }
          : undefined
      }
    >
      <div className="flex items-center gap-3.5">
        <div className="relative grid flex-none place-items-center" style={{ width: 54, height: 54 }}>
          <svg width="54" height="54" viewBox="0 0 54 54" aria-hidden>
            <circle
              cx="27"
              cy="27"
              r={r}
              fill="none"
              stroke="var(--line)"
              strokeWidth="5"
            />
            <circle
              cx="27"
              cy="27"
              r={r}
              fill="none"
              stroke={view.complete ? "var(--okT)" : "var(--nobitax-sun)"}
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={circ}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 27 27)"
            />
          </svg>
          <span
            className="absolute tabular-nums font-bold"
            style={{ fontSize: 12, color: "var(--tx)" }}
          >
            {pct}%
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <b style={{ fontSize: 14.5 }}>
              {view.complete ? "Hồ sơ đã đủ để phân tích" : "Độ đầy đủ hồ sơ"}
            </b>
            <span className={`nx-bdg tabular-nums ${view.complete ? "ok" : "warn"}`}>
              {view.doneCount}/{view.totalCount} bắt buộc
            </span>
          </div>
          <p className="nx-cap mt-0.5 truncate">
            {entityName ?? view.entityName}
            {view.complete
              ? " · Sẵn sàng kiểm tra rủi ro & tạo bộ hồ sơ"
              : ` · Còn thiếu ${missingCells.length} mục bắt buộc`}
          </p>
        </div>
      </div>

      {/* Required items */}
      <div className="mt-3 grid gap-1.5">
        {view.cells.slice(0, compact ? 4 : 8).map((c) => {
          const ok = c.state === "matched" || c.state === "zero_declared";
          return (
            <div
              key={c.cellKey}
              className="flex items-center justify-between gap-2 text-[13px]"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Icon
                  name={ok ? "check-circle" : "warning-circle"}
                  size="sm"
                  className={ok ? "text-[var(--okT)]" : "text-[var(--wT)]"}
                />
                <span className="truncate">
                  {sourceLabel(c.source)} · {c.period}
                </span>
              </span>
              <span className="nx-cap flex-none">
                {c.state === "zero_declared"
                  ? "Không phát sinh"
                  : ok
                    ? "Đã có"
                    : "Bắt buộc"}
              </span>
            </div>
          );
        })}
      </div>

      {/* Optional nice-to-have items */}
      {!compact && optionals.length > 0 ? (
        <div
          className="mt-3 pt-2.5"
          style={{ borderTop: "1px solid var(--line)" }}
        >
          <div className="nx-cap font-semibold" style={{ color: "var(--tx2)" }}>
            Khuyến nghị thêm (không bắt buộc)
          </div>
          <ul className="mt-1 grid gap-1">
            {optionals.map((opt) => (
              <li key={opt} className="nx-cap flex items-start gap-1.5">
                <span aria-hidden>·</span>
                <span>{opt}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!view.complete && !compact ? (
        onAction ? (
          <button
            type="button"
            className="nx-btn nx-btn-o block sm mt-3"
            onClick={onAction}
          >
            <Icon name="upload-simple" size="sm" />
            {actionLabel}
          </button>
        ) : (
          <Link href={actionHref} className="nx-btn nx-btn-o block sm mt-3">
            <Icon name="upload-simple" size="sm" />
            {actionLabel}
          </Link>
        )
      ) : null}
    </section>
  );
}
