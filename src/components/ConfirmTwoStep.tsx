"use client";

import { useState } from "react";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { DRAFT_UI, fill } from "./copy/ui-copy";

/**
 * Two-step destructive confirmation: step 1 shows the locked consequence copy; step 2 requires
 * typing the confirmation word before the irreversible request is sent.
 */
export function ConfirmTwoStep({
  open,
  title,
  body,
  confirmCta,
  cancelCta,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmCta: string;
  cancelCta: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setStep(1);
    setTyped("");
    setBusy(false);
    setError(null);
  };
  const cancel = () => {
    reset();
    onCancel();
  };

  const word = DRAFT_UI.confirmWord;

  return (
    <Dialog open={open} onClose={cancel} title={title} dismissible={!busy}>
      <p style={{ fontSize: 15, lineHeight: "23px", color: "var(--nobitax-ink)" }}>{body}</p>
      {step === 1 ? (
        <div className="mt-5 grid gap-2">
          <button type="button" className="nx-btn nx-btn-danger block" onClick={() => setStep(2)}>
            <Icon name="trash" />
            {confirmCta}
          </button>
          <button
            type="button"
            className="nx-btn nx-btn-o block"
            style={{ color: "var(--nobitax-navy)", borderColor: "var(--nobitax-navy)" }}
            onClick={cancel}
          >
            {cancelCta}
          </button>
        </div>
      ) : (
        <div className="mt-4">
          <label className="nx-lbl" htmlFor="confirm-word" style={{ color: "var(--nobitax-ink)" }}>
            {fill(DRAFT_UI.confirmStep2, { word })}
          </label>
          <input
            id="confirm-word"
            className="nx-inp"
            style={{ background: "#fff", color: "var(--nobitax-ink)" }}
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          {error ? (
            <div className="nx-banner risk mt-3" role="alert" style={{ background: "var(--nobitax-risk-tint)", color: "var(--nobitax-ink)" }}>
              <Icon name="warning-circle" />
              <span>{error}</span>
            </div>
          ) : null}
          <div className="mt-4 grid gap-2">
            <button
              type="button"
              className="nx-btn nx-btn-danger block"
              disabled={typed.trim().toUpperCase() !== word || busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await onConfirm();
                  reset();
                } catch {
                  setError(DRAFT_UI.genericError);
                  setBusy(false);
                }
              }}
            >
              {busy ? <span className="nx-spin" aria-hidden /> : <Icon name="trash" />}
              {confirmCta}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn-o block"
              style={{ color: "var(--nobitax-navy)", borderColor: "var(--nobitax-navy)" }}
              disabled={busy}
              onClick={cancel}
            >
              {cancelCta}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
