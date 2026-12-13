"use client";

import { useEffect, useRef, useState } from "react";
import { UPLOAD_ERROR_COPY } from "@/lib/copy/nobi-copy";
import { Dialog } from "./Dialog";
import { EntityReadinessRing } from "./EntityReadinessRing";
import { Icon } from "./Icon";
import { ScopedDocConsent } from "./ScopedDocConsent";
import { useShell } from "./ShellContext";
import {
  ApiError,
  getChecklist,
  getConsent,
  parseUploadedDoc,
  putUploadBytes,
  requestUploadSlot,
  type ParseSourceKind,
} from "./client/api";
import { DRAFT_UI } from "./copy/ui-copy";
import { formatBytes } from "./format";

const MAX_BYTES = 25 * 1024 * 1024;
const QUARTERS = ["Q1", "Q2", "Q3", "Q4"] as const;

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  xml: "application/xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};
const ALLOWED_MIME = new Set(Object.values(MIME_BY_EXT).concat(["text/xml"]));

function resolveMime(file: File): string | null {
  if (file.type && ALLOWED_MIME.has(file.type)) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? null;
}

function inferSourceKind(filename: string): ParseSourceKind {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  const lower = filename.toLowerCase();
  if (ext === "xml") return "einvoice_xml";
  if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp" || ext === "heic" || ext === "heif") return "ocr_photo";
  if (lower.includes("shopee")) return "shopee_settlement";
  if (lower.includes("tiktok")) return "tiktok_settlement";
  if (lower.includes("misa")) return "misa_sales";
  return "bank_statement";
}

export interface ChatUploadResult {
  filename: string;
  sizeBytes: number;
  doneCount: number;
  totalCount: number;
  missingSummaryList: string[];
  complete: boolean;
}

/**
 * Chat-first inline upload sheet opened directly from the composer 📎 or `+` menu.
 * Handles scoped `sensitive_doc_processing` consent in-place, uploads to the private vault,
 * runs `parse_uploaded_doc`, and returns the result straight into the conversation.
 */
export function ChatUploadSheet({
  open,
  initialSourceKind,
  onClose,
  onUploaded,
}: {
  open: boolean;
  initialSourceKind?: ParseSourceKind;
  onClose: () => void;
  onUploaded: (result: ChatUploadResult) => void;
}) {
  const { activeEntity, toast } = useShell();
  const [granted, setGranted] = useState<boolean | null>(null);
  const [periods, setPeriods] = useState<string[]>(["Q1", "Q2", "Q3", "Q4"]);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setStatusText(null);
    setBusy(false);
    getConsent()
      .then((res) => setGranted(res.snapshot.documentGrantCurrent))
      .catch(() => setGranted(false));
  }, [open]);

  function toggleQuarter(q: string) {
    setPeriods((prev) =>
      prev.includes(q) ? prev.filter((item) => item !== q) : [...prev, q],
    );
  }

  async function handleFile(file: File | undefined) {
    if (!file || busy) return;
    setError(null);

    if (file.size > MAX_BYTES) {
      setError(UPLOAD_ERROR_COPY.tooLarge);
      return;
    }
    const mimeType = resolveMime(file);
    if (!mimeType) {
      setError(UPLOAD_ERROR_COPY.unsupported);
      return;
    }

    setBusy(true);
    setStatusText(`Đang tải ${file.name} (${formatBytes(file.size)})...`);
    try {
      const slot = await requestUploadSlot({
        filename: file.name,
        mimeType,
        sizeBytes: file.size,
        entityId: activeEntity?.id,
      });
      await putUploadBytes(slot.upload.url, file, (fraction) => {
        setStatusText(
          `Đang tải ${file.name} (${Math.round(fraction * 100)}%)...`,
        );
      });

      setStatusText("Nobi đang đọc và đối chiếu chứng từ...");
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
      const text = ext === "csv" || ext === "xml" ? await file.text() : undefined;
      const inferred = inferSourceKind(file.name);
      const sourceKind: ParseSourceKind =
        inferred === "bank_statement" && initialSourceKind ? initialSourceKind : inferred;

      await parseUploadedDoc({
        entityId: activeEntity?.id,
        documentId: slot.document.id,
        sourceKind,
        periods: periods.length > 0 ? periods : ["Q1", "Q2", "Q3", "Q4"],
        csvText: ext === "csv" ? text : undefined,
        xmlText: sourceKind === "einvoice_xml" ? text : undefined,
      });

      const checklist = await getChecklist(activeEntity?.id);
      toast(`Đã tải và đọc xong ${file.name}`);
      onUploaded({
        filename: file.name,
        sizeBytes: file.size,
        doneCount: checklist.doneCount,
        totalCount: checklist.totalCount,
        missingSummaryList: checklist.missingSummaryList,
        complete: checklist.complete,
      });
      onClose();
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      setError(api?.message || DRAFT_UI.genericError);
    } finally {
      setBusy(false);
      setStatusText(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Dialog open={open} onClose={onClose} variant="sheet" title="Gửi ảnh chụp & chứng từ">
      {granted === null ? (
        <div className="py-6 text-center">
          <span className="nx-cap inline-flex items-center gap-2">
            <span className="nx-spin" aria-hidden />
            {DRAFT_UI.loading}
          </span>
        </div>
      ) : !granted ? (
        <ScopedDocConsent onGranted={() => setGranted(true)} />
      ) : (
        <div className="grid gap-3.5">
          {activeEntity ? (
            <EntityReadinessRing
              entityId={activeEntity.id}
              entityType={activeEntity.entityType}
              entityName={activeEntity.customName}
              compact
            />
          ) : null}

          <p className="nx-sub" style={{ fontSize: 14 }}>
            Gửi ảnh chụp màn hình (ngân hàng, eTax, Shopee...), ảnh hóa đơn, PDF, Excel, CSV hoặc XML — Nobi tự đọc, che thông tin nhạy cảm và đối chiếu ngay trong chat.
          </p>

          <div>
            <div className="nx-lbl mb-1.5">Chứng từ thuộc quý nào? (có thể chọn nhiều)</div>
            <div className="flex flex-wrap gap-2">
              {QUARTERS.map((q) => {
                const active = periods.includes(q);
                return (
                  <button
                    key={q}
                    type="button"
                    className={`nx-btn sm ${active ? "nx-btn-s" : "nx-btn-o"}`}
                    onClick={() => toggleQuarter(q)}
                    disabled={busy}
                  >
                    {q}
                  </button>
                );
              })}
            </div>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="image/*,.csv,.xml,.xlsx,.xls,.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />

          <button
            type="button"
            className="nx-btn nx-btn-p block"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="upload-simple" />}
            {busy ? statusText || "Đang xử lý..." : "Chọn ảnh chụp hoặc file chứng từ"}
          </button>

          <p className="nx-cap text-center" style={{ color: "var(--tx2)" }}>
            Hỗ trợ ảnh chụp màn hình, JPG/PNG/HEIC/WebP, PDF, Excel, CSV, XML (tối đa 25 MB). Ảnh được OCR cục bộ.
          </p>

          {error ? (
            <div className="nx-banner risk" role="alert">
              <Icon name="warning-circle" />
              <span>{error}</span>
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
