"use client";

import { useCallback, useEffect, useState } from "react";
import { Icon } from "./Icon";

/* ─────────────────────────── `/api/account/atum/status` ─────────────────────────── */

export type AtumClaimState = "none" | "pending" | "issued" | "redeemed" | "failed" | "expired";

export interface AtumStatusView {
  ok: true;
  claimsEnabled: boolean;
  linked: boolean;
  latestClaimState: AtumClaimState;
  linkEpoch: number | null;
  linkedAt: string | null;
}

const CLAIM_STATES: readonly AtumClaimState[] = ["none", "pending", "issued", "redeemed", "failed", "expired"];

function isAtumStatusView(v: unknown): v is AtumStatusView {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    o.ok === true &&
    typeof o.claimsEnabled === "boolean" &&
    typeof o.linked === "boolean" &&
    CLAIM_STATES.includes(o.latestClaimState as AtumClaimState)
  );
}

/** `null` on 401/404/network/shape failure — callers treat that as "Atum dormant". */
export async function fetchAtumStatus(): Promise<AtumStatusView | null> {
  try {
    const res = await fetch("/api/account/atum/status", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body: unknown = await res.json().catch(() => null);
    return isAtumStatusView(body) ? body : null;
  } catch {
    return null;
  }
}

/** Only an HTTPS Atum URL carrying the claim in its fragment is ever navigated to. */
function safeAtumRedirect(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hash.length > 1 ? url.toString() : null;
  } catch {
    return null;
  }
}

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

const LINK_FAILED = "Nobitax chưa tạo được lời mời liên kết. Bạn thử lại sau ít phút nhé.";
const UNLINK_FAILED = "Chưa ngắt được liên kết Atum. Bạn thử lại sau ít phút nhé.";

/**
 * `/profile` → "Liên kết Atum". Renders nothing until the server reports `claimsEnabled`
 * (dormant lanes, 404s and network failures stay invisible). Linking starts a server-minted
 * one-time claim and hands off to Atum; unlinking keeps every Nobitax profile, file and chat.
 */
export function ProfileAtumCard() {
  const [status, setStatus] = useState<AtumStatusView | null>(null);
  const [busy, setBusy] = useState<null | "link" | "unlink">(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setStatus(await fetchAtumStatus());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function link() {
    setBusy("link");
    setError(null);
    try {
      const res = await fetch("/api/account/atum/link", {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json", "Idempotency-Key": newIdempotencyKey() },
      });
      const body = (res.ok ? await res.json().catch(() => null) : null) as { ok?: boolean; redirectUrl?: unknown } | null;
      const target = body?.ok === true ? safeAtumRedirect(body.redirectUrl) : null;
      if (!target) throw new Error("invalid_redirect");
      window.location.assign(target);
      // Navigation is in flight; keep the busy state until the page unloads.
    } catch {
      setError(LINK_FAILED);
      setBusy(null);
    }
  }

  async function unlink() {
    setBusy("unlink");
    setError(null);
    try {
      const res = await fetch("/api/account/atum/link", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      const body = (res.ok ? await res.json().catch(() => null) : null) as { ok?: boolean } | null;
      if (body?.ok !== true) throw new Error("unlink_failed");
      setConfirming(false);
      await load();
    } catch {
      setError(UNLINK_FAILED);
    }
    setBusy(null);
  }

  if (!status?.claimsEnabled) return null;

  return (
    <section className="nx-card" aria-labelledby="atum-link-title" data-testid="profile-atum">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="atum-link-title" className="nx-h3 flex items-center gap-2">
            <Icon name="link" size="sm" />
            Liên kết Atum
          </h2>
          <p className="nx-cap mt-0.5">
            {status.linked
              ? "Bạn trò chuyện với Nobi trong Atum bằng chính tài khoản Nobitax này."
              : "Trò chuyện với Nobi ngay trong Atum bằng chính tài khoản Nobitax này."}
          </p>
        </div>
        {status.linked ? (
          <span className="nx-bdg ok shrink-0">
            <Icon name="check-circle" size="sm" />
            Đã liên kết
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="nx-banner risk mt-3" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="mt-3 pt-3" style={{ borderTop: "1px solid var(--line)" }}>
        {status.linked ? (
          confirming ? (
            <div role="group" aria-label="Xác nhận ngắt liên kết Atum">
              <p style={{ fontSize: 14, fontWeight: 600, color: "var(--tx)" }}>Ngắt liên kết với Atum?</p>
              <p className="nx-cap mt-0.5">
                Atum sẽ không mở được Nobitax bằng tài khoản này nữa. Hồ sơ thuế, chứng từ và lịch sử trò
                chuyện trên Nobitax vẫn giữ nguyên.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="nx-btn nx-btn-danger sm"
                  disabled={busy !== null}
                  onClick={() => void unlink()}
                >
                  {busy === "unlink" ? <span className="nx-spin" aria-hidden /> : null}
                  Ngắt liên kết
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn-o sm"
                  disabled={busy !== null}
                  onClick={() => {
                    setConfirming(false);
                    setError(null);
                  }}
                >
                  Giữ liên kết
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <p className="nx-cap min-w-0 flex-1">
                Ngắt liên kết không xóa hồ sơ, chứng từ hay lịch sử trò chuyện trên Nobitax.
              </p>
              <button
                type="button"
                className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
                onClick={() => setConfirming(true)}
              >
                Ngắt liên kết Atum
              </button>
            </div>
          )
        ) : (
          <div className="flex items-center justify-between gap-3">
            <p className="nx-cap min-w-0 flex-1">Bạn sẽ xác nhận lần cuối trong Atum.</p>
            <button
              type="button"
              className="nx-btn nx-btn-p sm shrink-0 whitespace-nowrap"
              disabled={busy !== null}
              onClick={() => void link()}
            >
              {busy === "link" ? <span className="nx-spin" aria-hidden /> : <Icon name="link" size="sm" />}
              Kết nối với Atum
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
