import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  NOBI_COPY_PACK_SHA256,
  RISK_CATALOG_VERSION,
} from "@/lib/copy/nobi-copy";
import { MemoryPendingActions } from "./pending-actions";
import {
  formatScopeKey,
  type AccountRecord,
  type ActiveVersionRecord,
  type AnyConsentPurpose,
  type AtumAccountLinkRecord,
  type AtumBotBindingRecord,
  type AtumLinkClaimRecord,
  type AtumLinkEventRecord,
  type AtumSpecialistSubjectRecord,
  type AuditLogRecord,
  type ChecklistItemRecord,
  type ConsentEpochRecord,
  type ConsentIntentRecord,
  type ConversationContextRecord,
  type DeclaredFactWrite,
  type EntityScopeKeyParts,
  type ErasureTombstoneRecord,
  type MemoryNoteRecord,
  type NobitaxRepository,
  type OutboxDeliveryRecord,
  type PrivacyRequestRecord,
  type RetentionPolicy,
  type SessionRecord,
  type StarterReservationRecord,
  type StoredConsentNotice,
  type StoredConsentReceipt,
  type TaxEntityRecord,
  type TaxPersonRecord,
  type TermsAcceptanceRecord,
  type TurnMessageRecord,
  type TurnRecord,
  type TurnSurface,
  type VaultDocumentRecord,
} from "./types";
import type { WithdrawalEffect } from "@anka-ventures/expert-consent";

export class ConsentFenceError extends Error {
  readonly code = "MP001";
  constructor(message = "Memory write blocked by consent fence (MP001)") {
    super(message);
    this.name = "ConsentFenceError";
  }
}

export class CheckConstraintError extends Error {
  readonly code = "23514";
  constructor(message: string) {
    super(message);
    this.name = "CheckConstraintError";
  }
}

export class UniqueConstraintError extends Error {
  readonly code = "23505";
  constructor(message: string) {
    super(message);
    this.name = "UniqueConstraintError";
  }
}

function cloneAccount(acc: AccountRecord): AccountRecord {
  return {
    ...acc,
    authUserId: acc.authUserId ?? null,
    emailVerifiedAt: acc.emailVerifiedAt ?? null,
    authProviders: [...(acc.authProviders ?? [])],
  };
}

export class MemoryNobitaxRepository implements NobitaxRepository {
  readonly backend = "memory" as const;
  readonly pendingActions = new MemoryPendingActions(this);

  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly heldAccountLocks = new AsyncLocalStorage<Set<string>>();
  private readonly accounts = new Map<string, AccountRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly atumLinks = new Map<string, AtumAccountLinkRecord>();
  private readonly atumClaims = new Map<string, AtumLinkClaimRecord>();
  private readonly atumEvents: AtumLinkEventRecord[] = [];
  private readonly botBindings = new Map<number, AtumBotBindingRecord>();
  private readonly specialistSubjects = new Map<
    string,
    AtumSpecialistSubjectRecord
  >();
  private readonly consentNotices = new Map<string, StoredConsentNotice>();
  private readonly consentReceipts: StoredConsentReceipt[] = [];
  private readonly consentEpochs = new Map<string, ConsentEpochRecord>();
  private readonly consentIntents: ConsentIntentRecord[] = [];
  private readonly termsAcceptances: TermsAcceptanceRecord[] = [];
  private readonly memoryNotes: MemoryNoteRecord[] = [];
  private readonly taxPersons = new Map<string, TaxPersonRecord>();
  private readonly taxEntities = new Map<string, TaxEntityRecord>();
  private readonly declaredFacts = new Map<string, Record<string, unknown>>();
  private readonly contexts = new Map<string, ConversationContextRecord>();
  private readonly vaultDocuments = new Map<string, VaultDocumentRecord>();
  private readonly checklistItems = new Map<string, ChecklistItemRecord>();
  private readonly retentionSettings = new Map<string, RetentionPolicy>();
  private readonly turns = new Map<string, TurnRecord>();
  private readonly turnMessages: TurnMessageRecord[] = [];
  private readonly starterReservations = new Map<
    string,
    StarterReservationRecord
  >();
  private readonly outboxDeliveries = new Map<string, OutboxDeliveryRecord>();
  private readonly preconsentDedup = new Set<string>();
  private readonly privacyRequests = new Map<string, PrivacyRequestRecord>();
  private readonly erasureTombstones = new Map<string, ErasureTombstoneRecord>();
  private readonly auditLogs: AuditLogRecord[] = [];

  private consentSeq = 0;
  private atumEventSeq = 0;

  private activeVersion: ActiveVersionRecord = {
    versionSetId: "vset_2026_12_seed_01",
    riskCatalogVersion: RISK_CATALOG_VERSION,
    copyPackSha256: NOBI_COPY_PACK_SHA256,
    legalDataAsOf: "2026-12-13",
    promotedAt: new Date().toISOString(),
  };

  async ping(): Promise<boolean> {
    return true;
  }

  async withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const held = this.heldAccountLocks.getStore();
    if (held?.has(accountId)) {
      return await fn();
    }

    const previous = this.locks.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => next);
    this.locks.set(accountId, tail);

    await previous.catch(() => undefined);
    const nextHeld = new Set(held ?? []);
    nextHeld.add(accountId);
    try {
      return await this.heldAccountLocks.run(nextHeld, fn);
    } finally {
      release();
      if (this.locks.get(accountId) === tail) {
        this.locks.delete(accountId);
      }
    }
  }

  async findAccountById(id: string): Promise<AccountRecord | null> {
    const acc = this.accounts.get(id);
    return acc ? cloneAccount(acc) : null;
  }

  async findAccountByEmail(email: string): Promise<AccountRecord | null> {
    const normalized = email.trim().toLowerCase();
    for (const acc of this.accounts.values()) {
      if (acc.email?.toLowerCase() === normalized) return cloneAccount(acc);
    }
    return null;
  }

  async findAccountByAuthUserId(authUserId: string): Promise<AccountRecord | null> {
    for (const acc of this.accounts.values()) {
      if (acc.authUserId === authUserId) return cloneAccount(acc);
    }
    return null;
  }

  async createAccount(input: {
    id: string;
    email: string | null;
    displayName: string;
    authUserId?: string | null;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord> {
    if (this.erasureTombstones.has(input.id)) {
      throw new Error("Account id is tombstoned after erasure");
    }
    const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
    if (normalizedEmail) {
      for (const existing of this.accounts.values()) {
        if (existing.email?.toLowerCase() === normalizedEmail) {
          throw new UniqueConstraintError("Account email already exists");
        }
      }
    }
    if (input.authUserId) {
      for (const existing of this.accounts.values()) {
        if (existing.authUserId === input.authUserId) {
          throw new UniqueConstraintError("Account auth_user_id already exists");
        }
      }
    }
    const now = new Date().toISOString();
    const record: AccountRecord = {
      id: input.id,
      email: normalizedEmail,
      displayName: input.displayName,
      status: "active",
      erasedAt: null,
      authUserId: input.authUserId ?? null,
      emailVerifiedAt: input.emailVerifiedAt ?? null,
      authProviders: [...(input.authProviders ?? [])],
      createdAt: now,
      updatedAt: now,
    };
    this.accounts.set(record.id, record);
    return cloneAccount(record);
  }

  async bindAuthUserToAccount(input: {
    accountId: string;
    authUserId: string;
    displayName?: string;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord | null> {
    const existing = this.accounts.get(input.accountId);
    if (!existing || existing.status !== "active") return null;
    if (existing.authUserId && existing.authUserId !== input.authUserId) {
      return null;
    }
    for (const other of this.accounts.values()) {
      if (other.id !== existing.id && other.authUserId === input.authUserId) {
        throw new UniqueConstraintError("Account auth_user_id already bound");
      }
    }
    existing.authUserId = input.authUserId;
    if (input.displayName && !existing.displayName.trim()) {
      existing.displayName = input.displayName;
    }
    if (input.emailVerifiedAt && !existing.emailVerifiedAt) {
      existing.emailVerifiedAt = input.emailVerifiedAt;
    }
    if (input.authProviders) {
      const merged = new Set([
        ...(existing.authProviders ?? []),
        ...input.authProviders,
      ]);
      existing.authProviders = [...merged].sort();
    }
    existing.updatedAt = new Date().toISOString();
    return cloneAccount(existing);
  }

  async updateAccountAuthMetadata(input: {
    accountId: string;
    displayName?: string;
    emailVerifiedAt?: string | null;
    authProviders?: string[];
  }): Promise<AccountRecord | null> {
    const existing = this.accounts.get(input.accountId);
    if (!existing || existing.status !== "active") return null;
    if (input.displayName !== undefined && input.displayName.trim()) {
      existing.displayName = input.displayName.trim();
    }
    if (input.emailVerifiedAt !== undefined && input.emailVerifiedAt !== null) {
      existing.emailVerifiedAt = existing.emailVerifiedAt ?? input.emailVerifiedAt;
    }
    if (input.authProviders !== undefined) {
      const merged = new Set([
        ...(existing.authProviders ?? []),
        ...input.authProviders,
      ]);
      existing.authProviders = [...merged].sort();
    }
    existing.updatedAt = new Date().toISOString();
    return cloneAccount(existing);
  }

  async createSession(session: SessionRecord): Promise<SessionRecord> {
    this.sessions.set(session.tokenHash, { ...session });
    return { ...session };
  }

  async findSessionByTokenHash(
    tokenHash: string,
  ): Promise<SessionRecord | null> {
    const s = this.sessions.get(tokenHash);
    return s ? { ...s } : null;
  }

  async revokeSession(tokenHash: string): Promise<void> {
    const s = this.sessions.get(tokenHash);
    if (s) {
      s.revokedAt = new Date().toISOString();
    }
  }

  async revokeAllAccountSessions(accountId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const s of this.sessions.values()) {
      if (s.accountId === accountId && !s.revokedAt) {
        s.revokedAt = now;
      }
    }
  }

  async findActiveAtumLinkByMember(
    atumMemberId: string,
  ): Promise<AtumAccountLinkRecord | null> {
    for (const link of this.atumLinks.values()) {
      if (link.atumMemberId === atumMemberId && link.status === "active") {
        return { ...link };
      }
    }
    return null;
  }

  async findActiveAtumLinkByAccount(
    accountId: string,
  ): Promise<AtumAccountLinkRecord | null> {
    for (const link of this.atumLinks.values()) {
      if (link.accountId === accountId && link.status === "active") {
        return { ...link };
      }
    }
    return null;
  }

  async getLatestAtumLinkEpoch(accountId: string): Promise<{
    linkEpoch: number;
    bindingRevision: number;
  }> {
    let linkEpoch = 0;
    let bindingRevision = 0;
    for (const link of this.atumLinks.values()) {
      if (link.accountId === accountId) {
        if (link.linkEpoch > linkEpoch) linkEpoch = link.linkEpoch;
        if (link.bindingRevision > bindingRevision) {
          bindingRevision = link.bindingRevision;
        }
      }
    }
    return { linkEpoch, bindingRevision };
  }

  async upsertAtumLink(
    link: AtumAccountLinkRecord,
  ): Promise<AtumAccountLinkRecord> {
    if (link.status === "active") {
      for (const existing of this.atumLinks.values()) {
        if (
          existing.id !== link.id &&
          existing.status === "active" &&
          (existing.atumMemberId === link.atumMemberId ||
            existing.accountId === link.accountId)
        ) {
          existing.status = "withdrawn";
          existing.withdrawnAt = new Date().toISOString();
          existing.updatedAt = existing.withdrawnAt;
        }
      }
    }
    this.atumLinks.set(link.id, { ...link });
    return { ...link };
  }

  async withdrawAtumLink(
    accountId: string,
    atumMemberId?: string,
  ): Promise<AtumAccountLinkRecord | null> {
    const now = new Date().toISOString();
    let updated: AtumAccountLinkRecord | null = null;
    for (const link of this.atumLinks.values()) {
      const matches =
        link.accountId === accountId &&
        (!atumMemberId || link.atumMemberId === atumMemberId);
      if (matches && link.status === "active") {
        link.status = "withdrawn";
        link.linkEpoch += 1;
        link.bindingRevision += 1;
        link.withdrawnAt = now;
        link.updatedAt = now;
        updated = { ...link };
      }
    }
    for (const b of this.botBindings.values()) {
      if (b.accountId === accountId && b.status === "active") {
        b.status = "withdrawn";
        b.bindingRevision += 1;
        b.updatedAt = now;
      }
    }
    for (const s of this.specialistSubjects.values()) {
      if (s.accountId === accountId && s.status === "active") {
        s.status = "withdrawn";
        s.linkEpoch += 1;
        s.updatedAt = now;
      }
    }
    return updated;
  }

  async createAtumLinkClaim(
    claim: AtumLinkClaimRecord,
  ): Promise<AtumLinkClaimRecord> {
    this.atumClaims.set(claim.claimToken, { ...claim });
    return { ...claim };
  }

  async findAtumLinkClaimByToken(
    claimToken: string,
  ): Promise<AtumLinkClaimRecord | null> {
    const c = this.atumClaims.get(claimToken);
    return c ? { ...c } : null;
  }

  async updateAtumLinkClaim(
    claim: AtumLinkClaimRecord,
  ): Promise<AtumLinkClaimRecord> {
    this.atumClaims.set(claim.claimToken, { ...claim });
    return { ...claim };
  }

  async appendAtumLinkEvent(
    event: Omit<AtumLinkEventRecord, "seq">,
  ): Promise<AtumLinkEventRecord> {
    const res = await this.claimAtumLinkEvent(event);
    return res.event;
  }

  async claimAtumLinkEvent(
    event: Omit<AtumLinkEventRecord, "seq">,
  ): Promise<{ claimed: boolean; event: AtumLinkEventRecord }> {
    const existing = this.atumEvents.find((e) => e.eventId === event.eventId);
    if (existing) return { claimed: false, event: { ...existing } };
    this.atumEventSeq += 1;
    const record: AtumLinkEventRecord = {
      ...event,
      seq: this.atumEventSeq,
    };
    this.atumEvents.push(record);
    return { claimed: true, event: { ...record } };
  }

  async findAtumLinkEventByEventId(
    eventId: string,
  ): Promise<AtumLinkEventRecord | null> {
    const existing = this.atumEvents.find((e) => e.eventId === eventId);
    return existing ? { ...existing } : null;
  }

  async listAtumLinkEvents(
    atumMemberId: string,
  ): Promise<AtumLinkEventRecord[]> {
    return this.atumEvents
      .filter((e) => e.atumMemberId === atumMemberId)
      .map((e) => ({ ...e }));
  }

  async upsertBotBinding(
    binding: AtumBotBindingRecord,
  ): Promise<AtumBotBindingRecord> {
    this.botBindings.set(binding.botPersonId, { ...binding });
    return { ...binding };
  }

  async findBotBinding(
    botPersonId: number,
  ): Promise<AtumBotBindingRecord | null> {
    const b = this.botBindings.get(botPersonId);
    return b ? { ...b } : null;
  }

  async findBotBindingByAccount(
    accountId: string,
  ): Promise<AtumBotBindingRecord | null> {
    let latest: AtumBotBindingRecord | null = null;
    for (const b of this.botBindings.values()) {
      if (b.accountId !== accountId) continue;
      if (
        !latest ||
        b.bindingRevision > latest.bindingRevision ||
        (b.bindingRevision === latest.bindingRevision &&
          b.updatedAt >= latest.updatedAt)
      ) {
        latest = { ...b };
      }
    }
    return latest;
  }

  async upsertSpecialistSubject(
    subject: AtumSpecialistSubjectRecord,
  ): Promise<AtumSpecialistSubjectRecord> {
    this.specialistSubjects.set(subject.specialistSubject, { ...subject });
    return { ...subject };
  }

  async findSpecialistSubject(
    specialistSubject: string,
  ): Promise<AtumSpecialistSubjectRecord | null> {
    const s = this.specialistSubjects.get(specialistSubject);
    return s ? { ...s } : null;
  }

  async saveConsentNotice(
    notice: StoredConsentNotice,
  ): Promise<StoredConsentNotice> {
    const key = `${notice.registryKind}:${notice.noticeVersion}:${notice.locale}:${notice.digest}`;
    const existing = this.consentNotices.get(key);
    if (existing) return { ...existing };
    this.consentNotices.set(key, { ...notice });
    return { ...notice };
  }

  async findConsentReceiptById(
    appId: string,
    accountId: string,
    id: string,
  ): Promise<StoredConsentReceipt | null> {
    const found = this.consentReceipts.find(
      (r) =>
        r.scope.appId === appId &&
        r.scope.accountId === accountId &&
        r.id === id,
    );
    return found ? { ...found } : null;
  }

  async listLatestConsentReceipts(
    appId: string,
    accountId: string,
    purposes: readonly AnyConsentPurpose[],
  ): Promise<Map<AnyConsentPurpose, StoredConsentReceipt>> {
    const wanted = new Set(purposes);
    const result = new Map<AnyConsentPurpose, StoredConsentReceipt>();
    for (const receipt of this.consentReceipts) {
      if (
        receipt.scope.appId === appId &&
        receipt.scope.accountId === accountId &&
        wanted.has(receipt.purpose)
      ) {
        const current = result.get(receipt.purpose);
        if (!current || receipt.ledgerSeq > current.ledgerSeq) {
          result.set(receipt.purpose, { ...receipt });
        }
      }
    }
    return result;
  }

  async listAllConsentReceipts(
    accountId: string,
  ): Promise<StoredConsentReceipt[]> {
    return this.consentReceipts
      .filter((r) => r.scope.accountId === accountId)
      .sort((a, b) => a.ledgerSeq - b.ledgerSeq)
      .map((r) => ({ ...r }));
  }

  async appendConsentReceipt(input: {
    receipt: Omit<StoredConsentReceipt, "ledgerSeq">;
    effects: readonly WithdrawalEffect[];
  }): Promise<{
    receipt: StoredConsentReceipt;
    epoch: ConsentEpochRecord;
    intents: ConsentIntentRecord[];
  }> {
    this.consentSeq += 1;
    const stored: StoredConsentReceipt = {
      ...input.receipt,
      ledgerSeq: this.consentSeq,
    };
    this.consentReceipts.push(stored);

    const epochKey = `${stored.scope.accountId}:${stored.purpose}`;
    const prev = this.consentEpochs.get(epochKey);
    const epoch: ConsentEpochRecord = {
      accountId: stored.scope.accountId,
      purpose: stored.purpose,
      epoch: (prev?.epoch ?? 0) + 1,
      currentAction: stored.action,
      currentReceiptId: stored.id,
      updatedAt: stored.recordedAt,
    };
    this.consentEpochs.set(epochKey, epoch);

    const intents: ConsentIntentRecord[] = [];
    for (const effect of input.effects) {
      const intent: ConsentIntentRecord = {
        id: `ci_${randomUUID()}`,
        accountId: stored.scope.accountId,
        receiptId: stored.id,
        purpose: stored.purpose,
        effect,
        status: "queued",
        createdAt: stored.recordedAt,
        appliedAt: null,
      };
      this.consentIntents.push(intent);
      intents.push({ ...intent });
    }

    return { receipt: { ...stored }, epoch: { ...epoch }, intents };
  }

  async getConsentEpoch(
    accountId: string,
    purpose: AnyConsentPurpose,
  ): Promise<ConsentEpochRecord | null> {
    const found = this.consentEpochs.get(`${accountId}:${purpose}`);
    return found ? { ...found } : null;
  }

  async listConsentIntents(accountId: string): Promise<ConsentIntentRecord[]> {
    return this.consentIntents
      .filter((i) => i.accountId === accountId)
      .map((i) => ({ ...i }));
  }

  async recordTermsAcceptance(
    record: TermsAcceptanceRecord,
  ): Promise<TermsAcceptanceRecord> {
    this.termsAcceptances.push({ ...record });
    return { ...record };
  }

  async listTermsAcceptances(
    accountId: string,
  ): Promise<TermsAcceptanceRecord[]> {
    return this.termsAcceptances
      .filter((t) => t.accountId === accountId)
      .map((t) => ({ ...t }));
  }

  async insertMemoryNote(
    note: MemoryNoteRecord,
    options?: {
      expectedCoreReceiptId?: string;
      expectedAdultReceiptId?: string;
      expectedMemoryReceiptId?: string;
    },
  ): Promise<MemoryNoteRecord> {
    return this.withAccountLock(note.accountId, async () => {
      const core = this.consentEpochs.get(`${note.accountId}:core`);
      const adult = this.consentEpochs.get(`${note.accountId}:adult`);
      const memory = this.consentEpochs.get(`${note.accountId}:memory`);
      if (
        core?.currentAction !== "grant" ||
        adult?.currentAction !== "grant" ||
        memory?.currentAction !== "grant"
      ) {
        throw new ConsentFenceError();
      }
      if (
        (options?.expectedCoreReceiptId &&
          core.currentReceiptId !== options.expectedCoreReceiptId) ||
        (options?.expectedAdultReceiptId &&
          adult.currentReceiptId !== options.expectedAdultReceiptId) ||
        (options?.expectedMemoryReceiptId &&
          memory.currentReceiptId !== options.expectedMemoryReceiptId)
      ) {
        throw new ConsentFenceError(
          "Memory write blocked by stale consent checkpoint (MP001)",
        );
      }
      this.memoryNotes.push({ ...note });
      return { ...note };
    });
  }

  async listMemoryNotes(accountId: string): Promise<MemoryNoteRecord[]> {
    return this.memoryNotes
      .filter((n) => n.accountId === accountId)
      .map((n) => ({ ...n }));
  }

  async ensureSelfTaxPerson(
    accountId: string,
    displayLabel: string,
  ): Promise<TaxPersonRecord> {
    for (const p of this.taxPersons.values()) {
      if (p.accountId === accountId && p.relationship === "self") {
        return { ...p };
      }
    }
    const person: TaxPersonRecord = {
      taxpayerKey: `tp_${accountId}_self`,
      accountId,
      relationship: "self",
      displayLabel,
      createdAt: new Date().toISOString(),
    };
    this.taxPersons.set(person.taxpayerKey, person);
    return { ...person };
  }

  async createTaxPersonRaw(input: {
    taxpayerKey: string;
    accountId: string;
    relationship: string;
    displayLabel: string;
  }): Promise<TaxPersonRecord> {
    if (input.relationship !== "self") {
      throw new CheckConstraintError(
        `v1 self-only vault constraint violated: relationship="${input.relationship}" is not allowed (only "self")`,
      );
    }
    const person: TaxPersonRecord = {
      taxpayerKey: input.taxpayerKey,
      accountId: input.accountId,
      relationship: "self",
      displayLabel: input.displayLabel,
      createdAt: new Date().toISOString(),
    };
    this.taxPersons.set(person.taxpayerKey, person);
    return { ...person };
  }

  async listTaxPersons(accountId: string): Promise<TaxPersonRecord[]> {
    return [...this.taxPersons.values()]
      .filter((p) => p.accountId === accountId)
      .map((p) => ({ ...p }));
  }

  async createTaxEntity(entity: TaxEntityRecord): Promise<TaxEntityRecord> {
    if (entity.isActive) {
      for (const e of this.taxEntities.values()) {
        if (e.accountId === entity.accountId && e.isActive) {
          e.isActive = false;
        }
      }
    }
    this.taxEntities.set(entity.id, {
      ...entity,
      softwareStack: [...entity.softwareStack],
    });
    return { ...entity, softwareStack: [...entity.softwareStack] };
  }

  async listTaxEntities(accountId: string): Promise<TaxEntityRecord[]> {
    return [...this.taxEntities.values()]
      .filter((e) => e.accountId === accountId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((e) => ({ ...e, softwareStack: [...e.softwareStack] }));
  }

  async findTaxEntityById(
    accountId: string,
    entityId: string,
  ): Promise<TaxEntityRecord | null> {
    const e = this.taxEntities.get(entityId);
    if (!e || e.accountId !== accountId) return null;
    return { ...e, softwareStack: [...e.softwareStack] };
  }

  async getActiveTaxEntity(accountId: string): Promise<TaxEntityRecord | null> {
    for (const e of this.taxEntities.values()) {
      if (e.accountId === accountId && e.isActive) {
        return { ...e, softwareStack: [...e.softwareStack] };
      }
    }
    return null;
  }

  async activateTaxEntity(
    accountId: string,
    entityId: string,
  ): Promise<{ entity: TaxEntityRecord; context: ConversationContextRecord }> {
    const target = this.taxEntities.get(entityId);
    if (!target || target.accountId !== accountId) {
      throw new Error("Entity not found");
    }
    const now = new Date().toISOString();
    for (const e of this.taxEntities.values()) {
      if (e.accountId === accountId) {
        e.isActive = e.id === entityId;
        if (e.id === entityId) {
          // Bump entity_revision so switching always opens a fresh conversation context (I1.1-7)
          e.entityRevision += 1;
          e.updatedAt = now;
        }
      }
    }
    for (const ctx of this.contexts.values()) {
      if (ctx.accountId === accountId && ctx.status === "active") {
        ctx.status = "archived";
        ctx.updatedAt = now;
      }
    }
    const updatedEntity: TaxEntityRecord = {
      ...target,
      softwareStack: [...target.softwareStack],
    };
    const context = await this.getOrCreateActiveContext(updatedEntity);
    return { entity: updatedEntity, context };
  }

  async bumpEntityEvidenceRevision(
    accountId: string,
    entityId: string,
  ): Promise<TaxEntityRecord> {
    const target = this.taxEntities.get(entityId);
    if (!target || target.accountId !== accountId) {
      throw new Error("Entity not found");
    }
    target.evidenceRevision += 1;
    target.updatedAt = new Date().toISOString();
    return { ...target, softwareStack: [...target.softwareStack] };
  }

  async getDeclaredFacts(
    accountId: string,
    entityId: string,
  ): Promise<Record<string, unknown> | null> {
    if (this.taxEntities.get(entityId)?.accountId !== accountId) return null;
    return structuredClone(this.declaredFacts.get(entityId) ?? {});
  }

  async compareAndSetDeclaredFact(input: DeclaredFactWrite): Promise<boolean> {
    const entity = this.taxEntities.get(input.entityId);
    if (!entity || entity.accountId !== input.accountId) return false;
    const facts = this.declaredFacts.get(input.entityId) ?? {};
    const { expected } = input;
    if (
      expected &&
      (!entity.isActive ||
        entity.entityRevision !== expected.entityRevision ||
        entity.evidenceRevision !== expected.evidenceRevision ||
        entity.taxYear !== expected.taxYear ||
        !isDeepStrictEqual(facts[input.fact] ?? null, expected.prior))
    ) {
      return false;
    }
    this.declaredFacts.set(input.entityId, { ...facts, [input.fact]: structuredClone(input.next) });
    return true;
  }

  async getOrCreateActiveContext(
    entity: TaxEntityRecord,
  ): Promise<ConversationContextRecord> {
    const taxPeriod = String(entity.taxYear);
    const scopeKey = formatScopeKey({
      accountId: entity.accountId,
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      taxPeriod,
      revision: entity.entityRevision,
    });
    const existing = this.contexts.get(scopeKey);
    if (existing) {
      existing.status = "active";
      return { ...existing };
    }
    const now = new Date().toISOString();
    const created: ConversationContextRecord = {
      scopeKey,
      accountId: entity.accountId,
      taxpayerKey: entity.taxpayerKey,
      entityId: entity.id,
      taxPeriod,
      revision: entity.entityRevision,
      contextEpoch: entity.entityRevision,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    this.contexts.set(scopeKey, created);
    return { ...created };
  }

  async createVaultDocument(
    doc: VaultDocumentRecord,
  ): Promise<VaultDocumentRecord> {
    this.vaultDocuments.set(doc.id, { ...doc });
    return { ...doc };
  }

  async findVaultDocumentInScope(
    scope: EntityScopeKeyParts,
    documentId: string,
  ): Promise<VaultDocumentRecord | null> {
    const doc = this.vaultDocuments.get(documentId);
    if (!doc) return null;
    if (
      doc.accountId !== scope.accountId ||
      doc.taxpayerKey !== scope.taxpayerKey ||
      doc.entityId !== scope.entityId ||
      doc.taxPeriod !== scope.taxPeriod
    ) {
      return null;
    }
    return { ...doc };
  }

  async listVaultDocuments(
    accountId: string,
    entityId?: string,
  ): Promise<VaultDocumentRecord[]> {
    return [...this.vaultDocuments.values()]
      .filter(
        (d) =>
          d.accountId === accountId && (!entityId || d.entityId === entityId),
      )
      .map((d) => ({ ...d }));
  }

  async updateVaultDocument(
    doc: VaultDocumentRecord,
  ): Promise<VaultDocumentRecord> {
    this.vaultDocuments.set(doc.id, { ...doc });
    return { ...doc };
  }

  async upsertChecklistItem(
    item: ChecklistItemRecord,
  ): Promise<ChecklistItemRecord> {
    this.checklistItems.set(item.id, { ...item });
    return { ...item };
  }

  async findChecklistItemInScope(
    scope: EntityScopeKeyParts,
    itemId: string,
  ): Promise<ChecklistItemRecord | null> {
    const item = this.checklistItems.get(itemId);
    if (!item) return null;
    if (
      item.accountId !== scope.accountId ||
      item.taxpayerKey !== scope.taxpayerKey ||
      item.entityId !== scope.entityId ||
      item.taxPeriod !== scope.taxPeriod
    ) {
      return null;
    }
    return { ...item };
  }

  async listChecklistItems(
    accountId: string,
    entityId: string,
  ): Promise<ChecklistItemRecord[]> {
    return [...this.checklistItems.values()]
      .filter((i) => i.accountId === accountId && i.entityId === entityId)
      .map((i) => ({ ...i }));
  }

  async getRetentionPolicy(accountId: string): Promise<RetentionPolicy> {
    return this.retentionSettings.get(accountId) ?? "30_days";
  }

  async setRetentionPolicy(
    accountId: string,
    policy: RetentionPolicy,
  ): Promise<RetentionPolicy> {
    this.retentionSettings.set(accountId, policy);
    return policy;
  }

  async getActiveVersion(): Promise<ActiveVersionRecord> {
    return { ...this.activeVersion };
  }

  async findTurnByRequestKey(
    accountId: string,
    surface: TurnSurface,
    requestKey: string,
  ): Promise<TurnRecord | null> {
    for (const t of this.turns.values()) {
      if (
        t.accountId === accountId &&
        t.surface === surface &&
        t.requestKey === requestKey
      ) {
        return { ...t, canonicalCards: [...t.canonicalCards] };
      }
    }
    return null;
  }

  async findTurnById(turnId: string): Promise<TurnRecord | null> {
    const t = this.turns.get(turnId);
    return t ? { ...t, canonicalCards: [...t.canonicalCards] } : null;
  }

  async createTurn(turn: TurnRecord): Promise<TurnRecord> {
    for (const existing of this.turns.values()) {
      if (
        existing.id !== turn.id &&
        existing.accountId === turn.accountId &&
        existing.surface === turn.surface &&
        existing.requestKey === turn.requestKey
      ) {
        throw new UniqueConstraintError(
          `Duplicate turn key (${turn.accountId}, ${turn.surface}, ${turn.requestKey})`,
        );
      }
    }
    this.turns.set(turn.id, { ...turn, canonicalCards: [...turn.canonicalCards] });
    return { ...turn, canonicalCards: [...turn.canonicalCards] };
  }

  async updateTurn(turn: TurnRecord): Promise<TurnRecord> {
    this.turns.set(turn.id, { ...turn, canonicalCards: [...turn.canonicalCards] });
    return { ...turn, canonicalCards: [...turn.canonicalCards] };
  }

  async appendTurnMessage(msg: TurnMessageRecord): Promise<TurnMessageRecord> {
    this.turnMessages.push({ ...msg });
    return { ...msg };
  }

  async listTurnMessagesByScope(scopeKey: string): Promise<TurnMessageRecord[]> {
    return this.turnMessages
      .filter((m) => m.scopeKey === scopeKey)
      .map((m) => ({ ...m }));
  }

  async listTurnsByIds(
    accountId: string,
    turnIds: readonly string[],
  ): Promise<TurnRecord[]> {
    if (turnIds.length === 0) return [];
    const wanted = new Set(turnIds);
    const out: TurnRecord[] = [];
    for (const t of this.turns.values()) {
      if (t.accountId === accountId && wanted.has(t.id)) {
        out.push({ ...t });
      }
    }
    return out;
  }

  async listAllAccountTurnMessages(
    accountId: string,
  ): Promise<TurnMessageRecord[]> {
    return this.turnMessages
      .filter((m) => m.accountId === accountId)
      .map((m) => ({ ...m }));
  }

  async countActiveStarterReservations(accountId: string): Promise<number> {
    let count = 0;
    for (const r of this.starterReservations.values()) {
      if (
        r.accountId === accountId &&
        (r.status === "reserved" || r.status === "committed")
      ) {
        count += 1;
      }
    }
    return count;
  }

  async reserveStarterTurn(input: {
    id: string;
    accountId: string;
    surface: TurnSurface;
    turnId: string;
    requestKey: string;
    maxStarterMessages: number;
  }): Promise<
    | { ok: true; reservation: StarterReservationRecord; usedCount: number }
    | { ok: false; reason: "starter_exhausted"; usedCount: number }
  > {
    const compositeKey = `${input.accountId}:${input.surface}:${input.requestKey}`;
    const existing = this.starterReservations.get(compositeKey);
    const used = await this.countActiveStarterReservations(input.accountId);
    if (existing && existing.status !== "released") {
      return { ok: true, reservation: { ...existing }, usedCount: used };
    }
    if (used >= input.maxStarterMessages) {
      return { ok: false, reason: "starter_exhausted", usedCount: used };
    }
    const reservation: StarterReservationRecord = {
      id: input.id,
      accountId: input.accountId,
      surface: input.surface,
      turnId: input.turnId,
      requestKey: input.requestKey,
      status: "reserved",
      createdAt: new Date().toISOString(),
      settledAt: null,
    };
    this.starterReservations.set(compositeKey, reservation);
    return { ok: true, reservation: { ...reservation }, usedCount: used + 1 };
  }

  async settleStarterReservation(
    accountId: string,
    surface: TurnSurface,
    requestKey: string,
    status: "committed" | "released",
  ): Promise<StarterReservationRecord | null> {
    const existing = this.starterReservations.get(
      `${accountId}:${surface}:${requestKey}`,
    );
    if (!existing) return null;
    if (existing.status === "reserved") {
      existing.status = status;
      existing.settledAt = new Date().toISOString();
    }
    return { ...existing };
  }

  async listStarterReservations(
    accountId: string,
  ): Promise<StarterReservationRecord[]> {
    return [...this.starterReservations.values()]
      .filter((r) => r.accountId === accountId)
      .map((r) => ({ ...r }));
  }

  async enqueueOutboxDelivery(
    delivery: OutboxDeliveryRecord,
  ): Promise<OutboxDeliveryRecord> {
    const stored: OutboxDeliveryRecord = {
      ...delivery,
      updatedAt: delivery.updatedAt ?? delivery.createdAt,
    };
    this.outboxDeliveries.set(stored.id, stored);
    return { ...stored };
  }

  async updateOutboxDelivery(
    delivery: OutboxDeliveryRecord,
  ): Promise<OutboxDeliveryRecord> {
    const stored: OutboxDeliveryRecord = {
      ...delivery,
      updatedAt: new Date().toISOString(),
    };
    this.outboxDeliveries.set(stored.id, stored);
    return { ...stored };
  }

  async findOutboxDeliveryByTurnId(
    turnId: string,
  ): Promise<OutboxDeliveryRecord | null> {
    for (const d of this.outboxDeliveries.values()) {
      if (d.turnId === turnId) return { ...d };
    }
    return null;
  }

  async listOutboxDeliveries(
    accountId: string,
  ): Promise<OutboxDeliveryRecord[]> {
    return [...this.outboxDeliveries.values()]
      .filter((d) => d.accountId === accountId)
      .map((d) => ({ ...d }));
  }

  async recordPreconsentDedup(
    dedupKey: string,
    _surface: string,
    _externalActorId: string,
  ): Promise<boolean> {
    if (this.preconsentDedup.has(dedupKey)) return false;
    this.preconsentDedup.add(dedupKey);
    return true;
  }

  async createPrivacyRequest(
    req: PrivacyRequestRecord,
  ): Promise<PrivacyRequestRecord> {
    this.privacyRequests.set(req.id, { ...req });
    return { ...req };
  }

  async findPrivacyRequestById(
    accountId: string,
    requestId: string,
  ): Promise<PrivacyRequestRecord | null> {
    const found = this.privacyRequests.get(requestId);
    if (!found || found.accountId !== accountId) return null;
    return { ...found };
  }

  async findPrivacyRequestByIdOnly(
    requestId: string,
  ): Promise<PrivacyRequestRecord | null> {
    const found = this.privacyRequests.get(requestId);
    return found ? { ...found } : null;
  }

  async listPrivacyRequests(
    accountId: string,
  ): Promise<PrivacyRequestRecord[]> {
    return [...this.privacyRequests.values()]
      .filter((r) => r.accountId === accountId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({ ...r }));
  }

  async updatePrivacyRequest(
    req: PrivacyRequestRecord,
  ): Promise<PrivacyRequestRecord> {
    this.privacyRequests.set(req.id, { ...req });
    return { ...req };
  }

  async purgeRawVaultDocuments(accountId: string): Promise<{
    purgedDocumentIds: string[];
    purgedStorageKeys: string[];
    retainedFrozenCount: number;
  }> {
    const now = new Date().toISOString();
    const purgedDocumentIds: string[] = [];
    const purgedStorageKeys: string[] = [];
    let retainedFrozenCount = 0;

    for (const doc of this.vaultDocuments.values()) {
      if (doc.accountId !== accountId) continue;
      if (doc.status !== "purged") {
        purgedDocumentIds.push(doc.id);
        purgedStorageKeys.push(doc.storageKey);
        doc.status = "purged";
        doc.extractedTextPresent = false;
        doc.purgedAt = now;
        doc.updatedAt = now;
      }
      if (doc.frozenInReport) {
        retainedFrozenCount += 1;
      }
    }

    return { purgedDocumentIds, purgedStorageKeys, retainedFrozenCount };
  }

  async recordErasureTombstone(
    tombstone: ErasureTombstoneRecord,
  ): Promise<ErasureTombstoneRecord> {
    this.erasureTombstones.set(tombstone.accountId, { ...tombstone });
    return { ...tombstone };
  }

  async findErasureTombstone(
    accountId: string,
  ): Promise<ErasureTombstoneRecord | null> {
    const found = this.erasureTombstones.get(accountId);
    return found ? { ...found } : null;
  }

  async listErasureTombstones(): Promise<ErasureTombstoneRecord[]> {
    return [...this.erasureTombstones.values()].map((t) => ({ ...t }));
  }

  async eraseAccountData(accountId: string): Promise<{
    purgedStorageKeys: string[];
  }> {
    await this.revokeAllAccountSessions(accountId);
    await this.withdrawAtumLink(accountId);

    const purgedStorageKeys: string[] = [];
    for (const [id, doc] of this.vaultDocuments.entries()) {
      if (doc.accountId === accountId) {
        purgedStorageKeys.push(doc.storageKey);
        this.vaultDocuments.delete(id);
      }
    }
    for (const [id, item] of this.checklistItems.entries()) {
      if (item.accountId === accountId) this.checklistItems.delete(id);
    }
    for (const [id, ctx] of this.contexts.entries()) {
      if (ctx.accountId === accountId) this.contexts.delete(id);
    }
    for (const [id, ent] of this.taxEntities.entries()) {
      if (ent.accountId === accountId) {
        this.taxEntities.delete(id);
        this.declaredFacts.delete(id);
      }
    }
    for (const [key, person] of this.taxPersons.entries()) {
      if (person.accountId === accountId) this.taxPersons.delete(key);
    }
    for (const [id, turn] of this.turns.entries()) {
      if (turn.accountId === accountId) this.turns.delete(id);
    }
    for (let i = this.turnMessages.length - 1; i >= 0; i -= 1) {
      if (this.turnMessages[i].accountId === accountId) {
        this.turnMessages.splice(i, 1);
      }
    }
    for (let i = this.memoryNotes.length - 1; i >= 0; i -= 1) {
      if (this.memoryNotes[i].accountId === accountId) {
        this.memoryNotes.splice(i, 1);
      }
    }
    for (let i = this.consentReceipts.length - 1; i >= 0; i -= 1) {
      if (this.consentReceipts[i].scope.accountId === accountId) {
        this.consentReceipts.splice(i, 1);
      }
    }
    for (const [k, ep] of this.consentEpochs.entries()) {
      if (ep.accountId === accountId) this.consentEpochs.delete(k);
    }
    for (const [id, ob] of this.outboxDeliveries.entries()) {
      if (ob.accountId === accountId) {
        ob.status = "cancelled";
        this.outboxDeliveries.delete(id);
      }
    }
    this.pendingActions.eraseAccount(accountId);
    this.accounts.delete(accountId);
    return { purgedStorageKeys };
  }

  async replayErasureTombstones(): Promise<{ replayedAccountIds: string[] }> {
    const replayedAccountIds: string[] = [];
    for (const tombstone of this.erasureTombstones.values()) {
      if (this.accounts.has(tombstone.accountId)) {
        await this.eraseAccountData(tombstone.accountId);
        replayedAccountIds.push(tombstone.accountId);
      }
    }
    return { replayedAccountIds };
  }

  async appendAuditLog(
    entry: Omit<AuditLogRecord, "id" | "createdAt">,
  ): Promise<AuditLogRecord> {
    const record: AuditLogRecord = {
      id: `aud_${randomUUID()}`,
      accountId: entry.accountId,
      eventType: entry.eventType,
      detail: { ...entry.detail },
      createdAt: new Date().toISOString(),
    };
    this.auditLogs.push(record);
    return { ...record };
  }

  async listAuditLogs(accountId?: string): Promise<AuditLogRecord[]> {
    return this.auditLogs
      .filter((a) => !accountId || a.accountId === accountId)
      .map((a) => ({ ...a }));
  }

  /** Test helper for simulating backup restore before tombstone replay (F1.4-11). */
  __restoreAccountForTest(account: AccountRecord): void {
    this.accounts.set(account.id, { ...account });
  }
}
