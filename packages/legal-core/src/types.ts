/**
 * Core types for @nobitax/legal-core:
 * - Curated legal corpus & lean validity projection (Apache-2.0 hoangtuanvu/vn-legal-validity contracts)
 * - Typed claims, numeric/date canonicalization & zero-LLM afterWriter verification gate
 * - PII scrubber, authority classifier & guarded public MST lookup
 */

export type CivilDate = string; // YYYY-MM-DD Vietnam civil date

export type LegalTier = 1 | 2 | 3; // 1 = statute, 2 = official guidance (CV), 3 = secondary lookup

export type DocumentValidityState =
  | 'in_force'
  | 'ended'
  | 'forthcoming'
  | 'not_issued'
  | 'suspended'
  | 'conflict'
  | 'ambiguous'
  | 'absent'
  | 'pending_promulgation';

export type ArticleValidityState =
  | 'in_force'
  | 'not_yet'
  | 'article_amended'
  | 'article_repealed'
  | 'article_unverified'
  | 'phantom_article'
  | 'absent'
  | 'not_applicable';

export type ProvisionAuthority = 'supports' | 'held' | 'historical_only';

export interface LegalArticleSeed {
  readonly articleNo: string; // normalized lowercase e.g. "4a", "7", "25", "50"
  readonly clause?: string;   // e.g. "2"
  readonly point?: string;    // e.g. "a1"
  readonly heading: string;
  readonly summary: string;
  readonly text: string;
  readonly effectiveFrom: CivilDate;
  readonly effectiveTo: CivilDate | null;
  readonly stateOverrides?: ReadonlyArray<{
    readonly from: CivilDate;
    readonly to: CivilDate | null;
    readonly state: ArticleValidityState;
    readonly note?: string;
  }>;
  readonly amendedBy?: readonly string[];
}

export interface LegalDocumentSeed {
  readonly actId: string; // canonical act id e.g. "luat-109-2025-qh15"
  readonly docNumber: string; // e.g. "109/2025/QH15"
  readonly officialTitle: string; // e.g. "Luật Thuế thu nhập cá nhân 109/2025/QH15"
  readonly shortOfficialRef: string; // e.g. "Luật số 109/2025/QH15"
  readonly aliases: readonly string[];
  readonly issuer: string;
  readonly issuedDate: CivilDate;
  readonly effectiveFrom: CivilDate | null;
  readonly effectiveTo: CivilDate | null;
  readonly appliesToTaxYearFrom: number | null;
  readonly appliesToTaxYearTo: number | null;
  readonly appliesToFullYearRuleReviewed: boolean; // F1.3-04: part-year law cannot assert full-year without reviewed rule
  readonly tier: LegalTier;
  readonly officialUrl: string;
  readonly sourceSha256: string;
  readonly dataAsOf: CivilDate;
  readonly statusOverride?: DocumentValidityState; // e.g. 'pending_promulgation' | 'conflict' | 'suspended'
  readonly replacedBy: readonly string[];
  readonly amends: readonly string[];
  readonly partialAmendment?: boolean;
  readonly ingestedAndAdjudicated: boolean; // false => absent / unverified even if mentioned
  readonly articles: readonly LegalArticleSeed[];
}

export interface ProvisionVerdict {
  readonly query: string;
  readonly actId: string | null;
  readonly officialRef: string | null;
  readonly article: string | null;
  readonly clause: string | null;
  readonly point: string | null;
  readonly onDate: CivilDate;
  readonly tier: LegalTier | null;
  readonly documentState: DocumentValidityState;
  readonly articleState: ArticleValidityState;
  readonly authority: ProvisionAuthority;
  readonly verified: boolean; // STRICT: NEVER true on absent/not_found/empty/held!
  readonly dataAsOf: CivilDate | null;
  readonly staleData: boolean;
  readonly successors: readonly string[];
  readonly candidates?: readonly string[]; // populated on 'ambiguous'
  readonly officialUrl: string | null;
  readonly reason: string;
}

export interface VersionSetSnapshot {
  readonly versionSetId: string;
  readonly createdAt: CivilDate;
  readonly overlayId: string;
  readonly overlayChecksum: string;
  readonly parentOverlayId: string | null;
  readonly documents: readonly LegalDocumentSeed[];
}

export interface MoneyRationalValue {
  readonly kind: 'money';
  readonly vnd: number; // exact integer VND
}

export interface RateRationalValue {
  readonly kind: 'rate';
  readonly num: number;
  readonly den: number;
  readonly basis: 'percent' | 'per_day' | 'percentage_points';
}

export interface CivilDateValue {
  readonly kind: 'date';
  readonly date: CivilDate;
}

export interface MoneyRangeValue {
  readonly kind: 'money_range';
  readonly min: number;
  readonly max: number;
}

export interface DateRangeValue {
  readonly kind: 'date_range';
  readonly start: CivilDate;
  readonly end: CivilDate;
}

export interface FormCodeValue {
  readonly kind: 'form_code';
  readonly code: string;
}

export interface CountValue {
  readonly kind: 'count';
  readonly value: number;
  readonly unit: 'days' | 'working_days' | 'months' | 'years' | 'count';
}

export interface TextValue {
  readonly kind: 'text';
  readonly text: string;
}

export type TypedClaimValue =
  | MoneyRationalValue
  | RateRationalValue
  | CivilDateValue
  | MoneyRangeValue
  | DateRangeValue
  | FormCodeValue
  | CountValue
  | TextValue;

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

export interface LedgerClaim {
  readonly claimId: string; // e.g. "c01"
  readonly field: string;   // e.g. "hkd.pit.base", "hkd.vat.due"
  readonly labelVi: string;
  readonly labelEn: string;
  readonly role: ClaimRole;
  readonly taxpayerKey: string;
  readonly entityId: string;
  readonly period: { readonly taxYear: number; readonly part?: string };
  readonly polarity: ClaimPolarity;
  readonly operator: ClaimOperator;
  readonly value: TypedClaimValue;
  readonly qualifiers: readonly ClaimQualifier[];
  readonly citation?: {
    readonly citationId: string;
    readonly actId: string;
    readonly article?: string;
    readonly clause?: string;
    readonly point?: string;
    readonly historicalOnly?: boolean;
  };
  readonly versionSet: string;
  readonly required: boolean;
  readonly group?: string;
}
