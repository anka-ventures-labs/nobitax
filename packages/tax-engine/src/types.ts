/**
 * Core pure types for @nobitax/tax-engine.
 * Zero clock access, integer VND money, reduced rational rates, and typed ClaimRecords.
 */

export type Money = number; // Exact integer VND (safe integer)

export interface RationalRate {
  readonly num: number;
  readonly den: number;
  readonly basis: 'percent' | 'per_day' | 'multiplier';
}

export type CivilDate = string; // ISO YYYY-MM-DD Vietnam civil date

export interface DateRange {
  readonly start: CivilDate;
  readonly end: CivilDate;
  readonly inclusiveStart: boolean;
  readonly inclusiveEnd: boolean;
}

export interface MoneyRange {
  readonly min: Money;
  readonly max: Money;
  readonly usual?: Money;
}

export type EntityType = 'salaried' | 'freelancer' | 'hkd' | 'rental' | 'sme';

export type ClaimRole = 'input' | 'hypothetical' | 'rule' | 'result';
export type ClaimPolarity = 'due' | 'refund' | 'credit' | 'neutral';
export type ClaimOperator = '=' | '>' | '≥' | '<' | '≤' | 'range';
export type ClaimQualifier =
  | 'estimate'
  | 'provisional'
  | 'final'
  | 'guidance'
  | 'self_declared'
  | 'unconfirmed'
  | 'historical_only';

export type ClaimValue =
  | Money
  | RationalRate
  | CivilDate
  | DateRange
  | MoneyRange
  | string
  | boolean;

export interface ClaimPeriod {
  readonly taxYear: number;
  readonly part?: string; // e.g. 'Q1', 'Q2', 'Q3', 'Q4', 'M08', 'year'
}

export interface ClaimRecord {
  readonly claimId: string;
  readonly field: string;
  readonly role: ClaimRole;
  readonly taxpayerKey: string;
  readonly entityId: string;
  readonly period: ClaimPeriod;
  readonly polarity: ClaimPolarity;
  readonly operator: ClaimOperator;
  readonly value: ClaimValue;
  readonly unit: string;
  readonly qualifiers: readonly ClaimQualifier[];
  readonly legalBasis: string;
  readonly ruleVersion: string;
  readonly citationId?: string;
  readonly required: boolean;
  readonly group?: string;
}

export type RuleStatus = 'draft' | 'shadow' | 'active' | 'under_review' | 'retired';
export type LegalTier = 1 | 2;
export type AggregationScope = 'person_year' | 'entity';
export type RoundingPolicy = 'half_up_vnd' | 'floor_vnd' | 'ceil_vnd' | 'exact_vnd';

export interface RuleRow<T = unknown> {
  readonly id: string;
  readonly domain: string;
  readonly version: string;
  readonly appliesFrom: CivilDate;
  readonly appliesTo: CivilDate | null;
  readonly effectiveFrom: CivilDate;
  readonly effectiveTo: CivilDate | null;
  readonly status: RuleStatus;
  readonly sourceHash: string;
  readonly provision: string;
  readonly citationId: string;
  readonly tier: LegalTier;
  readonly roundingPolicy: RoundingPolicy;
  readonly reviewer: string;
  readonly reviewedAt: CivilDate;
  readonly testRun: string;
  readonly aggregation?: AggregationScope;
  readonly dataAsOf: CivilDate;
  readonly payload: T;
}

export interface EngineScope {
  readonly taxpayerKey: string;
  readonly entityId: string;
  readonly asOfDate: CivilDate;
  readonly versionSet: string;
  readonly hypothetical?: boolean;
}

export type EngineStatus =
  | 'ok'
  | 'needs_input'
  | 'insufficient_evidence'
  | 'uncertain'
  | 'not_applicable';

export interface MissingInputItem {
  readonly key: string;
  readonly kind:
    | 'document'
    | 'period'
    | 'source'
    | 'declared_fact'
    | 'blurry_field'
    | 'sibling_entity'
    | 'parameter';
  readonly detail: string;
  readonly guideId?: string;
}

export interface CalcTraceEntry {
  readonly ruleId: string;
  readonly domain: string;
  readonly version: string;
  readonly provision: string;
  readonly citationId: string;
  readonly roundingPolicy: RoundingPolicy;
  readonly tier: LegalTier;
  readonly note?: string;
}

export interface EngineResult<T> {
  readonly status: EngineStatus;
  readonly data?: T;
  readonly missing: readonly MissingInputItem[];
  readonly asOfDate: CivilDate;
  readonly versionSet: string;
  readonly claims: readonly ClaimRecord[];
  readonly trace: readonly CalcTraceEntry[];
  readonly hypothetical?: true;
  readonly warnings: readonly string[];
}
