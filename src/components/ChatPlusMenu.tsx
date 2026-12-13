"use client";

import { useCallback, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useDismiss } from "./client/hooks";
import { DRAFT_UI, LOCKED_PLUS_MENU, type PlusMenuAction } from "./copy/ui-copy";

export type ChatPlusAction = PlusMenuAction | "offers";

/**
 * Round `+` composer button opening the Moon `ChatPlusMenu` popover. The 4 locked items always
 * render; `showOffers` (web / non-reader surfaces only) appends the `/goi-ho-so` shortcut.
 */
export function ChatPlusMenu({
  onAction,
  disabled = false,
  showOffers = false,
}: {
  onAction: (action: ChatPlusAction) => void;
  disabled?: boolean;
  showOffers?: boolean;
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
          {showOffers ? (
            <div>
              <hr />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  onAction("offers");
                }}
              >
                <span className="nx-mp-ic">
                  <Icon name="coins" />
                </span>
                <span className="min-w-0">
                  <b>{DRAFT_UI.offersNav}</b>
                  <small className="truncate">{DRAFT_UI.offersNavDesc}</small>
                </span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
