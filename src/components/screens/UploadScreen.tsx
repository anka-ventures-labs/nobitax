"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { UPLOAD_ERROR_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { EvidenceChecklist } from "../EvidenceChecklist";
import { ScopedDocConsent } from "../ScopedDocConsent";
import { useShell } from "../ShellContext";
import {
  ApiError,
  getConsent,
  parseUploadedDoc,
  putUploadBytes,
  requestUploadSlot,
  type ChecklistView,
  type ParseSourceKind,
  type RetrievalGuide,
} from "../client/api";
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

const SOURCE_KINDS: ParseSourceKind[] = [
  "bank_statement",
  "misa_sales",
  "shopee_settlement",
  "tiktok_settlement",
  "einvoice_xml",
  "withholding_certificate",
  "ocr_photo",
];
const QUARTERS = ["Q1", "Q2", "Q3", "Q4"] as const;

/** Server retrieval-guide ids (`RetrievalGuideSource`) → the locked playbook tab, when one exists. */
const GUIDE_TAB: Record<string, GuideId | undefined> = {
  misa: "misa",
  shopee: "shopee",
  tiktok_shop: "shopee",
  bank: "bank",
  etax_mobile: "etax",
  hr: "etax",
};

function ext(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

const TABULAR: ParseSourceKind[] = ["bank_statement", "misa_sales", "shopee_settlement", "tiktok_settlement"];

/**
 * Parse source for a file: explicit choice wins, then the extension, then the open guide tab —
 * unless the checklist is missing a different tabular source, in which case that one is preferred.
 */
function sourceKindFor(
  filename: string,
  choice: ParseSourceKind | "auto",
  guide: GuideId,
  needed: readonly string[] = [],
): ParseSourceKind {
  if (choice !== "auto") return choice;
  const e = ext(filename);
  if (e === "xml") return "einvoice_xml";
  if (e === "jpg" || e === "jpeg" || e === "png") return "ocr_photo";
  if (guide === "etax") return "withholding_certificate";
  const byGuide: ParseSourceKind =
    guide === "shopee" ? "shopee_settlement" : guide === "bank" ? "bank_statement" : "misa_sales";
  const neededTabular = TABULAR.filter((k) => needed.includes(k));
  if (neededTabular.length > 0 && !neededTabular.includes(byGuide)) return neededTabular[0];
  return byGuide;
}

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
  state: "uploading" | "parsing" | "done" | "error";
  progress: number;
  message?: string;
  sourceKind?: ParseSourceKind;
}

/**
 * `/tai-lieu` — scoped document consent → guided retrieval + real vault upload (M11–M12), then
 * `parse_uploaded_doc` and the live Case Evidence Checklist & Gap Detector (M13).
 */
export function UploadScreen() {
  const { activeEntity, session, toast } = useShell();
  const [granted, setGranted] = useState<boolean | null>(null);
  const [guide, setGuide] = useState<GuideId>("misa");
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [over, setOver] = useState(false);
  const [kindChoice, setKindChoice] = useState<ParseSourceKind | "auto">("auto");
  const [periods, setPeriods] = useState<string[]>([]);
  const [payer, setPayer] = useState("");
  const [checklistKey, setChecklistKey] = useState(0);
  const [serverGuides, setServerGuides] = useState<RetrievalGuide[]>([]);
  const [extraGuide, setExtraGuide] = useState<RetrievalGuide | null>(null);
  const [neededSources, setNeededSources] = useState<string[]>([]);
  const guideRef = useRef<HTMLElement>(null);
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

        // Uploaded → read & reconcile into the checklist (same scoped document consent).
        const sourceKind = sourceKindFor(file.name, kindChoice, guide, neededSources);
        patch(key, { state: "parsing", progress: 1, sourceKind });
        const e = ext(file.name);
        const text = e === "csv" || e === "xml" ? await file.text() : undefined;
        await parseUploadedDoc({
          entityId: activeEntity?.id,
          documentId: slot.document.id,
          sourceKind,
          periods: periods.length > 0 ? periods : undefined,
          payerKey:
            sourceKind === "withholding_certificate"
              ? payer.trim() || file.name.replace(/\.[^.]+$/, "")
              : undefined,
          csvText: e === "csv" ? text : undefined,
          xmlText: sourceKind === "einvoice_xml" ? text : undefined,
        });
        patch(key, { state: "done", message: undefined });
        setChecklistKey((k) => k + 1);
      } catch (err) {
        const api = err instanceof ApiError ? err : null;
        if (api?.code === "scoped_document_consent_required" || api?.code === "document_consent_required") {
          setGranted(false);
        }
        const message =
          api?.code === "file_too_large" || api?.code === "invalid_size"
            ? UPLOAD_ERROR_COPY.tooLarge
            : api?.code === "unsupported_mime_type"
              ? UPLOAD_ERROR_COPY.unsupported
              : api?.code === "unredactable_photo_refused"
                ? UPLOAD_ERROR_COPY.unredactablePhoto
                : DRAFT_UI.genericError;
        patch(key, { state: "error", message });
        setChecklistKey((k) => k + 1);
      }
    },
    [activeEntity?.id, patch, kindChoice, guide, periods, payer, neededSources],
  );

  const onChecklistLoaded = useCallback((view: ChecklistView) => {
    setServerGuides(view.guides);
    setNeededSources([
      ...new Set(
        view.cells.filter((c) => c.state !== "matched" && c.state !== "zero_declared").map((c) => c.source),
      ),
    ]);
  }, []);

  const openGuide = useCallback(
    (guideId: string) => {
      const tab = GUIDE_TAB[guideId];
      if (tab) {
        setGuide(tab);
        setExtraGuide(null);
      } else {
        setExtraGuide(serverGuides.find((x) => x.guideId === guideId) ?? null);
      }
      guideRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [serverGuides],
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
          <section ref={guideRef} className="nx-card lift" aria-labelledby="guide-h">
            <div className="nx-tabs" role="tablist" aria-label={fill(LOCKED_RETRIEVAL.header, { SoftwareName: "" })}>
              {GUIDES.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  role="tab"
                  aria-selected={guide === x.id}
                  onClick={() => {
                    setGuide(x.id);
                    setExtraGuide(null);
                  }}
                >
                  {x.tab}
                </button>
              ))}
            </div>
            <h2 id="guide-h" className="nx-h3 mt-4">
              {fill(LOCKED_RETRIEVAL.header, { SoftwareName: g.software })}
            </h2>
            <p className="nx-cap">{LOCKED_RETRIEVAL.subtitle}</p>

            {extraGuide ? (
              <div className="mt-3 rounded-2xl p-3" style={{ background: "var(--surf2)" }} aria-live="polite">
                <div className="nx-h3" style={{ fontSize: 16 }}>
                  {fill(LOCKED_RETRIEVAL.header, { SoftwareName: extraGuide.softwareName })}
                </div>
                <ol className="mt-2 grid gap-1.5">
                  {extraGuide.steps.map((step) => (
                    <li key={step} style={{ fontSize: 15, lineHeight: "23px" }}>
                      {step}
                    </li>
                  ))}
                </ol>
                <p className="nx-cap mt-2">
                  <b>{LOCKED_RETRIEVAL.fileLabel}</b> {extraGuide.expectedFile}
                </p>
                <p className="nx-cap mt-1">
                  <b>{LOCKED_RETRIEVAL.avoidLabel}</b> {extraGuide.avoid}
                </p>
              </div>
            ) : null}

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

          <section className="nx-card mt-4" aria-labelledby="tag-h">
            <h2 id="tag-h" className="sr-only-x">
              {DRAFT_UI.uploadKindLabel}
            </h2>
            <label className="nx-lbl" htmlFor="up-kind">
              {DRAFT_UI.uploadKindLabel}
            </label>
            <select
              id="up-kind"
              className="nx-inp"
              value={kindChoice}
              onChange={(e) => setKindChoice(e.target.value as ParseSourceKind | "auto")}
            >
              <option value="auto">
                {fill(DRAFT_UI.uploadKindAuto, {
                  kind: DRAFT_UI.sourceKinds[sourceKindFor("", "auto", guide, neededSources)],
                })}
              </option>
              {SOURCE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {DRAFT_UI.sourceKinds[k]}
                </option>
              ))}
            </select>
            {kindChoice === "withholding_certificate" || (kindChoice === "auto" && guide === "etax") ? (
              <>
                <label className="nx-lbl mt-3" htmlFor="up-payer">
                  {DRAFT_UI.uploadPayerLabel}
                </label>
                <input
                  id="up-payer"
                  className="nx-inp"
                  value={payer}
                  maxLength={120}
                  onChange={(e) => setPayer(e.target.value)}
                />
              </>
            ) : null}
            <div className="nx-lbl mt-3" id="up-period-l">
              {DRAFT_UI.uploadPeriodLabel}
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="up-period-l">
              {QUARTERS.map((q) => {
                const on = periods.includes(q);
                return (
                  <button
                    key={q}
                    type="button"
                    className="nx-chip tabular-nums"
                    aria-pressed={on}
                    onClick={() =>
                      setPeriods((prev) => (on ? prev.filter((x) => x !== q) : [...prev, q].sort()))
                    }
                  >
                    {q}
                  </button>
                );
              })}
            </div>
            <p className="nx-cap mt-2">{DRAFT_UI.uploadPeriodHint}</p>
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
                      {r.state === "parsing" ? <span className="nx-spin" aria-hidden /> : null}
                      {r.state !== "parsing" ? (
                        <Icon name={r.state === "error" ? "warning-circle" : r.state === "done" ? "check-circle" : "file"} />
                      ) : null}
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
                            ? DRAFT_UI.checklistParsed
                            : r.state === "parsing"
                              ? DRAFT_UI.checklistParsing
                              : r.state === "error"
                                ? DRAFT_UI.fileFailed
                                : DRAFT_UI.fileUploading}
                        </span>
                      </div>
                      <div className="nx-cap tabular-nums">
                        {r.sourceKind ? `${DRAFT_UI.sourceKinds[r.sourceKind]} · ` : ""}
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

          <EvidenceChecklist refreshKey={checklistKey} onOpenGuide={openGuide} onLoaded={onChecklistLoaded} />
        </>
      ) : null}
    </PageColumn>
  );
}
