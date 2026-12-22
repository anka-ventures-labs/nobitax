import type { PendingActionRepository } from "./pending-actions";
import type { CopyLocale } from "@/lib/copy/nobi-copy";
import type {
  ConsentReceipt,
  WithdrawalEffect,
} from "@anka-ventures/expert-consent";

export type AccountStatus = "active" | "erased";
export type SessionSurface = "web" | "atum_panel" | "atum_reader";
export type TurnSurface = "web" | "atum_specialist" | "atum_bot";
export type EntityType = "salaried" | "freelancer" | "hkd" | "rental" | "sme";
export type RetentionPolicy = "after_download" | "30_days" | "90_days";
export type PrivacyRequestType = "export" | "erasure" | "access" | "correction";
export type PrivacyRequestStatus =
  | "requested"
  | "verified"
  | "processing"
  | "completed"
  | "exception";

export type BaselinePurpose = "core" | "adult" | "memory" | "deadline_alerts";
export type ScopedDocumentPurpose = "sensitive_doc_processing";
export type AnyConsentPurpose = BaselinePurpose | ScopedDocumentPurpose;

export interface AccountRecord {
  id: string;
  email: string | null;
  displayName: string;
  status: AccountStatus;
  erasedAt: string | null;
  authUserId?: string | null;
  emailVerifiedAt?: string | null;
  authProviders?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord {
  id: string;
  tokenHash: string;
  accountId: string;
  surface: SessionSurface;
  commerceFree: boolean;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface AtumAccountLinkRecord {
  id: string;
  accountId: string;
  atumMemberId: string;
  status: "pending" | "active" | "withdrawn";
  linkEpoch: number;
  bindingRevision: number;
  acknowledgedAt: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AtumLinkClaimRecord {
  id: string;
  claimToken: string;
  atumMemberId: string;
  accountId: string | null;
  localAccountConfirmed: boolean;
  lifecycleAcknowledged: boolean;
  status: "issued" | "authorized" | "redeemed" | "cancelled" | "expired";
  expiresAt: string;
  redeemedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AtumLinkEventRecord {
  seq: number;
  eventId: string;
  atumMemberId: string;
  accountId: string | null;
  eventType: string;
  linkEpoch: number;
  bindingRevision: number;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface AtumBotBindingRecord {
  botPersonId: number;
  accountId: string;
  bindingRevision: number;
  platformBindingRevision?: number;
  chipRevision: number;
  status: "active" | "withdrawn";
  updatedAt: string;
}

export interface AtumSpecialistSubjectRecord {
  specialistSubject: string;
  accountId: string;
  linkEpoch: number;
  status: "active" | "withdrawn";
  updatedAt: string;
}

export interface StoredConsentNotice {
  id: string;
  registryKind: "baseline" | "scoped_document";
  noticeVersion: string;
  locale: CopyLocale;
  digest: string;
  payloadJson: string;
  createdAt: string;
}

export interface StoredConsentReceipt<P extends AnyConsentPurpose = AnyConsentPurpose>
  extends ConsentReceipt<P> {
  ledgerSeq: number;
  registryKind: "baseline" | "scoped_document";
  locale: CopyLocale;
}

export interface ConsentEpochRecord {
  accountId: string;
  purpose: AnyConsentPurpose;
  epoch: number;
  currentAction: "grant" | "withdraw";
  currentReceiptId: string;
  updatedAt: string;
}

export interface ConsentIntentRecord {
  id: string;
  accountId: string;
  receiptId: string;
  purpose: AnyConsentPurpose;
  effect: WithdrawalEffect;
  status: "queued" | "applied";
  createdAt: string;
  appliedAt: string | null;
}

export interface TermsAcceptanceRecord {
  id: string;
  accountId: string;
  termsVersion: string;
  locale: CopyLocale;
  surface: string;
  evidenceReference: string;
  acceptedAt: string;
}

export interface MemoryNoteRecord {
  id: string;
  accountId: string;
  slot: "taxpayer_type" | "tax_years" | "software_stack";
  content: string;
  provenance: Record<string, unknown>;
  invalidAt: string | null;
  replacedBy: string | null;
  createdAt: string;
}

export interface TaxPersonRecord {
  taxpayerKey: string;
  accountId: string;
  relationship: "self";
  displayLabel: string;
  createdAt: string;
}

export interface TaxEntityRecord {
  id: string;
  accountId: string;
  taxpayerKey: string;
  entityType: EntityType;
  customName: string;
  softwareStack: string[];
  urgentGoal: string | null;
  taxYear: number;
  entityRevision: number;
  evidenceRevision: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EntityScopeKeyParts {
  accountId: string;
  taxpayerKey: string;
  entityId: string;
  taxPeriod: string;
  revision: number;
}

export function formatScopeKey(parts: EntityScopeKeyParts): string {
  return `${parts.accountId}:${parts.taxpayerKey}:${parts.entityId}:${parts.taxPeriod}:r${parts.revision}`;
}

export interface ConversationContextRecord {
  scopeKey: string;
  accountId: string;
  taxpayerKey: string;
  entityId: string;
  taxPeriod: string;
  revision: number;
  contextEpoch: number;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface VaultDocumentRecord {
  id: string;
  accountId: string;
  taxpayerKey: string;
  entityId: string;
  taxPeriod: string;
  evidenceRevision: number;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string | null;
  status:
    | "pending_upload"
    | "uploaded"
    | "parsing"
    | "parsed"
    | "refused"
    | "purged";
  consentReceiptId: string;
  extractedTextPresent: boolean;
  frozenInReport: boolean;
  purgeAfter: string | null;
  purgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChecklistItemRecord {
  id: string;
  accountId: string;
  taxpayerKey: string;
  entityId: string;
  taxPeriod: string;
  sku: string;
  obligation: string;
  sourceKey: string;
  periodKey: string;
  state:
    | "matched"
    | "missing_period"
    | "unmatched_source"
    | "needs_confirmation"
    | "zero_declared";
  zeroEligible: boolean;
  detail: string;
  guideId: string | null;
  evidenceRevision: number;
  confirmedValue: Record<string, unknown> | null;
  updatedAt: string;
}

export interface TurnRecord {
  id: string;
  requestKey: string;
  accountId: string;
  surface: TurnSurface;
  scopeKey: string;
  taxpayerKey: string;
  entityId: string;
  taxPeriod: string;
  entityRevision: number;
  inputFingerprint: string;
  status: "claimed" | "completed" | "fallback" | "failed";
  outcome: "pass" | "repaired" | "fallback" | null;
  canonicalMessageId: string | null;
  canonicalReplyText: string | null;
  canonicalCards: unknown[];
  versionSetId: string;
  linkEpoch: number;
  bindingRevision: number;
  consentEpoch: number;
  adultConsentEpoch?: number;
  debitId: string | null;
  receiptCompleted: boolean;
  createdAt: string;
  completedAt: string | null;
}

export interface TurnMessageRecord {
  id: string;
  turnId: string | null;
  scopeKey: string;
  accountId: string;
  entityId: string;
  role: "user" | "assistant";
  content: string;
  locale: CopyLocale;
  createdAt: string;
}

export interface StarterReservationRecord {
  id: string;
  accountId: string;
  surface: TurnSurface;
  turnId: string;
  requestKey: string;
  status: "reserved" | "committed" | "released";
  createdAt: string;
  settledAt: string | null;
}

export interface OutboxDeliveryRecord {
  id: string;
  turnId: string;
  accountId: string;
  surface: TurnSurface;
  targetChatId: number | null;
  linkEpoch: number;
  bindingRevision: number;
  consentEpoch: number;
  adultConsentEpoch?: number;
  payload: Record<string, unknown>;
  status: "pending" | "sending" | "delivered" | "blocked_stale_epoch" | "cancelled";
  attempts: number;
  createdAt: string;
  updatedAt?: string;
  deliveredAt: string | null;
}

export interface ActiveVersionRecord {
  versionSetId: string;
  riskCatalogVersion: string;
  copyPackSha256: string;
  legalDataAsOf: string;
  promotedAt: string;
}

export interface PrivacyRequestRecord {
  id: string;
  accountId: string;
  requestType: PrivacyRequestType;
  status: PrivacyRequestStatus;
  surface: string;
  verifiedSessionRef: string | null;
  receivedAt: string;
  respondDueAt: string;
  completeDueAt: string;
  requiresThirdPartySweep: boolean;
  extensionReason: string | null;
  exceptionReason: string | null;
  completionProof: Record<string, unknown> | null;
  storageSweepRemaining: number;
  createdAt: string;
  updatedAt: string;
}

export interface ErasureTombstoneRecord {
  accountId: string;
  requestId: string;
  erasedAt: string;
  consentExistenceDigest: string;
  completionProof: Record<string, unknown>;
}

export interface AuditLogRecord {
  id: string;
  accountId: string | null;
  eventType: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface DeclaredFactWrite {
  accountId: string;
  entityId: string;
  fact: string;
  next: Record<string, unknown>;
  expected?: {
    entityRevision: number;
    evidenceRevision: number;
    taxYear: number;
    /** The stored fact this write replaces. Null: it must not exist yet. */
    prior: Record<string, unknown> | null;
  };
}

export interface NobitaxRepository {
  /** Single-use `confirm_first` proposals. Server-owned. */
  readonly pendingActions: PendingActionRepository;
  readonly backend: "memory" | "postgres";
  ping(): Promise<boolean>;

  // Account serialization boundary (for consent, turns, entity switches, erasure)
  withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T>;

  // Accounts & Sessions
  findAccountById(id: string): Promise<AccountRecord | null>;
  findAccountByEmail(email: string): Promise<AccountRecord | null>;
  findAccountByAuthUserId(authUserId: string): Promise<AccountRecord | null>;
  createAccount(input: {
    id: string;
    email: string | null;
    displayName: string;
    authUserId?: string | null;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord>;
  bindAuthUserToAccount(input: {
    accountId: string;
    authUserId: string;
    displayName?: string;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord | null>;
  updateAccountAuthMetadata(input: {
    accountId: string;
    displayName?: string;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord | null>;
  createSession(session: SessionRecord): Promise<SessionRecord>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  revokeSession(tokenHash: string): Promise<void>;
  revokeAllAccountSessions(accountId: string): Promise<void>;

  // Atum Account Link & Separate Surface Bindings
  findActiveAtumLinkByMember(
    atumMemberId: string,
  ): Promise<AtumAccountLinkRecord | null>;
  findActiveAtumLinkByAccount(
    accountId: string,
  ): Promise<AtumAccountLinkRecord | null>;
  getLatestAtumLinkEpoch(accountId: string): Promise<{
    linkEpoch: number;
    bindingRevision: number;
  }>;
  upsertAtumLink(link: AtumAccountLinkRecord): Promise<AtumAccountLinkRecord>;
  withdrawAtumLink(
    accountId: string,
    atumMemberId?: string,
  ): Promise<AtumAccountLinkRecord | null>;
  createAtumLinkClaim(
    claim: AtumLinkClaimRecord,
  ): Promise<AtumLinkClaimRecord>;
  findAtumLinkClaimByToken(
    claimToken: string,
  ): Promise<AtumLinkClaimRecord | null>;
  updateAtumLinkClaim(
    claim: AtumLinkClaimRecord,
  ): Promise<AtumLinkClaimRecord>;
  appendAtumLinkEvent(
    event: Omit<AtumLinkEventRecord, "seq">,
  ): Promise<AtumLinkEventRecord>;
  claimAtumLinkEvent(
    event: Omit<AtumLinkEventRecord, "seq">,
  ): Promise<{ claimed: boolean; event: AtumLinkEventRecord }>;
  findAtumLinkEventByEventId(
    eventId: string,
  ): Promise<AtumLinkEventRecord | null>;
  listAtumLinkEvents(atumMemberId: string): Promise<AtumLinkEventRecord[]>;

  upsertBotBinding(binding: AtumBotBindingRecord): Promise<AtumBotBindingRecord>;
  findBotBinding(botPersonId: number): Promise<AtumBotBindingRecord | null>;
  findBotBindingByAccount(
    accountId: string,
  ): Promise<AtumBotBindingRecord | null>;
  upsertSpecialistSubject(
    subject: AtumSpecialistSubjectRecord,
  ): Promise<AtumSpecialistSubjectRecord>;
  findSpecialistSubject(
    specialistSubject: string,
  ): Promise<AtumSpecialistSubjectRecord | null>;

  // Consent & Terms & Memory Fence
  saveConsentNotice(notice: StoredConsentNotice): Promise<StoredConsentNotice>;
  findConsentReceiptById(
    appId: string,
    accountId: string,
    id: string,
  ): Promise<StoredConsentReceipt | null>;
  listLatestConsentReceipts(
    appId: string,
    accountId: string,
    purposes: readonly AnyConsentPurpose[],
  ): Promise<Map<AnyConsentPurpose, StoredConsentReceipt>>;
  listAllConsentReceipts(accountId: string): Promise<StoredConsentReceipt[]>;
  appendConsentReceipt(input: {
    receipt: Omit<StoredConsentReceipt, "ledgerSeq">;
    effects: readonly WithdrawalEffect[];
  }): Promise<{
    receipt: StoredConsentReceipt;
    epoch: ConsentEpochRecord;
    intents: ConsentIntentRecord[];
  }>;
  getConsentEpoch(
    accountId: string,
    purpose: AnyConsentPurpose,
  ): Promise<ConsentEpochRecord | null>;
  listConsentIntents(accountId: string): Promise<ConsentIntentRecord[]>;
  recordTermsAcceptance(
    record: TermsAcceptanceRecord,
  ): Promise<TermsAcceptanceRecord>;
  listTermsAcceptances(accountId: string): Promise<TermsAcceptanceRecord[]>;
  insertMemoryNote(
    note: MemoryNoteRecord,
    options?: {
      expectedCoreReceiptId?: string;
      expectedAdultReceiptId?: string;
      expectedMemoryReceiptId?: string;
    },
  ): Promise<MemoryNoteRecord>;
  listMemoryNotes(accountId: string): Promise<MemoryNoteRecord[]>;

  // Self-Only Entity Vault & Scope Contexts
  ensureSelfTaxPerson(
    accountId: string,
    displayLabel: string,
  ): Promise<TaxPersonRecord>;
  createTaxPersonRaw(input: {
    taxpayerKey: string;
    accountId: string;
    relationship: string;
    displayLabel: string;
  }): Promise<TaxPersonRecord>;
  listTaxPersons(accountId: string): Promise<TaxPersonRecord[]>;
  createTaxEntity(entity: TaxEntityRecord): Promise<TaxEntityRecord>;
  listTaxEntities(accountId: string): Promise<TaxEntityRecord[]>;
  findTaxEntityById(
    accountId: string,
    entityId: string,
  ): Promise<TaxEntityRecord | null>;
  getActiveTaxEntity(accountId: string): Promise<TaxEntityRecord | null>;
  activateTaxEntity(
    accountId: string,
    entityId: string,
  ): Promise<{ entity: TaxEntityRecord; context: ConversationContextRecord }>;
  bumpEntityEvidenceRevision(
    accountId: string,
    entityId: string,
  ): Promise<TaxEntityRecord>;
  /** Durable declared facts by fact id, or null when the account has no such entity. */
  getDeclaredFacts(
    accountId: string,
    entityId: string,
  ): Promise<Record<string, unknown> | null>;
  /**
   * Write one fact only if the entity still matches `expected`. False means a
   * missing entity, a changed scope or a concurrent edit: nothing was written.
   */
  compareAndSetDeclaredFact(input: DeclaredFactWrite): Promise<boolean>;
  getOrCreateActiveContext(
    entity: TaxEntityRecord,
  ): Promise<ConversationContextRecord>;

  // Vault Documents & Checklist & Retention
  createVaultDocument(doc: VaultDocumentRecord): Promise<VaultDocumentRecord>;
  findVaultDocumentInScope(
    scope: EntityScopeKeyParts,
    documentId: string,
  ): Promise<VaultDocumentRecord | null>;
  listVaultDocuments(
    accountId: string,
    entityId?: string,
  ): Promise<VaultDocumentRecord[]>;
  updateVaultDocument(doc: VaultDocumentRecord): Promise<VaultDocumentRecord>;
  upsertChecklistItem(item: ChecklistItemRecord): Promise<ChecklistItemRecord>;
  findChecklistItemInScope(
    scope: EntityScopeKeyParts,
    itemId: string,
  ): Promise<ChecklistItemRecord | null>;
  listChecklistItems(
    accountId: string,
    entityId: string,
  ): Promise<ChecklistItemRecord[]>;
  getRetentionPolicy(accountId: string): Promise<RetentionPolicy>;
  setRetentionPolicy(
    accountId: string,
    policy: RetentionPolicy,
  ): Promise<RetentionPolicy>;

  // Turns, Messages, Starter Reservations, Outbox, Versions
  getActiveVersion(): Promise<ActiveVersionRecord>;
  findTurnByRequestKey(
    accountId: string,
    surface: TurnSurface,
    requestKey: string,
  ): Promise<TurnRecord | null>;
  findTurnById(turnId: string): Promise<TurnRecord | null>;
  listTurnsByIds(accountId: string, turnIds: readonly string[]): Promise<TurnRecord[]>;
  createTurn(turn: TurnRecord): Promise<TurnRecord>;
  updateTurn(turn: TurnRecord): Promise<TurnRecord>;
  appendTurnMessage(msg: TurnMessageRecord): Promise<TurnMessageRecord>;
  listTurnMessagesByScope(scopeKey: string): Promise<TurnMessageRecord[]>;
  listAllAccountTurnMessages(accountId: string): Promise<TurnMessageRecord[]>;

  countActiveStarterReservations(accountId: string): Promise<number>;
  reserveStarterTurn(input: {
    id: string;
    accountId: string;
    surface: TurnSurface;
    turnId: string;
    requestKey: string;
    maxStarterMessages: number;
  }): Promise<
    | { ok: true; reservation: StarterReservationRecord; usedCount: number }
    | { ok: false; reason: "starter_exhausted"; usedCount: number }
  >;
  settleStarterReservation(
    accountId: string,
    surface: TurnSurface,
    requestKey: string,
    status: "committed" | "released",
  ): Promise<StarterReservationRecord | null>;
  listStarterReservations(accountId: string): Promise<StarterReservationRecord[]>;

  enqueueOutboxDelivery(
    delivery: OutboxDeliveryRecord,
  ): Promise<OutboxDeliveryRecord>;
  updateOutboxDelivery(
    delivery: OutboxDeliveryRecord,
  ): Promise<OutboxDeliveryRecord>;
  findOutboxDeliveryByTurnId(
    turnId: string,
  ): Promise<OutboxDeliveryRecord | null>;
  listOutboxDeliveries(accountId: string): Promise<OutboxDeliveryRecord[]>;

  // Pre-consent dedup
  recordPreconsentDedup(
    dedupKey: string,
    surface: string,
    externalActorId: string,
  ): Promise<boolean>;

  // Privacy Rights, Raw Purge, Full Erasure & Tombstones
  createPrivacyRequest(
    req: PrivacyRequestRecord,
  ): Promise<PrivacyRequestRecord>;
  findPrivacyRequestById(
    accountId: string,
    requestId: string,
  ): Promise<PrivacyRequestRecord | null>;
  findPrivacyRequestByIdOnly(
    requestId: string,
  ): Promise<PrivacyRequestRecord | null>;
  listPrivacyRequests(accountId: string): Promise<PrivacyRequestRecord[]>;
  updatePrivacyRequest(
    req: PrivacyRequestRecord,
  ): Promise<PrivacyRequestRecord>;
  purgeRawVaultDocuments(accountId: string): Promise<{
    purgedDocumentIds: string[];
    purgedStorageKeys: string[];
    retainedFrozenCount: number;
  }>;
  recordErasureTombstone(
    tombstone: ErasureTombstoneRecord,
  ): Promise<ErasureTombstoneRecord>;
  findErasureTombstone(accountId: string): Promise<ErasureTombstoneRecord | null>;
  listErasureTombstones(): Promise<ErasureTombstoneRecord[]>;
  eraseAccountData(accountId: string): Promise<{
    purgedStorageKeys: string[];
  }>;
  replayErasureTombstones(): Promise<{ replayedAccountIds: string[] }>;

  // Audit
  appendAuditLog(
    entry: Omit<AuditLogRecord, "id" | "createdAt">,
  ): Promise<AuditLogRecord>;
  listAuditLogs(accountId?: string): Promise<AuditLogRecord[]>;
}
