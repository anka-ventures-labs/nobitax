"use client";

import { Fragment, type ReactNode } from "react";
import type { ChatCitation } from "./client/api";

/**
 * Legal reference pattern for inline citation chips: decrees, circulars, laws and
 * Điều/Khoản references, e.g. "NĐ 125/2020 · Đ.13 K.2", "Nghị định 125/2020/NĐ-CP",
 * "TT 152/2025/TT-BTC", "Luật QLT 38/2019 · Đ.59".
 */
const CITATION_RE =
  /\b(?:(?:NĐ|Nghị định|TT|Thông tư|Luật(?: [A-ZĐ]{2,5})?|QĐ|Quyết định)\s*\d{1,4}\/\d{4}(?:\/[A-ZĐ-]+)?(?:\s*·\s*Đ\.\s?\d+(?:\s*K\.\s?\d+)?)?(?:,?\s*(?:Điều|Đ\.)\s?\d+(?:\s*(?:khoản|K\.)\s?\d+)?)?)/gu;

function renderInline(text: string, keyBase: string, onCite: (c: ChatCitation) => void): ReactNode[] {
  const nodes: ReactNode[] = [];
  // **bold** first, then citation chips inside each run.
  const boldParts = text.split(/(\*\*[^*]+\*\*)/g);
  boldParts.forEach((part, bi) => {
    const isBold = part.startsWith("**") && part.endsWith("**") && part.length > 4;
    const raw = isBold ? part.slice(2, -2) : part;
    const pieces: ReactNode[] = [];
    let last = 0;
    for (const match of raw.matchAll(CITATION_RE)) {
      const idx = match.index ?? 0;
      if (idx > last) pieces.push(raw.slice(last, idx));
      const label = match[0].trim();
      pieces.push(
        <button
          key={`${keyBase}-${bi}-c${idx}`}
          type="button"
          className="nx-cite tabular-nums"
          onClick={() => onCite({ label })}
        >
          {label}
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

/** Renders a committed reply: paragraphs, **bold**, and inline citation chips. */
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
  const scopeMatch = text.match(/\n?\[([^\]\n]+)\]\s*$/);
  const body = scopeMatch ? text.slice(0, scopeMatch.index) : text;
  const paragraphs = body.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  const structured = (citations ?? []).filter((c) => !text.includes(c.label));
  return (
    <>
      {paragraphs.map((p, i) => (
        <p key={i} style={{ whiteSpace: "pre-line" }}>
          {renderInline(p, `p${i}`, (c) => onCite(citations?.find((x) => x.label === c.label) ?? c))}
        </p>
      ))}
      {structured.length > 0 ? (
        <p>
          {structured.map((c) => (
            <button key={c.label} type="button" className="nx-cite tabular-nums" onClick={() => onCite(c)}>
              {c.label}
            </button>
          ))}
        </p>
      ) : null}
      {scopeMatch ? <div className="nx-scope">{scopeMatch[1]}</div> : null}
    </>
  );
}
