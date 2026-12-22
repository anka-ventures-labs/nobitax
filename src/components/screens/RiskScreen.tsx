"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AtumPanelEntity } from "@anka-ventures/expert-react";
import { CHAT_COPY, RISK_CATEGORIES } from "@/lib/copy/nobi-copy";
import { parseLegalBasisSegments } from "@/lib/legal-links";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { riskPanelEntity } from "../panel-entity";
import { useShell } from "../ShellContext";
import {
  ApiError,
  getRiskAudit,
  getRiskSnapshot,
  postRiskSnapshot,
  type RiskAuditResponse,
  type RiskFinding,
  type RiskSnapshotAnswers,
  type RiskSnapshotOutput,
} from "../client/api";
import {
  DRAFT_UI,
  LOCKED_NAV,
  LOCKED_ONBOARDING,
  LOCKED_RISK_GREEN_SUB,
  LOCKED_RISK_LEVELS,
  fill,
  type RiskLevel,
} from "../copy/ui-copy";
import { formatDate, formatVnd, parseVndInput } from "../format";

type RiskId = (typeof RISK_CATEGORIES)[number]["id"];
type Severity = RiskFinding["severity"];
type ClaimLike = RiskSnapshotOutput["claims"][number];

const LEVEL_OF: Record<Severity, RiskLevel> = {
  green: "green",
  yellow: "amber",
  red: "red",
  insufficient_evidence: "insufficient",
  not_applicable: "na",
};

const DOT: Record<RiskLevel, { bg: string; ring?: string }> = {
  green: { bg: "var(--nobitax-ok-solid)" },
  amber: { bg: "var(--nobitax-warn-solid)" },
  red: { bg: "var(--nobitax-risk-solid)" },
  insufficient: { bg: "transparent", ring: "var(--ctl)" },
  na: { bg: "var(--surf2)", ring: "var(--line)" },
  hypothetical: { bg: "var(--qB)", ring: "var(--qT)" },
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
  hypothetical: "",
};

const LABEL_BY_ID = Object.fromEntries(RISK_CATEGORIES.map((c) => [c.id, c.label])) as Record<RiskId, string>;

function Dot({ level }: { level: RiskLevel }) {
  const d = DOT[level];
  return (
    <span
      className="nx-dot"
      aria-hidden
      style={{ background: d.bg, boxShadow: d.ring ? `inset 0 0 0 2px ${d.ring}` : undefined }}
    />
  );
}

/** Render a claim value (Money / RationalRate / MoneyRange / date / text) for the penalty table. */
function claimValueText(claim: ClaimLike): string {
  const v = claim.value as unknown;
  if (typeof v === "number") {
    if (claim.unit === "VND") return formatVnd(v);
    if (claim.unit === "days") return `${v} ngày`;
    return String(v);
  }
  if (typeof v === "boolean") return v ? DRAFT_UI.yes : DRAFT_UI.no;
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDate(v) : v;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.num === "number" && typeof o.den === "number" && o.den !== 0) {
      const pct = ((o.num / o.den) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 4 });
      return o.basis === "per_day" ? `${pct}%/ngày` : o.basis === "multiplier" ? `×${o.num / o.den}` : `${pct}%`;
    }
    if (typeof o.min === "number" && typeof o.max === "number") return `${formatVnd(o.min)} – ${formatVnd(o.max)}`;
    if (typeof o.start === "string" && typeof o.end === "string") return `${formatDate(o.start)} – ${formatDate(o.end)}`;
  }
  return "—";
}

/** `/rui-ro` — free 4-rule quick snapshot + live 14-category traffic-light scorecard (M14–M15). */
export function RiskScreen({
  onSelect,
}: {
  /** Told which finding is open, and null once it is closed. */
  onSelect?: (item: AtumPanelEntity | null) => void;
} = {}) {
  const { activeEntity, entityEpoch, session } = useShell();
  const isSme = activeEntity?.entityType === "sme";
  const commerceFree = Boolean(session?.session.commerceFree);
  const nav = LOCKED_NAV[2];
  const [audit, setAudit] = useState<RiskAuditResponse | null>(null);
  const [snapshot, setSnapshot] = useState<RiskSnapshotOutput | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [openRisk, setOpenRisk] = useState<RiskId | null>(null);

  useEffect(() => {
    setOpenRisk(null);
  }, [activeEntity?.id]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [a, s] = await Promise.all([
        getRiskAudit(activeEntity?.id),
        getRiskSnapshot(activeEntity?.id).catch(() => null),
      ]);
      setAudit(a);
      setSnapshot(s?.snapshot ?? null);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : DRAFT_UI.genericError);
    } finally {
      setLoading(false);
    }
  }, [activeEntity?.id]);

  useEffect(() => {
    void load();
  }, [load, entityEpoch]);

  const auditOut = audit?.hasAudit ? audit.audit : null;
  const overall: RiskLevel = isSme
    ? "na"
    : auditOut
      ? LEVEL_OF[auditOut.overall]
      : snapshot
        ? LEVEL_OF[snapshot.overall]
        : "insufficient";

  const findings = new Map<string, RiskFinding>();
  if (auditOut) auditOut.categories.forEach((c) => findings.set(c.id, c));
  else if (snapshot) snapshot.findings.forEach((f) => findings.set(f.id, f as unknown as RiskFinding));

  const shownRisk = openRisk && !isSme && findings.has(openRisk) ? openRisk : null;
  useEffect(() => {
    onSelect?.(activeEntity && shownRisk ? riskPanelEntity(activeEntity, shownRisk) : null);
  }, [onSelect, activeEntity, shownRisk]);

  const penaltyClaims = (auditOut?.claims ?? snapshot?.claims ?? []).filter((c) => c.field.startsWith("penalty."));

  const unchecked: string[] = auditOut
    ? auditOut.categories
        .filter((c) => c.severity === "insufficient_evidence")
        .map((c) => (c.missingEvidence?.length ? `${c.label} — ${c.missingEvidence.join(", ")}` : c.label))
    : snapshot
      ? snapshot.notChecked.map((id) => LABEL_BY_ID[id as RiskId] ?? id)
      : [...DRAFT_UI.riskUncheckedItems];

  const bannerSub = isSme
    ? LOCKED_ONBOARDING.typeDescriptions.sme
    : auditOut?.overall === "green"
      ? (auditOut.greenSubcopy ?? fill(LOCKED_RISK_GREEN_SUB, { asOfDate: formatDate(auditOut.asOfDate) }))
      : auditOut
        ? (auditOut.refusalMessage ?? auditOut.overallBadgeFull)
        : snapshot
          ? CHAT_COPY.snapshotDisclaimer
          : DRAFT_UI.riskPreRun;

  return (
    <PageColumn>
      <div className="mb-4">
        {activeEntity ? (
          <div className="nx-crumb tabular-nums">
            {activeEntity.customName} · Kỳ {activeEntity.taxYear}
          </div>
        ) : null}
        <h1 className="nx-h1">{DRAFT_UI.riskTitle}</h1>
        <p className="nx-sub">{nav.desc}</p>
        {audit?.hasAudit ? (
          <p className="nx-cap mt-1 tabular-nums">
            {fill(DRAFT_UI.auditRun, { id: audit.runId, date: formatDate(audit.createdAt) })}
          </p>
        ) : null}
      </div>

      <section className={`nx-banner ${BANNER_CLASS[overall]}`} aria-live="polite">
        <Dot level={overall} />
        <div className="min-w-0">
          <div style={{ font: "700 13.5px/20px var(--font-be-vietnam-pro)", letterSpacing: ".02em" }}>
            {LOCKED_RISK_LEVELS[overall].banner}
          </div>
          <p className="mt-1" style={{ fontSize: 14, lineHeight: "21px" }}>
            {bannerSub}
          </p>
        </div>
      </section>

      {auditOut?.staleLegalBanner ? (
        <div className="nx-banner info mt-3">
          <Icon name="info" />
          <span>{auditOut.staleLegalBanner}</span>
        </div>
      ) : null}
      {audit?.hasAudit && audit.evidenceChangedSince ? (
        <div className="nx-banner warn mt-3">
          <Icon name="warning" />
          <span>{DRAFT_UI.auditEvidenceChanged}</span>
        </div>
      ) : null}
      {loadError ? (
        <div className="nx-banner risk mt-3" role="alert">
          <Icon name="warning-circle" />
          <span>{loadError}</span>
          <button type="button" className="nx-btn nx-btn-q sm" onClick={() => void load()}>
            {DRAFT_UI.retry}
          </button>
        </div>
      ) : null}

      {!isSme ? (
        <SnapshotPanel
          entityType={activeEntity?.entityType ?? "hkd"}
          entityId={activeEntity?.id}
          snapshot={snapshot}
          editing={editing || (!snapshot && !loading)}
          loading={loading}
          onEdit={() => setEditing(true)}
          onResult={(s) => {
            setSnapshot(s);
            setEditing(false);
          }}
        />
      ) : null}

      {!isSme && !auditOut ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <Link href="/tai-lieu" className="nx-btn nx-btn-o">
            <Icon name="upload-simple" />
            {CHAT_COPY.starterChips[1].text}
          </Link>
          {!commerceFree ? (
            <Link href="/goi-ho-so" className="nx-btn nx-btn-o">
              <Icon name="shield-check" />
              {DRAFT_UI.auditBuy}
            </Link>
          ) : (
            <Link href="/chat?starter=starter_risk_check" className="nx-btn nx-btn-o">
              <Icon name="chat" />
              {CHAT_COPY.starterChips[0].text}
            </Link>
          )}
        </div>
      ) : null}

      {!isSme ? (
        <section className="nx-card mt-4" style={{ borderStyle: "dashed" }} aria-labelledby="unchecked-h">
          <h2 id="unchecked-h" className="nx-h3 flex items-center gap-2">
            <Icon name="info" size="sm" />
            {DRAFT_UI.riskUnchecked}
          </h2>
          <ul className="mt-2 grid gap-1.5" style={{ listStyle: "disc", paddingLeft: 20 }}>
            {(unchecked.length > 0 ? unchecked : [DRAFT_UI.riskUncheckedItems[1]]).map((item) => (
              <li key={item} className="nx-cap" style={{ color: "var(--tx)" }}>
                {item}
              </li>
            ))}
            {auditOut ? (
              <li className="nx-cap" style={{ color: "var(--tx)" }}>
                {DRAFT_UI.riskUncheckedItems[2]}
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}

      <section className="nx-card mt-4" aria-labelledby="score-h">
        <h2 id="score-h" className="nx-h3">
          {DRAFT_UI.auditTitle}
        </h2>
        {!auditOut && !isSme ? <p className="nx-cap">{DRAFT_UI.auditNoRun}</p> : null}
        <ul className="mt-1">
          {RISK_CATEGORIES.map((cat) => {
            const f = findings.get(cat.id);
            const level: RiskLevel = isSme ? "na" : f ? LEVEL_OF[f.severity] : "insufficient";
            return (
              <li key={cat.id} className="nx-risk-row" style={{ flexDirection: "column", alignItems: "stretch" }}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <Dot level={level} />
                    <div className="min-w-0">
                      <div style={{ fontWeight: 600, fontSize: 15, lineHeight: "23px" }}>{cat.label}</div>
                      {f?.summary ? <div className="nx-cap">{f.summary}</div> : null}
                      {cat.inFreeSnapshot && !isSme ? (
                        <span className="nx-bdg q mt-1" style={{ padding: "2px 7px", fontSize: 11.5 }}>
                          {DRAFT_UI.riskFreeTag}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <span className={`nx-bdg ${BADGE_CLASS[level]}`}>{LOCKED_RISK_LEVELS[level].short}</span>
                </div>
                {f && !isSme ? (
                  <details
                    key={activeEntity?.id}
                    className="mt-1.5"
                    style={{ paddingLeft: 22 }}
                    onToggle={(event) => {
                      const { open } = event.currentTarget;
                      setOpenRisk((current) => (open ? cat.id : current === cat.id ? null : current));
                    }}
                  >
                    <summary className="nx-cap" style={{ cursor: "pointer", color: "var(--link)", fontWeight: 600 }}>
                      {DRAFT_UI.auditDetails}
                    </summary>
                    <dl className="mt-2 grid gap-2" style={{ fontSize: 14, lineHeight: "21px" }}>
                      <div>
                        <dt className="nx-eyebrow">{DRAFT_UI.auditLegalBasis}</dt>
                        <dd>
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
                        </dd>
                      </div>
                      {f.nextStep ? (
                        <div>
                          <dt className="nx-eyebrow">{DRAFT_UI.auditNextStep}</dt>
                          <dd>{f.nextStep}</dd>
                        </div>
                      ) : null}
                      {f.missingEvidence && f.missingEvidence.length > 0 ? (
                        <div>
                          <dt className="nx-eyebrow">{DRAFT_UI.auditMissing}</dt>
                          <dd>{f.missingEvidence.join(", ")}</dd>
                        </div>
                      ) : null}
                    </dl>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      {!isSme ? (
        <section className="nx-card mt-4" aria-labelledby="penalty-h">
          <h2 id="penalty-h" className="nx-h3">
            {DRAFT_UI.penaltyTitle}
          </h2>
          <table className="mt-2 w-full" style={{ fontSize: 14, lineHeight: "21px", borderCollapse: "collapse" }}>
            <tbody>
              <tr>
                <th scope="row" className="py-1.5 pr-3 text-left" style={{ fontWeight: 500, color: "var(--tx2)" }}>
                  {DRAFT_UI.penaltyRate}
                </th>
                <td className="py-1.5 text-right tabular-nums">{DRAFT_UI.penaltyRateValue}</td>
              </tr>
              {penaltyClaims.map((c) => (
                <tr key={c.claimId} style={{ borderTop: "1px solid var(--line)" }}>
                  <th scope="row" className="py-1.5 pr-3 text-left" style={{ fontWeight: 500, color: "var(--tx2)" }}>
                    {DRAFT_UI.penaltyFields[c.field] ?? c.field}
                  </th>
                  <td className="py-1.5 text-right tabular-nums">{claimValueText(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {penaltyClaims[0]?.legalBasis ? (
            <p className="nx-cap mt-2">
              {DRAFT_UI.auditLegalBasis}: {penaltyClaims[0].legalBasis}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="nx-card mt-4" aria-labelledby="legend-h">
        <h2 id="legend-h" className="nx-h3">
          {DRAFT_UI.riskLegend}
        </h2>
        <ul className="mt-2 grid gap-2.5">
          {(["green", "amber", "red", "insufficient", "na"] as const).map((lvl) => (
            <li key={lvl} className="flex items-start gap-2.5">
              <Dot level={lvl} />
              <div>
                <span className={`nx-bdg ${BADGE_CLASS[lvl]}`}>{LOCKED_RISK_LEVELS[lvl].short}</span>
                <div className="nx-cap mt-0.5">{LOCKED_RISK_LEVELS[lvl].banner}</div>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </PageColumn>
  );
}

type Tri = "" | "yes" | "no";

/**
 * Free deterministic 4-rule snapshot (R01/R03/R05/R11) — `POST /api/risk/snapshot`.
 * Structurally never green and never debits a message.
 */
function SnapshotPanel({
  entityType,
  entityId,
  snapshot,
  editing,
  loading,
  onEdit,
  onResult,
}: {
  entityType: string;
  entityId?: string;
  snapshot: RiskSnapshotOutput | null;
  editing: boolean;
  loading: boolean;
  onEdit: () => void;
  onResult: (s: RiskSnapshotOutput) => void;
}) {
  const [revenue, setRevenue] = useState("");
  const [crossed, setCrossed] = useState("");
  const [einvoice, setEinvoice] = useState<Tri>("");
  const [due, setDue] = useState("");
  const [filed, setFiled] = useState("");
  const [taxDue, setTaxDue] = useState("");
  const [sources, setSources] = useState("");
  const [casual, setCasual] = useState("");
  const [deductions, setDeductions] = useState<Tri>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showHkd = entityType === "hkd" || entityType === "rental";
  const showPit = entityType !== "hkd";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const answers: RiskSnapshotAnswers = {};
    const rev = parseVndInput(revenue);
    if (rev !== null) answers.businessRevenueYtdAllActivities = rev;
    if (crossed) answers.crossedThresholdOn = crossed;
    if (einvoice) answers.einvoiceRegistered = einvoice === "yes";
    if (due) answers.lastReturnDueDate = due;
    if (filed) answers.lastReturnFiledDate = filed;
    const td = parseVndInput(taxDue);
    if (td !== null) answers.lastReturnTaxDue = td;
    const src = parseVndInput(sources);
    if (src !== null) answers.incomeSourcesCount = src;
    const cas = parseVndInput(casual);
    if (cas !== null) answers.casualMonthlyAvg = cas;
    if (deductions) answers.claimsMedicalOrEducation = deductions === "yes";
    setBusy(true);
    setError(null);
    try {
      const res = await postRiskSnapshot(answers, entityId);
      onResult(res.snapshot);
    } catch (err) {
      setError(err instanceof ApiError && err.message !== err.code ? err.message : DRAFT_UI.genericError);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !snapshot) return null;

  if (snapshot && !editing) {
    const level = LEVEL_OF[snapshot.overall];
    return (
      <section className="nx-card lift mt-4" aria-labelledby="snap-h" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="snap-h" className="nx-h3">
            {DRAFT_UI.snapshotResult}
          </h2>
          <span className={`nx-bdg ${BADGE_CLASS[level]}`}>{LOCKED_RISK_LEVELS[level].short}</span>
        </div>
        <p className="nx-cap mt-1">{snapshot.disclaimer || CHAT_COPY.snapshotDisclaimer}</p>
        {snapshot.refusalMessage ? (
          <div className="nx-banner info mt-3">
            <Icon name="info" />
            <span>{snapshot.refusalMessage}</span>
          </div>
        ) : null}
        <ul className="mt-2">
          {snapshot.findings.map((f) => {
            const l = LEVEL_OF[f.severity];
            return (
              <li key={f.id} className="nx-risk-row">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <Dot level={l} />
                  <div className="min-w-0">
                    <div style={{ fontWeight: 600, fontSize: 15, lineHeight: "23px" }}>{f.label}</div>
                    <div className="nx-cap">{f.summary}</div>
                    {f.nextStep ? (
                      <div className="nx-cap mt-0.5" style={{ color: "var(--tx)" }}>
                        → {f.nextStep}
                      </div>
                    ) : null}
                  </div>
                </div>
                <span className={`nx-bdg ${BADGE_CLASS[l]}`}>{LOCKED_RISK_LEVELS[l].short}</span>
              </li>
            );
          })}
        </ul>
        <p className="nx-cap mt-2 tabular-nums">
          {snapshot.versionSet} · {formatDate(snapshot.asOfDate)}
        </p>
        <button type="button" className="nx-btn nx-btn-o block mt-3" onClick={onEdit}>
          <Icon name="refresh" size="sm" />
          {DRAFT_UI.snapshotRerun}
        </button>
      </section>
    );
  }

  const triGroup = (label: string, value: Tri, set: (v: Tri) => void, id: string) => (
    <div className="mt-3">
      <div className="nx-lbl" id={id}>
        {label}
      </div>
      <div className="nx-seg" role="radiogroup" aria-labelledby={id}>
        {(
          [
            ["yes", DRAFT_UI.yes],
            ["no", DRAFT_UI.no],
            ["", DRAFT_UI.unknown],
          ] as const
        ).map(([v, l]) => (
          <button key={v || "unknown"} type="button" role="radio" aria-checked={value === v} onClick={() => set(v)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );

  const field = (
    id: string,
    label: string,
    value: string,
    set: (v: string) => void,
    kind: "money" | "date" | "count",
  ) => (
    <div className="mt-3">
      <label className="nx-lbl" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="nx-inp tabular-nums"
        type={kind === "date" ? "date" : "text"}
        inputMode={kind === "date" ? undefined : "numeric"}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </div>
  );

  return (
    <form className="nx-card lift mt-4" aria-labelledby="snap-h" onSubmit={submit}>
      <h2 id="snap-h" className="nx-h3">
        {DRAFT_UI.snapshotTitle}
      </h2>
      <p className="nx-cap">{DRAFT_UI.snapshotSub}</p>
      <p className="nx-cap mt-1" style={{ color: "var(--tx)" }}>
        {CHAT_COPY.snapshotDisclaimer}
      </p>

      {showHkd ? (
        <fieldset className="mt-3">
          <legend className="nx-eyebrow">{DRAFT_UI.snapshotHkd}</legend>
          {field("sn-rev", DRAFT_UI.snapshotRevenue, revenue, setRevenue, "money")}
          {field("sn-crossed", DRAFT_UI.snapshotCrossed, crossed, setCrossed, "date")}
          {triGroup(DRAFT_UI.snapshotEinvoice, einvoice, setEinvoice, "sn-einv")}
        </fieldset>
      ) : null}

      <fieldset className="mt-4">
        <legend className="nx-eyebrow">{DRAFT_UI.snapshotFiling}</legend>
        {field("sn-due", DRAFT_UI.snapshotDue, due, setDue, "date")}
        {field("sn-filed", DRAFT_UI.snapshotFiled, filed, setFiled, "date")}
        {field("sn-tax", DRAFT_UI.snapshotTaxDue, taxDue, setTaxDue, "money")}
      </fieldset>

      {showPit ? (
        <fieldset className="mt-4">
          <legend className="nx-eyebrow">{DRAFT_UI.snapshotPit}</legend>
          {field("sn-src", DRAFT_UI.snapshotSources, sources, setSources, "count")}
          {field("sn-casual", DRAFT_UI.snapshotCasual, casual, setCasual, "money")}
          {triGroup(DRAFT_UI.snapshotDeductions, deductions, setDeductions, "sn-ded")}
        </fieldset>
      ) : null}

      {error ? (
        <div className="nx-banner risk mt-3" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}

      <button type="submit" className="nx-btn nx-btn-p block mt-4" disabled={busy}>
        {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="shield-check" />}
        {busy ? DRAFT_UI.snapshotRunning : DRAFT_UI.snapshotRun}
      </button>
    </form>
  );
}
