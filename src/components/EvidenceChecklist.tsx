"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import {
  ApiError,
  confirmBlurryField,
  getChecklist,
  markZeroActivity,
  type BlurryFieldItem,
  type ChecklistView,
  type CompletenessCell,
} from "./client/api";
import { copyText } from "./client/hooks";
import { DRAFT_UI, LOCKED_CHECKLIST, LOCKED_RETRIEVAL, fill } from "./copy/ui-copy";
import { formatVnd, parseVndInput } from "./format";

const CELL_BADGE: Record<CompletenessCell["state"], string> = {
  matched: "ok",
  zero_declared: "ok",
  missing_period: "warn",
  unmatched_source: "risk",
  needs_confirmation: "q",
};

function sourceLabel(source: string): string {
  return DRAFT_UI.sourceKinds[source] ?? source;
}

/**
 * Live Case Evidence Checklist & Gap Detector (M13) backed by `GET/POST /api/checklist`.
 * `[?]` blurry-field confirmation and zero-activity declarations are both revision-fenced:
 * a `409 stale_scope_or_revision` refetches the checklist instead of applying a stale click.
 */
export function EvidenceChecklist({
  refreshKey,
  onOpenGuide,
  onLoaded,
}: {
  /** Bump to refetch (e.g. after a successful `parse_uploaded_doc`). */
  refreshKey: number;
  onOpenGuide?: (guideId: string) => void;
  onLoaded?: (view: ChecklistView) => void;
}) {
  const { activeEntity, session, toast } = useShell();
  const [view, setView] = useState<ChecklistView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [proposeZero, setProposeZero] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await getChecklist(activeEntity?.id);
      setView(next);
      setError(null);
      onLoaded?.(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : DRAFT_UI.genericError);
    }
  }, [activeEntity?.id, onLoaded]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const handleActionError = useCallback(
    async (err: unknown) => {
      const api = err instanceof ApiError ? err : null;
      if (api?.code === "stale_scope_or_revision") {
        toast(DRAFT_UI.checklistStale);
        setActionError(null);
        await load();
        return;
      }
      setActionError(api?.message && api.message !== api.code ? api.message : DRAFT_UI.genericError);
    },
    [load, toast],
  );

  const onZero = async (cell: CompletenessCell) => {
    if (!view) return;
    setBusy(cell.cellKey);
    setActionError(null);
    try {
      await markZeroActivity({
        entityId: view.entityId,
        expectedEvidenceRevision: view.evidenceRevision,
        source: cell.source,
        period: cell.period,
      });
      setProposeZero(null);
      toast(DRAFT_UI.checklistZeroDone);
      await load();
    } catch (err) {
      await handleActionError(err);
    } finally {
      setBusy(null);
    }
  };

  const onConfirmBlurry = async (field: BlurryFieldItem, value: number) => {
    if (!view) return;
    setBusy(field.fieldId);
    setActionError(null);
    try {
      await confirmBlurryField({
        entityId: view.entityId,
        expectedEvidenceRevision: view.evidenceRevision,
        fieldId: field.fieldId,
        confirmedValue: value,
      });
      await load();
    } catch (err) {
      await handleActionError(err);
    } finally {
      setBusy(null);
    }
  };

  if (error && !view) {
    return (
      <section className="nx-card mt-4" role="alert">
        <div className="flex items-start gap-2">
          <Icon name="warning-circle" />
          <span className="nx-cap" style={{ color: "var(--tx)" }}>
            {error}
          </span>
        </div>
        <button type="button" className="nx-btn nx-btn-o sm mt-3" onClick={() => void load()}>
          <Icon name="refresh" size="sm" />
          {DRAFT_UI.retry}
        </button>
      </section>
    );
  }

  if (!view) {
    return (
      <section className="nx-card mt-4" aria-busy>
        <span className="nx-cap flex items-center gap-2">
          <span className="nx-spin" aria-hidden />
          {DRAFT_UI.checklistLoading}
        </span>
      </section>
    );
  }

  const pct = view.totalCount > 0 ? Math.round((view.doneCount / view.totalCount) * 100) : 0;
  const pendingBlurry = view.blurryFields.filter((b) => b.confirmedValue === undefined);
  const commerceFree = Boolean(session?.session.commerceFree);
  const hrTemplate =
    view.hrRequestTemplate ||
    fill(LOCKED_RETRIEVAL.hrTemplate, { HoTen: session?.account.displayName ?? "...", Nam: view.taxYear });
  const offersHr =
    view.cells.some((c) => c.offerHrTemplate) || view.detectedUnmatchedSources.some((d) => d.offerHrTemplate);

  return (
    <section className="nx-card lift mt-4" aria-labelledby="checklist-h" aria-live="polite">
      <div className="nx-eyebrow">{view.checklistTitle}</div>
      <h2 id="checklist-h" className="nx-h3 tabular-nums mt-1">
        {fill(LOCKED_CHECKLIST.title, { done: view.doneCount, total: view.totalCount })}
      </h2>
      <div
        className="nx-bar mt-2"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={view.totalCount}
        aria-valuenow={view.doneCount}
        aria-label={fill(LOCKED_CHECKLIST.title, { done: view.doneCount, total: view.totalCount })}
      >
        <i style={{ width: `${pct}%` }} />
      </div>

      {view.complete ? (
        <div className="nx-banner ok mt-3">
          <Icon name="check-circle" />
          <span>{DRAFT_UI.checklistComplete}</span>
        </div>
      ) : (
        <p className="mt-3" style={{ fontSize: 15, lineHeight: "23px" }}>
          {fill(commerceFree ? CHAT_COPY.neutralChecklistProgress : CHAT_COPY.intakeFirstGateWeb, {
            X: view.doneCount,
            Y: view.totalCount,
          })}
        </p>
      )}

      {view.cells.length > 0 ? (
        <ul className="mt-3">
          {view.cells.map((cell) => {
            const zeroOpen = proposeZero === cell.cellKey;
            return (
              <li key={cell.cellKey} className="nx-risk-row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
                <div className="min-w-0 flex-1">
                  <div style={{ fontWeight: 600, fontSize: 15, lineHeight: "23px" }}>
                    {sourceLabel(cell.source)} · {cell.period}
                  </div>
                  {cell.detail ? <div className="nx-cap">{cell.detail}</div> : null}
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {cell.zeroEligible && cell.state !== "zero_declared" && cell.state !== "matched" && !zeroOpen ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn-q sm"
                        style={{ paddingLeft: 0 }}
                        onClick={() => {
                          setActionError(null);
                          setProposeZero(cell.cellKey);
                        }}
                      >
                        {LOCKED_CHECKLIST.zeroActivityButton}
                      </button>
                    ) : null}
                    {cell.guideId && onOpenGuide && cell.state !== "matched" ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn-q sm"
                        style={{ paddingLeft: 0 }}
                        onClick={() => onOpenGuide(cell.guideId ?? "")}
                      >
                        <Icon name="book-open" size="sm" />
                        {DRAFT_UI.checklistGuide}
                      </button>
                    ) : null}
                  </div>
                  {zeroOpen ? (
                    <div className="mt-2 rounded-2xl p-3" style={{ background: "var(--surf2)" }}>
                      <p style={{ fontSize: 14, lineHeight: "21px" }}>
                        {fill(DRAFT_UI.checklistZeroPropose, { source: sourceLabel(cell.source), period: cell.period })}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="nx-btn nx-btn-s sm"
                          disabled={busy !== null}
                          onClick={() => void onZero(cell)}
                        >
                          {busy === cell.cellKey ? <span className="nx-spin" aria-hidden /> : <Icon name="check" size="sm" />}
                          {LOCKED_CHECKLIST.zeroActivityButton}
                        </button>
                        <button type="button" className="nx-btn nx-btn-o sm" onClick={() => setProposeZero(null)}>
                          {DRAFT_UI.cancel}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
                <span className={`nx-bdg ${CELL_BADGE[cell.state] ?? "na"}`}>{cell.statusFull}</span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {pendingBlurry.length > 0 ? (
        <div className="mt-4">
          <h3 className="nx-h3" style={{ fontSize: 16 }}>
            {DRAFT_UI.checklistBlurryTitle}
          </h3>
          <p className="nx-cap">{DRAFT_UI.checklistBlurryHint}</p>
          <ul className="mt-2 grid gap-2.5">
            {pendingBlurry.map((field) => (
              <BlurryFieldForm
                key={field.fieldId}
                field={field}
                busy={busy === field.fieldId}
                disabled={busy !== null}
                onConfirm={(value) => void onConfirmBlurry(field, value)}
              />
            ))}
          </ul>
        </div>
      ) : null}

      {view.blurryFields.some((b) => b.confirmedValue !== undefined) ? (
        <ul className="mt-3 grid gap-1">
          {view.blurryFields
            .filter((b) => b.confirmedValue !== undefined)
            .map((b) => (
              <li key={b.fieldId} className="nx-cap flex items-center gap-2">
                <Icon name="check-circle" size="sm" className="text-[var(--okT)]" />
                {b.label} — {fill(DRAFT_UI.checklistBlurryDone, { value: formatVnd(b.confirmedValue) })}
              </li>
            ))}
        </ul>
      ) : null}

      {view.blockers.length > 0 ? (
        <div className="nx-banner warn mt-3">
          <Icon name="warning" />
          <div className="min-w-0">
            <b>{DRAFT_UI.checklistBlockers}</b>
            <ul className="mt-1 grid gap-1" style={{ listStyle: "disc", paddingLeft: 18 }}>
              {view.blockers.map((b, i) => (
                <li key={`${b.kind}-${i}`}>{b.detail}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {!view.complete && view.missingSummaryList.length > 0 ? (
        <p className="nx-cap mt-3" style={{ color: "var(--tx)" }}>
          <b>{DRAFT_UI.checklistMissing}:</b> {view.missingSummaryList.join(", ")}
        </p>
      ) : null}

      {actionError ? (
        <div className="nx-banner risk mt-3" role="alert">
          <Icon name="warning-circle" />
          <span>{actionError}</span>
        </div>
      ) : null}

      {offersHr ? (
        <button
          type="button"
          className="nx-btn nx-btn-o block mt-3"
          onClick={async () => toast((await copyText(hrTemplate)) ? DRAFT_UI.copied : DRAFT_UI.genericError)}
        >
          <Icon name="copy" />
          {LOCKED_RETRIEVAL.hrButton}
        </button>
      ) : null}

      {!commerceFree ? (
        <Link
          href="/goi-ho-so"
          className={`nx-btn ${view.complete ? "nx-btn-s" : "nx-btn-q"} block mt-3`}
          aria-describedby="checklist-h"
        >
          <Icon name="coins" />
          {DRAFT_UI.checklistToOffers}
        </Link>
      ) : null}
    </section>
  );
}

function BlurryFieldForm({
  field,
  busy,
  disabled,
  onConfirm,
}: {
  field: BlurryFieldItem;
  busy: boolean;
  disabled: boolean;
  onConfirm: (value: number) => void;
}) {
  const [choice, setChoice] = useState<string>(
    field.candidateValues.length > 0 ? String(field.candidateValues[0]) : "other",
  );
  const [other, setOther] = useState("");
  const value = choice === "other" ? parseVndInput(other) : Number(choice);
  const name = `bf-${field.fieldId}`;
  return (
    <li className="rounded-2xl p-3" style={{ background: "var(--surf2)" }}>
      <fieldset>
        <legend style={{ fontWeight: 600, fontSize: 15 }}>
          {field.label} <span className="nx-bdg q" style={{ padding: "1px 7px" }}>[?]</span>
        </legend>
        <div className="mt-1 grid gap-0.5">
          {field.candidateValues.map((v) => (
            <label key={v} className="nx-cbx" style={{ padding: "6px 0" }}>
              <input
                type="radio"
                name={name}
                value={String(v)}
                checked={choice === String(v)}
                onChange={() => setChoice(String(v))}
                style={{ borderRadius: 999 }}
              />
              <span className="tabular-nums">{formatVnd(v)}</span>
            </label>
          ))}
          <label className="nx-cbx" style={{ padding: "6px 0" }}>
            <input
              type="radio"
              name={name}
              value="other"
              checked={choice === "other"}
              onChange={() => setChoice("other")}
              style={{ borderRadius: 999 }}
            />
            <span>{DRAFT_UI.checklistBlurryOther}</span>
          </label>
          {choice === "other" ? (
            <input
              className="nx-inp tabular-nums"
              inputMode="numeric"
              aria-label={DRAFT_UI.checklistBlurryOther}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              placeholder="0"
            />
          ) : null}
        </div>
      </fieldset>
      <button
        type="button"
        className="nx-btn nx-btn-s sm mt-2"
        disabled={disabled || value === null || !Number.isFinite(value)}
        onClick={() => value !== null && onConfirm(value)}
      >
        {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="check" size="sm" />}
        {DRAFT_UI.checklistBlurryConfirm}
      </button>
    </li>
  );
}
