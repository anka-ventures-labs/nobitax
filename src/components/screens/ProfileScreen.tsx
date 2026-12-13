"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PageColumn } from "../AppShell";
import { EntityReadinessRing } from "../EntityReadinessRing";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import { getCatalog, logout, type CatalogView } from "../client/api";
import { DRAFT_UI } from "../copy/ui-copy";
import { entityTypeBadge, initials } from "../format";
import { POLICY_PAGES } from "../policies";

const THEME_KEY = "nobitax.chat-theme";

/**
 * `/profile` — Account management page (Moon `/profile` parity):
 * account details, active entities shortcut, message balance + Nạp tin nhắn,
 * Atum channel link, chat theme toggle, privacy rights, legal policies, and sign-out.
 */
export function ProfileScreen() {
  const router = useRouter();
  const { session, entities, activeEntity, refresh } = useShell();
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [darkChat, setDarkChat] = useState(false);

  useEffect(() => {
    try {
      setDarkChat(window.localStorage.getItem(THEME_KEY) === "dark");
    } catch {
      setDarkChat(false);
    }
    getCatalog(activeEntity?.id)
      .then(setCatalog)
      .catch(() => setCatalog(null));
  }, [activeEntity?.id]);

  function toggleDarkChat() {
    const next = !darkChat;
    setDarkChat(next);
    try {
      window.localStorage.setItem(THEME_KEY, next ? "dark" : "light");
    } catch {
      /* per-viewer convenience only */
    }
  }

  async function handleSignOut() {
    await logout().catch(() => {});
    await refresh();
    router.replace("/");
  }

  if (!session) return null;

  const commerceFree = Boolean(session.session.commerceFree);
  const balance = catalog?.paidBalance?.totalPaidRemaining ?? 0;

  return (
    <PageColumn>
      <div className="mb-4 flex items-center gap-3.5">
        <span
          className="nx-md-av flex-none"
          style={{ width: 48, height: 48, fontSize: 18 }}
          aria-hidden
        >
          {initials(session.account.displayName)}
        </span>
        <div className="min-w-0">
          <h1 className="nx-h1 truncate" style={{ fontSize: 22 }}>
            {session.account.displayName}
          </h1>
          <p className="nx-cap truncate">{session.account.email}</p>
        </div>
      </div>

      {/* Active entity data readiness progress ring (Moon profile completion parity) */}
      {activeEntity ? (
        <EntityReadinessRing
          entityId={activeEntity.id}
          entityType={activeEntity.entityType}
          entityName={activeEntity.customName}
        />
      ) : null}

      {/* Entities summary */}
      <section className="nx-card">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="nx-h3">Hồ sơ thuế của bạn</div>
            <p className="nx-cap mt-0.5">
              {activeEntity
                ? `Đang xét: ${activeEntity.customName} · ${entityTypeBadge(activeEntity.entityType)} (${entities.length} hồ sơ)`
                : `${entities.length} hồ sơ đã tạo`}
            </p>
          </div>
          <Link href="/kho-ho-so" className="nx-btn nx-btn-o sm">
            Kho hồ sơ
          </Link>
        </div>
      </section>

      {/* Message balance & top-up (hidden on commerce-free Atum reader) */}
      {!commerceFree ? (
        <section className="nx-card">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="nx-h3">Tin nhắn với Nobi</div>
              <p className="nx-cap mt-0.5 tabular-nums">
                {balance > 0 ? `Còn ${balance} tin nhắn trả phí` : "Nạp tin nhắn hoặc chọn gói hồ sơ để tiếp tục trò chuyện"}
              </p>
            </div>
            <Link href="/nap-tin-nhan" className="nx-btn nx-btn-p sm">
              <Icon name="chat" size="sm" />
              Nạp tin nhắn
            </Link>
          </div>
        </section>
      ) : null}

      {/* Connected channels */}
      <section className="nx-card">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="nx-h3">Kết nối Atum</div>
            <p className="nx-cap mt-0.5">Đồng bộ trò chuyện Nobi giữa web và ứng dụng Atum</p>
          </div>
          <Link href="/atum/lien-ket" className="nx-btn nx-btn-o sm">
            <Icon name="link" size="sm" />
            Quản lý
          </Link>
        </div>
      </section>

      {/* Preferences & Privacy */}
      <section className="nx-card">
        <div className="nx-h3 mb-2">Tùy chọn &amp; Quyền riêng tư</div>
        <label className="nx-sw">
          <span className="flex items-center gap-2" style={{ fontSize: 14 }}>
            <Icon name={darkChat ? "moon" : "sun"} size="sm" />
            {DRAFT_UI.darkChat}
          </span>
          <input type="checkbox" role="switch" checked={darkChat} onChange={toggleDarkChat} />
        </label>
        <div style={{ borderTop: "1px solid var(--line)", marginTop: 8, paddingTop: 10 }}>
          <Link
            href="/profile/privacy"
            className="flex items-center justify-between py-1.5"
            style={{ color: "var(--tx)", textDecoration: "none", fontSize: 14, fontWeight: 600 }}
          >
            <span className="flex items-center gap-2">
              <Icon name="lock" size="sm" />
              Quyền riêng tư, đồng thuận &amp; xóa dữ liệu
            </span>
            <Icon name="chev-right" size="sm" />
          </Link>
        </div>
      </section>

      {/* Policies */}
      <section className="nx-card">
        <div className="nx-h3 mb-2">Chính sách &amp; Điều khoản</div>
        <div className="grid gap-1">
          {POLICY_PAGES.map((p) => (
            <Link
              key={p.slug}
              href={`/chinh-sach/${p.slug}`}
              className="flex items-center justify-between py-1.5"
              style={{ color: "var(--tx2)", textDecoration: "none", fontSize: 14 }}
            >
              <span>{p.title}</span>
              <Icon name="chev-right" size="sm" />
            </Link>
          ))}
        </div>
      </section>

      <button type="button" className="nx-btn nx-btn-o block mt-4" onClick={handleSignOut}>
        <Icon name="logout" size="sm" />
        {DRAFT_UI.signOut}
      </button>
    </PageColumn>
  );
}
