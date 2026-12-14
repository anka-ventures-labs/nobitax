/**
 * Official Vietnamese Public Legal Portal Linker (`vbpl.vn`).
 * Splits any `legal_basis` string into plain text and clickable official National Legal Database
 * (Bộ Tư pháp — https://vbpl.vn) link tokens for React components.
 */

export const VBPL_SEARCH_BASE =
  "https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx?dvid=13&IsVietNamese=True&Keyword=";

export interface LegalBasisSegment {
  readonly text: string;
  readonly href?: string;
}

const CITATION_RE =
  /(Luật(?:\s+(?:Thuế\s+GTGT|Thuế\s+TNCN|Quản\s+lý\s+thuế))?|Nghị\s+định|NĐ|Thông\s+tư|TT|Công\s+văn|CV)\s+(?:số\s+)?(\d{1,5}\/\d{4}(?:\/[A-ZĐ0-9-]+)?)/gu;

export function canonicalDocKeyword(kind: string, num: string): string {
  const k = kind.trim().toLowerCase();
  const n = num.trim();
  if (n.split("/").length >= 3) return n;
  if (k.startsWith("luật")) return n;
  if (k === "nđ" || k === "nghị định") return `${n}/NĐ-CP`;
  if (k === "tt" || k === "thông tư") return `${n}/TT-BTC`;
  return n;
}

export function buildVbplUrl(keyword: string): string {
  return `${VBPL_SEARCH_BASE}${encodeURIComponent(keyword)}`;
}

export function parseLegalBasisSegments(rawText: string): LegalBasisSegment[] {
  if (!rawText || rawText.trim() === "—") {
    return [{ text: rawText }];
  }
  const out: LegalBasisSegment[] = [];
  let last = 0;
  for (const match of rawText.matchAll(CITATION_RE)) {
    const start = match.index ?? 0;
    const full = match[0];
    const kind = match[1] ?? "";
    const num = match[2] ?? "";
    if (start > last) {
      out.push({ text: rawText.slice(last, start) });
    }
    const keyword = canonicalDocKeyword(kind, num);
    out.push({ text: full, href: buildVbplUrl(keyword) });
    last = start + full.length;
  }
  if (last < rawText.length) {
    out.push({ text: rawText.slice(last) });
  }
  return out;
}
