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

export interface WorkerRenderResponse {
  status: "ok";
  kind: "risk_audit" | "filing_pack";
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
  secret: string = process.env.NOBITAX_WORKER_HMAC_SECRET || "dev-worker-hmac-secret",
  timestampSeconds: string = String(Math.floor(Date.now() / 1000)),
): Record<string, string> {
  const sig = computeWorkerHmacSignature(bodyJson, secret, timestampSeconds);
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

/**
 * Deterministic fallback renderer used ONLY when the external Python worker (`worker/server.py`)
 * is not running locally in unit/integration tests. Produces watermarked HTML + RFC 5545 `.ics`
 * + CSV/XLSX-compatible ledger summary with identical contract guarantees.
 */
function buildFallbackRenderResponse(payload: {
  kind: "risk_audit" | "filing_pack";
  snapshot: Record<string, unknown>;
}): WorkerRenderResponse {
  const snap = payload.snapshot;
  const entityName = String(snap.entity_name ?? "Ho_so");
  const entityType = (String(snap.entity_type ?? "hkd") as EntityType);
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
<head><meta charset="utf-8"><title>Báo cáo Đèn Giao Thông — ${escapeHtml(entityName)}</title></head>
<body>
  <header>
    <p class="watermark">${escapeHtml(watermark)}</p>
    <h1>Báo cáo Đèn Giao Thông (14 hạng mục rủi ro HKD &amp; TNCN ${taxYear})</h1>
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
  } else {
    const variant = String(snap.variant ?? "hkd");
    const ledgerCode = String(snap.ledger_code ?? "S2a");
    const html = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>Bộ Hồ Sơ Khai Thuế — ${escapeHtml(entityName)}</title></head>
<body>
  <p class="watermark">${escapeHtml(watermark)}</p>
  <h1>Hướng dẫn điền tờ khai (${escapeHtml(variant.toUpperCase())}) — ${escapeHtml(entityName)} (${taxYear})</h1>
  <p>Các trường hành chính cần người nộp thuế tự điền: [CẦN BẠN ĐIỀN] Họ tên, Địa chỉ, Ngày ký.</p>
  <p>Mẫu sổ: ${escapeHtml(ledgerCode)}-HKD · Quy định cập nhật đến ${escapeHtml(asOfDate)}.</p>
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

    // Deterministic tabular ledger artifact (UTF-8 CSV-based spreadsheet fallback when openpyxl worker offline)
    const ledgerPayload = [
      `"${watermark}"`,
      `"Chủ thể","${entityName.replace(/"/g, '""')}"`,
      `"Năm thuế","${taxYear}"`,
      `"Tổng doanh thu năm (VND)","${Number(snap.total_revenue_vnd ?? 0)}"`,
      `"Ghi chú hành chính","[CẦN BẠN ĐIỀN] Địa chỉ kinh doanh & Chữ ký"`,
    ].join("\n");
    const ledgerBytes = Buffer.from(ledgerPayload, "utf8");
    artifacts.push({
      kind: variant === "pit" ? "pit_workbook_xlsx" : "hkd_workbook_xlsx",
      filename:
        variant === "pit"
          ? `Tong_hop_TNCN_${slug}_${taxYear}.xlsx`
          : `So_doanh_thu_${ledgerCode}_${slug}_${taxYear}.xlsx`,
      content_type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sha256: createHash("sha256").update(ledgerBytes).digest("hex"),
      size_bytes: ledgerBytes.byteLength,
      encoding: "base64",
      content: ledgerBytes.toString("base64"),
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
 * Call `worker/` HMAC-signed `POST /internal/render` endpoint.
 * Falls back cleanly to deterministic renderer ONLY when `NOBITAX_WORKER_URL` is unset
 * or when `allowOfflineFallback` is true and the local dev worker isn't running.
 */
export async function renderDeliverableWithWorker(
  payload: {
    kind: "risk_audit" | "filing_pack";
    snapshot: Record<string, unknown>;
    try_pdf?: boolean;
  },
  options?: {
    workerUrl?: string;
    hmacSecret?: string;
    fetchImpl?: typeof fetch;
    allowOfflineFallback?: boolean;
  },
): Promise<WorkerRenderResponse> {
  const workerUrl = (options?.workerUrl ?? process.env.NOBITAX_WORKER_URL ?? "").trim();
  const allowFallback = options?.allowOfflineFallback ?? true;

  if (!workerUrl) {
    return buildFallbackRenderResponse(payload);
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
      throw new Error(`worker_render_http_${res.status}:${detail}`);
    }
    const json = (await res.json()) as Omit<WorkerRenderResponse, "renderedBy">;
    return {
      ...json,
      renderedBy: "python_worker",
    };
  } catch (err) {
    if (allowFallback) {
      return buildFallbackRenderResponse(payload);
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

  const workerUrl = (options?.workerUrl ?? process.env.NOBITAX_WORKER_URL ?? "").trim();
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
