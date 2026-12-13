/**
 * Lean ValidityProjection Query Engine & Atomic Active-Version Snapshot Manager.
 * Contracts adapted from Apache-2.0 hoangtuanvu/vn-legal-validity and ARCHITECTURE_PLAN.md §4.4.3 / §10.3.
 *
 * Guarantees:
 * - Preserves ALL states: in_force, ended, forthcoming, not_issued, suspended, conflict, ambiguous,
 *   absent, pending_promulgation, not_yet, article_amended, article_repealed, article_unverified, phantom_article.
 * - NEVER treats `not_found` or an empty citation match with `ok=True` as verified (F1.3-05).
 * - Atomic `activeVersion` pointer: open turns stay pinned to their admitted version set across promotions (F1.3-07).
 * - Overlay activation requires restoring the previous overlay baseline first; excessive drift is held; rollback supported (F1.3-08).
 * - Zero `new Date()` clock calls: every validity evaluation takes explicit `onDate`.
 */

import { SEED_LEGAL_CORPUS } from '../corpus/seed-corpus.js';
import type {
  ArticleValidityState,
  CivilDate,
  DocumentValidityState,
  LegalDocumentSeed,
  LegalTier,
  ProvisionAuthority,
  ProvisionVerdict,
  VersionSetSnapshot,
} from '../types.js';

function normalizeDocNumberKey(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/Ð/g, 'Đ')
    .replace(/ð/g, 'đ')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Normalize Vietnamese article/clause/point suffixes preserving letter suffixes (e.g., "04A" -> "4a", "02" -> "2", "a1" -> "a1").
 */
export function normalizeProvisionUnit(raw: string | undefined): string | null {
  if (!raw) return null;
  const nfc = raw
    .normalize('NFC')
    .replace(/Ð/g, 'Đ')
    .replace(/ð/g, 'đ')
    .trim()
    .toLowerCase();
  if (!nfc) return null;
  // Strip leading zeros on numeric prefix while keeping suffixes: "04a" -> "4a", "02" -> "2"
  return nfc.replace(/^0+(?=\d)/, '');
}

function daysBetweenIso(from: CivilDate, to: CivilDate): number {
  const parse = (d: CivilDate): number => {
    const [y, m, day] = d.split('-').map(Number) as [number, number, number];
    const yr = y - (m <= 2 ? 1 : 0);
    const era = Math.floor(yr / 400);
    const yoe = yr - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + day - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  };
  return parse(to) - parse(from);
}

export interface UpstreamCitationReport {
  readonly ok: boolean;
  readonly citations: ReadonlyArray<{
    readonly text: string;
    readonly flag: string;
    readonly actId?: string;
  }>;
}

/**
 * F1.3-05: Strict guard over upstream `vn-legal-validity` check_answer outputs.
 * An empty match (`citations.length === 0`) or ANY `not_found` / stale / held flag is NEVER treated as verified!
 */
export function verifyUpstreamCitationReport(
  report: UpstreamCitationReport,
  expectedCitationCount: number,
): { readonly verified: boolean; readonly reason: string } {
  if (report.citations.length === 0) {
    return {
      verified: false,
      reason: 'empty_citation_match_never_verified',
    };
  }
  if (report.citations.length < expectedCitationCount) {
    return {
      verified: false,
      reason: `matched_${report.citations.length}_of_${expectedCitationCount}_expected`,
    };
  }
  const blockingFlags = new Set([
    'not_found',
    'ended',
    'not_issued',
    'forthcoming',
    'suspended',
    'conflict',
    'unknown',
    'ambiguous',
    'phantom_article',
    'article_repealed',
  ]);
  for (const c of report.citations) {
    if (blockingFlags.has(c.flag)) {
      return {
        verified: false,
        reason: `blocking_flag:${c.flag}:${c.text}`,
      };
    }
  }
  return { verified: report.ok, reason: report.ok ? 'verified' : 'upstream_not_ok' };
}

export interface CorpusSearchHit {
  readonly actId: string;
  readonly officialRef: string;
  readonly title: string;
  readonly article: string;
  readonly clause?: string;
  readonly excerpt: string;
  readonly effectiveFrom: CivilDate;
  readonly effectiveTo: CivilDate | null;
  readonly appliesToTaxYearFrom: number | null;
  readonly appliesToTaxYearTo: number | null;
  readonly tier: LegalTier;
  readonly documentState: DocumentValidityState;
  readonly authority: ProvisionAuthority;
}

export interface OverlayActivationResult {
  readonly promoted: boolean;
  readonly activeVersionSetId: string;
  readonly reason: string;
  readonly driftRatio?: number;
}

export class ValidityProjection {
  private readonly snapshots = new Map<string, VersionSetSnapshot>();
  private activeVersionSetId: string;
  private previousVersionSetId: string | null = null;
  private stagedBaselineOverlayId: string | null = null;

  constructor(initialSnapshot?: VersionSetSnapshot) {
    const snap: VersionSetSnapshot = initialSnapshot ?? {
      versionSetId: 'vs-2026-12-12-v1',
      createdAt: '2026-12-12',
      overlayId: 'overlay-2026-12-12-v1',
      overlayChecksum: 'sha256:overlay-2026-12-12-v1',
      parentOverlayId: null,
      documents: SEED_LEGAL_CORPUS,
    };
    this.snapshots.set(snap.versionSetId, snap);
    this.activeVersionSetId = snap.versionSetId;
    this.stagedBaselineOverlayId = snap.overlayId;
  }

  getActiveVersionSetId(): string {
    return this.activeVersionSetId;
  }

  /**
   * Pin the current active_version snapshot ID at turn admission (F1.3-07).
   */
  pinVersionSet(): string {
    return this.activeVersionSetId;
  }

  getSnapshot(versionSetId?: string): VersionSetSnapshot {
    const id = versionSetId ?? this.activeVersionSetId;
    const snap = this.snapshots.get(id);
    if (!snap) {
      throw new Error(`Unknown version_set snapshot: ${id}`);
    }
    return snap;
  }

  /**
   * Restore previous activated overlay into staging before activation (F1.3-08).
   */
  restorePreviousOverlayToStaging(): string {
    const active = this.getSnapshot(this.activeVersionSetId);
    this.stagedBaselineOverlayId = active.overlayId;
    return active.overlayId;
  }

  /**
   * Clear staging (used in tests to prove F1.3-08 refuses activation on an empty staging dir).
   */
  clearStagingForTest(): void {
    this.stagedBaselineOverlayId = null;
  }

  /**
   * Atomic overlay activation & version_set promotion with baseline restoration & drift check (F1.3-08).
   */
  activateAndPromote(
    candidate: VersionSetSnapshot,
    options: { readonly maxDriftRatio?: number } = {},
  ): OverlayActivationResult {
    if (!this.stagedBaselineOverlayId) {
      return {
        promoted: false,
        activeVersionSetId: this.activeVersionSetId,
        reason: 'empty_staging_directory:must_restore_previous_overlay_first',
      };
    }

    const current = this.getSnapshot(this.activeVersionSetId);
    if (candidate.parentOverlayId !== this.stagedBaselineOverlayId) {
      return {
        promoted: false,
        activeVersionSetId: this.activeVersionSetId,
        reason: `overlay_parent_mismatch:expected_${this.stagedBaselineOverlayId}`,
      };
    }

    // Drift check: proportion of acts changed or removed compared to active baseline
    const currentMap = new Map(current.documents.map((d) => [d.actId, d.sourceSha256]));
    const candMap = new Map(candidate.documents.map((d) => [d.actId, d.sourceSha256]));
    const allKeys = new Set([...currentMap.keys(), ...candMap.keys()]);
    let changed = 0;
    for (const k of allKeys) {
      if (currentMap.get(k) !== candMap.get(k)) changed += 1;
    }
    const driftRatio = allKeys.size > 0 ? changed / allKeys.size : 0;
    const maxDrift = options.maxDriftRatio ?? 0.5;
    if (driftRatio > maxDrift) {
      return {
        promoted: false,
        activeVersionSetId: this.activeVersionSetId,
        reason: `overlay_drift_limit_exceeded:${driftRatio.toFixed(3)}>${maxDrift}`,
        driftRatio,
      };
    }

    this.snapshots.set(candidate.versionSetId, candidate);
    this.previousVersionSetId = this.activeVersionSetId;
    this.activeVersionSetId = candidate.versionSetId;
    this.stagedBaselineOverlayId = candidate.overlayId;

    return {
      promoted: true,
      activeVersionSetId: this.activeVersionSetId,
      reason: 'promoted',
      driftRatio,
    };
  }

  /**
   * Atomic rollback to previous version_set (F1.3-08).
   */
  rollbackVersionSet(): { readonly rolledBack: boolean; readonly activeVersionSetId: string } {
    if (!this.previousVersionSetId || !this.snapshots.has(this.previousVersionSetId)) {
      return { rolledBack: false, activeVersionSetId: this.activeVersionSetId };
    }
    this.activeVersionSetId = this.previousVersionSetId;
    const restored = this.getSnapshot(this.activeVersionSetId);
    this.stagedBaselineOverlayId = restored.overlayId;
    return { rolledBack: true, activeVersionSetId: this.activeVersionSetId };
  }

  private resolveCandidates(query: string, snap: VersionSetSnapshot): readonly LegalDocumentSeed[] {
    const trimmed = query.trim();
    // 1. Direct canonical actId match
    const byId = snap.documents.find((d) => d.actId === trimmed);
    if (byId) return [byId];

    // 2. Normalized docNumber / alias match (one-to-many discovery)
    const norm = normalizeDocNumberKey(trimmed);
    const matches = snap.documents.filter((d) => {
      if (normalizeDocNumberKey(d.docNumber) === norm) return true;
      if (normalizeDocNumberKey(d.shortOfficialRef) === norm) return true;
      if (normalizeDocNumberKey(d.officialTitle) === norm) return true;
      return d.aliases.some((a) => normalizeDocNumberKey(a) === norm);
    });
    if (matches.length > 0) return matches;

    // 3. Extract embedded docNumber like "253/2026/NĐ-CP" or "111/2013/TT-BTC"
    const numMatch = /(\d{1,4}\/\d{4}\/[A-ZĐ0-9\-]+)/i.exec(trimmed.normalize('NFC').replace(/Ð/g, 'Đ'));
    if (numMatch) {
      const extracted = normalizeDocNumberKey(numMatch[1]!);
      return snap.documents.filter((d) => normalizeDocNumberKey(d.docNumber) === extracted);
    }

    return [];
  }

  private evaluateDocumentState(doc: LegalDocumentSeed, onDate: CivilDate): DocumentValidityState {
    if (!doc.ingestedAndAdjudicated) {
      return doc.statusOverride ?? 'absent';
    }
    if (doc.statusOverride) {
      return doc.statusOverride;
    }
    if (onDate < doc.issuedDate) {
      return 'not_issued';
    }
    if (doc.effectiveFrom && onDate < doc.effectiveFrom) {
      return 'forthcoming';
    }
    if (doc.effectiveTo && onDate > doc.effectiveTo) {
      return 'ended';
    }
    return 'in_force';
  }

  /**
   * Look up a document or article/clause/point validity on an explicit date in a pinned version_set.
   */
  lookupProvision(params: {
    readonly doc: string;
    readonly article?: string;
    readonly clause?: string;
    readonly point?: string;
    readonly onDate: CivilDate;
    readonly targetTaxYear?: number;
    readonly fullYearAssertion?: boolean;
    readonly historicalRoleRequested?: boolean;
    readonly versionSetId?: string;
    readonly staleThresholdDays?: number;
  }): ProvisionVerdict {
    const snap = this.getSnapshot(params.versionSetId);
    const candidates = this.resolveCandidates(params.doc, snap);
    const normArticle = normalizeProvisionUnit(params.article);
    const normClause = normalizeProvisionUnit(params.clause);
    const normPoint = normalizeProvisionUnit(params.point);

    if (candidates.length === 0) {
      return {
        query: params.doc,
        actId: null,
        officialRef: null,
        article: normArticle,
        clause: normClause,
        point: normPoint,
        onDate: params.onDate,
        tier: null,
        documentState: 'absent',
        articleState: 'absent',
        authority: 'held',
        verified: false,
        dataAsOf: null,
        staleData: false,
        successors: [],
        officialUrl: null,
        reason: 'document_absent_from_reviewed_corpus',
      };
    }

    if (candidates.length > 1) {
      return {
        query: params.doc,
        actId: null,
        officialRef: null,
        article: normArticle,
        clause: normClause,
        point: normPoint,
        onDate: params.onDate,
        tier: null,
        documentState: 'ambiguous',
        articleState: 'not_applicable',
        authority: 'held',
        verified: false,
        dataAsOf: null,
        staleData: false,
        successors: [],
        candidates: candidates.map((c) => `${c.actId} (${c.officialTitle})`),
        officialUrl: null,
        reason: 'ambiguous_document_number_multiple_candidates',
      };
    }

    const doc = candidates[0]!;
    const docState = this.evaluateDocumentState(doc, params.onDate);
    const staleThreshold = params.staleThresholdDays ?? 30;
    const staleData = daysBetweenIso(doc.dataAsOf, params.onDate) > staleThreshold;

    // Document-level states that hold authority
    if (
      docState === 'absent' ||
      docState === 'pending_promulgation' ||
      docState === 'conflict' ||
      docState === 'suspended' ||
      docState === 'not_issued' ||
      docState === 'forthcoming'
    ) {
      return {
        query: params.doc,
        actId: doc.actId,
        officialRef: doc.shortOfficialRef,
        article: normArticle,
        clause: normClause,
        point: normPoint,
        onDate: params.onDate,
        tier: doc.tier,
        documentState: docState,
        articleState: 'not_applicable',
        authority: 'held',
        verified: false,
        dataAsOf: doc.dataAsOf,
        staleData,
        successors: doc.replacedBy,
        officialUrl: doc.officialUrl,
        reason: `document_state_${docState}_holds_authority`,
      };
    }

    // Ended document: allowed ONLY in explicit historical role for a tax year it governed!
    if (docState === 'ended') {
      const governedYear =
        params.targetTaxYear !== undefined &&
        doc.appliesToTaxYearFrom !== null &&
        params.targetTaxYear >= doc.appliesToTaxYearFrom &&
        (doc.appliesToTaxYearTo === null || params.targetTaxYear <= doc.appliesToTaxYearTo);
      const authority: ProvisionAuthority =
        params.historicalRoleRequested && governedYear ? 'historical_only' : 'held';
      return {
        query: params.doc,
        actId: doc.actId,
        officialRef: doc.shortOfficialRef,
        article: normArticle,
        clause: normClause,
        point: normPoint,
        onDate: params.onDate,
        tier: doc.tier,
        documentState: 'ended',
        articleState: 'not_applicable',
        authority,
        verified: authority === 'historical_only',
        dataAsOf: doc.dataAsOf,
        staleData,
        successors: doc.replacedBy,
        officialUrl: doc.officialUrl,
        reason:
          authority === 'historical_only'
            ? 'superseded_provision_in_valid_historical_role'
            : 'document_ended_replaced_by_successor',
      };
    }

    // F1.3-04: Part-year law used for a full-year assertion without a reviewed full-year applicability rule -> HELD!
    if (params.fullYearAssertion && !doc.appliesToFullYearRuleReviewed) {
      return {
        query: params.doc,
        actId: doc.actId,
        officialRef: doc.shortOfficialRef,
        article: normArticle,
        clause: normClause,
        point: normPoint,
        onDate: params.onDate,
        tier: doc.tier,
        documentState: docState,
        articleState: 'not_applicable',
        authority: 'held',
        verified: false,
        dataAsOf: doc.dataAsOf,
        staleData,
        successors: doc.replacedBy,
        officialUrl: doc.officialUrl,
        reason: 'part_year_applicability_cannot_support_full_year_without_reviewed_rule',
      };
    }

    // Check tax year applicability interval if provided
    if (params.targetTaxYear !== undefined) {
      if (
        (doc.appliesToTaxYearFrom !== null && params.targetTaxYear < doc.appliesToTaxYearFrom) ||
        (doc.appliesToTaxYearTo !== null && params.targetTaxYear > doc.appliesToTaxYearTo)
      ) {
        return {
          query: params.doc,
          actId: doc.actId,
          officialRef: doc.shortOfficialRef,
          article: normArticle,
          clause: normClause,
          point: normPoint,
          onDate: params.onDate,
          tier: doc.tier,
          documentState: docState,
          articleState: 'not_applicable',
          authority: 'held',
          verified: false,
          dataAsOf: doc.dataAsOf,
          staleData,
          successors: doc.replacedBy,
          officialUrl: doc.officialUrl,
          reason: `does_not_apply_to_tax_year_${params.targetTaxYear}`,
        };
      }
    }

    // Article-level lookup if requested
    let articleState: ArticleValidityState = 'in_force';
    if (normArticle) {
      const art = doc.articles.find(
        (a) =>
          normalizeProvisionUnit(a.articleNo) === normArticle &&
          (!normClause || !a.clause || normalizeProvisionUnit(a.clause) === normClause) &&
          (!normPoint || !a.point || normalizeProvisionUnit(a.point) === normPoint),
      );
      if (!art) {
        return {
          query: params.doc,
          actId: doc.actId,
          officialRef: doc.shortOfficialRef,
          article: normArticle,
          clause: normClause,
          point: normPoint,
          onDate: params.onDate,
          tier: doc.tier,
          documentState: docState,
          articleState: 'phantom_article',
          authority: 'held',
          verified: false,
          dataAsOf: doc.dataAsOf,
          staleData,
          successors: doc.replacedBy,
          officialUrl: doc.officialUrl,
          reason: `phantom_article:Điều ${normArticle} không tồn tại trong ${doc.shortOfficialRef}`,
        };
      }

      if (params.onDate < art.effectiveFrom) {
        articleState = 'not_yet';
      } else if (art.effectiveTo && params.onDate > art.effectiveTo) {
        articleState = 'article_repealed';
      } else if (art.stateOverrides) {
        const override = art.stateOverrides.find(
          (ov) => params.onDate >= ov.from && (ov.to === null || params.onDate <= ov.to),
        );
        if (override) {
          articleState = override.state;
        }
      }
    }

    const articleBlocksAuthority =
      articleState === 'not_yet' ||
      articleState === 'article_repealed' ||
      articleState === 'phantom_article' ||
      articleState === 'absent';

    const authority: ProvisionAuthority = articleBlocksAuthority ? 'held' : 'supports';

    return {
      query: params.doc,
      actId: doc.actId,
      officialRef: doc.shortOfficialRef,
      article: normArticle,
      clause: normClause,
      point: normPoint,
      onDate: params.onDate,
      tier: doc.tier,
      documentState: docState,
      articleState,
      authority,
      verified: authority === 'supports' && !staleData,
      dataAsOf: doc.dataAsOf,
      staleData,
      successors: doc.replacedBy,
      officialUrl: doc.officialUrl,
      reason: articleBlocksAuthority
        ? `article_state_${articleState}_holds_authority`
        : staleData
          ? 'in_force_but_data_stale'
          : articleState === 'article_unverified'
            ? 'in_force_article_unverified_caution'
            : articleState === 'article_amended'
              ? 'in_force_article_amended'
              : 'verified_in_force',
    };
  }

  /**
   * Search the pinned legal corpus by keywords or document number.
   */
  searchCorpus(params: {
    readonly query: string;
    readonly onDate: CivilDate;
    readonly taxYear?: number;
    readonly tiers?: readonly (1 | 2)[];
    readonly limit?: number;
    readonly versionSetId?: string;
  }): readonly CorpusSearchHit[] {
    const snap = this.getSnapshot(params.versionSetId);
    const allowedTiers = new Set<number>(params.tiers ?? [1, 2]);
    const tokens = params.query
      .normalize('NFC')
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    const limit = Math.min(params.limit ?? 8, 8);

    const scored: { hit: CorpusSearchHit; score: number }[] = [];

    for (const doc of snap.documents) {
      if (!allowedTiers.has(doc.tier)) continue;
      const docState = this.evaluateDocumentState(doc, params.onDate);
      const authority: ProvisionAuthority =
        docState === 'in_force'
          ? 'supports'
          : docState === 'ended' &&
              params.taxYear !== undefined &&
              doc.appliesToTaxYearTo !== null &&
              params.taxYear <= doc.appliesToTaxYearTo
            ? 'historical_only'
            : 'held';

      for (const art of doc.articles) {
        const hay = `${doc.docNumber} ${doc.officialTitle} ${art.heading} ${art.summary} ${art.text}`
          .normalize('NFC')
          .toLowerCase();
        let score = 0;
        for (const tok of tokens) {
          if (hay.includes(tok)) score += 1;
        }
        if (score === 0) continue;
        // Boost in-force statutes
        if (docState === 'in_force' && doc.tier === 1) score += 2;
        scored.push({
          score,
          hit: {
            actId: doc.actId,
            officialRef: doc.shortOfficialRef,
            title: doc.officialTitle,
            article: art.articleNo,
            clause: art.clause,
            excerpt: art.summary,
            effectiveFrom: art.effectiveFrom,
            effectiveTo: art.effectiveTo,
            appliesToTaxYearFrom: doc.appliesToTaxYearFrom,
            appliesToTaxYearTo: doc.appliesToTaxYearTo,
            tier: doc.tier,
            documentState: docState,
            authority,
          },
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.hit);
  }
}
