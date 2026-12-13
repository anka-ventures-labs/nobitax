"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import {
  ApiError,
  lookupBusiness,
  recordDeclaredFact,
  type BusinessLookupResponse,
  type SanitizedPublicBusinessRecord,
} from "./client/api";
import { DRAFT_UI, LOCKED_MST, fill } from "./copy/ui-copy";
import { formatDate } from "./format";

type LockedCopy = BusinessLookupResponse["lockedCopy"];

const ENTERPRISE_MST_RE = /^\d{10}(-\d{3})?$/;

/**
 * `+` → "Tra cứu MST công khai" (M09). Calls the deterministic host action behind
 * `POST /api/lookup/business` (12-digit CCCD refused server-side before any request leaves) and
 * renders the locked v0.5 confirmation card. Nothing is saved until "Đúng đơn vị này" is pressed;
 * "Không phải, để mình nhập MST" opens a manual MST field.
 */
export function MstLookupSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { activeEntity, toast } = useShell();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "risk"; text: string } | null>(null);
  const [copy, setCopy] = useState<LockedCopy>(LOCKED_MST);
  const [record, setRecord] = useState<SanitizedPublicBusinessRecord | null>(null);
  const [candidates, setCandidates] = useState<SanitizedPublicBusinessRecord[]>([]);
  const [manual, setManual] = useState(false);
  const [manualMst, setManualMst] = useState("");

  useEffect(() => {
    if (open) return;
    setQuery("");
    setNotice(null);
    setRecord(null);
    setCandidates([]);
    setManual(false);
    setManualMst("");
  }, [open]);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setNotice(null);
    setRecord(null);
    setCandidates([]);
    setManual(false);
    try {
      const res = await lookupBusiness(q);
      setCopy(res.lockedCopy ?? LOCKED_MST);
      const r = res.result;
      if (r.status === "ok" && r.record) setRecord(r.record);
      else if (r.status === "multiple_matches" && r.candidates) setCandidates([...r.candidates]);
      else {
        setNotice({ tone: "info", text: r.reason ?? DRAFT_UI.genericError });
        if (r.status === "disabled" || r.status === "not_found") setManual(true);
      }
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      const reason = typeof api?.body.reason === "string" ? api.body.reason : null;
      setNotice({ tone: "risk", text: reason ?? DRAFT_UI.genericError });
    } finally {
      setBusy(false);
    }
  };

  const save = async (fact: { value: string; source: "public_lookup" | "user_declared"; done: string }) => {
    setSaving(true);
    try {
      await recordDeclaredFact({
        entityId: activeEntity?.id,
        fact: "counterparty_business_tax_id",
        value: fact.value,
        source: fact.source,
      });
      toast(fact.done);
      onClose();
    } catch {
      setNotice({ tone: "risk", text: DRAFT_UI.genericError });
    } finally {
      setSaving(false);
    }
  };

  const confirmRecord = (r: SanitizedPublicBusinessRecord) =>
    void save({
      value: `${r.taxCode} · ${r.legalName} · ${r.operatingStatusLabelVi}`,
      source: "public_lookup",
      done: fill(DRAFT_UI.mstSaved, { name: r.legalName }),
    });

  const mstValid = ENTERPRISE_MST_RE.test(manualMst.trim());

  return (
    <Dialog open={open} onClose={onClose} variant="sheet" title={DRAFT_UI.mstTitle}>
      <form onSubmit={search}>
        <label className="nx-lbl" htmlFor="mst-q">
          {DRAFT_UI.mstQueryLabel}
        </label>
        <div className="flex gap-2">
          <input
            id="mst-q"
            className="nx-inp flex-1"
            value={query}
            maxLength={200}
            placeholder={DRAFT_UI.mstQueryPlaceholder}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
          />
          <button type="submit" className="nx-btn nx-btn-s" disabled={busy || !query.trim()}>
            {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="search" size="sm" />}
            {busy ? DRAFT_UI.mstSearching : DRAFT_UI.mstSearch}
          </button>
        </div>
      </form>

      <div aria-live="polite">
        {notice ? (
          <div className={`nx-banner ${notice.tone} mt-3`} role={notice.tone === "risk" ? "alert" : undefined}>
            <Icon name={notice.tone === "risk" ? "warning-circle" : "info"} />
            <span>{notice.text}</span>
          </div>
        ) : null}

        {candidates.length > 0 && !record ? (
          <ul className="mt-3 grid gap-2">
            {candidates.map((c) => (
              <li key={c.taxCode} className="nx-acard">
                <div className="t">{c.legalName}</div>
                <div className="s tabular-nums">
                  {c.taxCode} · {c.operatingStatusLabelVi}
                </div>
                <button type="button" className="nx-btn nx-btn-o sm mt-2" onClick={() => setRecord(c)}>
                  {DRAFT_UI.mstPick}
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {record ? (
          <div className="nx-acard mt-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <span className="nx-bdg navy">{DRAFT_UI.mstSourceTag}</span>
              <span className="nx-cap tabular-nums">{fill(DRAFT_UI.mstLookupDate, { date: formatDate(record.lookupDate) })}</span>
            </div>
            <div className="t mt-2">{copy.cardTitle}</div>
            <dl className="mt-2 grid gap-1.5" style={{ fontSize: 14.5, lineHeight: "21px" }}>
              <div className="flex justify-between gap-3">
                <dt style={{ color: "var(--tx2)" }}>{copy.fields.legalName}</dt>
                <dd className="text-right" style={{ fontWeight: 600 }}>
                  {record.legalName}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt style={{ color: "var(--tx2)" }}>{copy.fields.taxCode}</dt>
                <dd className="text-right tabular-nums" style={{ fontWeight: 600 }}>
                  {record.taxCode}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt style={{ color: "var(--tx2)" }}>{copy.fields.operatingStatus}</dt>
                <dd className="text-right">
                  <span
                    className={`nx-bdg ${
                      record.operatingStatus === "active"
                        ? "ok"
                        : record.operatingStatus === "inactive"
                          ? "warn"
                          : "risk"
                    }`}
                  >
                    {copy.statusLabels[record.operatingStatus] ?? record.operatingStatusLabelVi}
                  </span>
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt style={{ color: "var(--tx2)" }}>{copy.fields.managingTaxAuthority}</dt>
                <dd className="text-right">{record.managingTaxAuthority}</dd>
              </div>
            </dl>
            {record.operatingStatus !== "active" ? (
              <div className={`nx-banner ${record.operatingStatus === "inactive" ? "warn" : "risk"} mt-3`}>
                <Icon name="warning" />
                <span>
                  {record.warningBanner ??
                    (record.operatingStatus === "inactive" ? copy.inactiveWarning : copy.abandonedAddressWarning)}
                </span>
              </div>
            ) : null}
            <a
              href={record.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="nx-cap mt-2 inline-flex items-center gap-1"
              style={{ color: "var(--link)" }}
            >
              <Icon name="globe" size="sm" />
              {DRAFT_UI.mstSource}: {safeHost(record.sourceUrl)}
            </a>
            <div className="mt-3 grid gap-2">
              <button
                type="button"
                className="nx-btn nx-btn-p block sm"
                disabled={saving}
                onClick={() => confirmRecord(record)}
              >
                {saving ? <span className="nx-spin" aria-hidden /> : null}
                {copy.confirmButton}
              </button>
              <button
                type="button"
                className="nx-btn nx-btn-o block sm"
                disabled={saving}
                onClick={() => {
                  setRecord(null);
                  setManual(true);
                }}
              >
                {copy.rejectButton}
              </button>
            </div>
          </div>
        ) : null}

        {manual ? (
          <form
            className="mt-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!mstValid) return;
              const mst = manualMst.trim();
              void save({ value: mst, source: "user_declared", done: fill(DRAFT_UI.mstManualSaved, { mst }) });
            }}
          >
            <label className="nx-lbl" htmlFor="mst-manual">
              {DRAFT_UI.mstManualLabel}
            </label>
            <input
              id="mst-manual"
              className="nx-inp tabular-nums"
              inputMode="numeric"
              value={manualMst}
              maxLength={14}
              onChange={(e) => setManualMst(e.target.value)}
              aria-invalid={manualMst.length > 0 && !mstValid}
              aria-describedby="mst-manual-hint"
            />
            <p id="mst-manual-hint" className="nx-cap mt-1">
              {DRAFT_UI.mstManualInvalid}
            </p>
            <button type="submit" className="nx-btn nx-btn-s block sm mt-2" disabled={!mstValid || saving}>
              {DRAFT_UI.mstManualSave}
            </button>
          </form>
        ) : null}
      </div>
    </Dialog>
  );
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
