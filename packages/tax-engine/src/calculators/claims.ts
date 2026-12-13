/**
 * Deterministic turn-local ClaimBuilder for @nobitax/tax-engine.
 */

import type {
  ClaimOperator,
  ClaimPeriod,
  ClaimPolarity,
  ClaimQualifier,
  ClaimRecord,
  ClaimRole,
  ClaimValue,
  EngineScope,
} from '../types.js';

export interface AddClaimParams {
  readonly field: string;
  readonly role?: ClaimRole;
  readonly period: ClaimPeriod;
  readonly polarity?: ClaimPolarity;
  readonly operator?: ClaimOperator;
  readonly value: ClaimValue;
  readonly unit: string;
  readonly qualifiers?: readonly ClaimQualifier[];
  readonly legalBasis: string;
  readonly ruleVersion: string;
  readonly citationId?: string;
  readonly required?: boolean;
  readonly group?: string;
}

export class ClaimBuilder {
  private counter = 0;
  private readonly items: ClaimRecord[] = [];

  constructor(private readonly scope: EngineScope) {}

  add(params: AddClaimParams): ClaimRecord {
    this.counter += 1;
    const claimId = `c${String(this.counter).padStart(2, '0')}`;
    const role: ClaimRole = this.scope.hypothetical
      ? params.role === 'rule'
        ? 'rule'
        : 'hypothetical'
      : (params.role ?? 'result');

    const claim: ClaimRecord = {
      claimId,
      field: params.field,
      role,
      taxpayerKey: this.scope.taxpayerKey,
      entityId: this.scope.entityId,
      period: params.period,
      polarity: params.polarity ?? 'neutral',
      operator: params.operator ?? '=',
      value: params.value,
      unit: params.unit,
      qualifiers: params.qualifiers ?? ['final'],
      legalBasis: params.legalBasis,
      ruleVersion: params.ruleVersion,
      citationId: params.citationId,
      required: params.required ?? true,
      group: params.group,
    };
    this.items.push(claim);
    return claim;
  }

  build(): readonly ClaimRecord[] {
    return this.items;
  }
}
