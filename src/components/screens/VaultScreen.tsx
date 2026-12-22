"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { AtumPanelEntity } from "@anka-ventures/expert-react";
import { CHAT_COPY, ENTITY_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { EntityReadinessRing } from "../EntityReadinessRing";
import { Icon } from "../Icon";
import { reportPanelEntity } from "../panel-entity";
import { useShell } from "../ShellContext";
import { ApiError, listDeliverables, type DeliverableRunRecord } from "../client/api";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI, LOCKED_ONBOARDING, LOCKED_RISK_LEVELS } from "../copy/ui-copy";
import { ENTITY_ICON, RUN_STATUS_BADGE, entityTypeFull, formatDate } from "../format";

type Tab = "reports" | "entities";

/** `/kho-ho-so` — Moon `/thu-vien` two-tab layout (M25); Tab 1 lists real deliverable runs. */
export function VaultScreen({
  onSelect,
}: {
  /** Told which report is selected in the Atum panel, and null once none is. */
  onSelect?: (item: AtumPanelEntity | null) => void;
} = {}) {
  const router = useRouter();
  const { entities, activeEntity, switchEntity, openAddEntity, session } = useShell();
  const [tab, setTab] = useState<Tab>("entities");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [runs, setRuns] = useState<DeliverableRunRecord[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const commerceFree = Boolean(session?.session.commerceFree);

  // Beside the Atum chat a tap selects a report to ask about. On the web it opens the report.
  const inPanel = session !== null && session.session.surface !== "web";
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const selectedRun =
    inPanel && tab === "reports"
      ? (runs?.find((r) => r.id === selectedRunId && r.entityId === activeEntity?.id) ?? null)
      : null;
  const selectedItem = selectedRun ? reportPanelEntity(selectedRun) : null;
  const selectedKey = selectedItem ? JSON.stringify(selectedItem) : null;

  useEffect(() => {
    onSelect?.(selectedKey ? (JSON.parse(selectedKey) as AtumPanelEntity) : null);
  }, [onSelect, selectedKey]);

  const loadRuns = useCallback(async () => {
    try {
      const res = await listDeliverables();
      setRuns(res.runs);
      setRunsError(null);
    } catch (err) {
      setRunsError(err instanceof ApiError && err.message !== err.code ? err.message : DRAFT_UI.genericError);
    }
  }, []);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  // Keep running deliverables fresh while the reports tab is open.
  const anyRunning = (runs ?? []).some((r) => r.status === "queued" || r.status === "running" || r.status === "retrying");
  useEffect(() => {
    if (tab !== "reports" || !anyRunning) return;
    const t = setInterval(() => void loadRuns(), 3000);
    return () => clearInterval(t);
  }, [tab, anyRunning, loadRuns]);

  useEffect(() => {
    const t = readQueryParam("tab");
    if (t === "reports" || t === "entities") setTab(t);
    if (readQueryParam("add") === "1") {
      setTab("entities");
      openAddEntity();
    }
    // run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tabs: { id: Tab; label: string }[] = [
    { id: "reports", label: ENTITY_COPY.vaultTabReports },
    { id: "entities", label: ENTITY_COPY.vaultTabEntities },
  ];

  return (
    <PageColumn>
      <div className="mb-4">
        <h1 className="nx-h1">{DRAFT_UI.vaultTitle}</h1>
      </div>

      {activeEntity ? (
        <div className="mb-4">
          <EntityReadinessRing
            entityId={activeEntity.id}
            entityType={activeEntity.entityType}
            entityName={activeEntity.customName}
          />
        </div>
      ) : null}

      <div className="nx-tabs" role="tablist" aria-label={DRAFT_UI.vaultTitle}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`vault-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`vault-panel-${t.id}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === "entities" || (runs && runs.length > 0) ? (
              <span className="nx-bdg na tabular-nums" style={{ marginLeft: 8, padding: "2px 7px" }}>
                {t.id === "entities" ? entities.length : (runs?.length ?? 0)}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {tab === "reports" ? (
        <section
          id="vault-panel-reports"
          role="tabpanel"
          aria-labelledby="vault-tab-reports"
          className="pt-4"
          aria-busy={runs === null}
        >
          {runsError && runs === null ? (
            <div className="nx-banner risk" role="alert">
              <Icon name="warning-circle" />
              <span>{runsError}</span>
              <button type="button" className="nx-btn nx-btn-q sm" onClick={() => void loadRuns()}>
                {DRAFT_UI.retry}
              </button>
            </div>
          ) : runs === null ? (
            <span className="nx-cap flex items-center gap-2">
              <span className="nx-spin" aria-hidden />
              {DRAFT_UI.deliverablesLoading}
            </span>
          ) : runs.length === 0 ? (
            <div className="nx-card text-center" style={{ padding: "28px 20px" }}>
              <span
                className="mx-auto mb-3 grid place-items-center"
                style={{ width: 52, height: 52, borderRadius: 16, background: "var(--surf2)", color: "var(--brand)" }}
              >
                <Icon name="archive" size="lg" />
              </span>
              <p className="nx-sub mx-auto" style={{ maxWidth: 460 }}>
                {commerceFree ? CHAT_COPY.commerceFreeReaderCard : ENTITY_COPY.vaultEmptyReports}
              </p>
              {!commerceFree ? (
                <Link href="/goi-ho-so" className="nx-btn nx-btn-o mt-3">
                  <Icon name="coins" size="sm" />
                  {DRAFT_UI.offersNav}
                </Link>
              ) : null}
            </div>
          ) : (
            <ul className="grid gap-2.5">
              {runs.map((run) => {
                const entity = entities.find((e) => e.id === run.entityId);
                const href = `/ho-so/${encodeURIComponent(run.id)}`;
                const summary = (
                  <>
                    <span
                      className="grid flex-none place-items-center"
                      style={{ width: 40, height: 40, borderRadius: 12, background: "var(--surf2)", color: "var(--brand)" }}
                    >
                      <Icon name={run.sku === "filing_pack" ? "table" : "shield-check"} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <b className="nx-h3 truncate">{DRAFT_UI.skuNames[run.sku] ?? run.sku}</b>
                        <span className={`nx-bdg ${RUN_STATUS_BADGE[run.status] ?? "na"}`}>
                          {DRAFT_UI.runStatus[run.status] ?? run.status}
                        </span>
                      </span>
                      <span className="nx-cap block tabular-nums">
                        {entity?.customName ?? run.entityId} · Kỳ {run.taxYear} · {formatDate(run.createdAt)}
                      </span>
                    </span>
                  </>
                );
                const cardStyle = { padding: 16, marginTop: 0, textDecoration: "none", color: "inherit" };
                if (inPanel && run.entityId === activeEntity?.id) {
                  const selected = run.id === selectedRunId;
                  return (
                    <li
                      key={run.id}
                      className="nx-card flex items-start gap-3"
                      style={{ ...cardStyle, ...(selected ? { borderColor: "var(--brand)" } : {}) }}
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-start gap-3 text-left"
                        aria-pressed={selected}
                        onClick={() => setSelectedRunId(selected ? null : run.id)}
                      >
                        {summary}
                      </button>
                      <Link href={href} className="nx-btn nx-btn-q sm">
                        {DRAFT_UI.deliverableOpen}
                      </Link>
                    </li>
                  );
                }
                return (
                  <li key={run.id}>
                    <Link href={href} className="nx-card flex items-start gap-3" style={cardStyle}>
                      {summary}
                      <span className="nx-btn nx-btn-q sm" aria-hidden>
                        {DRAFT_UI.deliverableOpen}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <section id="vault-panel-entities" role="tabpanel" aria-labelledby="vault-tab-entities" className="pt-4">
          {entities.length === 0 ? (
            <div className="nx-card text-center" style={{ padding: "28px 20px" }}>
              <p className="nx-sub">{ENTITY_COPY.vaultEmptyEntities}</p>
            </div>
          ) : (
            <ul className="grid gap-2.5">
              {entities.map((entity) => {
                const active = entity.id === activeEntity?.id;
                return (
                  <li key={entity.id} className="nx-card" style={{ padding: 16, marginTop: 0 }}>
                    <div className="flex items-start gap-3">
                      <span
                        className="grid flex-none place-items-center"
                        style={{ width: 40, height: 40, borderRadius: 12, background: "var(--surf2)", color: "var(--brand)" }}
                      >
                        <Icon name={ENTITY_ICON[entity.entityType]} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <b className="nx-h3 truncate">{entity.customName}</b>
                          {active ? (
                            <span className="nx-bdg ok">
                              <Icon name="check-circle" />
                              {DRAFT_UI.entityActive}
                            </span>
                          ) : null}
                        </div>
                        <p className="nx-cap tabular-nums">
                          {entityTypeFull(entity.entityType)} · Kỳ {entity.taxYear}
                        </p>
                        {entity.softwareStack.length > 0 ? (
                          <p className="nx-cap mt-1" style={{ color: "var(--tx2)" }}>
                            {entity.softwareStack.join(" · ")}
                          </p>
                        ) : null}
                        {entity.entityType === "sme" ? (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="nx-cap">{LOCKED_ONBOARDING.typeDescriptions.sme}</span>
                            <span className="nx-bdg na">{LOCKED_RISK_LEVELS.na.short}</span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        className={`nx-btn sm ${active ? "nx-btn-s" : "nx-btn-o"}`}
                        disabled={busyId !== null}
                        onClick={async () => {
                          if (!active) {
                            setBusyId(entity.id);
                            const switched = await switchEntity(entity.id);
                            setBusyId(null);
                            if (!switched) return;
                          }
                          router.push("/chat");
                        }}
                      >
                        {busyId === entity.id ? <span className="nx-spin" aria-hidden /> : <Icon name="chat" size="sm" />}
                        {busyId === entity.id ? DRAFT_UI.entitySwitching : DRAFT_UI.entityOpenInChat}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <button type="button" className="nx-btn nx-btn-p block mt-4" onClick={openAddEntity}>
            {ENTITY_COPY.addEntityButton}
          </button>
          <div className="nx-banner info mt-3">
            <Icon name="user" />
            <span>{ENTITY_COPY.selfOnlyScopeNote}</span>
          </div>
        </section>
      )}
    </PageColumn>
  );
}
