"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import {
  ApiError,
  createCheckout,
  devConfirmPayment,
  getCatalog,
  listDeliverables,
  type CatalogItemView,
  type PaymentConfirmation,
  type ProductSku,
  type PurchaseRecord,
} from "./client/api";
import { copyText } from "./client/hooks";
import { DRAFT_UI, LOCKED_DELIVERABLE, LOCKED_PAYOS, fill } from "./copy/ui-copy";
import { formatCountdown, formatVnd, newRequestKey } from "./format";

type Phase = "creating" | "waiting" | "paid" | "held" | "expired" | "refused";

const POLL_MS = 4000;

/**
 * PayOS VietQR payment sheet (M18). Creates the checkout server-side (prices are resolved by the
 * server; the pre-pay intake gate can still refuse with `422 evidence_incomplete`), then waits for
 * the signed webhook. Only when the server reports `devMockEnabled` does a dev-only confirmation
 * button appear, which runs the same confirmation + deliverable admission path as the webhook.
 */
export function PayosSheet({
  item,
  onClose,
  onRefused,
}: {
  item: CatalogItemView | null;
  onClose: () => void;
  /** Called when the server refuses checkout (e.g. evidence changed) so the catalog can refresh. */
  onRefused: () => void;
}) {
  const router = useRouter();
  const { activeEntity, toast } = useShell();
  const [phase, setPhase] = useState<Phase>("creating");
  const [purchase, setPurchase] = useState<PurchaseRecord | null>(null);
  const [devMock, setDevMock] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PaymentConfirmation | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [devBusy, setDevBusy] = useState(false);
  const [holdMessage, setHoldMessage] = useState<string | null>(null);
  const baselineBalance = useRef<number | null>(null);
  const attempt = useRef(0);
  // Keep the parent's callback out of `start`'s deps so a parent re-render never re-runs checkout.
  const onRefusedRef = useRef(onRefused);
  useEffect(() => {
    onRefusedRef.current = onRefused;
  }, [onRefused]);

  const start = useCallback(
    async (sku: ProductSku) => {
      const myAttempt = ++attempt.current;
      setPhase("creating");
      setPurchase(null);
      setRefusal(null);
      setConfirmation(null);
      try {
        const [res, catalog] = await Promise.all([
          createCheckout({ sku, entityId: activeEntity?.id, idempotencyKey: `${sku}:${newRequestKey()}` }),
          getCatalog(activeEntity?.id).catch(() => null),
        ]);
        if (myAttempt !== attempt.current) return;
        baselineBalance.current = catalog?.paidBalance.totalPaidRemaining ?? null;
        setPurchase(res.purchase);
        setDevMock(res.devMockEnabled);
        setPhase(res.purchase.status === "paid" ? "paid" : "waiting");
      } catch (err) {
        if (myAttempt !== attempt.current) return;
        const api = err instanceof ApiError ? err : null;
        setRefusal(api && api.message !== api.code ? api.message : DRAFT_UI.genericError);
        setPhase("refused");
        if (api?.status === 422 || api?.status === 403) onRefusedRef.current();
      }
    },
    [activeEntity?.id],
  );

  useEffect(() => {
    if (item) void start(item.sku as ProductSku);
    else attempt.current++;
  }, [item, start]);

  // 1 s tick for the 15:00 countdown.
  useEffect(() => {
    if (phase !== "waiting") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const expiresAt = purchase ? Date.parse(purchase.expiresAt) : 0;
  useEffect(() => {
    if (phase === "waiting" && expiresAt && now >= expiresAt) setPhase("expired");
  }, [phase, now, expiresAt]);

  const finish = useCallback(
    (runId: string | null, held: boolean, hold: string | null = null) => {
      if (held) {
        setHoldMessage(hold);
        setPhase("held");
        return;
      }
      setPhase("paid");
      if (runId) setTimeout(() => router.push(`/ho-so/${encodeURIComponent(runId)}`), 1200);
    },
    [router],
  );

  // Wait for the signed PayOS webhook: anchors surface an entitlement, packs raise the paid balance.
  useEffect(() => {
    if (phase !== "waiting" || !purchase || !item) return;
    const isAnchor = item.kind === "anchor";
    const timer = setInterval(async () => {
      try {
        if (isAnchor) {
          const { entitlements } = await listDeliverables();
          const ent = entitlements.find((e) => e.purchaseId === purchase.id);
          if (ent) finish(ent.deliverableRunId, ent.status === "held_for_evidence", ent.holdMessage);
        } else {
          const cat = await getCatalog(activeEntity?.id);
          const base = baselineBalance.current;
          if (base !== null && cat.paidBalance.totalPaidRemaining > base) finish(null, false);
        }
      } catch {
        /* transient — keep waiting */
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [phase, purchase, item, activeEntity?.id, finish]);

  const devConfirm = async () => {
    if (!purchase) return;
    setDevBusy(true);
    try {
      const res = await devConfirmPayment(purchase.id);
      setConfirmation(res);
      finish(res.deliverableRunId, res.heldForEvidence, res.entitlement?.holdMessage ?? null);
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      toast(api && api.message !== api.code ? api.message : DRAFT_UI.genericError);
    } finally {
      setDevBusy(false);
    }
  };

  const copy = async (text: string) => toast((await copyText(text)) ? DRAFT_UI.copied : DRAFT_UI.genericError);

  return (
    <Dialog open={item !== null} onClose={onClose} variant="sheet" title={LOCKED_PAYOS.title}>
      {item ? (
        <div className="text-center" aria-live="polite">
          <p className="nx-cap">
            {item.name}
            {activeEntity ? ` · ${activeEntity.customName} · ${activeEntity.taxYear}` : ""}
          </p>

          {phase === "creating" ? (
            <div className="my-8 flex items-center justify-center gap-2 nx-cap">
              <span className="nx-spin" aria-hidden />
              {DRAFT_UI.payCreating}
            </div>
          ) : null}

          {phase === "refused" ? (
            <div className="mt-3 text-left">
              <div className="nx-banner warn">
                <Icon name="warning" />
                <span>{refusal}</span>
              </div>
              {item.kind === "anchor" ? (
                <Link href="/tai-lieu" className="nx-btn nx-btn-p block mt-3">
                  <Icon name="upload-simple" />
                  {DRAFT_UI.offersUploadMissing}
                </Link>
              ) : null}
            </div>
          ) : null}

          {purchase && phase !== "creating" && phase !== "refused" ? (
            <>
              <div
                className="relative mx-auto mt-4"
                style={{
                  width: 232,
                  height: 232,
                  padding: 12,
                  borderRadius: 18,
                  background: "#fff",
                  border: "1px solid var(--line)",
                }}
              >
                {/* External PayOS/VietQR image — not routed through next/image on purpose. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={purchase.payosQrUrl}
                  alt={fill(DRAFT_UI.payQrAlt, { order: purchase.payosOrderCode })}
                  width={208}
                  height={208}
                  style={{ width: 208, height: 208, objectFit: "contain", opacity: phase === "waiting" ? 1 : 0.15 }}
                />
                {phase === "paid" ? (
                  <div className="absolute inset-0 grid place-items-center" style={{ color: "var(--okT)" }}>
                    <Icon name="check-circle" size="lg" />
                  </div>
                ) : null}
                {phase === "expired" ? (
                  <div className="absolute inset-0 grid place-items-center" style={{ color: "var(--tx2)" }}>
                    <Icon name="clock" size="lg" />
                  </div>
                ) : null}
              </div>

              <dl className="mx-auto mt-3 grid gap-2 text-left" style={{ maxWidth: 360 }}>
                <div className="flex items-center justify-between gap-2">
                  <dt className="nx-cap">{DRAFT_UI.payAmount}</dt>
                  <dd className="flex items-center gap-1.5">
                    <b className="tabular-nums" style={{ fontSize: 18 }}>
                      {formatVnd(purchase.amountVnd)}
                    </b>
                    <button
                      type="button"
                      className="nx-round"
                      style={{ width: 36, height: 36 }}
                      aria-label={DRAFT_UI.payCopyAmount}
                      onClick={() => void copy(String(purchase.amountVnd))}
                    >
                      <Icon name="copy" size="sm" />
                    </button>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="nx-cap">{DRAFT_UI.payNote}</dt>
                  <dd className="flex items-center gap-1.5">
                    <span className="tabular-nums" style={{ fontFamily: "ui-monospace, monospace", fontSize: 14 }}>
                      {purchase.payosTransferNote}
                    </span>
                    <button
                      type="button"
                      className="nx-round"
                      style={{ width: 36, height: 36 }}
                      aria-label={DRAFT_UI.payCopyNote}
                      onClick={() => void copy(purchase.payosTransferNote)}
                    >
                      <Icon name="copy" size="sm" />
                    </button>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="nx-cap">{DRAFT_UI.payOrder}</dt>
                  <dd className="tabular-nums nx-cap" style={{ color: "var(--tx)" }}>
                    {purchase.payosOrderCode}
                  </dd>
                </div>
              </dl>

              {phase === "waiting" ? (
                <div className="mt-3">
                  <div className="nx-banner info text-left">
                    <span className="nx-spin" aria-hidden />
                    <span>{LOCKED_PAYOS.waiting}</span>
                  </div>
                  <p className="nx-cap mt-2 tabular-nums">
                    {DRAFT_UI.payExpiresIn} <b>{formatCountdown(expiresAt - now)}</b>
                  </p>
                  {devMock ? (
                    <div className="mt-3 rounded-2xl p-3 text-left" style={{ border: "1.5px dashed var(--ctl)" }}>
                      <p className="nx-cap">{DRAFT_UI.payDevNote}</p>
                      <button
                        type="button"
                        className="nx-btn nx-btn-o block sm mt-2"
                        disabled={devBusy}
                        onClick={() => void devConfirm()}
                        data-testid="payos-dev-confirm"
                      >
                        {devBusy ? <span className="nx-spin" aria-hidden /> : <Icon name="check" size="sm" />}
                        {DRAFT_UI.payDevConfirm}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {phase === "paid" ? (
                <div className="mt-3 text-left">
                  <div className="nx-banner ok">
                    <Icon name="check-circle" />
                    <span>{LOCKED_PAYOS.paid}</span>
                  </div>
                  {confirmation && confirmation.bonusMessagesGranted > 0 ? (
                    <p className="nx-cap mt-2">
                      {fill(DRAFT_UI.payBalanceAdded, { n: confirmation.bonusMessagesGranted })}
                    </p>
                  ) : null}
                  {item.kind !== "anchor" ? (
                    <Link href="/chat" className="nx-btn nx-btn-s block mt-3">
                      <Icon name="chat" />
                      {DRAFT_UI.payOpenChat}
                    </Link>
                  ) : null}
                </div>
              ) : null}

              {phase === "held" ? (
                <div className="mt-3 text-left">
                  <div className="nx-banner warn">
                    <Icon name="warning" />
                    <span>
                      {holdMessage ??
                        fill(LOCKED_DELIVERABLE.postPaymentHold, {
                          MissingList: confirmation?.entitlement?.holdReason ?? DRAFT_UI.checklistMissing,
                        })}
                    </span>
                  </div>
                  <Link href="/tai-lieu" className="nx-btn nx-btn-p block mt-3">
                    <Icon name="upload-simple" />
                    {DRAFT_UI.deliverableHeldCta}
                  </Link>
                </div>
              ) : null}

              {phase === "expired" ? (
                <div className="mt-3 text-left">
                  <div className="nx-banner warn">
                    <Icon name="clock" />
                    <span>{LOCKED_PAYOS.expired}</span>
                  </div>
                  <button
                    type="button"
                    className="nx-btn nx-btn-p block mt-3"
                    onClick={() => void start(item.sku as ProductSku)}
                  >
                    <Icon name="refresh" />
                    {DRAFT_UI.payNewQr}
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          <p className="nx-cap mt-4">{LOCKED_PAYOS.reassurance}</p>
        </div>
      ) : null}
    </Dialog>
  );
}
