"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { ProfileSecurityCard } from "../ProfileSecurityCard";
import { ReferralModal } from "../ReferralModal";
import { UnverifiedEmailBanner } from "../UnverifiedEmailBanner";
import { useShell } from "../ShellContext";
import { getCatalog, logout, type CatalogView } from "../client/api";
import { AUTH_COPY_VI } from "../copy/auth-copy";
import { DRAFT_UI } from "../copy/ui-copy";
import { ENTITY_ICON, entityTypeBadge, initials } from "../format";
import { POLICY_PAGES } from "../policies";

const THEME_KEY = "nobitax.chat-theme";

/**
 * `/profile` — Clean Account Management page (account-level only; tax entities live inside
 * the account and show per-entity readiness in `/kho-ho-so`).
 */
export function ProfileScreen() {
  const router = useRouter();
  const { session, entities, switchEntity, openAddEntity, refresh } = useShell();
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [darkChat, setDarkChat] = useState(false);
  const [referralOpen, setReferralOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    try {
      setDarkChat(window.localStorage.getItem(THEME_KEY) === "dark");
    } catch {
      setDarkChat(false);
    }
    getCatalog()
      .then(setCatalog)
      .catch(() => setCatalog(null));
  }, []);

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
    setSigningOut(true);
    await logout().catch(() => {});
    await refresh();
    router.replace("/");
  }

  if (!session) return null;

  const commerceFree = Boolean(session.session.commerceFree);
  const balance = catalog?.paidBalance?.totalPaidRemaining ?? 0;
  const showUnverified =
    session.account.authMethod === "better_auth" &&
    session.account.emailVerified === false &&
    Boolean(session.account.email);

  return (
    <PageColumn>
      {/* Left-aligned Account Header (no sidebar margin-left:auto bleed!) */}
      <div className="mb-5 flex items-center gap-3.5">
        <div
          className="grid flex-none place-items-center font-semibold"
          style={{
            width: 52,
            height: 52,
            borderRadius: "50%",
            background: "var(--nobitax-navy)",
            color: "#fff",
            fontSize: 19,
          }}
          aria-hidden
        >
          {initials(session.account.displayName)}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="nx-h1 truncate" style={{ fontSize: 22 }}>
            {session.account.displayName}
          </h1>
          <p className="nx-cap truncate">{session.account.email}</p>
        </div>
      </div>

      {showUnverified && session.account.email ? <UnverifiedEmailBanner email={session.account.email} /> : null}

      {/* Tax entities owned by this account */}
      <section className="nx-card" style={{ marginTop: 0 }}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="nx-h3">Hồ sơ thuế trong tài khoản</h2>
            <p className="nx-cap mt-0.5">Mỗi hồ sơ có ngữ cảnh trò chuyện &amp; tiến độ chứng từ riêng</p>
          </div>
          <button
            type="button"
            className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
            onClick={openAddEntity}
          >
            <Icon name="plus" size="sm" />
            Thêm hồ sơ
          </button>
        </div>

        <div className="grid gap-2">
          {entities.map((ent) => (
            <button
              key={ent.id}
              type="button"
              onClick={async () => {
                await switchEntity(ent.id);
                router.push("/kho-ho-so");
              }}
              className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left"
              style={{
                background: "var(--surf2)",
                border: ent.isActive ? "1.5px solid var(--nobitax-navy)" : "1px solid var(--line)",
                cursor: "pointer",
              }}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon name={ENTITY_ICON[ent.entityType]} size="sm" />
                <span className="min-w-0">
                  <b className="block truncate" style={{ fontSize: 14, color: "var(--tx)" }}>
                    {ent.customName}
                  </b>
                  <span className="nx-cap block truncate">
                    {entityTypeBadge(ent.entityType)} · Kỳ {ent.taxYear}
                  </span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {ent.isActive ? <span className="nx-bdg ok">Đang xét</span> : null}
                <Icon name="chev-right" size="sm" />
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Account-level balance & referral */}
      {!commerceFree ? (
        <section className="nx-card">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="nx-h3">Tin nhắn với Nobi</h2>
              <p className="nx-cap mt-0.5 tabular-nums">
                {balance > 0 ? `Còn ${balance} tin nhắn trả phí` : "Chưa có gói tin nhắn trả phí"}
              </p>
            </div>
            <Link
              href="/nap-tin-nhan"
              className="nx-btn nx-btn-p sm shrink-0 whitespace-nowrap"
            >
              Nạp tin nhắn
            </Link>
          </div>
          <div
            className="mt-3 flex items-center justify-between gap-3 pt-3"
            style={{ borderTop: "1px solid var(--line)" }}
          >
            <div className="min-w-0 flex-1">
              <b style={{ fontSize: 14 }}>Mời bạn bè</b>
              <p className="nx-cap mt-0.5">Nhận 3 tin nhắn thưởng cho mỗi bạn bè đăng ký</p>
            </div>
            <button
              type="button"
              className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
              onClick={() => setReferralOpen(true)}
            >
              Lấy link mời
            </button>
          </div>
        </section>
      ) : null}

      {/* Connected channel */}
      <section className="nx-card">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="nx-h3">Kết nối Atum</h2>
            <p className="nx-cap mt-0.5">Đồng bộ trò chuyện giữa web và ứng dụng Atum</p>
          </div>
          <Link
            href="/atum/lien-ket"
            className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
          >
            Quản lý
          </Link>
        </div>
      </section>

      {/* Sign-in & security (Better Auth email / Google / password) */}
      <ProfileSecurityCard account={session.account} />

      {/* Preferences & Privacy */}
      <section className="nx-card">
        <h2 className="nx-h3 mb-2">Tùy chọn &amp; Quyền riêng tư</h2>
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
            className="flex items-center justify-between gap-2 py-1"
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
        <h2 className="nx-h3 mb-2">Chính sách &amp; Điều khoản</h2>
        <div className="grid gap-1">
          {POLICY_PAGES.map((p) => (
            <Link
              key={p.slug}
              href={`/chinh-sach/${p.slug}`}
              className="flex items-center justify-between gap-2 py-1.5"
              style={{ color: "var(--tx2)", textDecoration: "none", fontSize: 14 }}
            >
              <span>{p.title}</span>
              <Icon name="chev-right" size="sm" />
            </Link>
          ))}
        </div>
      </section>

      <button type="button" className="nx-btn nx-btn-o block mt-4" onClick={handleSignOut} disabled={signingOut}>
        {signingOut ? <span className="nx-spin" aria-hidden /> : <Icon name="logout" size="sm" />}
        {signingOut ? AUTH_COPY_VI.profileSecurity.signingOut : AUTH_COPY_VI.profileSecurity.signOutCta}
      </button>

      <ReferralModal open={referralOpen} onClose={() => setReferralOpen(false)} />
    </PageColumn>
  );
}
