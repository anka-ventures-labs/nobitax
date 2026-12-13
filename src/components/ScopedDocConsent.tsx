"use client";

import { useState } from "react";
import { CONSENT_COPY, CONSENT_NOTICE_VERSION, type CopyLocale } from "@/lib/copy/nobi-copy";
import { Icon } from "./Icon";
import { ApiError, postScopedDocumentConsent, type ConsentSnapshotView } from "./client/api";
import { DRAFT_UI } from "./copy/ui-copy";

/**
 * Scoped Checkbox 3 (`sensitive_doc_processing`) — asked once, before the first upload, with its
 * own receipt. The CTA stays disabled until the box is ticked.
 */
export function ScopedDocConsent({ onGranted }: { onGranted: (snapshot: ConsentSnapshotView) => void }) {
  const [locale, setLocale] = useState<CopyLocale>("vi");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function grant() {
    setBusy(true);
    setError(null);
    try {
      const res = await postScopedDocumentConsent(locale, "grant");
      onGranted(res.snapshot);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : DRAFT_UI.genericError);
      setBusy(false);
    }
  }

  return (
    <div className="nx-card lift" lang={locale}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="nx-bdg q">
          <Icon name="lock" />
          {DRAFT_UI.scopedTitle}
        </span>
        <div className="nx-seg" role="group" aria-label="Ngôn ngữ / Language">
          {(["vi", "en"] as const).map((l) => (
            <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}>
              {l.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <label className="nx-cbx mt-2">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>
          {CONSENT_COPY[locale].controls.sensitive_doc_processing} <span className="nx-req" aria-hidden>*</span>
        </span>
      </label>
      {error ? (
        <div className="nx-banner risk" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}
      <button type="button" className="nx-btn nx-btn-p block mt-2" disabled={!checked || busy} onClick={grant}>
        {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="upload-simple" />}
        {DRAFT_UI.scopedCta}
      </button>
      <p className="nx-cap mt-2 text-center">
        {DRAFT_UI.scopedNote} · <span className="tabular-nums">{CONSENT_NOTICE_VERSION}</span>
      </p>
    </div>
  );
}
