"use client";

import { useState } from "react";
import { AUTH_COPY_VI } from "../copy/auth-copy";
import { FieldError } from "./FieldError";

const A = AUTH_COPY_VI.login.actions;

function EyeGlyph({ off }: { off: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
      {off ? <path d="M4 20 20 4" /> : null}
    </svg>
  );
}

/**
 * Password input with an accessible show/hide toggle (44×44 hit area inside the 48px field).
 * `aria-pressed` reflects visibility; the label flips between the locked show/hide strings.
 */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
  error,
  autoComplete,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string | null;
  autoComplete: "current-password" | "new-password";
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-err` : null].filter(Boolean).join(" ");
  return (
    <div>
      <label className="nx-lbl" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          className="nx-inp"
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={128}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          onChange={(e) => onChange(e.target.value)}
          style={{ paddingRight: 52, borderColor: error ? "var(--rT)" : undefined }}
        />
        <button
          type="button"
          className="absolute grid place-items-center"
          style={{ right: 2, top: 2, width: 44, height: 44, borderRadius: 10, color: "var(--tx2)" }}
          aria-label={visible ? A.hidePassword : A.showPassword}
          aria-pressed={visible}
          aria-controls={id}
          onClick={() => setVisible((v) => !v)}
        >
          <EyeGlyph off={visible} />
        </button>
      </div>
      {hint && !error ? (
        <p id={`${id}-hint`} className="nx-cap mt-1">
          {hint}
        </p>
      ) : null}
      <FieldError id={`${id}-err`} message={error} />
    </div>
  );
}
