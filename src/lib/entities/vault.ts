import { randomUUID } from "node:crypto";
import {
  formatScopeKey,
  getRepository,
  type ChecklistItemRecord,
  type ConversationContextRecord,
  type EntityScopeKeyParts,
  type EntityType,
  type NobitaxRepository,
  type TaxEntityRecord,
  type VaultDocumentRecord,
} from "@/lib/db";

export const ALLOWED_ENTITY_TYPES: readonly EntityType[] = [
  "salaried",
  "freelancer",
  "hkd",
  "rental",
  "sme",
];

export class SelfOnlyVaultError extends Error {
  readonly code = "self_only_v1";
  constructor(relationship: string) {
    super(
      `v1 supports self-only tax entities; relationship "${relationship}" is not permitted.`,
    );
    this.name = "SelfOnlyVaultError";
  }
}

export class StaleScopeError extends Error {
  readonly code = "stale_scope_or_revision";
  constructor(message: string) {
    super(message);
    this.name = "StaleScopeError";
  }
}

export interface CreateSelfEntityInput {
  accountId: string;
  relationship?: string;
  entityType: EntityType;
  customName: string;
  softwareStack?: string[];
  urgentGoal?: string | null;
  taxYear?: number;
  activate?: boolean;
}

export async function createSelfTaxEntity(
  input: CreateSelfEntityInput,
  repo: NobitaxRepository = getRepository(),
): Promise<{ entity: TaxEntityRecord; context: ConversationContextRecord }> {
  const relationship = (input.relationship ?? "self").trim().toLowerCase();
  // Invariant I1.1-8: v1 admits ONLY `self`. Refuse spouse/relative entities immediately.
  if (relationship !== "self") {
    throw new SelfOnlyVaultError(relationship);
  }
  if (!ALLOWED_ENTITY_TYPES.includes(input.entityType)) {
    throw new Error(`Invalid entityType: ${input.entityType}`);
  }
  const customName = input.customName.trim();
  if (!customName) {
    throw new Error("customName is required");
  }

  return repo.withAccountLock(input.accountId, async () => {
    const account = await repo.findAccountById(input.accountId);
    const person = await repo.ensureSelfTaxPerson(
      input.accountId,
      account?.displayName ?? "Chính tôi",
    );

    const existing = await repo.listTaxEntities(input.accountId);
    const shouldActivate = input.activate ?? existing.length === 0;
    const now = new Date().toISOString();

    const entity = await repo.createTaxEntity({
      id: `ent_${randomUUID()}`,
      accountId: input.accountId,
      taxpayerKey: person.taxpayerKey,
      entityType: input.entityType,
      customName,
      softwareStack: input.softwareStack ?? [],
      urgentGoal: input.urgentGoal ?? null,
      taxYear: input.taxYear ?? 2026,
      entityRevision: 1,
      evidenceRevision: 1,
      isActive: shouldActivate,
      createdAt: now,
      updatedAt: now,
    });

    const context = await repo.getOrCreateActiveContext(entity);
    return { entity, context };
  });
}

/**
 * Invariant I1.1-7: Entity switch happens only in the authenticated host picker
 * and starts a fresh conversation context with zero amounts from the previous entity.
 */
export async function switchActiveEntity(
  accountId: string,
  entityId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<{
  entity: TaxEntityRecord;
  context: ConversationContextRecord;
  scopeKey: string;
}> {
  return repo.withAccountLock(accountId, async () => {
    const { entity, context } = await repo.activateTaxEntity(
      accountId,
      entityId,
    );
    await repo.appendAuditLog({
      accountId,
      eventType: "entity_switched",
      detail: {
        entityId: entity.id,
        entityRevision: entity.entityRevision,
        scopeKey: context.scopeKey,
      },
    });
    return { entity, context, scopeKey: context.scopeKey };
  });
}

export function buildEntityScopeParts(
  entity: TaxEntityRecord,
): EntityScopeKeyParts {
  return {
    accountId: entity.accountId,
    taxpayerKey: entity.taxpayerKey,
    entityId: entity.id,
    taxPeriod: String(entity.taxYear),
    revision: entity.entityRevision,
  };
}

/**
 * Invariant I1.1-6 / F1.1-07: Resolve indirect document_id strictly inside the active scope key.
 * Cross-entity references return null (not_found) and emit an audit event.
 */
export async function resolveDocumentInActiveScope(
  activeEntity: TaxEntityRecord,
  documentId: string,
  repo: NobitaxRepository = getRepository(),
): Promise<VaultDocumentRecord | null> {
  const scope = buildEntityScopeParts(activeEntity);
  const found = await repo.findVaultDocumentInScope(scope, documentId);
  if (!found) {
    await repo.appendAuditLog({
      accountId: activeEntity.accountId,
      eventType: "cross_scope_reference_blocked",
      detail: {
        kind: "document_id",
        ref: documentId,
        activeScopeKey: formatScopeKey(scope),
      },
    });
    return null;
  }
  return found;
}

/**
 * Invariant I1.1-6 / F1.1-06: Confirming a checklist action (blurry field or zero-activity)
 * must match the active entity AND current evidence_revision. Stale buttons are refused.
 */
export async function confirmChecklistItemAction(
  input: {
    accountId: string;
    expectedEntityId: string;
    expectedEvidenceRevision: number;
    itemId: string;
    confirmedValue?: Record<string, unknown>;
    declareZero?: boolean;
  },
  repo: NobitaxRepository = getRepository(),
): Promise<
  | { ok: true; item: ChecklistItemRecord }
  | { ok: false; code: "stale_scope_or_revision" | "not_found"; message: string }
> {
  return repo.withAccountLock(input.accountId, async () => {
    const active = await repo.getActiveTaxEntity(input.accountId);
    if (
      !active ||
      active.id !== input.expectedEntityId ||
      active.evidenceRevision !== input.expectedEvidenceRevision
    ) {
      await repo.appendAuditLog({
        accountId: input.accountId,
        eventType: "stale_confirm_button_refused",
        detail: {
          expectedEntityId: input.expectedEntityId,
          activeEntityId: active?.id ?? null,
          expectedEvidenceRevision: input.expectedEvidenceRevision,
          activeEvidenceRevision: active?.evidenceRevision ?? null,
          itemId: input.itemId,
        },
      });
      return {
        ok: false,
        code: "stale_scope_or_revision",
        message:
          "Confirmation button is stale after an entity switch or newer upload.",
      };
    }

    const scope = buildEntityScopeParts(active);
    const item = await repo.findChecklistItemInScope(scope, input.itemId);
    if (!item) {
      await repo.appendAuditLog({
        accountId: input.accountId,
        eventType: "cross_scope_reference_blocked",
        detail: {
          kind: "checklist_item_id",
          ref: input.itemId,
          activeScopeKey: formatScopeKey(scope),
        },
      });
      return {
        ok: false,
        code: "not_found",
        message: "Checklist item not found in active entity scope.",
      };
    }

    const updated: ChecklistItemRecord = {
      ...item,
      state: input.declareZero ? "zero_declared" : "matched",
      confirmedValue: input.confirmedValue ?? item.confirmedValue,
      evidenceRevision: active.evidenceRevision,
      updatedAt: new Date().toISOString(),
    };
    await repo.upsertChecklistItem(updated);
    return { ok: true, item: updated };
  });
}
