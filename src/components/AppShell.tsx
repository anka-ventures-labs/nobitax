"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ENTITY_COPY } from "@/lib/copy/nobi-copy";
import { Dialog } from "./Dialog";
import { EntityOnboarding } from "./EntityOnboarding";
import { EntityPill } from "./EntityPill";
import { GlassesMark } from "./GlassesMark";
import { Icon } from "./Icon";
import { ShellContext, type ShellContextValue } from "./ShellContext";
import {
  activateEntity,
  getSession,
  listEntities,
  logout,
  type SessionView,
  type TaxEntity,
} from "./client/api";
import { useDismiss } from "./client/hooks";
import { DRAFT_UI, LOCKED_NAV } from "./copy/ui-copy";
import { initials } from "./format";
import { POLICY_PAGES } from "./policies";

const THEME_KEY = "nobitax.chat-theme";

/**
 * Guards:
 * - `full`    — signed in + baseline consent + active entity (chat, vault, upload, risk)
 * - `session` — signed in only (privacy rights must stay reachable without consent — I1.4-4)
 * - `none`    — public (policy pages)
 */
export type ShellGuard = "full" | "session" | "none";

export function AppShell({
  children,
  variant = "page",
  guard = "full",
}: {
  children: ReactNode;
  variant?: "chat" | "page";
  guard?: ShellGuard;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [status, setStatus] = useState<ShellContextValue["status"]>("loading");
  const [session, setSession] = useState<SessionView | null>(null);
  const [entities, setEntities] = useState<TaxEntity[]>([]);
  const [activeEntity, setActiveEntity] = useState<TaxEntity | null>(null);
  const [entityEpoch, setEntityEpoch] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [entityMenuOpen, setEntityMenuOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [dark, setDark] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeIdRef = useRef<string | null>(null);

  const toast = useCallback((message: string) => {
    setToastMsg(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(null), 3600);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await getSession();
      if (!s.authenticated) {
        setSession(null);
        setEntities([]);
        setActiveEntity(null);
        setStatus("anonymous");
        return;
      }
      setSession(s);
      const list = await listEntities().catch(() => null);
      const nextEntities = list?.entities ?? [];
      const nextActive = list?.activeEntity ?? s.activeEntity ?? null;
      setEntities(nextEntities);
      if (activeIdRef.current !== (nextActive?.id ?? null)) {
        activeIdRef.current = nextActive?.id ?? null;
        setEntityEpoch((e) => e + 1);
      }
      setActiveEntity(nextActive);
      setStatus("ready");
    } catch {
      setStatus("anonymous");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Guard redirects → "/" runs the progressive entry flow (sign-in → consent → onboarding).
  useEffect(() => {
    if (guard === "none" || status === "loading") return;
    if (status === "anonymous") {
      router.replace("/");
      return;
    }
    if (guard === "full" && session && (!session.consent.baselineGranted || !activeEntity)) {
      router.replace("/");
    }
  }, [guard, status, session, activeEntity, router]);

  useEffect(() => {
    if (variant !== "chat") return;
    try {
      setDark(window.localStorage.getItem(THEME_KEY) === "dark");
    } catch {
      setDark(false);
    }
  }, [variant]);

  const toggleDark = useCallback(() => {
    setDark((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(THEME_KEY, next ? "dark" : "light");
      } catch {
        /* per-viewer convenience only */
      }
      return next;
    });
  }, []);

  const switchEntity = useCallback(
    async (id: string) => {
      try {
        const { entity } = await activateEntity(id);
        activeIdRef.current = entity.id;
        setActiveEntity(entity);
        setEntities((prev) => prev.map((e) => ({ ...e, isActive: e.id === entity.id })));
        setEntityEpoch((e) => e + 1);
        return entity;
      } catch {
        toast(DRAFT_UI.genericError);
        return null;
      }
    },
    [toast],
  );

  const closeHelp = useCallback(() => setHelpOpen(false), []);
  useDismiss(helpRef, helpOpen, closeHelp);

  useEffect(() => {
    if (!drawerOpen) return;
    drawerRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  useEffect(() => {
    setDrawerOpen(false);
    setHelpOpen(false);
  }, [pathname]);

  const ctx = useMemo<ShellContextValue>(
    () => ({
      status,
      session,
      entities,
      activeEntity,
      entityEpoch,
      refresh,
      switchEntity,
      openAddEntity: () => setAddOpen(true),
      entityMenuOpen,
      setEntityMenuOpen,
      toast,
    }),
    [status, session, entities, activeEntity, entityEpoch, refresh, switchEntity, entityMenuOpen, toast],
  );

  const ready =
    guard === "none" ||
    (status === "ready" &&
      (guard === "session" || (session?.consent.baselineGranted && activeEntity)));

  const signOut = async () => {
    await logout().catch(() => undefined);
    router.replace("/");
  };

  const showChrome = status === "ready" && session;

  return (
    <ShellContext.Provider value={ctx}>
      <div
        className={`nx-surface${variant === "chat" ? " nx-lattice" : ""}`}
        data-theme={variant === "chat" && dark ? "dark" : "light"}
      >
        <div className="nx-scrim" aria-hidden />
        <header className="nx-top">
          <div className="nx-top-inner">
            {showChrome ? (
              <button
                type="button"
                className="nx-round nx-glass"
                aria-label={DRAFT_UI.menuOpen}
                aria-expanded={drawerOpen}
                aria-controls="nx-drawer"
                onClick={() => setDrawerOpen(true)}
              >
                <Icon name="burger" />
              </button>
            ) : (
              <Link href="/" className="nx-round nx-glass" aria-label={DRAFT_UI.brand}>
                <GlassesMark width={24} />
              </Link>
            )}

            {showChrome && activeEntity && guard !== "none" ? (
              <EntityPill />
            ) : (
              <Link href={showChrome ? "/chat" : "/"} className="nx-brand nx-glass">
                <GlassesMark width={26} />
                {DRAFT_UI.brand}
              </Link>
            )}

            <div className="relative" ref={helpRef}>
              <button
                type="button"
                className="nx-round nx-glass"
                aria-label={DRAFT_UI.help}
                aria-haspopup="menu"
                aria-expanded={helpOpen}
                onClick={() => setHelpOpen((v) => !v)}
              >
                <Icon name="question" />
              </button>
              {helpOpen ? (
                <div className="nx-menu" role="menu" style={{ left: "auto", right: 0, width: 280 }}>
                  <div className="nx-md-sec" style={{ color: "var(--tx2)" }}>
                    {DRAFT_UI.policies}
                  </div>
                  {POLICY_PAGES.map((p) => (
                    <Link
                      key={p.slug}
                      href={`/chinh-sach/${p.slug}`}
                      role="menuitem"
                      className="nx-menu-it"
                      style={{ color: "var(--tx)", textDecoration: "none" }}
                    >
                      <Icon name="book-open" size="sm" />
                      <b>{p.title}</b>
                    </Link>
                  ))}
                  <Link
                    href="/atum/lien-ket"
                    role="menuitem"
                    className="nx-menu-it"
                    style={{ color: "var(--tx)", textDecoration: "none" }}
                  >
                    <Icon name="link" size="sm" />
                    <b>Atum</b>
                  </Link>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {showChrome ? (
          <>
            <div
              className={`nx-dscrim${drawerOpen ? " open" : ""}`}
              onClick={() => setDrawerOpen(false)}
              aria-hidden
            />
            <nav
              id="nx-drawer"
              ref={drawerRef}
              tabIndex={-1}
              className={`nx-drawer${drawerOpen ? " open" : ""}`}
              aria-label={DRAFT_UI.brand}
              aria-hidden={!drawerOpen}
            >
              <div className="nx-md-h">
                <span className="nx-md-mark">
                  <GlassesMark width={22} />
                </span>
                <span className="font-display" style={{ font: "600 19px/1 var(--font-literata)", color: "var(--nobitax-navy)" }}>
                  {DRAFT_UI.brand}
                </span>
                <span className="nx-md-av" title={session.account.displayName}>
                  {initials(session.account.displayName)}
                </span>
                <button
                  type="button"
                  className="nx-round"
                  style={{ width: 36, height: 36, color: "var(--nobitax-ink-2)" }}
                  aria-label={DRAFT_UI.menuClose}
                  onClick={() => setDrawerOpen(false)}
                >
                  <Icon name="x" size="sm" />
                </button>
              </div>
              <div className="nx-md-nav">
                <Link href="/chat" className={`nx-md-it${pathname === "/chat" ? " on" : ""}`}>
                  <span className="nx-md-ic">
                    <Icon name="chat" size="sm" />
                  </span>
                  <span className="min-w-0">
                    <b>{DRAFT_UI.chatNav}</b>
                    <small>{DRAFT_UI.chatNavDesc}</small>
                  </span>
                </Link>
                <div className="nx-md-sec">{DRAFT_UI.navSection}</div>
                {[
                  ...LOCKED_NAV.slice(0, 3),
                  // Commerce entry: web / non-reader surfaces only (never on commerce-free sessions).
                  ...(session.session.commerceFree
                    ? []
                    : [{ href: "/goi-ho-so", label: DRAFT_UI.offersNav, desc: DRAFT_UI.offersNavDesc, icon: "coins" as const }]),
                  ...LOCKED_NAV.slice(3),
                ].map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`nx-md-it${pathname?.startsWith(item.href) ? " on" : ""}`}
                  >
                    <span className="nx-md-ic">
                      <Icon name={item.icon} size="sm" />
                    </span>
                    <span className="min-w-0">
                      <b>{item.label}</b>
                      <small>{item.desc}</small>
                    </span>
                  </Link>
                ))}
              </div>
              <div className="nx-md-f">
                {variant === "chat" ? (
                  <label className="nx-sw" style={{ padding: "8px 12px" }}>
                    <span className="flex items-center gap-2" style={{ fontSize: 14 }}>
                      <Icon name={dark ? "moon" : "sun"} size="sm" />
                      {DRAFT_UI.darkChat}
                    </span>
                    <input type="checkbox" role="switch" checked={dark} onChange={toggleDark} />
                  </label>
                ) : null}
                <Link href="/chinh-sach" className="nx-md-it">
                  <span className="nx-md-ic">
                    <Icon name="book-open" size="sm" />
                  </span>
                  <b>{DRAFT_UI.policies}</b>
                </Link>
                <button type="button" className="nx-md-it" onClick={signOut}>
                  <span className="nx-md-ic">
                    <Icon name="logout" size="sm" />
                  </span>
                  <b>{DRAFT_UI.signOut}</b>
                </button>
              </div>
            </nav>
          </>
        ) : null}

        {ready ? (
          children
        ) : (
          <div className="grid min-h-dvh place-items-center" aria-live="polite">
            <span className="flex items-center gap-2 nx-cap">
              <span className="nx-spin" aria-hidden />
              {DRAFT_UI.loading}
            </span>
          </div>
        )}

        <Dialog
          open={addOpen}
          onClose={() => setAddOpen(false)}
          title={ENTITY_COPY.addEntityButton}
          variant="sheet"
        >
          {addOpen ? (
            <EntityOnboarding
              mode="add"
              onCreated={async () => {
                await refresh();
                setAddOpen(false);
                if (pathname !== "/chat") router.push("/chat");
              }}
            />
          ) : null}
        </Dialog>

        {toastMsg ? (
          <div className="nx-toast" role="status">
            {toastMsg}
          </div>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}

/** Standard page column under the floating chrome. */
export function PageColumn({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main
      className="mx-auto w-full px-4 pb-16"
      style={{ maxWidth: wide ? 960 : 720, paddingTop: "calc(max(10px, env(safe-area-inset-top)) + 70px)" }}
    >
      {children}
    </main>
  );
}
