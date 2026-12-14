import { createHash, createHmac } from "node:crypto";
import {
  generateTaxCalendarIcs,
  type RiskAuditOutput,
} from "@nobitax/tax-engine";
import { UPLOAD_ERROR_COPY } from "@/lib/copy/nobi-copy";
import type { EntityType } from "@/lib/db";

export const WORKER_SIGNATURE_HEADER = "X-Nobitax-Signature";
export const WORKER_TIMESTAMP_HEADER = "X-Nobitax-Timestamp";

export interface WorkerArtifactDescriptor {
  kind: string;
  filename: string;
  content_type: string;
  sha256: string;
  size_bytes: number;
  encoding: "utf-8" | "base64";
  content: string;
}

export type DeliverableRenderKind = "risk_audit" | "filing_pack" | "tax_rescue";

export interface WorkerRenderResponse {
  status: "ok";
  kind: DeliverableRenderKind;
  watermark: string;
  pdf_available: boolean;
  pdf_backend: string | null;
  artifacts: WorkerArtifactDescriptor[];
  renderedBy: "python_worker" | "deterministic_fallback";
}

export interface WorkerOcrRedactResponse {
  status: "ok" | "refused";
  refusal_message?: string;
  candidate_fields: Array<{
    field_key: string;
    label: string;
    value: string | number;
    confidence: number;
    needs_confirmation: boolean;
  }>;
  masked_identifiers_count: number;
  processedBy: "python_worker" | "deterministic_fallback";
}

export class WorkerRenderError extends Error {
  readonly code:
    | "worker_xlsx_render_unavailable"
    | "worker_xlsx_invalid_zip"
    | "worker_xlsx_missing"
    | "worker_pdf_invalid"
    | "worker_docx_invalid"
    | "worker_render_failed"
    | "worker_hmac_unconfigured";

  constructor(
    code:
      | "worker_xlsx_render_unavailable"
      | "worker_xlsx_invalid_zip"
      | "worker_xlsx_missing"
      | "worker_pdf_invalid"
      | "worker_docx_invalid"
      | "worker_render_failed"
      | "worker_hmac_unconfigured",
    message: string,
  ) {
    super(message);
    this.name = "WorkerRenderError";
    this.code = code;
  }
}

export function resolveWorkerUrl(override?: string): string {
  return (
    override ??
    process.env.NOBITAX_WORKER_URL ??
    process.env.WORKER_URL ??
    ""
  ).trim();
}

export function resolveWorkerHmacSecret(override?: string): string | null {
  const configured = (
    override ??
    process.env.NOBITAX_WORKER_HMAC_SECRET ??
    ""
  ).trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "test") {
    return "dev-worker-hmac-secret";
  }
  return null;
}

export function computeWorkerHmacSignature(
  bodyBytes: Uint8Array | string,
  secret: string,
  timestampSeconds?: string,
): string {
  const raw =
    typeof bodyBytes === "string"
      ? Buffer.from(bodyBytes, "utf8")
      : Buffer.from(bodyBytes);
  const payload = timestampSeconds
    ? Buffer.concat([Buffer.from(`${timestampSeconds}.`, "utf8"), raw])
    : raw;
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function buildSignedWorkerHeaders(
  bodyJson: string,
  secret?: string,
  timestampSeconds: string = String(Math.floor(Date.now() / 1000)),
): Record<string, string> {
  const effectiveSecret = resolveWorkerHmacSecret(secret);
  if (!effectiveSecret) {
    throw new WorkerRenderError(
      "worker_hmac_unconfigured",
      "NOBITAX_WORKER_HMAC_SECRET is not configured; refusing unsigned worker call.",
    );
  }
  const sig = computeWorkerHmacSignature(bodyJson, effectiveSecret, timestampSeconds);
  return {
    "Content-Type": "application/json",
    [WORKER_TIMESTAMP_HEADER]: timestampSeconds,
    [WORKER_SIGNATURE_HEADER]: `sha256=${sig}`,
  };
}

export function buildDraftWatermark(asOfDate: string): string {
  return `BẢN NHÁP THAM KHẢO — NOBITAX (Cập nhật luật đến ${asOfDate} · Kiểm tra lại trước khi nộp)`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeSlug(input: string): string {
  return (
    input
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 36) || "entity"
  );
}

export function hasPkZipHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

/**
 * Build a minimal valid PKZIP archive buffer (starts with `PK\x03\x04`) for explicit test-mock mode ONLY.
 * NEVER used in production/dev; NEVER emits CSV text as `.xlsx`.
 */
function buildTestFixtureZipXlsxBytes(markerText: string): Buffer {
  const filename = Buffer.from("[Content_Types].xml", "utf8");
  const content = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><!-- ${markerText.replace(/--/g, "-")} --></Types>`,
    "utf8",
  );
  // Minimal valid ZIP local file header + central directory + EOCD (STORE method = 0, CRC32 = 0 for fixture)
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
  localHeader.writeUInt16LE(20, 4); // version needed
  localHeader.writeUInt16LE(0, 6); // flags
  localHeader.writeUInt16LE(0, 8); // compression: STORE
  localHeader.writeUInt16LE(0, 10); // mod time
  localHeader.writeUInt16LE(0, 12); // mod date
  localHeader.writeUInt32LE(0, 14); // crc32
  localHeader.writeUInt32LE(content.byteLength, 18); // compressed size
  localHeader.writeUInt32LE(content.byteLength, 22); // uncompressed size
  localHeader.writeUInt16LE(filename.byteLength, 26); // filename length
  localHeader.writeUInt16LE(0, 28); // extra length

  const centralOffset = localHeader.byteLength + filename.byteLength + content.byteLength;
  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0, 8);
  centralHeader.writeUInt16LE(0, 10);
  centralHeader.writeUInt16LE(0, 12);
  centralHeader.writeUInt16LE(0, 14);
  centralHeader.writeUInt32LE(0, 16);
  centralHeader.writeUInt32LE(content.byteLength, 20);
  centralHeader.writeUInt32LE(content.byteLength, 24);
  centralHeader.writeUInt16LE(filename.byteLength, 28);
  centralHeader.writeUInt16LE(0, 30);
  centralHeader.writeUInt16LE(0, 32);
  centralHeader.writeUInt16LE(0, 34);
  centralHeader.writeUInt16LE(0, 36);
  centralHeader.writeUInt32LE(0, 38);
  centralHeader.writeUInt32LE(0, 42);

  const centralSize = centralHeader.byteLength + filename.byteLength;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, filename, content, centralHeader, filename, eocd]);
}

export function hasPdfHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

function validateWorkerArtifacts(
  artifacts: WorkerArtifactDescriptor[],
  kind: DeliverableRenderKind,
): void {
  let validXlsxCount = 0;
  for (const art of artifacts) {
    const lowerName = art.filename.toLowerCase();
    const isXlsx =
      lowerName.endsWith(".xlsx") ||
      art.content_type.includes("spreadsheetml");
    const isDocx =
      lowerName.endsWith(".docx") ||
      art.content_type.includes("wordprocessingml");
    const isPdf =
      lowerName.endsWith(".pdf") ||
      art.content_type.includes("application/pdf");

    if (!isXlsx && !isDocx && !isPdf) continue;

    const bytes =
      art.encoding === "base64"
        ? Buffer.from(art.content, "base64")
        : Buffer.from(art.content, "utf8");

    if (isXlsx) {
      if (!hasPkZipHeader(bytes)) {
        throw new WorkerRenderError(
          "worker_xlsx_invalid_zip",
          `Worker returned invalid .xlsx artifact (${art.filename}) without PKZIP header.`,
        );
      }
      validXlsxCount += 1;
    } else if (isDocx) {
      if (!hasPkZipHeader(bytes)) {
        throw new WorkerRenderError(
          "worker_docx_invalid",
          `Worker returned invalid .docx artifact (${art.filename}) without PKZIP header.`,
        );
      }
    } else if (isPdf) {
      if (!hasPdfHeader(bytes)) {
        throw new WorkerRenderError(
          "worker_pdf_invalid",
          `Worker returned invalid .pdf artifact (${art.filename}) without %PDF- header.`,
        );
      }
    }
  }

  if ((kind === "filing_pack" || kind === "tax_rescue") && validXlsxCount === 0) {
    throw new WorkerRenderError(
      "worker_xlsx_missing",
      `Worker returned ${kind} response without any valid .xlsx workbook.`,
    );
  }
}

/**
 * Deterministic fallback renderer for `risk_audit` (HTML + RFC 5545 `.ics`).
 * For `filing_pack`, NEVER fabricates CSV bytes as `.xlsx`; only returns a clearly marked
 * PKZIP test fixture when explicitly requested in `NODE_ENV === "test"` with `allowTestFixtureXlsx: true`.
 */
function buildFallbackRenderResponse(
  payload: {
    kind: DeliverableRenderKind;
    snapshot: Record<string, unknown>;
  },
  options?: { allowTestFixtureXlsx?: boolean },
): WorkerRenderResponse {
  const snap = payload.snapshot;
  const entityName = String(snap.entity_name ?? "Ho_so");
  const entityType = String(snap.entity_type ?? "hkd") as EntityType;
  const taxYear = Number(snap.tax_year ?? 2026);
  const asOfDate = String(snap.as_of_date ?? "2026-12-13");
  const versionSet = String(snap.version_set ?? "vset_2026_12_seed_01");
  const slug = safeSlug(entityName);
  const watermark = buildDraftWatermark(asOfDate);

  const artifacts: WorkerArtifactDescriptor[] = [];

  if (payload.kind === "risk_audit") {
    const audit = snap.audit as RiskAuditOutput | undefined;
    const rowsHtml = (audit?.categories ?? [])
      .map(
        (c) =>
          `<tr><td>${escapeHtml(c.id)}</td><td>${escapeHtml(c.label)}</td><td>${escapeHtml(c.badgeFull)}</td><td>${escapeHtml(c.summary)}</td><td>${escapeHtml(c.legalBasis)}</td></tr>`,
      )
      .join("\n");

    const html = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>Báo cáo Kiểm tra Rủi ro Thuế — ${escapeHtml(entityName)}</title></head>
<body>
  <header>
    <p class="watermark">${escapeHtml(watermark)}</p>
    <h1>Báo cáo Kiểm tra Rủi ro Thuế (14 hạng mục tuân thủ HKD &amp; TNCN ${taxYear})</h1>
    <p>Chủ thể: ${escapeHtml(entityName)} · Tổng trạng thái: <strong>${escapeHtml(audit?.overallBadgeFull ?? "")}</strong></p>
    ${audit?.greenSubcopy ? `<p>${escapeHtml(audit.greenSubcopy)}</p>` : ""}
  </header>
  <table>
    <thead><tr><th>Mã</th><th>Hạng mục</th><th>Trạng thái</th><th>Phát hiện</th><th>Căn cứ pháp lý</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;
    const htmlBytes = Buffer.from(html, "utf8");
    artifacts.push({
      kind: "risk_audit_html",
      filename: `Bao_cao_rui_ro_${slug}_${taxYear}.html`,
      content_type: "text/html; charset=utf-8",
      sha256: createHash("sha256").update(htmlBytes).digest("hex"),
      size_bytes: htmlBytes.byteLength,
      encoding: "utf-8",
      content: html,
    });

    const cal = generateTaxCalendarIcs(
      {
        entityType,
        taxYear,
        entityDisplayName: entityName,
      },
      {
        taxpayerKey: String(snap.taxpayer_key ?? "self"),
        entityId: String(snap.entity_id ?? "ent"),
        asOfDate,
        versionSet,
      },
    );
    const icsText =
      cal.data?.icsContent ??
      `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Nobitax//Tax Calendar//VI\r\nEND:VCALENDAR\r\n`;
    const icsBytes = Buffer.from(icsText, "utf8");
    artifacts.push({
      kind: "tax_calendar_ics",
      filename: `Lich_thue_${slug}_${taxYear}.ics`,
      content_type: "text/calendar; charset=utf-8",
      sha256: createHash("sha256").update(icsBytes).digest("hex"),
      size_bytes: icsBytes.byteLength,
      encoding: "utf-8",
      content: icsText,
    });
  } else if (payload.kind === "tax_rescue") {
    if (!(process.env.NODE_ENV === "test" && options?.allowTestFixtureXlsx === true)) {
      throw new WorkerRenderError(
        "worker_xlsx_render_unavailable",
        "Python worker is unavailable for tax_rescue .xlsx rendering.",
      );
    }
    const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Hồ Sơ Gỡ Rối &amp; Giải Trình Thuế — ${escapeHtml(entityName)}</title></head><body><p class="watermark">${escapeHtml(watermark)}</p><h1>Hồ Sơ Gỡ Rối &amp; Giải Trình Thuế — ${escapeHtml(entityName)} (${taxYear})</h1></body></html>`;
    const htmlBytes = Buffer.from(html, "utf8");
    artifacts.push({
      kind: "tax_rescue_dossier_html",
      filename: `Nobitax_HoSo_GoRoi_${slug}_${taxYear}.html`,
      content_type: "text/html; charset=utf-8",
      sha256: createHash("sha256").update(htmlBytes).digest("hex"),
      size_bytes: htmlBytes.byteLength,
      encoding: "utf-8",
      content: html,
    });
    const fixtureZipBytes = buildTestFixtureZipXlsxBytes(
      `NOBITAX_TEST_FIXTURE_RESCUE_XLSX:${entityName}:${taxYear}:${watermark}`,
    );
    artifacts.push({
      kind: "tax_rescue_workbook_xlsx",
      filename: `Nobitax_GoRoi_DoiSoat_${slug}_${taxYear}.xlsx`,
      content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sha256: createHash("sha256").update(fixtureZipBytes).digest("hex"),
      size_bytes: fixtureZipBytes.byteLength,
      encoding: "base64",
      content: fixtureZipBytes.toString("base64"),
    });
  } else {
    // Fail closed for filing_pack .xlsx rendering whenever the Python worker is unavailable!
    if (!(process.env.NODE_ENV === "test" && options?.allowTestFixtureXlsx === true)) {
      throw new WorkerRenderError(
        "worker_xlsx_render_unavailable",
        "Python worker is unavailable for filing_pack .xlsx rendering; refusing to emit fake CSV-as-.xlsx.",
      );
    }

    const variant = String(snap.variant ?? "hkd");
    const ledgerCode = String(snap.ledger_code ?? "S2a");
    const html = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>Bộ Hồ Sơ Khai Thuế — ${escapeHtml(entityName)}</title></head>
<body>
  <p class="watermark">${escapeHtml(watermark)}</p>
  <h1>Hướng dẫn đối chiếu khai thuế (${escapeHtml(variant.toUpperCase())}) — ${escapeHtml(entityName)} (${taxYear})</h1>
  <p>Mẫu tham khảo: ${escapeHtml(ledgerCode)} · Quy định cập nhật đến ${escapeHtml(asOfDate)}.</p>
</body>
</html>`;
    const htmlBytes = Buffer.from(html, "utf8");
    artifacts.push({
      kind: "filing_guide_html",
      filename: `Huong_dan_khai_thue_${slug}_${taxYear}.html`,
      content_type: "text/html; charset=utf-8",
      sha256: createHash("sha256").update(htmlBytes).digest("hex"),
      size_bytes: htmlBytes.byteLength,
      encoding: "utf-8",
      content: html,
    });

    const fixtureZipBytes = buildTestFixtureZipXlsxBytes(
      `NOBITAX_TEST_FIXTURE_XLSX:${entityName}:${taxYear}:${watermark}`,
    );
    artifacts.push({
      kind: variant === "pit" ? "pit_workbook_xlsx" : "hkd_workbook_xlsx",
      filename:
        variant === "pit"
          ? `Tong_hop_TNCN_${slug}_${taxYear}.xlsx`
          : `So_doanh_thu_${ledgerCode}_${slug}_${taxYear}.xlsx`,
      content_type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sha256: createHash("sha256").update(fixtureZipBytes).digest("hex"),
      size_bytes: fixtureZipBytes.byteLength,
      encoding: "base64",
      content: fixtureZipBytes.toString("base64"),
    });
  }

  return {
    status: "ok",
    kind: payload.kind,
    watermark,
    pdf_available: false,
    pdf_backend: null,
    artifacts,
    renderedBy: "deterministic_fallback",
  };
}

/**
 * Call `worker/` HMAC-signed `POST /internal/render` endpoint using `NOBITAX_WORKER_URL ?? WORKER_URL`.
 * For `filing_pack`, NEVER falls back to CSV-as-`.xlsx` — fails closed with `WorkerRenderError`
 * unless explicitly in `NODE_ENV === "test"` with `allowTestFixtureXlsx: true`.
 */
export async function renderDeliverableWithWorker(
  payload: {
    kind: DeliverableRenderKind;
    snapshot: Record<string, unknown>;
    try_pdf?: boolean;
  },
  options?: {
    workerUrl?: string;
    hmacSecret?: string;
    fetchImpl?: typeof fetch;
    allowOfflineFallback?: boolean;
    allowTestFixtureXlsx?: boolean;
  },
): Promise<WorkerRenderResponse> {
  const workerUrl = resolveWorkerUrl(options?.workerUrl);
  const allowFallback = options?.allowOfflineFallback ?? true;

  if (!workerUrl) {
    if (!allowFallback) {
      throw new WorkerRenderError(
        "worker_xlsx_render_unavailable",
        "Worker URL is not configured (NOBITAX_WORKER_URL / WORKER_URL).",
      );
    }
    return buildFallbackRenderResponse(payload, {
      allowTestFixtureXlsx: options?.allowTestFixtureXlsx,
    });
  }

  const bodyJson = JSON.stringify(payload);
  const headers = buildSignedWorkerHeaders(bodyJson, options?.hmacSecret);
  const fetchFn = options?.fetchImpl ?? fetch;

  try {
    const res = await fetchFn(`${workerUrl.replace(/\/+$/, "")}/internal/render`, {
      method: "POST",
      headers,
      body: bodyJson,
    });
    if (!res.ok) {
      const detail = await res.text();
      throw new WorkerRenderError(
        "worker_render_failed",
        `worker_render_http_${res.status}:${detail}`,
      );
    }
    const json = (await res.json()) as Omit<WorkerRenderResponse, "renderedBy">;
    validateWorkerArtifacts(json.artifacts ?? [], payload.kind);
    return {
      ...json,
      renderedBy: "python_worker",
    };
  } catch (err) {
    // NEVER silently fall back to fake CSV-as-.xlsx for filing_pack when worker fails!
    if (payload.kind === "filing_pack") {
      if (err instanceof WorkerRenderError) throw err;
      throw new WorkerRenderError(
        "worker_render_failed",
        err instanceof Error ? err.message : "worker_render_failed",
      );
    }
    if (allowFallback) {
      return buildFallbackRenderResponse(payload, {
        allowTestFixtureXlsx: options?.allowTestFixtureXlsx,
      });
    }
    throw err;
  }
}

/**
 * Call `worker/` HMAC-signed `POST /internal/ocr-redact` endpoint for local OCR & PII redaction.
 * NEVER sends any image to an LLM! Refuses unredactable layouts with the locked string (F1.4-06).
 */
export async function callWorkerOcrRedact(
  payload: {
    image_base64?: string;
    raw_text?: string;
    consent_granted: boolean;
    layout_separable?: boolean;
  },
  options?: {
    workerUrl?: string;
    hmacSecret?: string;
    fetchImpl?: typeof fetch;
    allowOfflineFallback?: boolean;
  },
): Promise<WorkerOcrRedactResponse> {
  if (!payload.consent_granted) {
    return {
      status: "refused",
      refusal_message: "Chưa có xác nhận đồng ý xử lý chứng từ (sensitive_doc_processing).",
      candidate_fields: [],
      masked_identifiers_count: 0,
      processedBy: "deterministic_fallback",
    };
  }

  const workerUrl = resolveWorkerUrl(options?.workerUrl);
  const allowFallback = options?.allowOfflineFallback ?? true;

  if (workerUrl) {
    const bodyJson = JSON.stringify(payload);
    const headers = buildSignedWorkerHeaders(bodyJson, options?.hmacSecret);
    const fetchFn = options?.fetchImpl ?? fetch;
    try {
      const res = await fetchFn(
        `${workerUrl.replace(/\/+$/, "")}/internal/ocr-redact`,
        {
          method: "POST",
          headers,
          body: bodyJson,
        },
      );
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        return {
          status: json.status === "ok" ? "ok" : "refused",
          refusal_message:
            typeof json.refusal_message === "string"
              ? json.refusal_message
              : undefined,
          candidate_fields: Array.isArray(json.candidate_fields)
            ? (json.candidate_fields as WorkerOcrRedactResponse["candidate_fields"])
            : [],
          masked_identifiers_count: Number(json.masked_identifiers_count ?? 0),
          processedBy: "python_worker",
        };
      }
      if (!allowFallback) {
        throw new Error(`worker_ocr_http_${res.status}`);
      }
    } catch (err) {
      if (!allowFallback) throw err;
    }
  }

  // Deterministic local fallback matching `worker/ocr/redact.py` contract
  if (payload.layout_separable === false) {
    return {
      status: "refused",
      refusal_message: UPLOAD_ERROR_COPY.unredactablePhoto,
      candidate_fields: [],
      masked_identifiers_count: 0,
      processedBy: "deterministic_fallback",
    };
  }

  const rawText = payload.raw_text ?? "";
  const idMatches = rawText.match(/\b0\d{11}\b|\b\d{10,16}\b/g) ?? [];
  const moneyMatches = rawText.match(/\b\d{1,3}(?:[.,]\d{3}){2,}\b/g) ?? [];

  const candidateFields = moneyMatches.slice(0, 5).map((m, i) => ({
    field_key: `ocr_amount_${i + 1}`,
    label: `Số tiền đọc từ chứng từ #${i + 1}`,
    value: Number(m.replace(/[.,]/g, "")),
    confidence: 0.72,
    needs_confirmation: true,
  }));

  return {
    status: "ok",
    candidate_fields: candidateFields,
    masked_identifiers_count: idMatches.length,
    processedBy: "deterministic_fallback",
  };
}
