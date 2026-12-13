"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ENTITY_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI, LOCKED_ONBOARDING, LOCKED_RISK_LEVELS } from "../copy/ui-copy";
import { ENTITY_ICON, entityTypeFull } from "../format";

type Tab = "reports" | "entities";

/** `/kho-ho-so` — Moon `/thu-vien` two-tab layout (M25). */
export function VaultScreen() {
  const router = useRouter();
  const { entities, activeEntity, switchEntity, openAddEntity } = useShell();
  const [tab, setTab] = useState<Tab>("entities");
  const [busyId, setBusyId] = useState<string | null>(null);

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
            {t.id === "entities" ? (
              <span className="nx-bdg na tabular-nums" style={{ marginLeft: 8, padding: "2px 7px" }}>
                {entities.length}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {tab === "reports" ? (
        <section id="vault-panel-reports" role="tabpanel" aria-labelledby="vault-tab-reports" className="pt-4">
          <div className="nx-card text-center" style={{ padding: "28px 20px" }}>
            <span
              className="mx-auto mb-3 grid place-items-center"
              style={{ width: 52, height: 52, borderRadius: 16, background: "var(--surf2)", color: "var(--brand)" }}
            >
              <Icon name="archive" size="lg" />
            </span>
            <p className="nx-sub mx-auto" style={{ maxWidth: 460 }}>
              {ENTITY_COPY.vaultEmptyReports}
            </p>
          </div>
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
