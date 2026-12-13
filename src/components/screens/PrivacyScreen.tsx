"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CONSENT_COPY, PRIVACY_COPY } from "@/lib/copy/nobi-copy";
import type { RetentionPolicy } from "@/lib/db/types";
import { PageColumn } from "../AppShell";
import { ConfirmTwoStep } from "../ConfirmTwoStep";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import {
  exportUrl,
  getConsent,
  listPrivacyRequests,
  openPrivacyRequest,
  postPurposeChange,
  postScopedDocumentConsent,
  purgeOriginals,
  updateRetention,
  type ConsentSnapshotView,
  type PrivacyRequestView,
} from "../client/api";
import { DRAFT_UI, fill } from "../copy/ui-copy";
import { formatDate } from "../format";
import { policyHref } from "../policies";

const RETENTION_ORDER: RetentionPolicy[] = ["after_download", "30_days", "90_days"];

/**
 * `/profile/privacy` — self-service data rights (M26). Reachable without consent (I1.4-4).
 * Wired live to consent, retention, purge, export and erasure routes.
 */
export function PrivacyScreen() {
  const { toast, refresh: refreshShell } = useShell();
  const [snapshot, setSnapshot] = useState<ConsentSnapshotView | null>(null);
  const [retention, setRetention] = useState<RetentionPolicy | null>(null);
  const [requests, setRequests] = useState<PrivacyRequestView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [erasureOpen, setErasureOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    try {
      const [consent, rights] = await Promise.all([getConsent(), listPrivacyRequests()]);
      setSnapshot(consent.snapshot);
      setRetention(rights.retentionPolicy);
      setRequests(rights.requests);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const baselineOk = Boolean(snapshot?.baselineGranted);
  const coreReceipt = snapshot?.receipts
    ?.filter((r) => r.purpose === "core")
    .sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1))[0];

  async function togglePurpose(purpose: "memory" | "deadline_alerts", on: boolean) {
    setBusy(purpose);
    try {
      const res = await postPurposeChange(purpose, on ? "grant" : "withdraw");
      setSnapshot(res.snapshot);
    } catch {
      toast(DRAFT_UI.genericError);
    } finally {
      setBusy(null);
    }
  }

  async function toggleDocGrant(on: boolean) {
    setBusy("doc");
    try {
      const res = await postScopedDocumentConsent("vi", on ? "grant" : "withdraw");
      setSnapshot(res.snapshot);
      await refreshShell();
    } catch {
      toast(DRAFT_UI.genericError);
    } finally {
      setBusy(null);
    }
  }

  async function changeRetention(policy: RetentionPolicy) {
    const prev = retention;
    setRetention(policy);
    setBusy("retention");
    try {
      const res = await updateRetention(policy);
      setRetention(res.retentionPolicy);
      toast(DRAFT_UI.privacyRetentionSaved);
    } catch {
      setRetention(prev);
      toast(DRAFT_UI.genericError);
    } finally {
      setBusy(null);
    }
  }

  async function requestExport() {
    setBusy("export");
    try {
      const res = await openPrivacyRequest("export");
      setRequests((prev) => [res.request, ...prev]);
      toast(DRAFT_UI.privacyExportSent);
    } catch {
      toast(DRAFT_UI.genericError);
    } finally {
      setBusy(null);
    }
  }

  const memoryOn = snapshot?.decisions.memory?.state === "current";
  const alertsOn = snapshot?.decisions.deadline_alerts?.state === "current";
  const docOn = Boolean(snapshot?.documentGrantCurrent);

  return (
    <PageColumn>
      <h1 className="nx-h1 mb-4">{PRIVACY_COPY.screenTitle}</h1>

      {loadError ? (
        <div className="nx-banner risk mb-4" role="alert">
          <Icon name="warning-circle" />
          <span className="flex-1">{DRAFT_UI.genericError}</span>
          <button type="button" className="nx-btn nx-btn-q" onClick={() => void load()}>
            {DRAFT_UI.retry}
          </button>
        </div>
      ) : null}

      {/* Consent preferences */}
      <section className="nx-card" aria-labelledby="pv-consent">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="pv-consent" className="nx-h3">
            {DRAFT_UI.privacyConsentSection}
          </h2>
          {snapshot && !baselineOk ? (
            <span className="nx-bdg warn wrap">
              <Icon name="pause" />
              {PRIVACY_COPY.pausedBadge}
            </span>
          ) : null}
        </div>
        {snapshot ? (
          <p className="nx-cap mt-1 tabular-nums">
            {fill(PRIVACY_COPY.activeVersionLabel, {
              version: snapshot.noticeVersion,
              date: formatDate(coreReceipt?.recordedAt),
            })}
          </p>
        ) : null}
        <label className="nx-sw" style={{ borderTop: "1px solid var(--line)", marginTop: 10 }}>
          <span>{PRIVACY_COPY.memoryToggleLabel}</span>
          <input
            type="checkbox"
            role="switch"
            checked={memoryOn}
            disabled={!baselineOk || busy !== null}
            onChange={(e) => void togglePurpose("memory", e.target.checked)}
          />
        </label>
        <label className="nx-sw" style={{ borderTop: "1px solid var(--line)" }}>
          <span>{PRIVACY_COPY.alertsToggleLabel}</span>
          <input
            type="checkbox"
            role="switch"
            checked={alertsOn}
            disabled={!baselineOk || busy !== null}
            onChange={(e) => void togglePurpose("deadline_alerts", e.target.checked)}
          />
        </label>
        <p className="nx-cap">{PRIVACY_COPY.memoryHelper}</p>
        {snapshot && !baselineOk ? (
          <Link href="/" className="nx-btn nx-btn-p block mt-3">
            {DRAFT_UI.reconsentCta}
          </Link>
        ) : null}
      </section>

      {/* Scoped document grant */}
      <section className="nx-card" aria-labelledby="pv-doc">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="pv-doc" className="nx-h3">
            {DRAFT_UI.privacyDocSection}
          </h2>
          <span className={`nx-bdg ${docOn ? "ok" : "na"}`}>
            {docOn ? DRAFT_UI.privacyDocOn : DRAFT_UI.privacyDocOff}
          </span>
        </div>
        <p className="nx-cap mt-2" style={{ color: "var(--tx)" }}>
          {CONSENT_COPY.vi.controls.sensitive_doc_processing}
        </p>
        {docOn ? (
          <button
            type="button"
            className="nx-btn nx-btn-o sm mt-3"
            disabled={busy !== null}
            onClick={() => void toggleDocGrant(false)}
          >
            {DRAFT_UI.privacyDocWithdraw}
          </button>
        ) : (
          <Link href="/tai-lieu" className="nx-btn nx-btn-o sm mt-3">
            {DRAFT_UI.privacyDocGrant}
          </Link>
        )}
      </section>

      {/* Vault retention + purge */}
      <section className="nx-card" aria-labelledby="pv-vault">
        <h2 id="pv-vault" className="nx-h3">
          {DRAFT_UI.privacyVaultSection}
        </h2>
        {retention ? (
          <span className="nx-bdg q wrap mt-2">
            <Icon name="clock" />
            {retention === "30_days"
              ? PRIVACY_COPY.retentionDefaultPill
              : PRIVACY_COPY.retentionOptions[retention]}
          </span>
        ) : null}
        <div className="nx-seg fill mt-3" role="radiogroup" aria-labelledby="pv-vault">
          {RETENTION_ORDER.map((policy) => (
            <button
              key={policy}
              type="button"
              role="radio"
              aria-checked={retention === policy}
              disabled={busy !== null || retention === null}
              onClick={() => retention !== policy && void changeRetention(policy)}
            >
              {PRIVACY_COPY.retentionOptions[policy]}
            </button>
          ))}
        </div>
        <div className="mt-4">
          <button
            type="button"
            className="nx-btn nx-btn-o block"
            style={{ color: "var(--rT)", borderColor: "var(--rT)" }}
            onClick={() => setPurgeOpen(true)}
          >
            <Icon name="trash" />
            {PRIVACY_COPY.purgeRawButton}
          </button>
        </div>
      </section>

      {/* Data-subject rights */}
      <section className="nx-card" aria-labelledby="pv-rights">
        <h2 id="pv-rights" className="nx-h3">
          {DRAFT_UI.privacyRightsSection}
        </h2>
        <div className="mt-3 grid gap-2">
          <button
            type="button"
            className="nx-btn nx-btn-s block"
            disabled={busy !== null}
            onClick={() => void requestExport()}
          >
            {busy === "export" ? <span className="nx-spin" aria-hidden /> : <Icon name="download" />}
            {PRIVACY_COPY.exportCta}
          </button>
          <button
            type="button"
            className="nx-btn nx-btn-o block"
            style={{ color: "var(--rT)", borderColor: "var(--rT)" }}
            onClick={() => setErasureOpen(true)}
          >
            <Icon name="warning" />
            {PRIVACY_COPY.erasureCta}
          </button>
        </div>

        <h3 className="nx-eyebrow mt-5">{DRAFT_UI.privacyRequests}</h3>
        {requests.length === 0 ? (
          <p className="nx-cap mt-1">{DRAFT_UI.privacyNoRequests}</p>
        ) : (
          <ul className="mt-1">
            {requests.map((r) => (
              <li key={r.id} className="nx-file">
                <span style={{ color: "var(--brand)", marginTop: 2 }}>
                  <Icon name={r.requestType === "erasure" ? "trash" : "download"} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b style={{ fontWeight: 600, fontSize: 15 }}>
                      {DRAFT_UI.privacyRequestType[r.requestType]}
                    </b>
                    <span
                      className={`nx-bdg ${
                        r.status === "completed" ? "ok" : r.status === "exception" ? "risk" : "q"
                      }`}
                    >
                      {PRIVACY_COPY.requestStatuses[r.status]}
                    </span>
                  </div>
                  <p className="nx-cap tabular-nums">
                    {fill(DRAFT_UI.privacyReceived, {
                      date: formatDate(r.receivedAt),
                      due: formatDate(r.completeDueAt),
                    })}
                    {r.clock?.overdue ? (
                      <span style={{ color: "var(--rT)", fontWeight: 600 }}> · {DRAFT_UI.privacyOverdue}</span>
                    ) : null}
                  </p>
                  {r.requestType === "export" ? (
                    <a href={exportUrl(r.id)} className="nx-btn nx-btn-q mt-1" style={{ paddingLeft: 0 }} download>
                      <Icon name="download" size="sm" />
                      {DRAFT_UI.privacyExportDownload}
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="nx-cap mt-5 text-center">
        {CONSENT_COPY.vi.policyLinks.map((label, i) => (
          <span key={label}>
            {i > 0 ? " · " : null}
            <Link href={policyHref(i)}>{label}</Link>
          </span>
        ))}
      </p>

      <ConfirmTwoStep
        open={purgeOpen}
        title={PRIVACY_COPY.purgeDialog.title}
        body={PRIVACY_COPY.purgeDialog.body}
        confirmCta={PRIVACY_COPY.purgeDialog.confirmCta}
        cancelCta={PRIVACY_COPY.purgeDialog.cancelCta}
        onCancel={() => setPurgeOpen(false)}
        onConfirm={async () => {
          const res = await purgeOriginals();
          setPurgeOpen(false);
          toast(fill(DRAFT_UI.privacyPurged, { n: res.purgedDocumentIds.length }));
        }}
      />
      <ConfirmTwoStep
        open={erasureOpen}
        title={PRIVACY_COPY.erasureDialog.title}
        body={PRIVACY_COPY.erasureDialog.body}
        confirmCta={PRIVACY_COPY.erasureDialog.confirmCta}
        cancelCta={PRIVACY_COPY.erasureDialog.cancelCta}
        onCancel={() => setErasureOpen(false)}
        onConfirm={async () => {
          const res = await openPrivacyRequest("erasure");
          setRequests((prev) => [res.request, ...prev]);
          setErasureOpen(false);
          toast(DRAFT_UI.privacyErasureSent);
        }}
      />
    </PageColumn>
  );
}
