"use client";

import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import type { ChatCitation } from "./client/api";
import { DRAFT_UI, fill } from "./copy/ui-copy";
import { formatDate } from "./format";

/**
 * Article sheet opened from a citation chip (M07). Shows the structured excerpt when the turn
 * executor supplies one; otherwise points the user at the official source to verify the
 * Điều/Khoản themselves — it never fabricates article text.
 */
export function ArticleDrawer({
  citation,
  onClose,
}: {
  citation: ChatCitation | null;
  onClose: () => void;
}) {
  const vbplUrl =
    citation?.url ??
    (citation ? `https://vbpl.vn/pages/vbpq-timkiem.aspx?Keyword=${encodeURIComponent(citation.label)}` : "#");
  return (
    <Dialog open={citation !== null} onClose={onClose} variant="sheet" title={citation?.title ?? citation?.label ?? ""}>
      {citation ? (
        <div>
          <span className="nx-bdg q">
            <Icon name="book-open" />
            {DRAFT_UI.articleVerify}
          </span>
          {citation.title ? (
            <p className="nx-cap mt-2 tabular-nums" style={{ color: "var(--nobitax-ink-2)" }}>
              {citation.label}
            </p>
          ) : null}
          {citation.verified !== undefined ? (
            <dl className="mt-3 grid gap-1" style={{ fontSize: 13.5, lineHeight: "20px", color: "var(--nobitax-ink-2)" }}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`nx-bdg ${citation.verified ? "ok" : "warn"}`}>
                  <Icon name={citation.verified ? "check-circle" : "warning"} />
                  {citation.verified ? DRAFT_UI.articleVerified : DRAFT_UI.articleUnverified}
                </span>
                {citation.staleData ? <span className="nx-bdg warn">{DRAFT_UI.articleStale}</span> : null}
              </div>
              {citation.onDate ? (
                <div className="tabular-nums">{fill(DRAFT_UI.articleOnDate, { date: formatDate(citation.onDate) })}</div>
              ) : null}
              {citation.dataAsOf ? (
                <div className="tabular-nums">{fill(DRAFT_UI.articleDataAsOf, { date: formatDate(citation.dataAsOf) })}</div>
              ) : null}
              {citation.successors && citation.successors.length > 0 ? (
                <div>{fill(DRAFT_UI.articleSuccessors, { list: citation.successors.join(", ") })}</div>
              ) : null}
            </dl>
          ) : null}
          <div
            className="mt-3 rounded-2xl p-4"
            style={{ background: "#f6f2e7", fontSize: 15, lineHeight: "24px", color: "var(--nobitax-ink)" }}
          >
            {citation.excerpt ?? DRAFT_UI.articleBody}
          </div>
          <a
            href={vbplUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-btn nx-btn-o block mt-4"
            style={{ color: "var(--nobitax-navy)", borderColor: "var(--nobitax-navy)" }}
          >
            <Icon name="globe" />
            {DRAFT_UI.articleOpenVbpl}
          </a>
        </div>
      ) : null}
    </Dialog>
  );
}
