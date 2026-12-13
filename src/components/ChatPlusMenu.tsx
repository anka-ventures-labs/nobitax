"use client";

import { useCallback, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useDismiss } from "./client/hooks";
import { DRAFT_UI, LOCKED_PLUS_MENU, type PlusMenuAction } from "./copy/ui-copy";

/** Round `+` composer button opening the Moon `ChatPlusMenu` popover. */
export function ChatPlusMenu({
  onAction,
  disabled = false,
}: {
  onAction: (action: PlusMenuAction) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(wrapRef, open, close);

  return (
    <div className="nx-plus" ref={wrapRef}>
      <button
        type="button"
        aria-label={DRAFT_UI.plusLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="plus" />
      </button>
      {open ? (
        <div className="nx-pop" role="menu">
          {LOCKED_PLUS_MENU.map((item, i) => (
            <div key={item.id}>
              {i === 2 ? <hr /> : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  onAction(item.id);
                }}
              >
                <span className="nx-mp-ic">
                  <Icon name={item.icon} />
                </span>
                <span className="min-w-0">
                  <b>{item.label}</b>
                  <small className="truncate">{item.desc}</small>
                </span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
