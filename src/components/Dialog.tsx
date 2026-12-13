"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Icon } from "./Icon";
import { DRAFT_UI } from "./copy/ui-copy";

/**
 * Accessible modal / bottom sheet: Escape closes, focus moves inside on open and returns to the
 * trigger on close, Tab is kept inside the panel.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  variant = "dialog",
  dismissible = true,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  variant?: "dialog" | "sheet";
  dismissible?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    (focusables()[0] ?? panel)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dismissible) {
        event.preventDefault();
        onCloseRef.current();
      }
      if (event.key === "Tab") {
        const items = focusables();
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, [open, dismissible]);

  if (!open) return null;

  return (
    <div
      className={`nx-ovl${variant === "sheet" ? " sheet" : ""}`}
      onMouseDown={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={variant === "sheet" ? "nx-sheet" : "nx-dlg"}
      >
        {variant === "sheet" ? <div className="nx-grab" aria-hidden /> : null}
        <div className="flex items-start gap-3">
          <h2 id={titleId} className="nx-h2 flex-1" style={{ color: "var(--nobitax-navy)" }}>
            {title}
          </h2>
          {dismissible ? (
            <button
              type="button"
              className="nx-round"
              style={{ width: 40, height: 40, color: "var(--nobitax-ink-2)" }}
              onClick={onClose}
              aria-label={DRAFT_UI.close}
            >
              <Icon name="x" />
            </button>
          ) : null}
        </div>
        <div className="mt-2">{children}</div>
      </div>
    </div>
  );
}
