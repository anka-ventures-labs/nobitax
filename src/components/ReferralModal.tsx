"use client";

import { useEffect, useState } from "react";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { copyText } from "./client/hooks";

interface ReferralView {
  referralCode: string;
  inviteLink: string;
  bonusMessages: number;
  referredCount: number;
  rewardedCount: number;
}

/**
 * Moon-parity `Mời bạn bè` modal opened from the sidebar footer or `/profile`.
 */
export function ReferralModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<ReferralView | null>(null);
  const [copied, setCopied] = useState<"link" | "code" | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/referral", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.ok) setData(json as ReferralView);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  async function handleCopy(kind: "link" | "code", value: string) {
    await copyText(value);
    setCopied(kind);
    window.setTimeout(() => setCopied(null), 1600);
  }

  return (
    <Dialog open={open} onClose={onClose} variant="sheet" title="Mời bạn bè">
      {!data ? (
        <div className="py-6 text-center">
          <span className="nx-cap inline-flex items-center gap-2">
            <span className="nx-spin" aria-hidden />
            Đang tải mã giới thiệu...
          </span>
        </div>
      ) : (
        <div className="grid gap-4">
          <div className="flex items-center justify-between gap-2">
            <p className="nx-sub" style={{ fontSize: 14 }}>
              Gửi link hoặc mã mời cho bạn bè. Khi người được mời đăng ký Nobitax và tạo hồ sơ đầu tiên, bạn nhận{" "}
              <b>{data.bonusMessages} tin nhắn thưởng</b>.
            </p>
          </div>

          <ol className="grid gap-2 text-[13px] sm:grid-cols-3" style={{ color: "var(--tx2)" }}>
            <li className="rounded-xl px-3 py-2" style={{ background: "var(--surf2)" }}>
              1. Gửi link hoặc mã mời.
            </li>
            <li className="rounded-xl px-3 py-2" style={{ background: "var(--surf2)" }}>
              2. Người nhận đăng ký Nobitax.
            </li>
            <li className="rounded-xl px-3 py-2" style={{ background: "var(--surf2)" }}>
              3. Nhận {data.bonusMessages} tin nhắn thưởng.
            </li>
          </ol>

          <div className="grid gap-3">
            <div>
              <label className="nx-lbl">Link mời</label>
              <div className="mt-1 flex items-center gap-2">
                <input readOnly value={data.inviteLink} className="nx-inp min-w-0 flex-1 text-[13px]" />
                <button
                  type="button"
                  className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
                  onClick={() => void handleCopy("link", data.inviteLink)}
                >
                  <Icon name={copied === "link" ? "check" : "copy"} size="sm" />
                  {copied === "link" ? "Đã chép" : "Chép"}
                </button>
              </div>
            </div>

            <div>
              <label className="nx-lbl">Mã giới thiệu</label>
              <div className="mt-1 flex items-center gap-2">
                <input
                  readOnly
                  value={data.referralCode}
                  className="nx-inp min-w-0 flex-1 font-mono text-[13px]"
                />
                <button
                  type="button"
                  className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
                  onClick={() => void handleCopy("code", data.referralCode)}
                >
                  <Icon name={copied === "code" ? "check" : "copy"} size="sm" />
                  {copied === "code" ? "Đã chép" : "Chép"}
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="nx-cap">
              Tin nhắn thưởng dùng được sau khi mở khóa tài khoản.
            </span>
            <span className="nx-bdg na shrink-0 tabular-nums">
              Đã nhận thưởng: {data.rewardedCount}
            </span>
          </div>
        </div>
      )}
    </Dialog>
  );
}
