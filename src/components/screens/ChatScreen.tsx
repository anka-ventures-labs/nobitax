"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CHAT_COPY, CONSENT_COPY } from "@/lib/copy/nobi-copy";
import { ArticleDrawer } from "../ArticleDrawer";
import { ChatPlusMenu, type ChatPlusAction } from "../ChatPlusMenu";
import { ChatUploadSheet, type ChatUploadResult } from "../ChatUploadSheet";
import { GlassesMark } from "../GlassesMark";
import { Icon } from "../Icon";
import { MstLookupSheet } from "../MstLookupSheet";
import { ReplyText } from "../ReplyText";
import { useShell } from "../ShellContext";
import { ApiError, sendChat, type ChatCitation } from "../client/api";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI, LOCKED_CATALOG, fill } from "../copy/ui-copy";
import { newRequestKey } from "../format";

type Refusal = "starter_exhausted" | "consent_required" | "no_active_entity" | "other";

interface ChatItem {
  id: string;
  role: "user" | "assistant";
  text: string;
  requestKey?: string;
  state?: "pending" | "failed" | "done";
  pills?: string[];
  citations?: ChatCitation[];
  refusal?: Refusal;
  retrying?: boolean;
}

const RISK_STARTER = CHAT_COPY.starterChips[0];

/** Live status pills shown while the private-verified turn runs (completion-only, no draft bytes). */
function expectedPills(text: string): string[] {
  const t = text.toLowerCase();
  const p = CHAT_COPY.statusPills;
  if (t.includes("rủi ro") || t.includes("phạt")) return [p.quickSnapshot, p.legalSearch, p.citationCheck];
  if (t.includes("mst") || t.includes("mã số thuế")) return [p.publicSearch, p.legalSearch];
  if (t.includes("sao kê") || t.includes("chứng từ")) return [p.completeness, p.legalSearch, p.citationCheck];
  return [p.legalSearch, p.citationCheck];
}

export function ChatScreen() {
  const router = useRouter();
  const { session, activeEntity, entityEpoch, setEntityMenuOpen } = useShell();
  const [items, setItems] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [pillStep, setPillStep] = useState(0);
  const [citation, setCitation] = useState<ChatCitation | null>(null);
  const [switchNote, setSwitchNote] = useState<string | null>(null);
  const [mstOpen, setMstOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dockHeight, setDockHeight] = useState(140);
  const dockRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const epochRef = useRef(entityEpoch);
  const commerceFree = Boolean(session?.session.commerceFree);

  // Entity switch → fresh thread (the server already started a fresh conversation context).
  useEffect(() => {
    if (epochRef.current === entityEpoch) return;
    epochRef.current = entityEpoch;
    setItems([]);
    setPending(false);
    setSwitchNote(activeEntity ? fill(DRAFT_UI.entitySwitched, { name: activeEntity.customName }) : null);
  }, [entityEpoch, activeEntity]);

  // Deep links from other screens prefill (never auto-send — a turn may consume a starter message).
  useEffect(() => {
    const starter = readQueryParam("starter");
    const q = readQueryParam("q");
    const chip = CHAT_COPY.starterChips.find((c) => c.id === starter);
    const text = chip?.text ?? q;
    if (text) {
      setDraft(text);
      window.history.replaceState(null, "", "/chat");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, []);

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setDockHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (items.length === 0) {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      return;
    }
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items, pending, dockHeight]);

  useEffect(() => {
    if (!pending) return;
    setPillStep(0);
    const timer = setInterval(() => setPillStep((s) => s + 1), 1400);
    return () => clearInterval(timer);
  }, [pending]);

  // auto-grow composer
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft]);

  const runTurn = useCallback(
    async (text: string, requestKey: string, assistantId: string) => {
      setPending(true);
      try {
        const res = await sendChat({ message: text, requestKey, locale: "vi" });
        setItems((prev) =>
          prev.map((it) =>
            it.id === assistantId
              ? {
                  ...it,
                  text: res.text,
                  state: "done",
                  pills: res.statusPills,
                  citations: res.citations,
                  retrying: false,
                }
              : it,
          ),
        );
      } catch (err) {
        const api = err instanceof ApiError ? err : null;
        const refusal: Refusal | null =
          api?.code === "starter_exhausted"
            ? "starter_exhausted"
            : api?.code === "consent_required"
              ? "consent_required"
              : api?.code === "no_active_entity"
                ? "no_active_entity"
                : api && api.status >= 400 && api.status < 500 && api.status !== 408
                  ? "other"
                  : null;
        setItems((prev) =>
          prev.map((it) =>
            it.id === assistantId
              ? refusal
                ? { ...it, state: "done", refusal, text: api?.message ?? "", retrying: false }
                : { ...it, state: "failed", text: DRAFT_UI.genericError, retrying: false }
              : it,
          ),
        );
      } finally {
        setPending(false);
      }
    },
    [],
  );

  const send = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text || pending) return;
      const requestKey = newRequestKey();
      const userId = `u_${requestKey}`;
      const assistantId = `a_${requestKey}`;
      setSwitchNote(null);
      setItems((prev) => [
        ...prev,
        { id: userId, role: "user", text },
        {
          id: assistantId,
          role: "assistant",
          text: "",
          requestKey,
          state: "pending",
          pills: expectedPills(text),
        },
      ]);
      setDraft("");
      void runTurn(text, requestKey, assistantId);
    },
    [pending, runTurn],
  );

  /** Retry with the SAME request key → the executor replays the committed turn without re-debiting. */
  const retry = useCallback(
    (assistantId: string) => {
      const idx = items.findIndex((it) => it.id === assistantId);
      const userItem = idx > 0 ? items[idx - 1] : null;
      const target = items[idx];
      if (!userItem || !target?.requestKey || pending) return;
      setItems((prev) =>
        prev.map((it) =>
          it.id === assistantId
            ? { ...it, state: "pending", retrying: true, pills: [CHAT_COPY.replayRecovery] }
            : it,
        ),
      );
      void runTurn(userItem.text, target.requestKey, assistantId);
    },
    [items, pending, runTurn],
  );

  const onPlus = (action: ChatPlusAction) => {
    if (action === "upload") setUploadOpen(true);
    else if (action === "offers") router.push("/goi-ho-so");
    else if (action === "switch") {
      window.scrollTo({ top: 0, behavior: "smooth" });
      setEntityMenuOpen(true);
    } else if (action === "risk") send(RISK_STARTER.text);
    else if (action === "mst") setMstOpen(true);
  };

  const handleInlineUpload = (res: ChatUploadResult) => {
    const id = newRequestKey();
    const summaryReply = res.complete
      ? `Mình đã nhận và đọc xong file **${res.filename}**! Hiện hồ sơ đã đủ ${res.doneCount}/${res.totalCount} hạng mục chứng từ. Bạn muốn mình kiểm tra rủi ro ngay bây giờ hay giải thích con số nào trước?`
      : `Mình đã nhận và đọc xong file **${res.filename}** (${res.doneCount}/${res.totalCount} hạng mục đã khớp). ${
          res.missingSummaryList.length > 0
            ? `Còn thiếu một vài phần: ${res.missingSummaryList.slice(0, 2).join("; ")}. `
            : ""
        }Bạn cứ bấm 📎 gửi thêm file ngay tại đây hoặc nhắn cho mình nếu kỳ đó không phát sinh giao dịch nhé.`;
    setItems((prev) => [
      ...prev,
      { id: `u_up_${id}`, role: "user", text: `📎 Đã gửi chứng từ: ${res.filename}` },
      { id: `a_up_${id}`, role: "assistant", state: "done", text: summaryReply },
    ]);
  };

  const welcomeText = activeEntity
    ? `Chào bạn, mình là Nobi 👓 Mình đang xem cùng bạn hồ sơ ${activeEntity.customName} (${activeEntity.taxYear}). Bạn cứ nhắn tự nhiên tình hình hoặc câu hỏi thuế 2026 — hoặc bấm nút 📎 ngay bên dưới để gửi sao kê, bảng bán hàng hay ảnh chụp hóa đơn ngay trong khung chat này nhé.`
    : CHAT_COPY.welcome.vi;

  return (
    <>
      <main
        className="mx-auto w-full px-3.5"
        style={{
          maxWidth: 760,
          paddingTop: "calc(max(10px, env(safe-area-inset-top)) + 64px)",
          paddingBottom: dockHeight + 24,
        }}
        aria-live="polite"
        aria-busy={pending}
      >
        <div className="nx-cap my-1 text-center" style={{ color: "var(--tx3)" }}>
          {DRAFT_UI.today}
        </div>

        {switchNote ? (
          <div className="nx-banner info my-3" role="status">
            <Icon name="refresh" />
            <span>{switchNote}</span>
          </div>
        ) : null}

        <div className="nx-msg">
          <div className="nx-av" aria-hidden>
            <GlassesMark width={20} />
          </div>
          <div className="col">
            <div className="nx-bub">{welcomeText}</div>
          </div>
        </div>

        {items.map((it) =>
          it.role === "user" ? (
            <div key={it.id} className="nx-msg me">
              <div className="nx-bub">{it.text}</div>
            </div>
          ) : (
            <div key={it.id} className="nx-msg">
              <div className="nx-av" aria-hidden>
                <GlassesMark width={20} />
              </div>
              <div className="col">
                {it.state === "pending" ? (
                  <div className="flex flex-col gap-1.5">
                    {(it.pills ?? [])
                      .slice(0, it.retrying ? 1 : Math.min((it.pills ?? []).length, pillStep + 1))
                      .map((pill, pi, arr) => {
                        const active = pi === arr.length - 1;
                        return (
                          <span key={pill} className={`nx-tool${active ? "" : " done"}`}>
                            {active ? (
                              <span className="nx-spin" aria-hidden />
                            ) : (
                              <Icon name="check" size="sm" className="text-[var(--okT)]" />
                            )}
                            {pill}
                          </span>
                        );
                      })}
                  </div>
                ) : null}

                {it.state === "done" && !it.refusal ? (
                  <>
                    {it.pills && it.pills.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {it.pills.map((pill) => (
                          <span key={pill} className="nx-tool done">
                            <Icon name="check" size="sm" className="text-[var(--okT)]" />
                            {pill}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="nx-bub">
                      <ReplyText text={it.text} citations={it.citations} onCite={setCitation} />
                    </div>
                  </>
                ) : null}

                {it.state === "done" && it.refusal ? (
                  <RefusalCard refusal={it.refusal} message={it.text} commerceFree={commerceFree} />
                ) : null}

                {it.state === "failed" ? (
                  <div className="nx-acard" role="alert">
                    <div className="flex items-start gap-2" style={{ color: "var(--rT)" }}>
                      <Icon name="warning-circle" />
                      <span className="s" style={{ marginTop: 0, color: "var(--tx)" }}>
                        {it.text}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="nx-btn nx-btn-o sm mt-3"
                      disabled={pending}
                      onClick={() => retry(it.id)}
                    >
                      <Icon name="refresh" size="sm" />
                      {DRAFT_UI.waitingRetry}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ),
        )}
        <div ref={endRef} />
      </main>

      <div className="nx-dock" ref={dockRef}>
        <div className="nx-dock-inner">
          <form
            className="flex items-end gap-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              send(draft);
            }}
          >
            <ChatPlusMenu onAction={onPlus} disabled={pending} showOffers={!commerceFree} />
            <div className="nx-cmp">
              <label htmlFor="nx-composer" className="sr-only-x">
                {CHAT_COPY.composerPlaceholder}
              </label>
              <textarea
                id="nx-composer"
                ref={inputRef}
                rows={1}
                value={draft}
                maxLength={8000}
                placeholder={CHAT_COPY.composerPlaceholder}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send(draft);
                  }
                }}
              />
              <button
                type="button"
                className="nx-act ghost"
                aria-label={DRAFT_UI.attachLabel}
                onClick={() => setUploadOpen(true)}
              >
                <Icon name="paperclip" />
              </button>
              <button
                type="submit"
                className="nx-act"
                aria-label={DRAFT_UI.sendLabel}
                disabled={pending || !draft.trim()}
              >
                {pending ? <span className="nx-spin" style={{ borderTopColor: "#fff" }} aria-hidden /> : <Icon name="send" size="sm" />}
              </button>
            </div>
          </form>
          <p className="nx-foot-note">{CHAT_COPY.composerFooter}</p>
        </div>
      </div>

      <ArticleDrawer citation={citation} onClose={() => setCitation(null)} />
      <MstLookupSheet open={mstOpen} onClose={() => setMstOpen(false)} />
      <ChatUploadSheet open={uploadOpen} onClose={() => setUploadOpen(false)} onUploaded={handleInlineUpload} />
    </>
  );
}

function RefusalCard({
  refusal,
  message,
  commerceFree,
}: {
  refusal: Refusal;
  message: string;
  commerceFree: boolean;
}) {
  if (refusal === "starter_exhausted") {
    return (
      <div className="nx-acard">
        <div className="nx-eyebrow">{CHAT_COPY.starterAllowanceLabel}</div>
        <div className="t">{commerceFree ? CHAT_COPY.commerceFreeReaderCard : CHAT_COPY.outOfStarterHeading}</div>
        {!commerceFree ? (
          <>
            <div className="mt-2 flex items-baseline justify-between gap-3">
              <b style={{ fontSize: 15 }}>{LOCKED_CATALOG.packs[0].name}</b>
              <b className="tabular-nums" style={{ fontSize: 17 }}>
                {LOCKED_CATALOG.packs[0].price}
              </b>
            </div>
            <div className="s">{LOCKED_CATALOG.packs[0].sub}</div>
            <Link href="/goi-ho-so#goi-tin-nhan" className="nx-btn nx-btn-p block sm mt-3">
              <Icon name="coins" size="sm" />
              {DRAFT_UI.offersTitle}
            </Link>
            <Link href="/chinh-sach/chinh-sach-ve-gia" className="nx-btn nx-btn-q block sm mt-1">
              {DRAFT_UI.pricingLink}
            </Link>
          </>
        ) : null}
      </div>
    );
  }
  if (refusal === "consent_required") {
    return (
      <div className="nx-acard">
        <div className="t">{CONSENT_COPY.vi.title}</div>
        <div className="s">{CONSENT_COPY.vi.subtitle}</div>
        <Link href="/" className="nx-btn nx-btn-p block sm mt-3">
          {CONSENT_COPY.vi.primaryCta}
        </Link>
      </div>
    );
  }
  if (refusal === "no_active_entity") {
    return (
      <div className="nx-acard">
        <div className="t">{DRAFT_UI.noEntityTitle}</div>
        <Link href="/kho-ho-so?tab=entities&add=1" className="nx-btn nx-btn-p block sm mt-3">
          {DRAFT_UI.noEntityCta}
        </Link>
      </div>
    );
  }
  return (
    <div className="nx-acard">
      <div className="flex items-start gap-2">
        <Icon name="info" />
        <span className="s" style={{ marginTop: 0 }}>
          {message || CHAT_COPY.honestFallbackVi}
        </span>
      </div>
    </div>
  );
}
