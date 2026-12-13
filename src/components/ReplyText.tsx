"use client";

import { Fragment, type ReactNode } from "react";
import { Icon } from "./Icon";
import type { ChatCitation } from "./client/api";

/**
 * Matches all canonical & natural Vietnamese legal references, with optional surrounding `[...]`:
 * - Article-first: "[Điều 1 Luật số 09/2026/QH16]", "Điều 7 khoản 1 Luật 109/2025/QH15"
 * - Instrument-first: "Luật số 09/2026/QH16", "Luật 109/2025/QH15 Điều 7.1",
 *   "Nghị định 141/2026/NĐ-CP", "NĐ 125/2020 · Đ.13 K.2", "TT 152/2025/TT-BTC"
 */
const INSTRUMENT =
  "(?:NĐ|Nghị định|TT|Thông tư|Luật(?:\\s+số|\\s+[A-ZĐ]{2,5})?|QĐ|Quyết định)\\s*\\d{1,4}\\/\\d{4}(?:\\/[A-ZĐ0-9-]+)?";
const ARTICLE_TAIL =
  "(?:\\s*[·,]?\\s*(?:Điều|Đ\\.)\\s?\\d+(?:\\.\\d+)?(?:\\s*(?:khoản|K\\.)\\s?\\d+)?)?";
const ARTICLE_HEAD =
  "(?:Điều|Đ\\.)\\s?\\d+(?:\\.\\d+)?(?:\\s*(?:khoản|K\\.)\\s?\\d+)?\\s+";

const CITATION_RE = new RegExp(
  `\\[?(?:${ARTICLE_HEAD}${INSTRUMENT}|${INSTRUMENT}${ARTICLE_TAIL})\\]?`,
  "gu",
);

function extractDocNumber(label: string): string | null {
  const m = label.match(/\b\d{1,4}\/\d{4}\b/);
  return m ? m[0] : null;
}

function matchStructuredCitation(
  label: string,
  citations?: readonly ChatCitation[],
): ChatCitation {
  if (!citations || citations.length === 0) return { label };
  const exact = citations.find(
    (c) => c.label === label || c.title === label || c.label.includes(label) || label.includes(c.label),
  );
  if (exact) return exact;
  const docNum = extractDocNumber(label);
  if (docNum) {
    const byDoc = citations.find(
      (c) => c.label.includes(docNum) || (c.title && c.title.includes(docNum)),
    );
    if (byDoc) return { ...byDoc, label };
  }
  return { label };
}

function renderInline(
  text: string,
  keyBase: string,
  citations: readonly ChatCitation[] | undefined,
  onCite: (c: ChatCitation) => void,
  foundLabels: Set<string>,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  // **bold** first, then interactive citation chips inside each run.
  const boldParts = text.split(/(\*\*[^*]+\*\*)/g);
  boldParts.forEach((part, bi) => {
    const isBold = part.startsWith("**") && part.endsWith("**") && part.length > 4;
    const raw = isBold ? part.slice(2, -2) : part;
    const pieces: ReactNode[] = [];
    let last = 0;
    for (const match of raw.matchAll(CITATION_RE)) {
      const idx = match.index ?? 0;
      if (idx > last) pieces.push(raw.slice(last, idx));
      const cleanLabel = match[0].replace(/^\[|\]$/g, "").trim();
      const resolved = matchStructuredCitation(cleanLabel, citations);
      foundLabels.add(resolved.label);
      pieces.push(
        <button
          key={`${keyBase}-${bi}-c${idx}`}
          type="button"
          className="nx-cite tabular-nums"
          title="Xem căn cứ pháp lý & hiệu lực"
          onClick={() => onCite(resolved)}
        >
          {resolved.verified ? (
            <span
              aria-hidden
              style={{
                display: "inline-block",
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: "var(--okT)",
                marginRight: 5,
                verticalAlign: "middle",
              }}
            />
          ) : null}
          {cleanLabel}
        </button>,
      );
      last = idx + match[0].length;
    }
    if (last < raw.length) pieces.push(raw.slice(last));
    nodes.push(
      isBold ? (
        <strong key={`${keyBase}-b${bi}`}>{pieces}</strong>
      ) : (
        <Fragment key={`${keyBase}-t${bi}`}>{pieces}</Fragment>
      ),
    );
  });
  return nodes;
}

/**
 * Renders a committed reply: paragraphs, **bold**, inline verified citation chips,
 * a crisp "Căn cứ pháp lý" source footer card, and the code-rendered scope note.
 */
export function ReplyText({
  text,
  citations,
  onCite,
}: {
  text: string;
  citations?: ChatCitation[];
  onCite: (citation: ChatCitation) => void;
}) {
  // The executor appends a code-rendered scope line as a final "[...]" line — render it as a footnote.
  const scopeMatch = text.match(/\n?\[([^\]\n]{24,})\]\s*$/);
  const body = scopeMatch ? text.slice(0, scopeMatch.index) : text;
  const paragraphs = body.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  const foundLabels = new Set<string>();

  const renderedParagraphs = paragraphs.map((p, i) => (
    <p key={i} style={{ whiteSpace: "pre-line" }}>
      {renderInline(p, `p${i}`, citations, onCite, foundLabels)}
    </p>
  ));

  // Build deduplicated citation source strip combining structured verified citations + detected inline refs.
  const sourceList: ChatCitation[] = [];
  const seen = new Set<string>();
  for (const c of citations ?? []) {
    const key = extractDocNumber(c.label) ?? c.label;
    if (!seen.has(key)) {
      seen.add(key);
      sourceList.push(c);
    }
  }
  for (const label of foundLabels) {
    const key = extractDocNumber(label) ?? label;
    if (!seen.has(key)) {
      seen.add(key);
      sourceList.push(matchStructuredCitation(label, citations));
    }
  }

  return (
    <>
      {renderedParagraphs}
      {sourceList.length > 0 ? (
        <div
          className="mt-3 pt-2.5"
          style={{ borderTop: "1px solid var(--line)" }}
        >
          <div
            className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold"
            style={{ opacity: 0.78 }}
          >
            <Icon name="book-open" size="sm" />
            <span>
              Căn cứ pháp lý ({sourceList.length}) · Nhấn để xem hiệu lực
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {sourceList.map((c) => (
              <button
                key={c.label}
                type="button"
                className="nx-cite tabular-nums"
                onClick={() => onCite(c)}
              >
                <span
                  aria-hidden
                  style={{
                    display: "inline-block",
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: c.verified ? "var(--okT)" : "var(--nobitax-sun)",
                    marginRight: 5,
                    verticalAlign: "middle",
                  }}
                />
                {c.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {scopeMatch ? <div className="nx-scope">{scopeMatch[1]}</div> : null}
    </>
  );
}
