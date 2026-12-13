"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CONSENT_COPY,
  CONSENT_NOTICE_VERSION,
  PRIVACY_COPY,
  type CopyLocale,
} from "@/lib/copy/nobi-copy";
import { Icon } from "./Icon";
import { ApiError, postBaselineConsent, type ConsentSnapshotView } from "./client/api";
import { DRAFT_UI } from "./copy/ui-copy";
import { policyHref } from "./policies";

/**
 * Hard consent gate (M02) for notice `2026-12-v4`.
 * - 2 required baseline boxes (core incl. sole responsibility & non-liability, adult), unticked.
 * - CTA disabled until both are ticked.
 * - 2 optional toggles (memory, deadline_alerts), default OFF.
 * - `sensitive_doc_processing` is NOT asked here — it is a scoped grant before first upload.
 */
export function ConsentGate({
  reconsent = false,
  onGranted,
}: {
  reconsent?: boolean;
  onGranted: (snapshot: ConsentSnapshotView) => void;
}) {
  const [locale, setLocale] = useState<CopyLocale>("vi");
  const [core, setCore] = useState(false);
  const [adult, setAdult] = useState(false);
  const [memory, setMemory] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = CONSENT_COPY[locale];
  const canSubmit = core && adult && !busy;

  async function submit() {
    if (!core || !adult) return;
    setBusy(true);
    setError(null);
    try {
      const res = await postBaselineConsent({
        locale,
        coreAccepted: core,
        adultAccepted: adult,
        memoryOptIn: memory,
        deadlineAlertsOptIn: alerts,
      });
      onGranted(res.snapshot);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : DRAFT_UI.genericError);
      setBusy(false);
    }
  }

  return (
    <div lang={locale}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="nx-bdg navy tabular-nums">{CONSENT_NOTICE_VERSION}</span>
        <div className="nx-seg" role="group" aria-label="Ngôn ngữ / Language">
          {(["vi", "en"] as const).map((l) => (
            <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}>
              {l.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {reconsent ? (
        <div className="nx-banner warn mb-3.5">
          <Icon name="pause" />
          <span>{PRIVACY_COPY.pausedBadge}</span>
        </div>
      ) : null}

      <div className="mb-4">
        <h1 className="nx-h1">{c.title}</h1>
        <p className="nx-sub mt-1">{c.subtitle}</p>
      </div>

      <div className="nx-card">
        <ol className="grid gap-4">
          {c.checkpoints.map((text, i) => (
            <li key={i} className="flex gap-3">
              <span
                className="grid flex-none place-items-center tabular-nums"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 9,
                  background: "var(--nobitax-sun-soft)",
                  color: "var(--nobitax-navy-deep)",
                  font: "700 14px/1 var(--font-be-vietnam-pro)",
                }}
                aria-hidden
              >
                {i + 1}
              </span>
              <span style={{ fontSize: 15, lineHeight: "23px" }}>{text}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className="nx-card">
        <label className="nx-cbx">
          <input type="checkbox" checked={core} onChange={(e) => setCore(e.target.checked)} required />
          <span>
            {c.controls.core} <span className="nx-req" aria-hidden>*</span>
          </span>
        </label>
        <label className="nx-cbx" style={{ borderTop: "1px solid var(--line)" }}>
          <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} required />
          <span>
            {c.controls.adult} <span className="nx-req" aria-hidden>*</span>
          </span>
        </label>
      </div>

      <div className="nx-card">
        <label className="nx-sw">
          <span>{c.controls.memory}</span>
          <input type="checkbox" role="switch" checked={memory} onChange={(e) => setMemory(e.target.checked)} />
        </label>
        <label className="nx-sw" style={{ borderTop: "1px solid var(--line)" }}>
          <span>{c.controls.deadline_alerts}</span>
          <input type="checkbox" role="switch" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} />
        </label>
      </div>

      {error ? (
        <div className="nx-banner risk mt-3" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="mt-5">
        <button type="button" className="nx-btn nx-btn-p block" disabled={!canSubmit} onClick={submit}>
          {busy ? <span className="nx-spin" aria-hidden /> : null}
          {c.primaryCta}
        </button>
      </div>
      <p className="nx-cap mt-3 text-center">
        {c.policyLinks.map((label, i) => (
          <span key={label}>
            {i > 0 ? " · " : null}
            <Link href={policyHref(i)} target="_blank" rel="noopener">
              {label}
            </Link>
          </span>
        ))}
      </p>
    </div>
  );
}
