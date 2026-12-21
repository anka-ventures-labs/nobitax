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
import { ReferralModal } from "./ReferralModal";
import { ShellContext, type ShellContextValue } from "./ShellContext";
import {
  activateEntity,
  getSession,
  listEntities,
  type SessionView,
  type TaxEntity,
} from "./client/api";
import { useDismiss } from "./client/hooks";
import { DRAFT_UI } from "./copy/ui-copy";
import { initials } from "./format";
import { POLICY_PAGES } from "./policies";

const THEME_KEY = "nobitax.chat-theme";
/** Moon's `lg` breakpoint: at and above it the sidebar is docked open; below it is a drawer. */
const DESKTOP_QUERY = "(min-width: 1024px)";
/** Set by the Atum launch hop when Nobitax opens inside Atum's side panel. */
const EMBEDDED_COOKIE = "nobitax_atum_embedded";
const EMBEDDED_SURFACES = new Set(["atum_panel", "atum_reader"]);

/** `?embedded=1` or the `nobitax_atum_embedded=1` cookie (client-only signals). */
function detectEmbeddedFromLocation(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get("embedded") === "1") return true;
    return document.cookie.split(";").some((c) => c.trim() === `${EMBEDDED_COOKIE}=1`);
  } catch {
    return false;
  }
}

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
  embedded = false,
}: {
  children: ReactNode;
  variant?: "chat" | "page";
  guard?: ShellGuard;
  /**
   * Moon `embedded` parity: Nobitax is open inside Atum's side panel, whose own header owns
   * navigation. Also detected from `?embedded=1`, the `nobitax_atum_embedded=1` cookie, or an
   * `atum_panel` / `atum_reader` session surface. Embedded shells render no docked sidebar,
   * drawer, burger or brand/help bar — only a compact entity switcher on entity-scoped pages.
   */
  embedded?: boolean;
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
  const [referralOpen, setReferralOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [dark, setDark] = useState(false);
  // Same contract as Moon's Sidebar: false on the server and first paint (CSS already docks the
  // panel from 1024px, so there is no flash); only drawer mode gets aria-hidden/inert/Escape.
  const [isDesktop, setIsDesktop] = useState(false);
  const [locationEmbedded, setLocationEmbedded] = useState(false);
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

  useEffect(() => {
    setLocationEmbedded(detectEmbeddedFromLocation());
  }, [pathname]);

  // Guard redirects: anonymous deep links go to `/login?next=...`; signed-in users
  // without consent or an entity go to `/` for progressive onboarding.
  useEffect(() => {
    if (guard === "none" || status === "loading") return;
    if (status === "anonymous") {
      if (pathname && pathname !== "/" && pathname.startsWith("/") && !pathname.startsWith("//")) {
        const search = typeof window !== "undefined" ? window.location.search : "";
        const nextTarget = `${pathname}${search}`;
        router.replace(`/login?next=${encodeURIComponent(nextTarget)}`);
      } else {
        router.replace("/login");
      }
      return;
    }
    if (guard === "full" && session && (!session.consent.baselineGranted || !activeEntity)) {
      router.replace("/");
    }
  }, [guard, status, session, activeEntity, pathname, router]);

  useEffect(() => {
    if (variant !== "chat") return;
    const syncTheme = () => {
      try {
        setDark(window.localStorage.getItem(THEME_KEY) === "dark");
      } catch {
        setDark(false);
      }
    };
    syncTheme();
    window.addEventListener("storage", syncTheme);
    return () => window.removeEventListener("storage", syncTheme);
  }, [variant]);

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
    const mq = window.matchMedia(DESKTOP_QUERY);
    const update = () => {
      setIsDesktop(mq.matches);
      // A drawer left open while widening the window must not come back as a modal on resize.
      if (mq.matches) setDrawerOpen(false);
    };
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const drawerMode = !isDesktop;
  const drawerHidden = drawerMode && !drawerOpen;

  useEffect(() => {
    if (!drawerOpen || !drawerMode) return;
    drawerRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, drawerMode]);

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

  const isEmbedded =
    embedded || locationEmbedded || EMBEDDED_SURFACES.has(session?.session.surface ?? "");
  const signedIn = status === "ready" && Boolean(session);
  // Navigation chrome (docked rail / drawer / burger) — never inside Atum's panel.
  const showChrome = signedIn && !isEmbedded && session;
  const isAccountPage =
    Boolean(pathname?.startsWith("/profile")) ||
    Boolean(pathname?.startsWith("/nap-tin-nhan")) ||
    Boolean(pathname?.startsWith("/chinh-sach")) ||
    Boolean(pathname?.startsWith("/atum")) ||
    Boolean(pathname?.startsWith("/admin"));
  // Embedded: keep multi-entity switching reachable on entity-scoped pages, nothing else.
  const embeddedBar = isEmbedded && signedIn && Boolean(activeEntity) && guard !== "none" && !isAccountPage;

  return (
    <ShellContext.Provider value={ctx}>
      <div
        className={`nx-surface${variant === "chat" ? " nx-lattice" : ""}${showChrome ? " nx-has-side" : ""}`}
        data-theme={variant === "chat" && dark ? "dark" : "light"}
        data-nobitax-embedded={isEmbedded ? "true" : undefined}
        data-nobitax-embedded-bar={embeddedBar ? "true" : undefined}
      >
        {!isEmbedded || embeddedBar ? <div className="nx-scrim" aria-hidden /> : null}
        {isEmbedded ? (
          embeddedBar ? (
            <header className="nx-top">
              <div className="nx-top-inner">
                <EntityPill />
              </div>
            </header>
          ) : null
        ) : (
          <header className="nx-top">
            <div className="nx-top-inner">
              {showChrome ? (
                <button
                  type="button"
                  className="nx-round nx-glass nx-burger"
                  aria-label={DRAFT_UI.menuOpen}
                  aria-expanded={drawerOpen}
                  aria-controls="nx-drawer"
                  onClick={() => setDrawerOpen(true)}
                >
                  <Icon name="burger" />
                </button>
              ) : (
                <Link href="/" className="nx-round nx-glass" aria-label={DRAFT_UI.brand}>
                  <GlassesMark size={30} />
                </Link>
              )}

              {showChrome && activeEntity && guard !== "none" && !isAccountPage ? (
                <EntityPill />
              ) : (
                <Link href={showChrome ? "/chat" : "/"} className="nx-brand nx-glass">
                  <GlassesMark size={24} />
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
        )}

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
              aria-hidden={drawerHidden ? true : undefined}
              inert={drawerHidden}
            >
              <div className="nx-md-h">
                <span className="nx-md-mark">
                  <GlassesMark size={34} />
                </span>
                <span className="nx-md-brand font-display">{DRAFT_UI.brand}</span>
                <Link
                  href="/profile"
                  className="nx-md-av"
                  title={`${session.account.displayName} · Tài khoản`}
                  aria-label="Tài khoản"
                >
                  {initials(session.account.displayName)}
                </Link>
              </div>
              <div className="nx-md-nav">
                <div className="nx-md-sec">Chủ đạo</div>
                <Link href="/chat" className={`nx-md-it${pathname === "/chat" ? " on" : ""}`}>
                  <span className="nx-md-ic">
                    <Icon name="chat" size="sm" />
                  </span>
                  <span className="min-w-0">
                    <b>Chat</b>
                    <small>Hỏi Nobi</small>
                  </span>
                </Link>
                <Link
                  href="/kho-ho-so"
                  className={`nx-md-it${pathname?.startsWith("/kho-ho-so") || pathname?.startsWith("/ho-so/") ? " on" : ""}`}
                >
                  <span className="nx-md-ic">
                    <Icon name="archive" size="sm" />
                  </span>
                  <span className="min-w-0">
                    <b>Kho hồ sơ</b>
                    <small>Hồ sơ thuế &amp; báo cáo đã tạo</small>
                  </span>
                </Link>

                <div className="nx-md-sec">Tính năng</div>
                {!session.session.commerceFree ? (
                  <Link href="/goi-ho-so" className={`nx-md-it${pathname?.startsWith("/goi-ho-so") ? " on" : ""}`}>
                    <span className="nx-md-ic">
                      <Icon name="shield-check" size="sm" />
                    </span>
                    <span className="min-w-0">
                      <b>Gói dịch vụ</b>
                      <small>Rà soát rủi ro &amp; bộ khai thuế</small>
                    </span>
                  </Link>
                ) : null}
                <Link href="/rui-ro" className={`nx-md-it${pathname?.startsWith("/rui-ro") ? " on" : ""}`}>
                  <span className="nx-md-ic">
                    <Icon name="signal" size="sm" />
                  </span>
                  <span className="min-w-0">
                    <b>Kiểm tra nhanh</b>
                    <small>Rà miễn phí 4 mốc rủi ro</small>
                  </span>
                </Link>

                {session.account.isAdmin ? (
                  <>
                    <div className="nx-md-sec">Nội bộ</div>
                    <Link href="/admin" className={`nx-md-it${pathname?.startsWith("/admin") ? " on" : ""}`}>
                      <span className="nx-md-ic">
                        <Icon name="building" size="sm" />
                      </span>
                      <span className="min-w-0">
                        <b>Nobitax Console</b>
                        <small>Analytics, P&amp;L &amp; vận hành</small>
                      </span>
                    </Link>
                  </>
                ) : null}
              </div>
              <div className="nx-md-f">
                {!session.session.commerceFree ? (
                  <Link href="/nap-tin-nhan" className="nx-btn nx-btn-p nx-md-cta block sm">
                    <Icon name="chat" size="sm" />
                    Nạp tin nhắn
                  </Link>
                ) : null}
                <button
                  type="button"
                  className="nx-btn nx-btn-o nx-md-soft block sm mt-2"
                  onClick={() => {
                    setDrawerOpen(false);
                    setReferralOpen(true);
                  }}
                >
                  <Icon name="users" size="sm" />
                  Mời bạn bè
                </button>
                <p className="nx-cap nx-md-cap mt-3 text-center">
                  Nobitax · Atum Platform
                </p>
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

        <ReferralModal open={referralOpen} onClose={() => setReferralOpen(false)} />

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
