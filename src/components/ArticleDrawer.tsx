"use client";

import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import type { ChatCitation } from "./client/api";
import { DRAFT_UI } from "./copy/ui-copy";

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
