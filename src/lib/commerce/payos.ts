import {
  ConnectionError,
  ConnectionTimeoutError,
  InvalidSignatureError,
  PayOS,
  type CreatePaymentLinkRequest,
  type CreatePaymentLinkResponse,
  type PaymentLink,
} from "@payos/node";
import QRCode from "qrcode";
import type { NobitaxRepository } from "@/lib/db";
import { recordErrorLog } from "./error-logs";

export class PayosUnconfiguredError extends Error {
  readonly code = "payos_unconfigured" as const;
  readonly httpStatus = 503 as const;

  constructor(message = "PAYOS_CHECKSUM_KEY is not configured.") {
    super(message);
    this.name = "PayosUnconfiguredError";
  }
}

export class PayosLinkCreationError extends Error {
  readonly code = "payos_link_creation_failed" as const;
  readonly httpStatus = 502 as const;

  constructor(
    message: string,
    readonly causeError?: unknown,
  ) {
    super(message);
    this.name = "PayosLinkCreationError";
  }
}

export type PayosPaymentLinkLookup = PaymentLink & {
  paymentLinkId?: string;
  checkoutUrl?: string;
  qrCode?: string;
  accountNumber?: string;
  accountName?: string;
  bin?: string;
};

export type PayosClientLike = {
  paymentRequests: {
    create: (
      paymentData: CreatePaymentLinkRequest,
      options?: { maxRetries?: number },
    ) => Promise<CreatePaymentLinkResponse>;
    get: {
      (paymentLinkId: string): Promise<PayosPaymentLinkLookup>;
      (orderCode: number): Promise<PayosPaymentLinkLookup>;
    };
    cancel?: {
      (
        paymentLinkId: string,
        cancellationReason?: string,
        options?: { maxRetries?: number },
      ): Promise<PaymentLink>;
      (
        orderCode: number,
        cancellationReason?: string,
        options?: { maxRetries?: number },
      ): Promise<PaymentLink>;
    };
  };
};

let cachedPayosClient: PayOS | null = null;
let cachedPayosFingerprint: string | null = null;
let injectedTestClient: PayosClientLike | null = null;

function cleanEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || value === "undefined" || value === "null") return "";
  return value;
}

export function isPayosLiveConfigured(): boolean {
  return Boolean(
    cleanEnv("PAYOS_CLIENT_ID") &&
      cleanEnv("PAYOS_API_KEY") &&
      cleanEnv("PAYOS_CHECKSUM_KEY"),
  );
}

export function isDevPayosMockEnabled(): boolean {
  if (process.env.NOBITAX_ENV === "production" ||
      (process.env.NODE_ENV === "production" && process.env.NOBITAX_ENV !== "development")) {
    return false;
  }
  return (
    process.env.NOBITAX_DEV_PAYOS_MOCK === "1" ||
    process.env.NODE_ENV === "test"
  );
}

export function setPayosClientForTesting(client: PayosClientLike | null): void {
  injectedTestClient = client;
}

export function resetPayosClientForTesting(): void {
  injectedTestClient = null;
  cachedPayosClient = null;
  cachedPayosFingerprint = null;
}

export function getPayosClient(): PayosClientLike {
  if (injectedTestClient) {
    return injectedTestClient;
  }

  const clientId = cleanEnv("PAYOS_CLIENT_ID");
  const apiKey = cleanEnv("PAYOS_API_KEY");
  const checksumKey = cleanEnv("PAYOS_CHECKSUM_KEY");
  if (!clientId || !apiKey || !checksumKey) {
    throw new PayosUnconfiguredError(
      "PayOS credentials (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY) are not configured.",
    );
  }

  const fingerprint = `${clientId}:${apiKey.slice(0, 8)}:${checksumKey.slice(0, 8)}`;
  if (!cachedPayosClient || cachedPayosFingerprint !== fingerprint) {
    cachedPayosClient = new PayOS({
      clientId,
      apiKey,
      checksumKey,
      timeout: 12_000,
      maxRetries: 1,
    });
    cachedPayosFingerprint = fingerprint;
  }
  return cachedPayosClient;
}

export function appBaseUrl(): string {
  return (
    cleanEnv("NOBITAX_APP_URL") ||
    cleanEnv("NEXT_PUBLIC_APP_URL") ||
    cleanEnv("APP_URL") ||
    "https://nobitax.atumplatform.com"
  ).replace(/\/+$/, "");
}

/**
 * PayOS requires `description` <= 25 ASCII characters.
 */
export function formatPayosDescription(orderCode: string | number): string {
  const raw = `NOBITAX ${String(orderCode)}`.replace(/[^A-Za-z0-9 ]+/g, "");
  return raw.slice(0, 25);
}

/**
 * Moon parity: detect PayOS business code `231` ("Đơn thanh toán đã tồn tại").
 */
export function isDuplicateOrderCodeError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code !== undefined && code !== null && String(code) === "231") {
    return true;
  }
  return /\bcode:\s*231\b/i.test(String((err as Error | null)?.message ?? ""));
}

/**
 * Detect ambiguous create failures where PayOS may have already committed the order.
 */
export function isAmbiguousCreateError(err: unknown): boolean {
  if (isDuplicateOrderCodeError(err)) return true;
  if (
    err instanceof ConnectionError ||
    err instanceof ConnectionTimeoutError ||
    err instanceof InvalidSignatureError
  ) {
    return true;
  }

  const msg = String((err as Error | null)?.message ?? "").toLowerCase();
  if (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted") ||
    msg.includes("econnreset") ||
    msg.includes("incomplete")
  ) {
    return true;
  }

  const status = Number((err as { status?: unknown } | null)?.status);
  if (Number.isFinite(status) && status >= 500) {
    return true;
  }
  return false;
}

export async function qrPayloadToDataUrl(
  qrPayload: string | null | undefined,
): Promise<string> {
  if (!qrPayload) return "";
  return QRCode.toDataURL(qrPayload, {
    width: 360,
    margin: 1,
    errorCorrectionLevel: "M",
  });
}

const BANK_NAMES_BY_BIN: Record<string, string> = {
  "970422": "MB Bank",
  "970436": "Vietcombank",
  "970415": "VietinBank",
  "970405": "Agribank",
  "970407": "Techcombank",
  "970418": "BIDV",
  "970416": "ACB",
  "970432": "VPBank",
  "970423": "TPBank",
  "970403": "Sacombank",
};

export function bankNameFromBin(bin?: string | null): string | null {
  if (!bin) return cleanEnv("PAYOS_BANK_NAME") || null;
  return BANK_NAMES_BY_BIN[String(bin)] || cleanEnv("PAYOS_BANK_NAME") || null;
}

export interface CreatePayosPaymentLinkInput {
  orderCode: string | number;
  amountVnd: number;
  description?: string;
  returnUrl?: string;
  cancelUrl?: string;
  expiresAtMs?: number;
  accountId?: string | null;
  purchaseId?: string | null;
  client?: PayosClientLike;
  repo?: NobitaxRepository;
}

export interface PayosPaymentLinkResult {
  paymentLinkId: string;
  checkoutUrl: string;
  qrCode: string;
  qrDataUrl: string;
  accountNumber: string | null;
  accountName: string | null;
  bin: string | null;
  transferNote: string;
  mode: "live" | "mock";
  recoveredFromDuplicate?: boolean;
}

/**
 * Create a PayOS payment link (or deterministic dev mock link when mock mode is enabled).
 * - Live PayOS: calls `@payos/node` `paymentRequests.create`, recovers from code `231` / timeout
 *   via `paymentRequests.get(orderCode)` when amount matches, and renders a PNG data URL via `qrcode`.
 * - Unconfigured outside dev/test: fail-closed with `PayosUnconfiguredError` (503) + `error_logs`.
 */
export async function createPayosPaymentLink(
  input: CreatePayosPaymentLinkInput,
): Promise<PayosPaymentLinkResult> {
  const orderCodeNum = Number(input.orderCode);
  if (!Number.isSafeInteger(orderCodeNum) || orderCodeNum <= 0) {
    throw new PayosLinkCreationError(
      `Invalid PayOS orderCode: ${String(input.orderCode)}`,
    );
  }

  const transferNote = (
    input.description?.trim() || formatPayosDescription(orderCodeNum)
  )
    .replace(/[^A-Za-z0-9 ]+/g, "")
    .slice(0, 25);
  const baseUrl = appBaseUrl();
  const returnUrl =
    input.returnUrl ||
    `${baseUrl}/kho-ho-so?payos=return&orderCode=${encodeURIComponent(String(orderCodeNum))}`;
  const cancelUrl =
    input.cancelUrl ||
    `${baseUrl}/goi-ho-so?payos=cancel&orderCode=${encodeURIComponent(String(orderCodeNum))}`;
  const expiredAtSec = Math.floor(
    (input.expiresAtMs ?? Date.now() + 15 * 60 * 1000) / 1000,
  );

  const explicitClient = input.client ?? injectedTestClient;
  const shouldUseLiveSdk =
    Boolean(explicitClient) ||
    (isPayosLiveConfigured() &&
      process.env.NOBITAX_DEV_PAYOS_MOCK !== "1" &&
      process.env.NODE_ENV !== "test");

  if (!shouldUseLiveSdk) {
    if (isDevPayosMockEnabled()) {
      const mockQrPayload = `00020101021238570010A000000727012700069704070113NOBITAXMOCK010208QRIBFTTA530370454${String(input.amountVnd).length.toString().padStart(2, "0")}${input.amountVnd}5802VN62${(transferNote.length + 4).toString().padStart(2, "0")}08${transferNote.length.toString().padStart(2, "0")}${transferNote}6304MOCK`;
      const qrDataUrl = await qrPayloadToDataUrl(mockQrPayload);
      return {
        paymentLinkId: `mock_link_${orderCodeNum}`,
        checkoutUrl: `${baseUrl}/goi-ho-so?mockOrder=${orderCodeNum}`,
        qrCode: mockQrPayload,
        qrDataUrl,
        accountNumber: "190399998888",
        accountName: "NOBITAX DEV MOCK",
        bin: "970407",
        transferNote,
        mode: "mock",
      };
    }

    await recordErrorLog(
      {
        category: "payment",
        severity: "critical",
        route: "/api/commerce/checkout",
        message: "purchase_link_creation_failed",
        accountId: input.accountId ?? null,
        purchaseId: input.purchaseId ?? null,
        contextJson: {
          reason: "payos_unconfigured",
          orderCode: String(orderCodeNum),
          amountVnd: input.amountVnd,
        },
      },
      input.repo,
    );
    throw new PayosUnconfiguredError(
      "PayOS credentials (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY) are not configured.",
    );
  }

  const client = explicitClient ?? getPayosClient();
  const payload: CreatePaymentLinkRequest = {
    orderCode: orderCodeNum,
    amount: input.amountVnd,
    description: transferNote,
    returnUrl,
    cancelUrl,
    expiredAt: expiredAtSec,
  };

  try {
    const res = await client.paymentRequests.create(payload, { maxRetries: 0 });
    if (!res?.paymentLinkId || !res.checkoutUrl || !res.qrCode) {
      throw new PayosLinkCreationError("payos_incomplete_response");
    }
    if (res.orderCode !== orderCodeNum || res.amount !== input.amountVnd ||
        res.status !== "PENDING" || (res.expiredAt != null && res.expiredAt <= Date.now() / 1000)) {
      throw new PayosLinkCreationError("payos_invalid_payment_link");
    }
    const qrDataUrl = await qrPayloadToDataUrl(res.qrCode);
    return {
      paymentLinkId: res.paymentLinkId,
      checkoutUrl: res.checkoutUrl,
      qrCode: res.qrCode,
      qrDataUrl,
      accountNumber: res.accountNumber ?? null,
      accountName: res.accountName ?? null,
      bin: res.bin ?? null,
      transferNote: res.description || transferNote,
      mode: "live",
    };
  } catch (createErr) {
    if (isAmbiguousCreateError(createErr)) {
      try {
        const existing = await client.paymentRequests.get(orderCodeNum);
        const existingStatus = String(existing?.status ?? "").toUpperCase();
        const existingAmount = Number(existing?.amount ?? -1);
        const existingLinkId = existing?.paymentLinkId || existing?.id || "";

        if (
          existing &&
          existingLinkId &&
          existingAmount === input.amountVnd &&
          existing.orderCode === orderCodeNum &&
          existingStatus === "PENDING" &&
          existing.amountPaid === 0 &&
          existing.amountRemaining === input.amountVnd &&
          !existing.canceledAt
        ) {
          const recoveredCheckoutUrl =
            existing.checkoutUrl || `https://pay.payos.vn/web/${existingLinkId}`;
          const recoveredQrCode = existing.qrCode || recoveredCheckoutUrl;
          const qrDataUrl = await qrPayloadToDataUrl(recoveredQrCode);
          return {
            paymentLinkId: existingLinkId,
            checkoutUrl: recoveredCheckoutUrl,
            qrCode: recoveredQrCode,
            qrDataUrl,
            accountNumber: existing.accountNumber ?? null,
            accountName: existing.accountName ?? null,
            bin: existing.bin ?? null,
            transferNote,
            mode: "live",
            recoveredFromDuplicate: true,
          };
        }
      } catch {
        // Recovery lookup failed — fall through to incident log & rethrow.
      }
    }

    await recordErrorLog(
      {
        category: "payment",
        severity: "critical",
        route: "/api/commerce/checkout",
        message: "purchase_link_creation_failed",
        accountId: input.accountId ?? null,
        purchaseId: input.purchaseId ?? null,
        contextJson: {
          orderCode: String(orderCodeNum),
          amountVnd: input.amountVnd,
          duplicateCode231: isDuplicateOrderCodeError(createErr),
          error: String((createErr as Error | null)?.message ?? createErr).slice(
            0,
            500,
          ),
        },
      },
      input.repo,
    );

    if (createErr instanceof PayosLinkCreationError) {
      throw createErr;
    }
    throw new PayosLinkCreationError(
      `PayOS createPaymentLink failed: ${String((createErr as Error | null)?.message ?? createErr)}`,
      createErr,
    );
  }
}

export type NormalizedPayosStatus =
  | "PAID"
  | "PENDING"
  | "CANCELLED"
  | "EXPIRED"
  | "UNKNOWN";

export interface PayosPaymentStatusResult {
  status: NormalizedPayosStatus;
  amountPaid: number;
  amount: number;
  paymentLinkId: string | null;
  transactions: Array<Record<string, unknown>>;
  raw: unknown;
}

export function normalizePayosStatus(
  status: string | null | undefined,
): NormalizedPayosStatus {
  const s = String(status ?? "").trim().toUpperCase();
  if (s === "PAID") return "PAID";
  if (s === "PENDING" || s === "PROCESSING" || s === "UNDERPAID") {
    return "PENDING";
  }
  if (s === "CANCELLED") return "CANCELLED";
  if (s === "EXPIRED") return "EXPIRED";
  return "UNKNOWN";
}

export async function fetchPayosPaymentStatus(
  orderCode: string | number,
  options: { client?: PayosClientLike; paymentLinkId?: string | null } = {},
): Promise<PayosPaymentStatusResult> {
  const client = options.client ?? getPayosClient();
  const numericOrderCode = Number(orderCode);
  const raw =
    Number.isSafeInteger(numericOrderCode) && numericOrderCode > 0
      ? await client.paymentRequests.get(numericOrderCode)
      : await client.paymentRequests.get(String(orderCode));
  if (raw?.orderCode !== numericOrderCode ||
      (options.paymentLinkId && (raw.id || raw.paymentLinkId) !== options.paymentLinkId)) {
    throw new Error("payos_payment_identity_mismatch");
  }
  if (!Number.isSafeInteger(raw.amountPaid) || raw.amountPaid < 0 ||
      (normalizePayosStatus(raw.status) === "PAID" && raw.amountPaid === 0)) {
    throw new Error("payos_invalid_paid_amount");
  }
  const transactions = Array.isArray(raw?.transactions)
    ? (raw.transactions as unknown as Array<Record<string, unknown>>)
    : [];

  return {
    status: normalizePayosStatus(raw?.status),
    amountPaid: Number(raw?.amountPaid ?? 0),
    amount: Number(raw?.amount ?? 0),
    paymentLinkId: raw?.id ?? raw?.paymentLinkId ?? null,
    transactions,
    raw,
  };
}
