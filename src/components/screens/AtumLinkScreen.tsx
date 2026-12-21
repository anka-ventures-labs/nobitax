"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ATUM_LINK_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { BrandTile } from "../GlassesMark";
import { Icon } from "../Icon";
import { SignInCard } from "../SignInCard";
import { useShell } from "../ShellContext";
import { ApiError, authorizeAtumLink, cancelAtumLink, switchAtumAccount, type SessionView } from "../client/api";
import { DRAFT_UI, fill } from "../copy/ui-copy";
import { entityPillParts, maskEmail } from "../format";

/* ─────────────────────────── query parsing ─────────────────────────── */

type LinkParams =
  | { mode: "native"; attempt: string | null; claimProfile: string | null; loi: string | null; oauthError: string | null }
  | { mode: "legacy"; claim: string | null; oauthError: string | null };

const ATTEMPT_RE = /^[A-Za-z0-9_-]{43}$/;
const CLAIM_PROFILE_RE = /^atum\.claims\/2$/;

function readLinkParams(): LinkParams {
  const q = new URLSearchParams(window.location.search);
  const oauthError = q.get("error");
  // A Google round-trip failure comes back as `?error=`; show it once, then drop it from the URL.
  if (oauthError) {
    const url = new URL(window.location.href);
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }
  const claim = q.get("claim") ?? q.get("claimToken") ?? q.get("claim_token");
  const attemptRaw = q.get("attempt");
  const profileRaw = q.get("claim_profile");
  if (!claim && (attemptRaw !== null || profileRaw !== null || q.has("loi"))) {
    return {
      mode: "native",
      attempt: attemptRaw && ATTEMPT_RE.test(attemptRaw) ? attemptRaw : null,
      claimProfile: profileRaw && CLAIM_PROFILE_RE.test(profileRaw) ? profileRaw : null,
      loi: q.get("loi"),
      oauthError,
    };
  }
  return { mode: "legacy", claim, oauthError };
}

/** Exact `/atum/lien-ket?…` path to come back to after sign-in (email or Google). */
function returnPath(params: Record<string, string | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `/atum/lien-ket?${s}` : "/atum/lien-ket";
}

/**
 * `/atum/lien-ket` — explicit local-account confirmation before Nobitax lets Atum link this
 * Nobitax account.
 *
 * - Native Atum v2 (`?attempt=…&claim_profile=atum.claims/2`, Moon parity): the confirm control
 *   is a plain same-origin form POST. No client JavaScript ever touches the claim token — the
 *   API answers with a 303 whose Location carries it in the fragment.
 * - Legacy (`?claim=<token>`): the one-time claim is authorized in place.
 *
 * Signed-out visitors sign in inline and come straight back to the same URL.
 */
export function AtumLinkScreen() {
  const { status } = useShell();
  const [params, setParams] = useState<LinkParams | undefined>(undefined);

  useEffect(() => {
    setParams(readLinkParams());
  }, []);

  if (status === "loading" || params === undefined) return <Loading />;
  return params.mode === "native" ? <NativeAtumLink params={params} /> : <LegacyAtumLink params={params} />;
}

/* ─────────────────────────── shared surfaces ─────────────────────────── */

function Loading() {
  return (
    <PageColumn>
      <div className="nx-cap flex items-center gap-2 pt-10" aria-live="polite">
        <span className="nx-spin" aria-hidden />
        {DRAFT_UI.loading}
      </div>
    </PageColumn>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <PageColumn>
      <div className="mx-auto pt-2" style={{ maxWidth: 520 }}>
        <BrandTile size={60} />
        <section className="nx-card lift nx-atum-card mt-5" aria-live="polite">
          {children}
        </section>
      </div>
    </PageColumn>
  );
}

function Eyebrow() {
  return <p className="nx-eyebrow mb-2">Nobitax &amp; Atum</p>;
}

function Notice({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <Shell>
      <Eyebrow />
      <h1 className="nx-h2 nx-atum-title">{title}</h1>
      <p className="nx-sub mt-3">{body}</p>
      <div className="mt-6 grid gap-2">
        {children}
        <Link href="/chat" className="nx-btn nx-btn-o block">
          {DRAFT_UI.atumBackToChat}
        </Link>
      </div>
    </Shell>
  );
}

function AccountRow({ account }: { account: SessionView["account"] }) {
  return (
    <div
      className="mt-4 flex items-center gap-3 rounded-xl px-3 py-2.5"
      style={{ background: "var(--surf2)", border: "1px solid var(--line)" }}
    >
      <span
        className="grid flex-none place-items-center rounded-full"
        style={{ width: 32, height: 32, background: "var(--surf)", color: "var(--brand)" }}
        aria-hidden
      >
        <Icon name="user" size="sm" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="nx-cap block" style={{ fontSize: 12, lineHeight: "16px" }}>
          Tài khoản Nobitax
        </span>
        <span className="block truncate" style={{ fontSize: 14, lineHeight: "20px", color: "var(--tx)" }}>
          <b style={{ fontWeight: 600 }}>{account.displayName}</b>
          {account.email ? <span style={{ color: "var(--tx2)" }}>{` · ${maskEmail(account.email)}`}</span> : null}
        </span>
      </span>
    </div>
  );
}

/* ─────────────────────────── native Atum v2 ─────────────────────────── */

/** `?loi=` codes the authorize route sends back with its 303. */
const AUTHORIZE_ERRORS: Record<string, string> = {
  "phien-khong-hop-le": "Phiên xác nhận đã thay đổi hoặc hết hạn. Bạn kiểm tra lại tài khoản Nobitax rồi xác nhận lần nữa nhé.",
  "chua-mo": "Tính năng liên kết Atum chưa mở cho tài khoản này.",
  "cau-hinh": "Nobitax chưa được cấu hình xong cho bước này. Bạn thử lại sau ít phút nhé.",
  "dang-xu-ly": "Một lời mời liên kết đang được xử lý. Bạn đợi một chút rồi thử lại nhé.",
  "tam-dung": "Liên kết Atum đang tạm dừng. Bạn thử lại sau ít phút nhé.",
  "thu-lai": "Lời mời trước đã được dùng. Bạn bấm lại để Nobitax tạo lời mời mới nhé.",
  "that-bai": "Nobitax chưa tạo được lời mời liên kết. Bạn thử lại sau ít phút nhé.",
};

const CONFIRM_POINTS: { icon: string; text: string }[] = [
  { icon: "clock", text: "Lời mời chỉ dùng được một lần và tự hết hạn sau vài phút." },
  { icon: "lock", text: "Ở bước này Nobitax không gửi email hay dữ liệu Kho hồ sơ thuế của bạn cho Atum." },
  { icon: "chat", text: "Sau khi liên kết, bạn trò chuyện với Nobi trong Atum bằng đúng tài khoản Nobitax này." },
  { icon: "check-circle", text: "Bạn có thể để sau — không có gì thay đổi nếu bạn rời trang này." },
];

interface ConsentView {
  ok: true;
  claimsEnabled: boolean;
  issuancePaused: boolean;
  alreadyLinked: boolean;
  consent: string | null;
  attemptValid: boolean;
  error?: string;
}

function isConsentView(v: unknown): v is ConsentView {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    o.ok === true &&
    typeof o.claimsEnabled === "boolean" &&
    typeof o.alreadyLinked === "boolean" &&
    typeof o.attemptValid === "boolean" &&
    (o.consent === null || typeof o.consent === "string")
  );
}

type ConsentState = { kind: "loading" } | { kind: "ready"; view: ConsentView } | { kind: "error" };

function NativeAtumLink({ params }: { params: Extract<LinkParams, { mode: "native" }> }) {
  const { session, refresh } = useShell();
  const { attempt, claimProfile } = params;
  const [state, setState] = useState<ConsentState>({ kind: "loading" });
  const accountId = session?.account.id ?? null;
  const hasAttempt = Boolean(attempt && claimProfile);

  const load = useCallback(async () => {
    if (!attempt || !claimProfile) return;
    setState({ kind: "loading" });
    try {
      const q = new URLSearchParams({ attempt, claim_profile: claimProfile });
      const res = await fetch(`/api/atum/link/consent?${q.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (res.status === 404) {
        setState({ kind: "ready", view: { ok: true, claimsEnabled: false, issuancePaused: false,
          alreadyLinked: false, consent: null, attemptValid: false } });
        return;
      }
      const body: unknown = res.ok ? await res.json().catch(() => null) : null;
      setState(isConsentView(body) ? { kind: "ready", view: body } : { kind: "error" });
    } catch {
      setState({ kind: "error" });
    }
  }, [attempt, claimProfile]);

  useEffect(() => {
    if (accountId && hasAttempt) void load();
  }, [accountId, hasAttempt, load]);

  if (!session) {
    return (
      <PageColumn>
        <div className="pt-2">
          <SignInCard
            onSignedIn={refresh}
            nextPath={returnPath({ attempt, claim_profile: claimProfile })}
            initialError={params.oauthError}
            title="Đăng nhập để liên kết Atum"
            body="Nobitax cần xác minh chính chủ tài khoản trước khi tạo liên kết với Atum."
          />
        </div>
      </PageColumn>
    );
  }

  if (!attempt || !claimProfile) return <InvalidAttemptNotice />;
  if (state.kind === "loading") return <Loading />;
  if (state.kind === "error") {
    return (
      <Notice title="Chưa thể kết nối Atum" body="Nobitax chưa tải được phiên liên kết lúc này. Bạn thử lại sau ít phút nhé.">
        <button type="button" className="nx-btn nx-btn-s block" onClick={() => void load()}>
          <Icon name="refresh" size="sm" />
          Thử lại
        </button>
      </Notice>
    );
  }

  const { view } = state;
  if (!view.claimsEnabled) {
    return (
      <Notice
        title="Chưa mở liên kết Atum"
        body="Tính năng này đang trong giai đoạn thử nghiệm và chưa mở cho tài khoản của bạn."
      />
    );
  }
  if (view.alreadyLinked) return <AlreadyLinkedCard account={session.account} attempt={attempt} claimProfile={claimProfile} />;
  if (view.issuancePaused) {
    return (
      <Notice
        title="Liên kết Atum đang tạm dừng"
        body="Nobitax tạm ngừng tạo lời mời liên kết mới. Không có gì thay đổi với tài khoản của bạn — bạn thử lại sau ít phút nhé."
      />
    );
  }
  if (!view.attemptValid || !view.consent) return <InvalidAttemptNotice />;
  const error = params.loi ? (AUTHORIZE_ERRORS[params.loi] ?? null) : null;

  return (
    <Shell>
      <Eyebrow />
      <h1 className="nx-h2 nx-atum-title">Hoàn tất kết nối từ Atum</h1>
      <AccountRow account={session.account} />
      <p className="nx-sub mt-4">
        Nếu đồng ý, Nobitax sẽ tạo một lời mời liên kết dùng một lần để Atum gắn tài khoản Nobitax này vào
        tài khoản Atum của bạn.
      </p>

      <ul className="nx-atum-points mt-4">
        {CONFIRM_POINTS.map((p) => (
          <li key={p.text}>
            <span className="pt-ic" aria-hidden>
              <Icon name={p.icon} size="sm" />
            </span>
            <span>{p.text}</span>
          </li>
        ))}
      </ul>

      {error ? (
        <div className="nx-banner risk mt-5" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="mt-6 grid gap-2">
        <form action="/api/atum/link/authorize" method="post">
          <input type="hidden" name="attempt" value={attempt} />
          <input type="hidden" name="claim_profile" value={claimProfile} />
          <input type="hidden" name="consent" value={view.consent} />
          <button type="submit" className="nx-btn nx-btn-p block">
            Đúng tài khoản này — tiếp tục
            <Icon name="arrow-right" size="sm" />
          </button>
        </form>
        <SwitchAccountForm attempt={attempt} claimProfile={claimProfile} />
        <CancelForm attempt={attempt} />
      </div>
    </Shell>
  );
}

function InvalidAttemptNotice() {
  return (
    <Notice
      title="Phiên liên kết không còn hợp lệ"
      body="Nobitax chưa thay đổi hay liên kết tài khoản nào. Bạn quay lại Atum và mở lại bước kết nối nhé."
    />
  );
}

function SwitchAccountForm({ attempt, claimProfile }: { attempt: string; claimProfile: string }) {
  return (
    <form action="/api/atum/link/switch-account" method="post">
      <input type="hidden" name="attempt" value={attempt} />
      <input type="hidden" name="claim_profile" value={claimProfile} />
      <button type="submit" className="nx-btn nx-btn-o block">
        {ATUM_LINK_COPY.confirmSwitchAccountCta}
      </button>
    </form>
  );
}

function CancelForm({ attempt }: { attempt: string }) {
  return (
    <form action="/api/atum/link/cancel" method="post">
      <input type="hidden" name="attempt" value={attempt} />
      <button type="submit" className="nx-btn nx-btn-q block" style={{ color: "var(--tx2)" }}>
        Để sau
      </button>
    </form>
  );
}

function AlreadyLinkedCard({
  account,
  attempt,
  claimProfile,
}: {
  account: SessionView["account"];
  attempt: string;
  claimProfile: string;
}) {
  return (
    <Shell>
      <Eyebrow />
      <h1 className="nx-h2 nx-atum-title">Có thể bạn đang dùng nhầm tài khoản Nobitax</h1>
      <p className="nx-sub mt-3">
        Tài khoản Nobitax hiện tại của <b style={{ color: "var(--tx)", fontWeight: 600 }}>{account.displayName}</b>{" "}
        đã liên kết với một tài khoản Atum khác. Nobitax sẽ không dùng phiên Atum này để thay đổi liên kết đó.
      </p>
      <AccountRow account={account} />
      <p className="nx-cap mt-4">
        Nếu đây không phải tài khoản Nobitax bạn định kết nối, hãy chuyển tài khoản rồi đăng nhập lại.
      </p>
      <div className="mt-5 grid gap-2">
        <SwitchAccountForm attempt={attempt} claimProfile={claimProfile} />
        <Link href="/chat" className="nx-btn nx-btn-q block" style={{ color: "var(--tx2)" }}>
          Giữ tài khoản hiện tại
        </Link>
      </div>
    </Shell>
  );
}

/* ─────────────────────────── legacy `?claim=` ─────────────────────────── */

type Phase = "confirm" | "linking" | "done" | "cancelled" | "failed";

function LegacyAtumLink({ params }: { params: Extract<LinkParams, { mode: "legacy" }> }) {
  const { session, activeEntity, refresh } = useShell();
  const { claim } = params;
  const [phase, setPhase] = useState<Phase>("confirm");
  const [error, setError] = useState<string | null>(null);

  if (!session) {
    return (
      <PageColumn>
        <div className="pt-2">
          <SignInCard
            onSignedIn={refresh}
            claim={claim}
            nextPath={returnPath({ claim })}
            initialError={params.oauthError}
          />
        </div>
      </PageColumn>
    );
  }

  const accountLabel = session.account.email ? maskEmail(session.account.email) : session.account.displayName;
  const pill = activeEntity ? entityPillParts(activeEntity) : null;

  async function confirm() {
    if (!claim) return;
    setPhase("linking");
    setError(null);
    try {
      await authorizeAtumLink(claim);
      setPhase("done");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : null);
      setPhase("failed");
    }
  }

  async function switchAccount() {
    await switchAtumAccount().catch(() => undefined);
    await refresh();
  }

  async function cancel() {
    if (claim) await cancelAtumLink(claim).catch(() => undefined);
    setPhase("cancelled");
  }

  return (
    <Shell>
      {phase === "done" ? (
        <>
          <div className="nx-banner ok">
            <Icon name="check-circle" />
            <b>{ATUM_LINK_COPY.completedTitle}</b>
          </div>
          <p className="nx-sub mt-3">{ATUM_LINK_COPY.completedBody}</p>
          {pill ? (
            <div className="nx-ent-pill mt-3" style={{ background: "var(--surf2)", color: "var(--tx)", whiteSpace: "normal" }}>
              <span className="lead">{pill.lead}</span>
              <span className="nm">{pill.name}</span>
              <span className="rest tabular-nums">{pill.rest}</span>
            </div>
          ) : null}
          <Link href="/chat" className="nx-btn nx-btn-s block mt-4">
            {DRAFT_UI.atumBackToChat}
          </Link>
        </>
      ) : phase === "cancelled" ? (
        <>
          <p className="nx-sub">{DRAFT_UI.atumCancelled}</p>
          <Link href="/chat" className="nx-btn nx-btn-o block mt-4">
            {DRAFT_UI.atumBackToChat}
          </Link>
        </>
      ) : (
        <>
          <Eyebrow />
          <h1 className="nx-h2 nx-atum-title">{ATUM_LINK_COPY.confirmTitle}</h1>
          <p className="nx-sub mt-2">{fill(ATUM_LINK_COPY.confirmBody, { AccountLabel: accountLabel })}</p>
          <AccountRow account={session.account} />

          {!claim ? (
            <div className="nx-banner risk mt-4" role="alert">
              <Icon name="warning-circle" />
              <span>{DRAFT_UI.atumNoClaim}</span>
            </div>
          ) : null}
          {phase === "linking" ? (
            <div className="nx-banner info mt-4">
              <span className="nx-spin" aria-hidden />
              <span>{ATUM_LINK_COPY.linkingState}</span>
            </div>
          ) : null}
          {phase === "failed" ? (
            <div className="nx-banner risk mt-4" role="alert">
              <Icon name="warning-circle" />
              <span>
                {ATUM_LINK_COPY.linkFailed}
                {error ? <span className="nx-cap block tabular-nums">{error}</span> : null}
              </span>
            </div>
          ) : null}

          <div className="mt-5 grid gap-2">
            <button
              type="button"
              className="nx-btn nx-btn-p block"
              disabled={!claim || phase === "linking"}
              onClick={confirm}
            >
              {phase === "failed" ? <Icon name="refresh" /> : <Icon name="link" />}
              {phase === "failed" ? ATUM_LINK_COPY.retryCta : ATUM_LINK_COPY.confirmPrimaryCta}
            </button>
            <button type="button" className="nx-btn nx-btn-o block" disabled={phase === "linking"} onClick={switchAccount}>
              {ATUM_LINK_COPY.confirmSwitchAccountCta}
            </button>
            <button type="button" className="nx-btn nx-btn-q block" disabled={phase === "linking"} onClick={cancel}>
              {ATUM_LINK_COPY.confirmCancelCta}
            </button>
          </div>
        </>
      )}
    </Shell>
  );
}
