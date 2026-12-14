"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { RISK_CATEGORIES } from "@/lib/copy/nobi-copy";
import { parseLegalBasisSegments } from "@/lib/legal-links";
import { PageColumn } from "../AppShell";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import {
  ApiError,
  downloadDeliverableArtifact,
  getDeliverable,
  listDeliverables,
  resumeHeldDeliverable,
  saveBlob,
  type DeliverableDetail,
  type RiskFinding,
  type StoredArtifactFile,
} from "../client/api";
import { DRAFT_UI, LOCKED_DELIVERABLE, LOCKED_RISK_LEVELS, fill, type RiskLevel } from "../copy/ui-copy";
import { RUN_STATUS_BADGE, formatBytes, formatDate } from "../format";

const STAGES = ["prepare", "interpret", "render", "publish"] as const;
const RUNNING = new Set(["queued", "running", "retrying"]);
const POLL_MS = 2500;

const LEVEL_OF: Record<RiskFinding["severity"], RiskLevel> = {
  green: "green",
  yellow: "amber",
  red: "red",
  insufficient_evidence: "insufficient",
  not_applicable: "na",
};
const BADGE_CLASS: Record<RiskLevel, string> = {
  green: "ok",
  amber: "warn",
  red: "risk",
  insufficient: "ins",
  na: "na",
  hypothetical: "q",
};

const BANNER_CLASS: Record<RiskLevel, string> = {
  green: "ok",
  amber: "warn",
  red: "risk",
  insufficient: "info",
  na: "info",
  hypothetical: "info",
};

function fileExt(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

const ARTIFACT_ORDER: Record<string, number> = {
  pdf: 0,
  docx: 1,
  xlsx: 2,
  ics: 3,
  csv: 4,
  json: 5,
  html: 6,
};

function sortArtifacts(list: StoredArtifactFile[]): StoredArtifactFile[] {
  return [...list].sort(
    (a, b) => (ARTIFACT_ORDER[fileExt(a.filename)] ?? 99) - (ARTIFACT_ORDER[fileExt(b.filename)] ?? 99),
  );
}

function artifactLabel(a: StoredArtifactFile): string {
  return DRAFT_UI.artifactKinds[fileExt(a.filename)] ?? a.filename;
}

/**
 * `/ho-so/[id]` — durable deliverable viewer (M19–M20): 4-stage progress tracker while running,
 * a safe rendered summary of the frozen scorecard (no third-party HTML is injected), and the
 * artifact downloads — every download goes through the Pre-Export Draft Confirmation modal and is
 * re-checked server-side (`confirmedDraftDisclaimer === true`).
 */
export function DeliverableDetailScreen({ id }: { id: string }) {
  const { entities, toast } = useShell();
  const [detail, setDetail] = useState<DeliverableDetail | null>(null);
  const [error, setError] = useState<{ notFound: boolean; message: string } | null>(null);
  const [exportTarget, setExportTarget] = useState<StoredArtifactFile[] | null>(null);
  const [resuming, setResuming] = useState(false);

  const load = useCallback(async () => {
    try {
      setDetail(await getDeliverable(id));
      setError(null);
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      setError({ notFound: api?.status === 404, message: api?.message ?? DRAFT_UI.genericError });
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const status = detail?.run.status;
  useEffect(() => {
    if (!status || !RUNNING.has(status)) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [status, load]);

  if (error && !detail) {
    return (
      <PageColumn>
        <h1 className="nx-h1 mb-4">{DRAFT_UI.deliverableTitle}</h1>
        <div className="nx-banner risk" role="alert">
          <Icon name="warning-circle" />
          <span>{error.notFound ? DRAFT_UI.deliverableNotFound : error.message}</span>
        </div>
        <Link href="/kho-ho-so?tab=reports" className="nx-btn nx-btn-o mt-3">
          <Icon name="archive" size="sm" />
          {DRAFT_UI.deliverableBackToVault}
        </Link>
      </PageColumn>
    );
  }

  if (!detail) {
    return (
      <PageColumn>
        <span className="nx-cap flex items-center gap-2" aria-live="polite">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.deliverablesLoading}
        </span>
      </PageColumn>
    );
  }

  const { run } = detail;
  const entity = entities.find((e) => e.id === run.entityId);
  const stageLabels = { ...LOCKED_DELIVERABLE.stages, ...detail.stageLabels };
  const doneStages = new Set(run.stageLabelsCompleted);
  const ready = run.status === "ready";
  const modal = {
    title: detail.preExportModal?.title ?? LOCKED_DELIVERABLE.modalTitle,
    checkbox: detail.preExportModal?.checkboxLabel ?? LOCKED_DELIVERABLE.modalCheckbox,
    cta: detail.preExportModal?.ctaLabel ?? LOCKED_DELIVERABLE.modalCta,
  };

  const resume = async () => {
    setResuming(true);
    try {
      const { entitlements } = await listDeliverables();
      const ent = entitlements.find((e) => e.id === run.entitlementId);
      if (!ent) throw new Error("not_found");
      const res = await resumeHeldDeliverable(ent.purchaseId);
      if (res.deliverableRunId && res.deliverableRunId !== run.id) {
        window.location.assign(`/ho-so/${encodeURIComponent(res.deliverableRunId)}`);
        return;
      }
      await load();
    } catch (err) {
      toast(err instanceof ApiError && err.message !== err.code ? err.message : DRAFT_UI.genericError);
    } finally {
      setResuming(false);
    }
  };

  return (
    <PageColumn>
      <div className="mb-4">
        <div className="nx-crumb tabular-nums">
          <Link href="/kho-ho-so?tab=reports" style={{ color: "inherit" }}>
            {DRAFT_UI.vaultTitle}
          </Link>{" "}
          · {entity?.customName ?? run.entityId} · Kỳ {run.taxYear}
        </div>
        <h1 className="nx-h1">{DRAFT_UI.skuNames[run.sku] ?? run.sku}</h1>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span className={`nx-bdg ${RUN_STATUS_BADGE[run.status] ?? "na"}`}>{DRAFT_UI.runStatus[run.status] ?? run.status}</span>
          <span className="nx-cap tabular-nums">
            {formatDate(run.createdAt)} · {run.versionSetId}
          </span>
        </div>
      </div>

      {ready ? (
        <div className="nx-banner ok">
          <Icon name="check-circle" />
          <span>{LOCKED_DELIVERABLE.ready}</span>
        </div>
      ) : null}
      {run.status === "retrying" ? (
        <div className="nx-banner info">
          <Icon name="refresh" />
          <span>{LOCKED_DELIVERABLE.retrying}</span>
        </div>
      ) : null}
      {run.status === "held_for_evidence" ? (
        <div className="nx-banner warn">
          <Icon name="warning" />
          <div className="min-w-0">
            <span>
              {fill(LOCKED_DELIVERABLE.postPaymentHold, { MissingList: run.holdReason ?? DRAFT_UI.checklistMissing })}
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              <Link href="/tai-lieu" className="nx-btn nx-btn-p sm">
                <Icon name="upload-simple" size="sm" />
                {DRAFT_UI.deliverableHeldCta}
              </Link>
              <button type="button" className="nx-btn nx-btn-o sm" disabled={resuming} onClick={() => void resume()}>
                {resuming ? <span className="nx-spin" aria-hidden /> : <Icon name="refresh" size="sm" />}
                {DRAFT_UI.deliverableResume}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {detail.evidenceChangedSince ? (
        <div className="nx-banner info mt-3">
          <Icon name="info" />
          <span>{DRAFT_UI.deliverableEvidenceChanged}</span>
        </div>
      ) : null}

      {!ready ? (
        <section className="nx-card mt-4" aria-labelledby="stages-h" aria-live="polite">
          <h2 id="stages-h" className="sr-only-x">
            {DRAFT_UI.deliverableTitle}
          </h2>
          <ol className="grid gap-2.5">
            {STAGES.map((stage) => {
              const label = stageLabels[stage];
              const done = doneStages.has(label);
              const current = !done && run.currentStage === stage && RUNNING.has(run.status);
              return (
                <li key={stage} className="flex items-center gap-2.5" aria-current={current ? "step" : undefined}>
                  {done ? (
                    <Icon name="check-circle" className="text-[var(--okT)]" />
                  ) : current ? (
                    <span className="nx-spin" aria-hidden />
                  ) : (
                    <span className="nx-dot" aria-hidden style={{ boxShadow: "inset 0 0 0 2px var(--ctl)" }} />
                  )}
                  <span style={{ fontSize: 15, fontWeight: current ? 600 : 400, color: done || current ? "var(--tx)" : "var(--tx3)" }}>
                    {label}
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {ready && run.artifacts.length > 0 ? (
        <section className="nx-card lift mt-4" aria-labelledby="files-h">
          <h2 id="files-h" className="nx-h3">
            {DRAFT_UI.deliverableFiles}
          </h2>
          <p className="nx-cap mt-1">{fill(LOCKED_DELIVERABLE.watermark, { asOfDate: formatDate(run.asOfDate) })}</p>
          <ul className="mt-2">
            {sortArtifacts(run.artifacts).map((a) => (
              <li key={a.storageKey} className="nx-file">
                <span style={{ color: "var(--brand)", marginTop: 2 }}>
                  <Icon name={fileExt(a.filename) === "ics" ? "calendar" : fileExt(a.filename) === "xlsx" ? "table" : "file"} />
                </span>
                <div className="min-w-0 flex-1">
                  <b className="block truncate" style={{ fontWeight: 600, fontSize: 15 }}>
                    {artifactLabel(a)}
                  </b>
                  <div className="nx-cap truncate tabular-nums">
                    {a.filename} · {formatBytes(a.sizeBytes)}
                  </div>
                </div>
                <button
                  type="button"
                  className="nx-btn nx-btn-o sm"
                  onClick={() => setExportTarget([a])}
                  aria-label={fill(DRAFT_UI.deliverableDownload, { kind: artifactLabel(a) })}
                >
                  <Icon name="download" size="sm" />
                  {fileExt(a.filename).toUpperCase()}
                </button>
              </li>
            ))}
          </ul>
          {/* Navy filled: the modal's sunflower CTA is the one primary action while it is open. */}
          <button type="button" className="nx-btn nx-btn-s block mt-3" onClick={() => setExportTarget(run.artifacts)}>
            <Icon name="download" />
            {modal.cta}
          </button>
        </section>
      ) : null}

      {run.scorecard ? (
        <section className="nx-card mt-4" aria-labelledby="preview-h">
          <h2 id="preview-h" className="nx-h3">
            {DRAFT_UI.deliverablePreview}
          </h2>
          <div className={`nx-banner ${BANNER_CLASS[LEVEL_OF[run.scorecard.overall]]} mt-2`}>
            <div className="min-w-0">
              <div style={{ font: "700 13.5px/20px var(--font-be-vietnam-pro)", letterSpacing: ".02em" }}>
                {LOCKED_RISK_LEVELS[LEVEL_OF[run.scorecard.overall]].banner}
              </div>
              {run.scorecard.greenSubcopy || run.scorecard.refusalMessage ? (
                <p className="mt-1" style={{ fontSize: 14, lineHeight: "21px" }}>
                  {run.scorecard.greenSubcopy ?? run.scorecard.refusalMessage}
                </p>
              ) : null}
            </div>
          </div>
          <ul className="mt-2">
            {RISK_CATEGORIES.map((cat) => {
              const f = run.scorecard?.categories.find((c) => c.id === cat.id);
              const level: RiskLevel = f ? LEVEL_OF[f.severity] : "insufficient";
              return (
                <li key={cat.id} className="nx-risk-row">
                  <div className="min-w-0 flex-1">
                    <div style={{ fontWeight: 600, fontSize: 14.5, lineHeight: "21px" }}>{cat.label}</div>
                    {f?.summary ? <div className="nx-cap">{f.summary}</div> : null}
                    {f?.legalBasis && f.legalBasis !== "—" ? (
                      <div className="nx-cap mt-0.5">
                        {DRAFT_UI.auditLegalBasis}:{" "}
                        {parseLegalBasisSegments(f.legalBasis).map((seg, i) =>
                          seg.href ? (
                            <a
                              key={i}
                              href={seg.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ color: "var(--link)", textDecoration: "underline", textUnderlineOffset: 2 }}
                              title="Tra cứu văn bản gốc trên Cổng pháp luật quốc gia vbpl.vn"
                            >
                              {seg.text}
                            </a>
                          ) : (
                            <span key={i}>{seg.text}</span>
                          ),
                        )}
                      </div>
                    ) : null}
                  </div>
                  <span className={`nx-bdg ${BADGE_CLASS[level]}`}>{LOCKED_RISK_LEVELS[level].short}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <PreExportModal
        files={exportTarget}
        runId={run.id}
        asOfDate={run.asOfDate}
        title={modal.title}
        checkboxLabel={modal.checkbox}
        ctaLabel={modal.cta}
        onClose={() => setExportTarget(null)}
        onDone={(names) => {
          setExportTarget(null);
          toast(fill(DRAFT_UI.deliverableDownloaded, { file: names.join(", ") }));
        }}
      />
    </PageColumn>
  );
}

/**
 * Pre-Export Draft Confirmation modal. The download CTA stays disabled until the locked checkbox
 * is ticked; the server independently refuses without `confirmedDraftDisclaimer: true`.
 */
function PreExportModal({
  files,
  runId,
  asOfDate,
  title,
  checkboxLabel,
  ctaLabel,
  onClose,
  onDone,
}: {
  files: StoredArtifactFile[] | null;
  runId: string;
  asOfDate: string;
  title: string;
  checkboxLabel: string;
  ctaLabel: string;
  onClose: () => void;
  onDone: (filenames: string[]) => void;
}) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (files) {
      setChecked(false);
      setError(null);
    }
  }, [files]);

  const download = async () => {
    if (!files || !checked) return;
    setBusy(true);
    setError(null);
    try {
      for (const f of files) {
        const res = await downloadDeliverableArtifact(runId, {
          filename: f.filename,
          kind: f.kind,
          confirmedDraftDisclaimer: true,
        });
        saveBlob(res.blob, res.filename);
      }
      onDone(files.map((f) => f.filename));
    } catch (err) {
      setError(err instanceof ApiError && err.message !== err.code ? err.message : DRAFT_UI.genericError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={files !== null} onClose={onClose} title={title}>
      <p style={{ fontSize: 15, lineHeight: "23px" }}>
        {fill(LOCKED_DELIVERABLE.modalBody, { asOfDate: formatDate(asOfDate) })}
      </p>
      {files && files.length > 0 ? (
        <ul className="mt-3 grid gap-1">
          {files.map((f) => (
            <li key={f.storageKey} className="nx-cap flex items-center gap-2 tabular-nums">
              <Icon name="file" size="sm" />
              {f.filename}
            </li>
          ))}
        </ul>
      ) : null}
      <label className="nx-cbx mt-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          data-testid="pre-export-confirm"
        />
        <span>{checkboxLabel}</span>
      </label>
      {error ? (
        <div className="nx-banner risk mt-2" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}
      <button
        type="button"
        className="nx-btn nx-btn-p block mt-3"
        disabled={!checked || busy}
        aria-disabled={!checked || busy}
        onClick={() => void download()}
      >
        {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="download" />}
        {ctaLabel}
      </button>
    </Dialog>
  );
}
