/**
 * Thin typed client for the Phase 1–4 routes under `src/app/api/**`.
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
import type {
  ActionConfirmationResult,
  ExpertActionConfirmCardProps,
  VisualWalkthroughSpec,
} from "@anka-ventures/expert-react";
import type { CopyLocale } from "@/lib/copy/nobi-copy";
import type {
  BlurryFieldItem,
  CompletenessCell,
  EvidenceBlocker,
  RetrievalGuide,
  RiskAuditOutput,
  RiskFinding,
  RiskSnapshotOutput,
  SnapshotFinding,
  ZeroActivityDeclaration,
} from "@nobitax/tax-engine";
import type {
  PublicBusinessLookupResult,
  SanitizedPublicBusinessRecord,
} from "@nobitax/legal-core";
import type { CatalogItemView, CatalogResponseView } from "@/lib/commerce/service";
import type { AccountPaidBalance } from "@/lib/commerce/ledger";
import type { EntitlementRecord, PurchaseRecord } from "@/lib/commerce/store";
import type { DeliverableRunRecord, StoredArtifactFile } from "@/lib/deliverables/store";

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
  account: {
    id: string;
    email: string | null;
    displayName: string;
    isAdmin?: boolean;
    /** Better Auth email verification state (native dev sessions report the stored flag). */
    emailVerified?: boolean;
    /** Linked sign-in providers, e.g. `["credential", "google"]`. */
    providers?: string[];
    authMethod?: "better_auth" | "session";
  };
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

/* ── public auth (Better Auth 1.7.x under `/api/auth/*`) ── */
export interface AuthProvidersView {
  googleEnabled: boolean;
  emailPasswordEnabled: boolean;
  devAuthEnabled: boolean;
  appUrl: string;
}

export const getAuthProviders = () => request<AuthProvidersView>("GET", "/api/auth/providers");

/**
 * Better Auth replies with `{ code, message }` on failure (not `{ error }`), and `429` for its
 * rate limiter. Normalise both into `ApiError.code` so `resolveAuthErrorMessage` can map them.
 */
async function authRequest<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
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
    const raw =
      typeof json.code === "string"
        ? json.code
        : typeof json.error === "string"
          ? json.error
          : `http_${response.status}`;
    const code = response.status === 429 ? "rate_limited" : raw.toLowerCase();
    const message = typeof json.message === "string" ? json.message : code;
    throw new ApiError(response.status, code, message, json);
  }
  return json as T;
}

export interface AuthUserView {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

/** `token` is null when the server requires email verification before the first session. */
export const signUpWithEmail = (input: {
  email: string;
  password: string;
  name: string;
  callbackURL?: string;
}) => authRequest<{ token: string | null; user: AuthUserView }>("POST", "/api/auth/sign-up/email", input);

export const signInWithEmail = (input: { email: string; password: string; callbackURL?: string }) =>
  authRequest<{ token: string | null; redirect?: boolean; url?: string; user: AuthUserView }>(
    "POST",
    "/api/auth/sign-in/email",
    input,
  );

/** Leave the page for Google; resolves only if the server answered without a redirect URL. */
function followRedirect(res: { url?: string; redirect?: boolean }): void {
  if (typeof res.url === "string" && res.url) {
    window.location.assign(res.url);
    return;
  }
  throw new ApiError(500, "google_failed", "google_failed");
}

/** Better Auth 1.7: `POST /sign-in/social` → `{ url, redirect: true }` (PKCE + state cookie set). */
export async function startGoogleSignIn(input: {
  callbackURL: string;
  errorCallbackURL?: string;
  newUserCallbackURL?: string;
}): Promise<void> {
  const res = await authRequest<{ url?: string; redirect?: boolean }>("POST", "/api/auth/sign-in/social", {
    provider: "google",
    disableRedirect: false,
    ...input,
  });
  followRedirect(res);
}

/** Always answers 200 (no account enumeration); the email links to `redirectTo?token=…`. */
export const requestPasswordReset = (input: { email: string; redirectTo: string }) =>
  authRequest<{ status: boolean; message?: string }>("POST", "/api/auth/request-password-reset", input);

export const resetPasswordWithToken = (input: { newPassword: string; token: string }) =>
  authRequest<{ status: boolean }>("POST", "/api/auth/reset-password", input);

export const sendVerificationEmail = (input: { email: string; callbackURL?: string }) =>
  authRequest<{ status: boolean }>("POST", "/api/auth/send-verification-email", input);

/** Without `callbackURL` Better Auth answers JSON (`401 TOKEN_EXPIRED / INVALID_TOKEN` on failure). */
export const verifyEmailWithToken = (input: { token: string }) =>
  authRequest<{ status: boolean; user?: AuthUserView | null }>(
    "GET",
    `/api/auth/verify-email?token=${encodeURIComponent(input.token)}`,
  );

export const changePassword = (input: {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions?: boolean;
}) => authRequest<{ token: string | null; user: AuthUserView }>("POST", "/api/auth/change-password", input);

/** Better Auth 1.7: `POST /link-social` → `{ url, redirect: true }`; navigates to Google. */
export async function linkGoogleAccount(input: { callbackURL: string; errorCallbackURL?: string }): Promise<void> {
  const res = await authRequest<{ url?: string; redirect?: boolean }>("POST", "/api/auth/link-social", {
    provider: "google",
    ...input,
  });
  followRedirect(res);
}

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
  /** Structured provenance from the after-writer legal gate (absent for regex-detected chips). */
  verified?: boolean;
  onDate?: string;
  dataAsOf?: string | null;
  documentState?: string;
  articleState?: string;
  staleData?: boolean;
  successors?: readonly string[];
}

/** Wire shape of `RenderedCitation` from `@nobitax/legal-core` (after-writer gate). */
export interface RenderedCitationWire {
  citationId: string;
  officialText: string;
  verdict: {
    officialRef: string | null;
    article: string | null;
    clause: string | null;
    point: string | null;
    onDate: string;
    documentState: string;
    articleState: string;
    verified: boolean;
    dataAsOf: string | null;
    staleData: boolean;
    successors: readonly string[];
    officialUrl: string | null;
    reason: string;
  };
}

export function normalizeCitation(raw: RenderedCitationWire | ChatCitation): ChatCitation {
  if ("label" in raw) return raw;
  const v = raw.verdict;
  return {
    label: raw.officialText,
    title: v?.officialRef ?? raw.officialText,
    url: v?.officialUrl ?? undefined,
    verified: v?.verified,
    onDate: v?.onDate,
    dataAsOf: v?.dataAsOf,
    documentState: v?.documentState,
    articleState: v?.articleState,
    staleData: v?.staleData,
    successors: v?.successors,
  };
}

export interface InlineActionChipWire {
  id: string;
  kind: "upload" | "navigate" | "offer" | "lookup" | "consent";
  label: string;
  subtitle?: string;
  href?: string;
  tone?: "primary" | "secondary" | "accent";
  payload?: Record<string, string>;
}

/** One server-written result of an app action, or a proposal waiting for the user. */
export interface ChatActionReceipt {
  receiptId: string;
  actionId: string;
  status: string;
  summary: string;
  link?: { label: string; path: string };
  confirmation?: ExpertActionConfirmCardProps["confirmation"];
}

export interface ChatActionPart {
  type: "host";
  kind: "expert.action";
  payload: { receipts: ChatActionReceipt[] };
}

/** Confirm or cancel a proposal. Rejects when the answer was lost, so the card says so. */
export async function decideChatAction(
  confirmationId: string,
  decision: "confirm" | "cancel",
): Promise<ActionConfirmationResult> {
  const { receipt } = await request<{ receipt: ActionConfirmationResult }>(
    "POST",
    "/api/chat/actions",
    { confirmationId, decision },
  );
  return receipt;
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
  paidRemaining?: number;
  scopeKey: string;
  /** Structured citations, normalized from the executor's `RenderedCitation[]`. */
  citations?: ChatCitation[];
  /** Seamless in-bubble action chips (upload, MST lookup, offer, navigate). */
  inlineActions?: InlineActionChipWire[];
  actionPart?: ChatActionPart | null;
  /** Parametric annotated external-app screen walkthrough (phone/desktop frames). */
  visualWalkthrough?: VisualWalkthroughSpec | null;
}

export interface ChatHistoryMessage {
  id: string;
  turnId: string | null;
  role: "user" | "assistant";
  text: string;
  locale: CopyLocale;
  createdAt: string;
  citations?: ChatCitation[];
  inlineActions?: InlineActionChipWire[];
  actionPart?: ChatActionPart | null;
  visualWalkthrough?: VisualWalkthroughSpec | null;
}

export interface ChatHistoryResponse {
  ok: true;
  entityId: string | null;
  scopeKey: string | null;
  messages: ChatHistoryMessage[];
}

export const getChatHistory = async (entityId?: string): Promise<ChatHistoryResponse> => {
  const res = await request<
    Omit<ChatHistoryResponse, "messages"> & {
      messages: Array<
        Omit<ChatHistoryMessage, "citations"> & {
          citations?: Array<RenderedCitationWire | ChatCitation>;
        }
      >;
    }
  >("GET", withEntity("/api/chat", entityId));
  return {
    ...res,
    messages: res.messages.map((m) => ({
      ...m,
      citations: m.citations ? m.citations.map(normalizeCitation) : undefined,
    })),
  };
};

export const sendChat = async (input: { message: string; requestKey: string; locale?: CopyLocale }) => {
  const res = await request<Omit<ChatSuccess, "citations"> & { citations?: (RenderedCitationWire | ChatCitation)[] }>(
    "POST",
    "/api/chat",
    input,
  );
  return { ...res, citations: (res.citations ?? []).map(normalizeCitation) } satisfies ChatSuccess;
};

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

/* ══════════════════════════════════════════════════════════════════════════
 * Phase 3–4 live flows (B3.2 + B4.3): risk, checklist, public lookup,
 * commerce/PayOS and durable deliverables. Response shapes mirror the route
 * handlers under `src/app/api/**` — server-owned types are imported type-only so
 * nothing server-side is bundled into the client.
 * ══════════════════════════════════════════════════════════════════════════ */
export type {
  BlurryFieldItem,
  CompletenessCell,
  EvidenceBlocker,
  RetrievalGuide,
  RiskAuditOutput,
  RiskFinding,
  RiskSnapshotOutput,
  SnapshotFinding,
  ZeroActivityDeclaration,
  PublicBusinessLookupResult,
  SanitizedPublicBusinessRecord,
  CatalogItemView,
  AccountPaidBalance,
  EntitlementRecord,
  PurchaseRecord,
  DeliverableRunRecord,
  StoredArtifactFile,
};

function withEntity(url: string, entityId?: string): string {
  return entityId ? `${url}?entityId=${encodeURIComponent(entityId)}` : url;
}

/* ── risk ── */
export interface RiskSnapshotAnswers {
  businessRevenueYtdAllActivities?: number;
  crossedThresholdOn?: string;
  einvoiceRegistered?: boolean;
  lastReturnDueDate?: string;
  lastReturnFiledDate?: string;
  lastReturnTaxDue?: number;
  incomeSourcesCount?: number;
  casualMonthlyAvg?: number;
  claimsMedicalOrEducation?: boolean;
}

interface RiskEntityHeader {
  ok: true;
  entityId: string;
  entityName: string;
  entityType: EntityType;
  taxYear: number;
}

export interface RiskSnapshotResponse extends RiskEntityHeader {
  free: true;
  messagesDebited: 0;
  statusPill: string;
  snapshot: RiskSnapshotOutput;
  commerceFree: boolean;
}

export const getRiskSnapshot = (entityId?: string) =>
  request<RiskEntityHeader & { snapshot: RiskSnapshotOutput | null; commerceFree: boolean }>(
    "GET",
    withEntity("/api/risk/snapshot", entityId),
  );

export const postRiskSnapshot = (answers: RiskSnapshotAnswers, entityId?: string) =>
  request<RiskSnapshotResponse>("POST", "/api/risk/snapshot", { answers, entityId });

export type RiskAuditResponse =
  | (RiskEntityHeader & { hasAudit: false; evidenceRevision: number; audit: null })
  | (RiskEntityHeader & {
      hasAudit: true;
      runId: string;
      evidenceRevision: number;
      currentEvidenceRevision: number;
      evidenceChangedSince: boolean;
      evidenceSnapshotHash: string;
      createdAt: string;
      audit: RiskAuditOutput;
    });

export const getRiskAudit = (entityId?: string) =>
  request<RiskAuditResponse>("GET", withEntity("/api/risk/audit", entityId));

/* ── evidence checklist ── */
export interface OverduePeriodWire {
  periodKey: string;
  taxYear: number;
  obligation: "hkd_return" | "pit_finalization";
  regime: "ke_khai" | "khoan" | "exempt_notice" | "pit_self_finalization";
  kind: "never_filed" | "filed_understated" | "filed_paid_late";
  originalFiledDate?: string;
  declaredRevenueVnd?: number;
  plannedFilingDate: string;
  plannedPaymentDate: string;
  hasMitigatingCircumstances?: boolean;
  inspectionStatus: "none" | "notice_received" | "decision_announced";
}

export interface FilingProfileView {
  taxpayerName: string;
  taxIdKind?: "personal_id12" | "mst10" | "mst13";
  taxCode: string;
  businessAddress: string;
  taxAuthority: string;
  hkdCategory?:
    | "distribution"
    | "services"
    | "rental_agency"
    | "production"
    | "digital_content"
    | "other";
  sectorLine?: string;
  resident?: boolean;
  bankName?: string;
  bankAccountNumber?: string;
  bankHolderName?: string;
  filingPeriod?: "year" | "Q1" | "Q2" | "Q3" | "Q4";
  signPlace?: string;
  plannedFilingDate?: string;
  plannedPaymentDate?: string;
  phone?: string;
  delayReason?: string;
  overduePeriods?: OverduePeriodWire[];
}

export interface ChecklistView extends RiskEntityHeader {
  evidenceRevision: number;
  evidenceSnapshotHash: string;
  complete: boolean;
  doneCount: number;
  totalCount: number;
  checklistTitle: string;
  cells: CompletenessCell[];
  blockers: EvidenceBlocker[];
  detectedUnmatchedSources: {
    source: string;
    count: number;
    totalAmount: number;
    offerHrTemplate: boolean;
    guideId?: string;
  }[];
  missingSummaryList: string[];
  blurryFields: BlurryFieldItem[];
  zeroDeclarations: ZeroActivityDeclaration[];
  hkdMethod: string | null;
  freelancerClassification: string | null;
  filingProfile?: FilingProfileView | null;
  filingProfileComplete?: boolean;
  guides: RetrievalGuide[];
  hrRequestTemplate: string;
}

export const getChecklist = (entityId?: string) =>
  request<ChecklistView>("GET", withEntity("/api/checklist", entityId));

export type ParseSourceKind =
  | "bank_statement"
  | "misa_sales"
  | "shopee_settlement"
  | "tiktok_settlement"
  | "einvoice_xml"
  | "withholding_certificate"
  | "ocr_photo";

export interface ChecklistActionResult {
  ok: true;
  action: string;
  evidenceRevision: number;
  complete: boolean;
  doneCount: number;
  totalCount: number;
  cells?: CompletenessCell[];
  blockers?: EvidenceBlocker[];
}

export interface ParseUploadedDocResult extends ChecklistActionResult {
  documentId: string;
  evidenceSnapshotHash: string;
  invalidatedZeroDeclarations: ZeroActivityDeclaration[];
  parseDetails: Record<string, unknown>;
}

export const parseUploadedDoc = (input: {
  entityId?: string;
  documentId?: string;
  sourceKind: ParseSourceKind;
  periods?: string[];
  payerKey?: string;
  csvText?: string;
  xmlText?: string;
  rawOcrText?: string;
}) =>
  request<ParseUploadedDocResult>("POST", "/api/checklist", {
    action: "parse_uploaded_doc",
    ...input,
  });

export const confirmBlurryField = (input: {
  entityId: string;
  expectedEvidenceRevision: number;
  fieldId: string;
  confirmedValue: number;
}) =>
  request<ChecklistActionResult>("POST", "/api/checklist", {
    action: "confirm_blurry_field",
    ...input,
  });

export const markZeroActivity = (input: {
  entityId: string;
  expectedEvidenceRevision: number;
  source: string;
  period: string;
}) =>
  request<ChecklistActionResult>("POST", "/api/checklist", {
    action: "mark_zero_activity",
    ...input,
  });

/** Records a user-confirmed public-lookup fact (e.g. the supplier MST) on the entity. */
export const recordDeclaredFact = (input: {
  entityId?: string;
  fact: string;
  value: string;
  source: "user_declared" | "public_lookup";
}) =>
  request<ChecklistActionResult>("POST", "/api/checklist", {
    action: "set_classification",
    entityId: input.entityId,
    declaredFact: { fact: input.fact, value: input.value, source: input.source },
  });

export const saveFilingProfile = (input: FilingProfileView & { entityId?: string }) =>
  request<{ ok: true; filingProfile: FilingProfileView; filingProfileComplete: boolean }>(
    "POST",
    "/api/checklist",
    { action: "set_filing_profile", ...input },
  );

/* ── public business / MST lookup ── */
export interface BusinessLookupResponse {
  ok: true;
  statusPill: string;
  featureEnabled: boolean;
  lockedCopy: {
    cardTitle: string;
    fields: { legalName: string; taxCode: string; operatingStatus: string; managingTaxAuthority: string };
    statusLabels: Record<"active" | "inactive" | "abandoned_address", string>;
    inactiveWarning: string;
    abandonedAddressWarning: string;
    confirmButton: string;
    rejectButton: string;
  };
  result: PublicBusinessLookupResult;
}

export const lookupBusiness = (query: string) =>
  request<BusinessLookupResponse>("POST", "/api/lookup/business", { action: "lookup_mst", query });

/* ── commerce ── */
export type ProductSku =
  | "risk_audit"
  | "filing_pack"
  | "tax_rescue"
  | "msg_pack_unlock_mini"
  | "msg_pack_s"
  | "monthly_pass";

export type CatalogView = { ok: true } & CatalogResponseView;

export const getCatalog = (entityId?: string) =>
  request<CatalogView>("GET", withEntity("/api/commerce/catalog", entityId));

export interface CheckoutResponse {
  ok: true;
  replayed: boolean;
  purchase: PurchaseRecord;
  /** True only when the server runs with `NOBITAX_DEV_PAYOS_MOCK=1`. */
  devMockEnabled: boolean;
  /** `live` = real `@payos/node` payment link; `mock` = local dev QR. */
  payosMode?: "live" | "mock";
  /** Receiving bank short name resolved from `purchase.payosBin`, when known. */
  payosBankName?: string | null;
}

export const createCheckout = (input: { sku: ProductSku; entityId?: string; idempotencyKey?: string }) =>
  request<CheckoutResponse>("POST", "/api/commerce/checkout", input);

export interface PaymentConfirmation {
  ok: true;
  purchase: PurchaseRecord;
  entitlement: EntitlementRecord | null;
  bonusMessagesGranted: number;
  paidBalance: AccountPaidBalance;
  deliverableRunId: string | null;
  heldForEvidence: boolean;
  replayed: boolean;
}

export const devConfirmPayment = (purchaseId: string) =>
  request<PaymentConfirmation>("POST", "/api/commerce/dev-confirm", { purchaseId });

export type ClaimPaymentResult =
  | ({ status: "paid" } & PaymentConfirmation)
  | { ok: true; status: "pending" | "expired"; message: string };

/**
 * "Tôi đã chuyển khoản": asks the server to check PayOS live for this purchase. Throws
 * `ApiError` (`503 payos_unreachable` carries a Vietnamese `message`) when PayOS can't be reached.
 */
export const claimPurchasePayment = (purchaseId: string) =>
  request<ClaimPaymentResult>("POST", "/api/commerce/claim", { purchaseId });

/** Poll the owned purchase in our ledger without calling PayOS. */
export const pollPurchasePayment = (purchaseId: string) =>
  request<({ status: "paid" } & PaymentConfirmation) | { status: "pending" | "expired" | "refunded" }>(
    "POST", "/api/commerce/claim", { purchaseId, localOnly: true },
  );

/* ── deliverables ── */
export const listDeliverables = (entityId?: string) =>
  request<{ ok: true; runs: DeliverableRunRecord[]; entitlements: EntitlementRecord[] }>(
    "GET",
    withEntity("/api/deliverables", entityId),
  );

export interface DeliverableDetail {
  ok: true;
  run: DeliverableRunRecord;
  evidenceChangedSince: boolean;
  stageLabels: Record<"prepare" | "interpret" | "render" | "publish", string>;
  preExportModal: { title: string; checkboxLabel: string; ctaLabel: string };
}

export const getDeliverable = (id: string) =>
  request<DeliverableDetail>("GET", `/api/deliverables/${encodeURIComponent(id)}`);

export const resumeHeldDeliverable = (purchaseId: string) =>
  request<{ ok: true; entitlement: EntitlementRecord; deliverableRunId: string | null }>(
    "POST",
    "/api/deliverables",
    { action: "resume_held", purchaseId },
  );

/**
 * POST the pre-export confirmation and receive the artifact bytes. The server refuses with
 * `422 pre_export_confirmation_required` unless `confirmedDraftDisclaimer === true`.
 */
export async function downloadDeliverableArtifact(
  id: string,
  input: { filename: string; kind?: string; confirmedDraftDisclaimer: boolean },
): Promise<{ blob: Blob; filename: string; receiptId: string | null }> {
  let response: Response;
  try {
    response = await fetch(`/api/deliverables/${encodeURIComponent(id)}/download`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch (error) {
    throw new ApiError(0, "network_error", error instanceof Error ? error.message : "Network error");
  }
  if (!response.ok) {
    let json: Record<string, unknown> = {};
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      json = {};
    }
    const code = typeof json.error === "string" ? json.error : `http_${response.status}`;
    throw new ApiError(response.status, code, typeof json.message === "string" ? json.message : code, json);
  }
  const blob = await response.blob();
  return {
    blob,
    filename: input.filename,
    receiptId: response.headers.get("X-Nobitax-PreExport-Receipt"),
  };
}

/** Save a Blob through a temporary object URL (no third-party download helpers). */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
