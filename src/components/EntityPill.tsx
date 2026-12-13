"use client";

import { useCallback, useRef, useState } from "react";
import { ENTITY_COPY } from "@/lib/copy/nobi-copy";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import { useDismiss } from "./client/hooks";
import { DRAFT_UI } from "./copy/ui-copy";
import { ENTITY_ICON, entityPillParts, entityTypeFull } from "./format";

/**
 * Glass Active Entity Pill — `Đang xét: {Name} · {Type} · Kỳ {Year} ▾` — opening the live
 * self-only entity switcher. Switching calls `POST /api/entities/[id]/activate`, which starts a
 * fresh conversation context server-side.
 */
export function EntityPill() {
  const { activeEntity, entities, switchEntity, openAddEntity, entityMenuOpen, setEntityMenuOpen } =
    useShell();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const close = useCallback(() => setEntityMenuOpen(false), [setEntityMenuOpen]);
  useDismiss(wrapRef, entityMenuOpen, close);

  if (!activeEntity) return null;
  const parts = entityPillParts(activeEntity);

  return (
    <div className="nx-ent" ref={wrapRef}>
      <button
        type="button"
        className="nx-ent-pill nx-glass"
        aria-haspopup="listbox"
        aria-expanded={entityMenuOpen}
        onClick={() => setEntityMenuOpen(!entityMenuOpen)}
        title={`${parts.lead} ${parts.name} ${parts.rest}`}
      >
        <span className="lead">{parts.lead}</span>
        <span className="nm">{parts.name}</span>
        <span className="rest tabular-nums">{parts.rest}</span>
        <Icon name="chev-down" size="sm" className="chev" />
      </button>
      {entityMenuOpen ? (
        <div className="nx-menu" role="listbox" aria-label={ENTITY_COPY.vaultTabEntities}>
          {entities.map((entity) => {
            const selected = entity.id === activeEntity.id;
            return (
              <button
                key={entity.id}
                type="button"
                role="option"
                aria-selected={selected}
                className="nx-menu-it"
                disabled={busyId !== null}
                onClick={async () => {
                  if (selected) {
                    close();
                    return;
                  }
                  setBusyId(entity.id);
                  try {
                    await switchEntity(entity.id);
                    close();
                  } finally {
                    setBusyId(null);
                  }
                }}
              >
                <span style={{ color: "var(--brand)", marginTop: 2 }}>
                  <Icon name={ENTITY_ICON[entity.entityType]} />
                </span>
                <span className="min-w-0 flex-1">
                  <b className="truncate">{entity.customName}</b>
                  <small className="tabular-nums">
                    {entityTypeFull(entity.entityType)} · Kỳ {entity.taxYear}
                  </small>
                  {busyId === entity.id ? <small>{DRAFT_UI.entitySwitching}</small> : null}
                </span>
                {selected ? (
                  <span style={{ color: "var(--okT)", marginTop: 2 }}>
                    <Icon name="check" />
                  </span>
                ) : null}
              </button>
            );
          })}
          <div style={{ height: 1, background: "var(--line)", margin: "4px 8px" }} />
          <button
            type="button"
            className="nx-menu-it"
            onClick={() => {
              close();
              openAddEntity();
            }}
          >
            <span style={{ color: "var(--brand)", marginTop: 2 }}>
              <Icon name="plus" />
            </span>
            <span className="flex-1">
              <b>{ENTITY_COPY.addEntityButton}</b>
              <small>{ENTITY_COPY.selfOnlyScopeNote}</small>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
