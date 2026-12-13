/**
 * Thin typed client for the Phase 1 routes under `src/app/api/**`.
 * Every call is same-origin and relies on the HttpOnly session cookie.
 */
import type {
  EntityType,
  PrivacyRequestStatus,
  PrivacyRequestType,
  RetentionPolicy,
  TaxEntityRecord,
  VaultDocumentRecord,
} from "@/lib/db/types";
import type { CopyLocale } from "@/lib/copy/nobi-copy";

export type TaxEntity = TaxEntityRecord;

export type ConsentState = "none" | "current" | "outdated" | "withdrawn" | "paused";
export type ConsentPurpose =
  | "core"
  | "adult"
  | "memory"
  | "deadline_alerts"
  | "sensitive_doc_processing";

export interface ConsentDecisionView {
  state: ConsentState;
  receiptId?: string;
}

export interface ConsentReceiptView {
  id?: string;
  purpose: ConsentPurpose;
  action?: "grant" | "withdraw";
  noticeVersion?: string;
  recordedAt: string;
}

export interface ConsentSnapshotView {
  noticeVersion: string;
  baselineGranted: boolean;
  documentGrantCurrent: boolean;
  decisions: Record<ConsentPurpose, ConsentDecisionView>;
  receipts?: ConsentReceiptView[];
  latestTermsVersion?: string | null;
}

export interface SessionView {
  authenticated: true;
  account: { id: string; email: string | null; displayName: string };
  session: { id: string; surface: string; commerceFree: boolean; expiresAt: string };
  atumLink: { status: string; linkEpoch: number; bindingRevision: number } | null;
  consent: Pick<
    ConsentSnapshotView,
    "noticeVersion" | "baselineGranted" | "documentGrantCurrent" | "decisions"
  >;
  activeEntity: TaxEntity | null;
}

export type SessionResult = SessionView | { authenticated: false };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError(0, "network_error", error instanceof Error ? error.message : "Network error");
  }
  let json: Record<string, unknown> = {};
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  if (!response.ok) {
    const code = typeof json.error === "string" ? json.error : `http_${response.status}`;
    const message = typeof json.message === "string" ? json.message : code;
    throw new ApiError(response.status, code, message, json);
  }
  return json as T;
}

/* ── auth ── */
export const getSession = () => request<SessionResult>("GET", "/api/auth/session");
export const devLogin = (input: { email: string; displayName?: string }) =>
  request<{ ok: true; account: SessionView["account"] }>("POST", "/api/auth/dev-login", {
    ...input,
    surface: "web",
  });
export const logout = () => request<{ ok: true }>("POST", "/api/auth/logout", {});

/* ── consent ── */
export const getConsent = (locale: CopyLocale = "vi") =>
  request<{ ok: true; locale: CopyLocale; snapshot: ConsentSnapshotView }>(
    "GET",
    `/api/consent?locale=${locale}`,
  );

export const postBaselineConsent = (input: {
  locale: CopyLocale;
  coreAccepted: boolean;
  adultAccepted: boolean;
  memoryOptIn: boolean;
  deadlineAlertsOptIn: boolean;
}) =>
  request<{ ok: true; snapshot: ConsentSnapshotView }>("POST", "/api/consent", {
    kind: "baseline",
    surface: "web",
    termsAccepted: true,
    ...input,
  });

export const postScopedDocumentConsent = (locale: CopyLocale, action: "grant" | "withdraw") =>
  request<{ ok: true; snapshot: ConsentSnapshotView }>("POST", "/api/consent", {
    kind: "scoped_document",
    surface: "web",
    locale,
    action,
  });

export const postPurposeChange = (
  purpose: "memory" | "deadline_alerts",
  action: "grant" | "withdraw",
  locale: CopyLocale = "vi",
) =>
  request<{ ok: true; snapshot: ConsentSnapshotView }>("POST", "/api/consent", {
    kind: "purpose_change",
    surface: "web",
    locale,
    purpose,
    action,
  });

/* ── entities ── */
export const listEntities = () =>
  request<{ ok: true; entities: TaxEntity[]; activeEntity: TaxEntity | null }>(
    "GET",
    "/api/entities",
  );

export const createEntity = (input: {
  entityType: EntityType;
  customName: string;
  softwareStack?: string[];
  urgentGoal?: string | null;
  activate?: boolean;
}) => request<{ ok: true; entity: TaxEntity }>("POST", "/api/entities", input);

export const activateEntity = (id: string) =>
  request<{ ok: true; entity: TaxEntity; scopeKey: string; freshConversationContext: true }>(
    "POST",
    `/api/entities/${encodeURIComponent(id)}/activate`,
    {},
  );

/* ── chat ── */
export interface ChatCitation {
  label: string;
  title?: string;
  excerpt?: string;
  url?: string;
}

export interface ChatSuccess {
  ok: true;
  kind: "completed" | "replay";
  turnId: string;
  messageId: string;
  text: string;
  outcome: "pass" | "repaired" | "fallback";
  debited: boolean;
  replayed: boolean;
  statusPills: string[];
  starterRemaining: number;
  scopeKey: string;
  /** Optional structured citations — rendered when the turn executor starts returning them. */
  citations?: ChatCitation[];
}

export const sendChat = (input: { message: string; requestKey: string; locale?: CopyLocale }) =>
  request<ChatSuccess>("POST", "/api/chat", input);

/* ── vault ── */
export interface UploadSlot {
  ok: true;
  document: VaultDocumentRecord;
  upload: { url: string; token: string; expiresAt: string; storageKey: string };
}

export const requestUploadSlot = (input: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  entityId?: string;
}) => request<UploadSlot>("POST", "/api/vault/uploads", input);

/** PUT the raw bytes to the signed direct-upload URL with progress reporting. */
export function putUploadBytes(
  url: string,
  file: Blob,
  onProgress: (fraction: number) => void,
): Promise<{ sha256: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(xhr.responseText) as Record<string, unknown>;
      } catch {
        body = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ sha256: String(body.sha256 ?? ""), sizeBytes: Number(body.sizeBytes ?? file.size) });
      } else {
        const code = typeof body.error === "string" ? body.error : `http_${xhr.status}`;
        reject(new ApiError(xhr.status, code, code, body));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "network_error", "Network error"));
    xhr.send(file);
  });
}

/* ── privacy ── */
export interface PrivacyRequestView {
  id: string;
  requestType: PrivacyRequestType;
  status: PrivacyRequestStatus;
  receivedAt: string;
  respondDueAt: string;
  completeDueAt: string;
  clock: { overdue: boolean; alertTriggered: boolean };
}

export const listPrivacyRequests = () =>
  request<{ ok: true; retentionPolicy: RetentionPolicy; requests: PrivacyRequestView[] }>(
    "GET",
    "/api/privacy/requests",
  );

export const openPrivacyRequest = (requestType: PrivacyRequestType) =>
  request<{ ok: true; request: PrivacyRequestView }>("POST", "/api/privacy/requests", {
    requestType,
  });

export const updateRetention = (retentionPolicy: RetentionPolicy) =>
  request<{ ok: true; retentionPolicy: RetentionPolicy }>("PATCH", "/api/privacy/retention", {
    retentionPolicy,
  });

export const purgeOriginals = () =>
  request<{
    ok: true;
    purgedDocumentIds: string[];
    deletedStorageObjects: number;
    retainedFrozenCount: number;
  }>("POST", "/api/privacy/purge-originals", {});

export const exportUrl = (requestId: string) =>
  `/api/privacy/requests/${encodeURIComponent(requestId)}/export`;

/* ── atum link ── */
export const authorizeAtumLink = (claimToken: string) =>
  request<{ ok: true; status: string; localAccountConfirmed: boolean }>(
    "POST",
    "/api/atum/link/authorize",
    { claimToken, confirmLocalAccount: true },
  );
export const switchAtumAccount = () =>
  request<{ ok: true; nextAction: string }>("POST", "/api/atum/link/switch-account", {});
export const cancelAtumLink = (claimToken: string) =>
  request<{ ok: boolean }>("POST", "/api/atum/link/cancel", { claimToken });
