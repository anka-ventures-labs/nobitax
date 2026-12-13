"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { UPLOAD_ERROR_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { ScopedDocConsent } from "../ScopedDocConsent";
import { useShell } from "../ShellContext";
import { ApiError, getConsent, putUploadBytes, requestUploadSlot } from "../client/api";
import { copyText } from "../client/hooks";
import { DRAFT_UI, LOCKED_RETRIEVAL, fill } from "../copy/ui-copy";
import { formatBytes } from "../format";

const MAX_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  xml: "application/xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};
const ALLOWED_MIME = new Set(Object.values(MIME_BY_EXT).concat(["text/xml"]));

function resolveMime(file: File): string | null {
  if (file.type && ALLOWED_MIME.has(file.type)) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? null;
}

type GuideId = "misa" | "shopee" | "bank" | "etax";
const GUIDES: { id: GuideId; tab: string; software: string }[] = [
  { id: "misa", tab: "MISA eShop", software: "MISA eShop" },
  { id: "shopee", tab: "Shopee Seller Center", software: "Shopee Seller Center" },
  { id: "bank", tab: "Techcombank / VCB", software: "Techcombank / Vietcombank" },
  { id: "etax", tab: "eTax Mobile", software: "eTax Mobile" },
];

function guideForStack(stack: string[]): GuideId {
  const joined = stack.join(" ").toLowerCase();
  if (joined.includes("misa")) return "misa";
  if (joined.includes("shopee")) return "shopee";
  if (joined.includes("etax") || joined.includes("hr")) return "etax";
  if (joined.includes("sao kê")) return "bank";
  return "misa";
}

interface UploadRow {
  key: string;
  name: string;
  size: number;
  state: "uploading" | "done" | "error";
  progress: number;
  message?: string;
}

/** `/tai-lieu` — scoped document consent → guided retrieval + real vault upload (M11–M12). */
export function UploadScreen() {
  const { activeEntity, session, toast } = useShell();
  const [granted, setGranted] = useState<boolean | null>(null);
  const [guide, setGuide] = useState<GuideId>("misa");
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getConsent()
      .then((res) => setGranted(res.snapshot.documentGrantCurrent))
      .catch(() => setGranted(false));
  }, []);

  useEffect(() => {
    if (activeEntity) setGuide(guideForStack(activeEntity.softwareStack));
  }, [activeEntity]);

  const patch = useCallback(
    (key: string, next: Partial<UploadRow>) =>
      setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...next } : r))),
    [],
  );

  const uploadOne = useCallback(
    async (file: File) => {
      const key = `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setRows((prev) => [{ key, name: file.name, size: file.size, state: "uploading", progress: 0 }, ...prev]);
      if (file.size > MAX_BYTES) {
        patch(key, { state: "error", message: UPLOAD_ERROR_COPY.tooLarge });
        return;
      }
      const mimeType = resolveMime(file);
      if (!mimeType || file.size === 0) {
        patch(key, { state: "error", message: UPLOAD_ERROR_COPY.unsupported });
        return;
      }
      try {
        const slot = await requestUploadSlot({
          filename: file.name,
          mimeType,
          sizeBytes: file.size,
          entityId: activeEntity?.id,
        });
        await putUploadBytes(slot.upload.url, file, (fraction) => patch(key, { progress: fraction }));
        patch(key, { state: "done", progress: 1 });
      } catch (err) {
        const api = err instanceof ApiError ? err : null;
        if (api?.code === "scoped_document_consent_required") {
          setGranted(false);
        }
        const message =
          api?.code === "file_too_large" || api?.code === "invalid_size"
            ? UPLOAD_ERROR_COPY.tooLarge
            : api?.code === "unsupported_mime_type"
              ? UPLOAD_ERROR_COPY.unsupported
              : DRAFT_UI.genericError;
        patch(key, { state: "error", message });
      }
    },
    [activeEntity?.id, patch],
  );

  const handleFiles = (list: FileList | null) => {
    if (!list) return;
    Array.from(list).forEach((file) => void uploadOne(file));
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    handleFiles(event.dataTransfer.files);
  };

  const g = GUIDES.find((x) => x.id === guide) ?? GUIDES[0];
  const hrMessage = fill(LOCKED_RETRIEVAL.hrTemplate, {
    HoTen: session?.account.displayName ?? "...",
    Nam: activeEntity?.taxYear ?? new Date().getFullYear(),
  });

  return (
    <PageColumn>
      <div className="mb-4">
        {activeEntity ? (
          <div className="nx-crumb tabular-nums">
            {activeEntity.customName} · Kỳ {activeEntity.taxYear}
          </div>
        ) : null}
        <h1 className="nx-h1">{DRAFT_UI.uploadTitle}</h1>
      </div>

      {granted === null ? (
        <div className="nx-cap flex items-center gap-2" aria-live="polite">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.loading}
        </div>
      ) : null}

      {granted === false ? <ScopedDocConsent onGranted={(s) => setGranted(s.documentGrantCurrent)} /> : null}

      {granted ? (
        <>
          <section className="nx-card lift" aria-labelledby="guide-h">
            <div className="nx-tabs" role="tablist" aria-label={fill(LOCKED_RETRIEVAL.header, { SoftwareName: "" })}>
              {GUIDES.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  role="tab"
                  aria-selected={guide === x.id}
                  onClick={() => setGuide(x.id)}
                >
                  {x.tab}
                </button>
              ))}
            </div>
            <h2 id="guide-h" className="nx-h3 mt-4">
              {fill(LOCKED_RETRIEVAL.header, { SoftwareName: g.software })}
            </h2>
            <p className="nx-cap">{LOCKED_RETRIEVAL.subtitle}</p>

            {guide !== "etax" ? (
              <>
                <ol className="mt-3 grid gap-2">
                  {LOCKED_RETRIEVAL.playbooks[guide].steps.map((s) => (
                    <li key={s} style={{ fontSize: 15, lineHeight: "23px" }}>
                      {s}
                    </li>
                  ))}
                </ol>
                <div className="mt-3 rounded-2xl p-3" style={{ background: "var(--surf2)" }}>
                  <div className="nx-eyebrow">{LOCKED_RETRIEVAL.fileLabel}</div>
                  <div className="mt-1 flex items-start gap-2" style={{ fontSize: 14 }}>
                    <Icon name="table" size="sm" className="mt-1" />
                    <span>{LOCKED_RETRIEVAL.playbooks[guide].file}</span>
                  </div>
                </div>
                <div className="nx-banner warn mt-3">
                  <Icon name="warning" />
                  <span>
                    <b>{LOCKED_RETRIEVAL.avoidLabel}</b> {LOCKED_RETRIEVAL.playbooks[guide].avoid}
                  </span>
                </div>
              </>
            ) : (
              <div className="mt-3">
                <div className="rounded-2xl p-3" style={{ background: "var(--surf2)", fontSize: 15, lineHeight: "23px" }}>
                  {hrMessage}
                </div>
                <button
                  type="button"
                  className="nx-btn nx-btn-s block mt-3"
                  onClick={async () => toast((await copyText(hrMessage)) ? DRAFT_UI.copied : DRAFT_UI.genericError)}
                >
                  <Icon name="copy" />
                  {LOCKED_RETRIEVAL.hrButton}
                </button>
              </div>
            )}

            <p className="nx-cap mt-3" style={{ color: "var(--tx2)" }}>
              {LOCKED_RETRIEVAL.staleUi}
            </p>
            <button
              type="button"
              className="nx-btn nx-btn-p block mt-3"
              onClick={() => {
                dropRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                fileRef.current?.click();
              }}
            >
              <Icon name="upload-simple" />
              {LOCKED_RETRIEVAL.cta}
            </button>
          </section>

          <div
            ref={dropRef}
            className={`nx-drop mt-4${over ? " over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            <span
              className="mx-auto mb-2 grid place-items-center"
              style={{ width: 48, height: 48, borderRadius: 14, background: "var(--surf2)", color: "var(--brand)" }}
            >
              <Icon name="upload-simple" size="lg" />
            </span>
            <p className="nx-h3">{DRAFT_UI.dropTitle}</p>
            <p className="nx-cap">{DRAFT_UI.dropSub}</p>
            <input
              ref={fileRef}
              type="file"
              multiple
              className="sr-only-x"
              accept=".pdf,.xlsx,.xls,.csv,.xml,.jpg,.jpeg,.png"
              onChange={(e) => {
                handleFiles(e.target.files);
                e.target.value = "";
              }}
              aria-label={DRAFT_UI.dropPick}
            />
            <button type="button" className="nx-btn nx-btn-o mt-3" onClick={() => fileRef.current?.click()}>
              {DRAFT_UI.dropPick}
            </button>
          </div>

          <section className="nx-card mt-4" aria-labelledby="files-h" aria-live="polite">
            <h2 id="files-h" className="nx-h3">
              {DRAFT_UI.filesTitle}
            </h2>
            {rows.length === 0 ? (
              <p className="nx-cap mt-1">{DRAFT_UI.filesEmpty}</p>
            ) : (
              <ul className="mt-1">
                {rows.map((r) => (
                  <li key={r.key} className="nx-file">
                    <span style={{ color: r.state === "error" ? "var(--rT)" : "var(--brand)", marginTop: 2 }}>
                      <Icon name={r.state === "error" ? "warning-circle" : r.state === "done" ? "check-circle" : "file"} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <b className="truncate" style={{ fontWeight: 600, fontSize: 15 }}>
                          {r.name}
                        </b>
                        <span
                          className={`nx-bdg ${r.state === "done" ? "ok" : r.state === "error" ? "risk" : "na"}`}
                        >
                          {r.state === "done"
                            ? DRAFT_UI.fileDone
                            : r.state === "error"
                              ? DRAFT_UI.fileFailed
                              : DRAFT_UI.fileUploading}
                        </span>
                      </div>
                      <div className="nx-cap tabular-nums">
                        {r.state === "uploading"
                          ? `${formatBytes(Math.round(r.size * r.progress))} / ${formatBytes(r.size)}`
                          : formatBytes(r.size)}
                      </div>
                      {r.state === "uploading" ? (
                        <div
                          className="nx-bar"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(r.progress * 100)}
                        >
                          <i style={{ width: `${Math.round(r.progress * 100)}%` }} />
                        </div>
                      ) : null}
                      {r.message ? <p className="nx-cap mt-1" style={{ color: "var(--tx)" }}>{r.message}</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </PageColumn>
  );
}
