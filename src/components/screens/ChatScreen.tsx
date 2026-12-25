"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ExpertInlineActions,
  ExpertNudgeBar,
  ExpertVisualWalkthrough,
  selectActiveNudges,
  useMobileChatViewport,
  type DeliverableResumeSignal,
  type ExpertNudgeItem,
  type InlineActionChipItem,
  type VisualWalkthroughSpec,
} from "@anka-ventures/expert-react";
import { CHAT_COPY, CONSENT_COPY } from "@/lib/copy/nobi-copy";
import { ChatActionCards } from "../ChatActionCards";
import { ChatPlusMenu, type ChatPlusAction } from "../ChatPlusMenu";
import type { ChatUploadResult } from "../ChatUploadSheet";
import { GlassesMark } from "../GlassesMark";
import { Icon } from "../Icon";
import { ReplyText } from "../ReplyText";

const ArticleDrawer = dynamic(() => import("../ArticleDrawer").then((m) => m.ArticleDrawer));
const MstLookupSheet = dynamic(() => import("../MstLookupSheet").then((m) => m.MstLookupSheet));
const ChatUploadSheet = dynamic(() => import("../ChatUploadSheet").then((m) => m.ChatUploadSheet));
const PayosSheet = dynamic(() => import("../PayosSheet").then((m) => m.PayosSheet));
import { useShell } from "../ShellContext";
import {
  ApiError,
  getCatalog,
  getChatHistory,
  getChecklist,
  listDeliverables,
  postPurposeChange,
  sendChat,
  type CatalogItemView,
  type CatalogView,
  type ChatActionReceipt,
  type ChatCitation,
  type ChecklistView,
  type InlineActionChipWire,
  type ParseSourceKind,
} from "../client/api";
import { readQueryParam } from "../client/hooks";
import { DRAFT_UI, fill } from "../copy/ui-copy";
import { formatVnd, newRequestKey } from "../format";

type Refusal = "starter_exhausted" | "consent_required" | "no_active_entity" | "other";

interface ChatItem {
  id: string;
  role: "user" | "assistant";
  text: string;
  requestKey?: string;
  state?: "pending" | "failed" | "done";
  pills?: string[];
  citations?: ChatCitation[];
  inlineActions?: InlineActionChipWire[];
  actionReceipts?: ChatActionReceipt[];
  visualWalkthrough?: VisualWalkthroughSpec | null;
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
  const { session, activeEntity, entityEpoch, refresh, toast } = useShell();
  const [items, setItems] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [pillStep, setPillStep] = useState(0);
  const [citation, setCitation] = useState<ChatCitation | null>(null);
  const [switchNote, setSwitchNote] = useState<string | null>(null);
  const [mstOpen, setMstOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadInitialSource, setUploadInitialSource] = useState<ParseSourceKind | undefined>(undefined);
  const [gateCatalog, setGateCatalog] = useState<CatalogView | null>(null);
  const [payingItem, setPayingItem] = useState<CatalogItemView | null>(null);
  const [checklist, setChecklist] = useState<ChecklistView | null>(null);
  const [resumeSignal, setResumeSignal] = useState<DeliverableResumeSignal | null>(null);
  const [dismissedNudges, setDismissedNudges] = useState<string[]>([]);
  const [nudgeBusyId, setNudgeBusyId] = useState<string | null>(null);
  const [dockHeight, setDockHeight] = useState(140);
  const dockRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const epochRef = useRef(entityEpoch);
  const commerceFree = Boolean(session?.session.commerceFree);
  useMobileChatViewport(true);

  // Hydrate persisted PostgreSQL chat history for the active entity on mount & on entity switch.
  useEffect(() => {
    const switched = epochRef.current !== entityEpoch;
    if (switched) {
      epochRef.current = entityEpoch;
      setPending(false);
      setSwitchNote(activeEntity ? fill(DRAFT_UI.entitySwitched, { name: activeEntity.customName }) : null);
    }
    if (!activeEntity?.id) {
      setItems([]);
      return;
    }
    let cancelled = false;
    void getChatHistory(activeEntity.id)
      .then((res) => {
        if (cancelled) return;
        setItems((prev) => {
          const hydrated: ChatItem[] = res.messages.map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text,
            citations: m.citations,
            inlineActions: m.inlineActions,
            actionReceipts: m.actionPart?.payload.receipts,
            visualWalkthrough: m.visualWalkthrough ?? null,
            state: "done" as const,
          }));
          if (switched) return hydrated;
          // Preserve any in-flight optimistic turn if history hydration finishes mid-send!
          const hasPending = prev.some((it) => it.state === "pending");
          if (hasPending) {
            const hydratedIds = new Set(hydrated.map((h) => h.id));
            const inflight = prev.filter((it) => !hydratedIds.has(it.id));
            return [...hydrated, ...inflight];
          }
          return hydrated;
        });
      })
      .catch(() => {
        if (!cancelled && switched) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [entityEpoch, activeEntity]);

  // Load per-entity checklist + resumable deliverable signal + dismissed nudges for `@anka-ventures/expert-react` NudgeBar.
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem("nobitax.dismissed-nudges");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setDismissedNudges(parsed.filter((x): x is string => typeof x === "string"));
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!activeEntity?.id) {
      setChecklist(null);
      setResumeSignal(null);
      return;
    }
    let cancelled = false;
    void getChecklist(activeEntity.id)
      .then((res) => {
        if (!cancelled) setChecklist(res);
      })
      .catch(() => {
        if (!cancelled) setChecklist(null);
      });
    void listDeliverables()
      .then((res) => {
        if (cancelled) return;
        const match = (res.runs ?? []).find(
          (r) =>
            r.entityId === activeEntity.id &&
            (r.status === "held_for_evidence" ||
              r.status === "running" ||
              r.status === "queued" ||
              r.status === "ready" ||
              r.status === "failed"),
        );
        if (!match) {
          setResumeSignal(null);
          return;
        }
        const status: DeliverableResumeSignal["status"] =
          match.status === "held_for_evidence"
            ? "held"
            : match.status === "ready"
              ? "ready"
              : match.status === "failed"
                ? "failed"
                : "generating";
        setResumeSignal({
          id: match.id,
          title:
            match.sku === "risk_audit"
              ? "Rà Soát Rủi Ro 14 Hạng Mục"
              : "Bộ Hồ Sơ Khai Thuế Hoàn Chỉnh",
          status,
          detail:
            status === "held"
              ? "Đang chờ bổ sung chứng từ hoặc xác nhận số liệu"
              : status === "ready"
                ? "Báo cáo đã hoàn tất — sẵn sàng mở xem & tải về"
                : status === "failed"
                  ? "Quá trình tạo hồ sơ gặp sự cố, bạn có thể thử lại"
                  : "Nobi đang xử lý báo cáo của bạn...",
          href: status === "held" ? "/tai-lieu" : `/ho-so/${match.id}`,
        });
      })
      .catch(() => {
        if (!cancelled) setResumeSignal(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeEntity?.id, entityEpoch]);

  const userTurnCount = useMemo(
    () => items.filter((m) => m.role === "user").length,
    [items],
  );

  const activeNudges = useMemo(
    () =>
      selectActiveNudges(
        {
          userTurns: userTurnCount,
          memoryConsentGranted: session?.consent.decisions?.memory?.state === "current",
          alertsSupported: true,
          alertsConsentGranted: session?.consent.decisions?.deadline_alerts?.state === "current",
          requiredDone: checklist?.doneCount,
          requiredTotal: checklist?.totalCount,
          deliverableResume: resumeSignal,
          dismissedIds: dismissedNudges,
        },
        {
          memoryChipLabel: "Bật ghi nhớ dài hạn để Nobi nhớ bối cảnh thuế của bạn",
          memoryChipAction: "Bật ghi nhớ",
          alertsChipLabel: "Nhận nhắc hạn nộp tờ khai thuế theo kỳ",
          alertsChipAction: "Bật nhắc hạn",
          readinessChipLabel: (done, total) => `Hồ sơ còn thiếu ${total - done}/${total} chứng từ bắt buộc`,
          readinessChipAction: "Tải lên",
          dismissLabel: "Ẩn gợi ý",
        },
        1,
      ),
    [userTurnCount, session, checklist, resumeSignal, dismissedNudges],
  );

  const dismissNudge = useCallback((id: string) => {
    setDismissedNudges((prev) => {
      const next = prev.includes(id) ? prev : [...prev, id];
      try {
        window.sessionStorage.setItem("nobitax.dismissed-nudges", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const handleNudgeAction = useCallback(
    async (item: ExpertNudgeItem) => {
      if (item.kind === "deliverable_resume" && item.href) {
        router.push(item.href);
        return;
      }
      if (item.kind === "readiness_gap") {
        setUploadOpen(true);
        return;
      }
      if (item.kind === "memory_consent" || item.kind === "alerts_consent") {
        const purpose = item.kind === "memory_consent" ? "memory" : "deadline_alerts";
        setNudgeBusyId(item.id);
        try {
          await postPurposeChange(purpose, "grant");
          await refresh();
          toast(
            purpose === "memory"
              ? "Đã bật ghi nhớ dài hạn cho tài khoản của bạn."
              : "Đã bật nhắc hạn nộp thuế theo kỳ.",
          );
        } catch {
          toast("Chưa thể cập nhật tùy chọn đồng thuận, bạn thử lại nhé.");
        } finally {
          setNudgeBusyId(null);
        }
      }
    },
    [router, refresh, toast],
  );

  const handleInlineAction = useCallback(
    (action: InlineActionChipItem) => {
      if (action.kind === "upload") {
        const src = action.payload?.sourceKind as ParseSourceKind | undefined;
        setUploadInitialSource(src);
        setUploadOpen(true);
        return;
      }
      if (action.kind === "lookup") {
        setMstOpen(true);
        return;
      }
      if ((action.kind === "offer" || action.kind === "navigate") && action.href) {
        router.push(action.href);
      }
    },
    [router],
  );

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
        setItems((prev) => {
          const updatedItem: ChatItem = {
            id: assistantId,
            role: "assistant",
            text: res.text,
            requestKey,
            state: "done",
            pills: res.statusPills,
            citations: res.citations,
            inlineActions: res.inlineActions,
            actionReceipts: res.actionPart?.payload.receipts,
            visualWalkthrough: res.visualWalkthrough ?? null,
            retrying: false,
          };
          const exists = prev.some((it) => it.id === assistantId);
          return exists
            ? prev.map((it) => (it.id === assistantId ? { ...it, ...updatedItem } : it))
            : [...prev, { id: `u_${requestKey}`, role: "user", text }, updatedItem];
        });
        // The shell shows these settings too, so a change made in chat must reach it.
        if (
          res.actionPart?.payload.receipts.some(
            (receipt) => receipt.status === "executed" && receipt.actionId.startsWith("turn_off_"),
          )
        ) {
          void refresh();
        }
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
        if (refusal === "starter_exhausted") {
          void getCatalog(activeEntity?.id).then(setGateCatalog).catch(() => {});
        }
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
    [activeEntity?.id, refresh],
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
    else if (action === "risk") send(RISK_STARTER.text);
    else if (action === "mst") setMstOpen(true);
  };

  const handleInlineUpload = (res: ChatUploadResult) => {
    const id = newRequestKey();
    const summaryReply = res.complete
      ? `Mình đã nhận và đọc xong **${res.filename}**! Hồ sơ đã đủ ${res.doneCount}/${res.totalCount} mục bắt buộc. Bạn muốn kiểm tra rủi ro hay hỏi tiếp con số nào?`
      : `Mình đã nhận **${res.filename}** (${res.doneCount}/${res.totalCount} mục bắt buộc đã khớp). ${
          res.missingSummaryList.length > 0
            ? `Còn thiếu: ${res.missingSummaryList.slice(0, 2).join("; ")}. `
            : ""
        }Bạn bấm nút + để gửi thêm ảnh chụp/file hoặc nhắn nếu kỳ đó không phát sinh nhé.`;
    setItems((prev) => [
      ...prev,
      { id: `u_up_${id}`, role: "user", text: `Đã gửi: ${res.filename}` },
      { id: `a_up_${id}`, role: "assistant", state: "done", text: summaryReply },
    ]);
  };

  const welcomeText = activeEntity
    ? `Chào bạn, mình là Nobi 👓 Bạn muốn hỏi gì về ${activeEntity.customName}? Cứ nhắn tự nhiên hoặc bấm nút + để gửi ảnh chụp, sao kê hay hóa đơn nhé.`
    : "Chào bạn, mình là Nobi 👓 Cứ nhắn câu hỏi thuế hoặc bấm nút + để gửi ảnh chụp, sao kê hay hóa đơn nhé.";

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
                      {it.visualWalkthrough ? (
                        <div className="mt-3">
                          <ExpertVisualWalkthrough
                            spec={it.visualWalkthrough}
                            onCopy={() => toast("Đã sao chép")}
                          />
                        </div>
                      ) : null}
                      {it.actionReceipts && it.actionReceipts.length > 0 ? (
                        <ChatActionCards
                          receipts={it.actionReceipts}
                          onNavigate={(path) => router.push(path)}
                        />
                      ) : null}
                      {it.inlineActions && it.inlineActions.length > 0 ? (
                        <ExpertInlineActions
                          actions={it.inlineActions}
                          onAction={handleInlineAction}
                        />
                      ) : null}
                    </div>
                  </>
                ) : null}

                {it.state === "done" && it.refusal ? (
                  <RefusalCard
                    refusal={it.refusal}
                    message={it.text}
                    commerceFree={commerceFree}
                    catalog={gateCatalog}
                    onPay={(item) => setPayingItem(item)}
                    onUpload={() => setUploadOpen(true)}
                  />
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
          {activeNudges.length > 0 ? (
            <div
              className="mb-2"
              style={
                {
                  "--expert-nudge-bg": "var(--surf)",
                  "--expert-nudge-fg": "var(--tx)",
                  "--expert-nudge-border": "var(--line)",
                  "--expert-nudge-cta-bg": "var(--nobitax-navy)",
                  "--expert-nudge-cta-fg": "#FFFFFF",
                  "--expert-chip-bg": "var(--surf)",
                  "--expert-chip-fg": "var(--tx)",
                  "--expert-chip-border": "var(--line)",
                  "--expert-chip-cta-bg": "var(--nobitax-sun)",
                  "--expert-chip-cta-fg": "var(--nobitax-navy)",
                } as CSSProperties
              }
            >
              <ExpertNudgeBar
                items={activeNudges}
                busyId={nudgeBusyId}
                onAction={(item) => void handleNudgeAction(item)}
                onDismiss={dismissNudge}
              />
            </div>
          ) : null}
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

      {citation ? (
        <ArticleDrawer citation={citation} onClose={() => setCitation(null)} />
      ) : null}
      {mstOpen ? (
        <MstLookupSheet open={mstOpen} onClose={() => setMstOpen(false)} />
      ) : null}
      {uploadOpen ? (
        <ChatUploadSheet
          open={uploadOpen}
          initialSourceKind={uploadInitialSource}
          onClose={() => {
            setUploadOpen(false);
            setUploadInitialSource(undefined);
          }}
          onUploaded={handleInlineUpload}
        />
      ) : null}
      {payingItem ? (
        <PayosSheet
          item={payingItem}
          onClose={() => {
            setPayingItem(null);
            void getCatalog(activeEntity?.id).then(setGateCatalog).catch(() => {});
          }}
          onRefused={() => {
            void getCatalog(activeEntity?.id).then(setGateCatalog).catch(() => {});
          }}
        />
      ) : null}
    </>
  );
}

function RefusalCard({
  refusal,
  message,
  commerceFree,
  catalog,
  onPay,
  onUpload,
}: {
  refusal: Refusal;
  message: string;
  commerceFree: boolean;
  catalog: CatalogView | null;
  onPay: (item: CatalogItemView) => void;
  onUpload: () => void;
}) {
  if (refusal === "starter_exhausted") {
    if (commerceFree) {
      return (
        <div className="nx-acard">
          <div className="t">{CHAT_COPY.commerceFreeReaderCard}</div>
        </div>
      );
    }
    const unlockActive = catalog ? catalog.unlockGateActive : true;
    const packSku = unlockActive ? "msg_pack_unlock_mini" : "msg_pack_s";
    const packItem = catalog?.items.find((i) => i.sku === packSku) ?? null;
    const auditItem = catalog?.items.find((i) => i.sku === "risk_audit") ?? null;

    return (
      <div className="nx-acard">
        <div className="t">Chọn gói để tiếp tục trò chuyện cùng Nobi</div>
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {/* Card 1: Message pack (Mở khóa nhanh 20 tin for first-time, Gói 40 tin for returning) */}
          <div
            className="flex flex-col justify-between rounded-xl p-3"
            style={{ border: "1px solid var(--line)", background: "var(--surf2)" }}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="nx-bdg warn">
                  {unlockActive ? "Bắt đầu nhanh" : packItem?.firstTimeApplied ? "-53% Lần đầu" : "Nạp tin nhắn"}
                </span>
                <b className="tabular-nums" style={{ fontSize: 16 }}>
                  {packItem ? formatVnd(packItem.finalPriceVnd) : "70.000đ"}
                </b>
              </div>
              <div className="mt-2 font-semibold" style={{ fontSize: 14 }}>
                {packItem?.name ?? (unlockActive ? "Mở khóa nhanh" : "Gói 40 tin nhắn")}
              </div>
              <p className="nx-cap mt-1">
                {unlockActive ? "20 tin nhắn để tiếp tục hỏi Nobi." : "40 tin nhắn không hết hạn."}
              </p>
            </div>
            {packItem ? (
              <button
                type="button"
                className="nx-btn nx-btn-p block sm mt-3"
                onClick={() => onPay(packItem)}
              >
                Chọn gói này
              </button>
            ) : (
              <Link href="/nap-tin-nhan" className="nx-btn nx-btn-p block sm mt-3">
                Nạp tin nhắn
              </Link>
            )}
          </div>

          {/* Card 2: Reading-type anchor product (Rà Soát Rủi Ro 14 Hạng Mục — 190k + 20 tin) */}
          <div
            className="flex flex-col justify-between rounded-xl p-3"
            style={{ border: "1px solid var(--line)", background: "var(--surf2)" }}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="nx-bdg navy">Trọn gói</span>
                <b className="tabular-nums" style={{ fontSize: 16 }}>
                  {auditItem ? formatVnd(auditItem.finalPriceVnd) : "190.000đ"}
                </b>
              </div>
              <div className="mt-2 font-semibold" style={{ fontSize: 14 }}>
                Rà Soát Rủi Ro 14 Hạng Mục
              </div>
              <p className="nx-cap mt-1">
                Báo cáo kiểm tra 14 mục rủi ro + lịch thuế .ics + tặng 20 tin nhắn.
              </p>
            </div>
            {auditItem?.checkoutAllowed ? (
              <button
                type="button"
                className="nx-btn nx-btn-s block sm mt-3"
                onClick={() => onPay(auditItem)}
              >
                Tạo báo cáo · {formatVnd(auditItem.finalPriceVnd)}
              </button>
            ) : (
              <button
                type="button"
                className="nx-btn nx-btn-o block sm mt-3"
                onClick={onUpload}
              >
                <Icon name="upload-simple" size="sm" />
                Gửi ảnh/chứng từ để mở gói
              </button>
            )}
          </div>
        </div>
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
