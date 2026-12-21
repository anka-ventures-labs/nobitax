"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import {
  ApiError,
  claimPurchasePayment,
  createCheckout,
  devConfirmPayment,
  pollPurchasePayment,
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
 * server; the pre-pay intake gate can still refuse with `422 evidence_incomplete`), renders the
 * real PayOS QR (PNG data URL) plus manual bank-transfer rows with one-tap copy, an optional
 * "Mở trang thanh toán PayOS" link, and a "Tôi đã chuyển khoản" claim that asks the server to check
 * PayOS live (`POST /api/commerce/claim`) — while still polling for the signed webhook. Only when
 * the server reports `devMockEnabled` does a dev-only confirmation button appear, which runs the
 * same confirmation + deliverable admission path as the webhook.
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
  const [bankName, setBankName] = useState<string | null>(null);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimNote, setClaimNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PaymentConfirmation | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [devBusy, setDevBusy] = useState(false);
  const [holdMessage, setHoldMessage] = useState<string | null>(null);
  const sku = item?.sku;
  const completed = useRef(false);
  const attempt = useRef<symbol | null>(null);
  // Keep the parent's callback out of `start`'s deps so a parent re-render never re-runs checkout.
  const onRefusedRef = useRef(onRefused);
  useEffect(() => {
    onRefusedRef.current = onRefused;
  }, [onRefused]);

  const start = useCallback(
    async (sku: ProductSku) => {
      const myAttempt = Symbol();
      attempt.current = myAttempt;
      completed.current = false;
      setClaimBusy(false);
      setPhase("creating");
      setPurchase(null);
      setRefusal(null);
      setConfirmation(null);
      setClaimNote(null);
      setBankName(null);
      try {
        const res = await createCheckout({ sku, entityId: activeEntity?.id, idempotencyKey: `${sku}:${newRequestKey()}` });
        if (myAttempt !== attempt.current) return;
        setPurchase(res.purchase);
        setDevMock(res.devMockEnabled === true);
        setBankName(res.payosBankName ?? null);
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
    if (!sku) return;
    // Coalesce effect replay before initiating a real checkout.
    const timer = setTimeout(() => void start(sku), 0);
    return () => {
      clearTimeout(timer);
      attempt.current = null;
    };
  }, [sku, start]);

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
      if (completed.current) return;
      completed.current = true;
      if (held) {
        setHoldMessage(hold);
        setPhase("held");
        return;
      }
      setPhase("paid");
      const current = attempt.current;
      if (runId) setTimeout(() => {
        if (current === attempt.current) router.push(`/ho-so/${encodeURIComponent(runId)}`);
      }, 1200);
    },
    [router],
  );

  // A balance increase may belong to another purchase. Poll this exact order.
  useEffect(() => {
    if (phase !== "waiting" || !purchase || !sku) return;
    const current = attempt.current;
    const timer = setInterval(async () => {
      try {
        const res = await pollPurchasePayment(purchase.id);
        if (current !== attempt.current || completed.current) return;
        if (res.status === "paid") {
          finish(res.deliverableRunId, res.heldForEvidence, res.entitlement?.holdMessage);
        } else if (res.status === "expired") setPhase("expired");
      } catch {
        /* transient — keep waiting */
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [phase, purchase, sku, finish]);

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

  const claim = async () => {
    if (!purchase || claimBusy) return;
    const current = attempt.current;
    setClaimBusy(true);
    setClaimNote(null);
    try {
      const res = await claimPurchasePayment(purchase.id);
      if (current !== attempt.current || completed.current) return;
      if (res.status === "paid") {
        setConfirmation(res);
        finish(res.deliverableRunId, res.heldForEvidence, res.entitlement?.holdMessage ?? null);
      } else if (res.status === "expired") {
        setPhase("expired");
      } else {
        setClaimNote(res.message);
      }
    } catch (err) {
      const api = err instanceof ApiError ? err : null;
      if (current !== attempt.current || completed.current) return;
      const msg = api && api.message !== api.code ? api.message : DRAFT_UI.genericError;
      // `503 payos_unreachable` keeps the sheet waiting (webhook + reconciler still run).
      if (api?.code === "payos_unreachable") setClaimNote(msg);
      else toast(msg);
    } finally {
      if (current === attempt.current) setClaimBusy(false);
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
                {/* PayOS QR is a server-rendered PNG data URL (`qrcode`) — not routed through next/image. */}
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

              {phase === "waiting" ? (
                <p className="nx-cap mt-2 tabular-nums">
                  {DRAFT_UI.payExpiresIn} <b style={{ color: "var(--tx)" }}>{formatCountdown(expiresAt - now)}</b>
                </p>
              ) : null}

              {phase === "waiting" ? (
                <div className="mx-auto mt-3 text-left" style={{ maxWidth: 380 }}>
                  {purchase.payosAccountNumber ? (
                    <p className="nx-eyebrow mb-1.5 px-1">{DRAFT_UI.payManualTitle}</p>
                  ) : null}
                  <dl
                    className="rounded-2xl px-3.5"
                    style={{ background: "var(--surf2)", border: "1px solid var(--line)" }}
                    data-testid="payos-transfer-details"
                  >
                    {bankName ? <DetailRow label={DRAFT_UI.payBank} value={bankName} /> : null}
                    {purchase.payosAccountNumber ? (
                      <DetailRow
                        label={DRAFT_UI.payAccountNumber}
                        value={purchase.payosAccountNumber}
                        mono
                        copyLabel={DRAFT_UI.payCopyAccount}
                        onCopy={() => void copy(purchase.payosAccountNumber ?? "")}
                      />
                    ) : null}
                    {purchase.payosAccountName ? (
                      <DetailRow label={DRAFT_UI.payAccountName} value={purchase.payosAccountName} wrap />
                    ) : null}
                    <DetailRow
                      label={DRAFT_UI.payAmount}
                      value={formatVnd(purchase.amountVnd)}
                      strong
                      copyLabel={DRAFT_UI.payCopyAmount}
                      onCopy={() => void copy(String(purchase.amountVnd))}
                    />
                    <DetailRow
                      label={DRAFT_UI.payNote}
                      value={purchase.payosTransferNote}
                      mono
                      copyLabel={DRAFT_UI.payCopyNote}
                      onCopy={() => void copy(purchase.payosTransferNote)}
                    />
                    <DetailRow label={DRAFT_UI.payOrder} value={purchase.payosOrderCode} mono muted />
                  </dl>
                </div>
              ) : null}

              {phase === "waiting" ? (
                <div className="mx-auto mt-3 text-left" style={{ maxWidth: 380 }}>
                  <div className="nx-banner info">
                    <span className="nx-spin" aria-hidden />
                    <span>{LOCKED_PAYOS.waiting}</span>
                  </div>

                  <button
                    type="button"
                    className="nx-btn nx-btn-s block mt-3"
                    style={{ minHeight: 48 }}
                    disabled={claimBusy}
                    onClick={() => void claim()}
                    data-testid="payos-claim"
                  >
                    {claimBusy ? <span className="nx-spin" aria-hidden /> : <Icon name="check-circle" size="sm" />}
                    {claimBusy ? DRAFT_UI.payClaiming : DRAFT_UI.payClaim}
                  </button>

                  {claimNote ? (
                    <div className="nx-banner warn mt-2" role="status" data-testid="payos-claim-note">
                      <Icon name="clock" />
                      <span>{claimNote}</span>
                    </div>
                  ) : null}

                  {purchase.payosCheckoutUrl ? (
                    <a
                      href={purchase.payosCheckoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="nx-btn nx-btn-o block mt-2"
                      data-testid="payos-checkout-link"
                    >
                      <Icon name="globe" size="sm" />
                      {DRAFT_UI.payOpenCheckout}
                    </a>
                  ) : null}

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

/** One transfer-detail row: label left, value right (truncating), optional 44px copy button. */
function DetailRow({
  label,
  value,
  copyLabel,
  onCopy,
  mono = false,
  strong = false,
  muted = false,
  wrap = false,
}: {
  label: string;
  value: string;
  copyLabel?: string;
  onCopy?: () => void;
  mono?: boolean;
  strong?: boolean;
  muted?: boolean;
  wrap?: boolean;
}) {
  return (
    <div
      className="flex items-center justify-between gap-3"
      style={{ minHeight: 48, borderTop: "1px solid var(--line)", marginTop: -1 }}
    >
      <dt className="nx-cap shrink-0">{label}</dt>
      <dd className="flex min-w-0 items-center justify-end gap-0.5">
        <span
          className={`min-w-0 text-right tabular-nums ${wrap ? "break-words py-2" : "truncate"}`}
          style={{
            fontFamily: mono ? "ui-monospace, SFMono-Regular, Menlo, monospace" : undefined,
            fontSize: strong ? 17 : mono ? 14 : 14.5,
            fontWeight: strong ? 700 : 600,
            color: muted ? "var(--tx2)" : "var(--tx)",
            letterSpacing: mono ? "0.01em" : undefined,
          }}
        >
          {value}
        </span>
        {onCopy && copyLabel ? (
          <button
            type="button"
            className="nx-round shrink-0"
            style={{ width: 44, height: 44, marginRight: -10, color: "var(--brand)" }}
            aria-label={copyLabel}
            title={copyLabel}
            onClick={onCopy}
          >
            <Icon name="copy" size="sm" />
          </button>
        ) : null}
      </dd>
    </div>
  );
}
