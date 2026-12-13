import { randomUUID } from "node:crypto";
import type { CivilDate, LedgerClaim, ProvisionVerdict } from "@nobitax/legal-core";
import {
  calcAnnualPitFinalization,
  calcHkdTax,
  calcPenaltyAndInterest,
  calcRentalTax,
  calcSalaryPit,
  checkVnEInvoiceXml,
  DEFAULT_RULE_BUNDLE,
  generateTaxCalendarIcs,
  getRetrievalGuide,
  runRiskSnapshot,
  type HkdBusinessCategory,
  type RetrievalGuideSource,
} from "@nobitax/tax-engine";
import {
  ConsentRequiredError,
  requireDocumentConsent,
} from "@/lib/consent/service";
import type { NobitaxRepository, TaxEntityRecord } from "@/lib/db";
import { resolveDocumentInActiveScope } from "@/lib/entities/vault";
import { convertTaxEngineClaimsToLedger } from "./claims";
import { loadCompiledSkill } from "./skills";
import {
  evaluateEntityEvidence,
  getOrCreateEntityIntakeState,
  getValidityProjection,
  saveEntityIntakeState,
} from "./state";

/**
 * Exact 16-tool inventory in fixed alphabetical order for prompt-cache stability
 * (PRODUCT_AND_TOOLS.md §3 & ARCHITECTURE_PLAN.md §6.2).
 * ZERO tools accept `entity_id`, `taxpayer_key`, or `account_id` (I1.1-5).
 */
export const NOBI_TOOL_NAMES = [
  "calc_hkd_tax",
  "calc_late_penalty",
  "calc_pit_finalization",
  "calc_rental_tax",
  "calc_salary_pit",
  "check_invoice",
  "get_deliverable_status",
  "get_evidence_checklist",
  "get_reconciliation",
  "get_retrieval_guide",
  "get_tax_calendar",
  "load_skill",
  "lookup_legal_provision",
  "propose_declared_fact",
  "run_risk_snapshot",
  "search_legal_corpus",
] as const;

export type NobiToolName = (typeof NOBI_TOOL_NAMES)[number];

export interface OpenRouterToolDefinition {
  type: "function";
  function: {
    name: NobiToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Fixed-order OpenAI/OpenRouter tool schemas for prompt-cache prefix byte stability.
 * Deliberately contains ZERO `entity_id`, `taxpayer_key`, or `account_id` parameters.
 */
export const NOBI_TOOL_SCHEMAS: readonly OpenRouterToolDefinition[] = Object.freeze([
  {
    type: "function",
    function: {
      name: "calc_hkd_tax",
      description:
        "Compute HKD VAT & PIT on person-year revenue, or compare percentage vs profit method (with Decree 398 PIT-only relief).",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["compute", "compare"] },
          tax_year: { type: "integer" },
          period: { type: "string", enum: ["Q1", "Q2", "Q3", "Q4", "year"] },
          method: { type: "string", enum: ["percentage", "profit"] },
          source: { type: "string", enum: ["vault", "stated"] },
          lines: {
            type: "array",
            items: {
              type: "object",
              properties: {
                activity: {
                  type: "string",
                  enum: [
                    "distribution",
                    "services",
                    "production",
                    "digital_content",
                    "other",
                  ],
                },
                revenue: { type: "integer" },
                expenses: { type: "integer" },
              },
              required: ["activity", "revenue"],
            },
          },
          other_business_activity: {
            type: "string",
            enum: ["none_declared", "included"],
          },
          resident: { type: "boolean" },
          platform_withheld: {
            type: "object",
            properties: {
              has_statement: { type: "boolean" },
              vat: { type: "integer" },
              pit: { type: "integer" },
            },
          },
          hypothetical: { type: "boolean" },
        },
        required: ["mode", "tax_year", "period", "source"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calc_late_penalty",
      description:
        "Compute estimated individual/HKD late-filing administrative penalty band and 0.03%/day late-payment interest.",
      parameters: {
        type: "object",
        properties: {
          obligation: { type: "string" },
          tax_year: { type: "integer" },
          due_date: { type: "string" },
          filed_date: { type: "string" },
          explicit_days_late: { type: "integer" },
          tax_amount: { type: "integer" },
          paid_date: { type: "string" },
          as_of: { type: "string" },
          has_mitigating_circumstances: { type: "boolean" },
          self_corrected_before_inspection: { type: "boolean" },
        },
        required: ["obligation", "due_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calc_pit_finalization",
      description:
        "Compute annual multi-source PIT finalization duty (self-finalize vs authorize) and exact refund/due balance.",
      parameters: {
        type: "object",
        properties: {
          tax_year: { type: "integer" },
          sources: {
            type: "array",
            items: {
              type: "object",
              properties: {
                payer_ref: { type: "string" },
                kind: {
                  type: "string",
                  enum: ["contract_salary", "casual", "foreign"],
                },
                income: { type: "integer" },
                insurance: { type: "integer" },
                tax_withheld: { type: "integer" },
                months: { type: "integer" },
                has_withholding_certificate: { type: "boolean" },
              },
              required: [
                "payer_ref",
                "kind",
                "income",
                "insurance",
                "tax_withheld",
                "months",
              ],
            },
          },
          dependents: {
            type: "array",
            items: {
              type: "object",
              properties: {
                months: { type: "integer" },
                monthly_income: { type: "integer" },
                registered_by_year_end: { type: "boolean" },
              },
              required: ["months"],
            },
          },
          claims: {
            type: "array",
            items: {
              type: "object",
              properties: {
                kind: {
                  type: "string",
                  enum: ["medical", "education", "pension", "charity"],
                },
                amount: { type: "integer" },
                months: { type: "integer" },
              },
              required: ["kind", "amount"],
            },
          },
        },
        required: ["tax_year", "sources", "dependents"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calc_rental_tax",
      description:
        "Compute Vietnam property/premises rental VAT and PIT for an explicit tax year.",
      parameters: {
        type: "object",
        properties: {
          tax_year: { type: "integer" },
          contracts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                annual_rent: { type: "integer" },
                months: { type: "integer" },
              },
              required: ["annual_rent", "months"],
            },
          },
        },
        required: ["tax_year", "contracts"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calc_salary_pit",
      description:
        "Compute monthly salary PIT (gross to net) using exact rule tables for the explicit tax year (e.g., 2025 vs 2026).",
      parameters: {
        type: "object",
        properties: {
          tax_year: { type: "integer" },
          month: { type: "integer" },
          gross: { type: "integer" },
          region: { type: "integer", enum: [1, 2, 3, 4] },
          dependents: { type: "integer" },
          insurance_base: { type: "integer" },
          voluntary_pension_monthly: { type: "integer" },
          charity_donation: { type: "integer" },
        },
        required: ["tax_year", "gross", "region", "dependents"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_invoice",
      description:
        "Check an uploaded Circular 78 / QD 1450 XML e-invoice inside the active entity scope (local check only, never queries GDT).",
      parameters: {
        type: "object",
        properties: {
          document_ref: { type: "string" },
        },
        required: ["document_ref"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_deliverable_status",
      description:
        "Check status of a paid deliverable run in the active entity scope, optionally expanding its frozen 14-rule risk scorecard.",
      parameters: {
        type: "object",
        properties: {
          run_ref: { type: "string" },
          expand: { type: "string", enum: ["scorecard"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_evidence_checklist",
      description:
        "Inspect cell-level evidence completeness and detected gaps for the active entity and tax year.",
      parameters: {
        type: "object",
        properties: {
          sku: { type: "string", enum: ["risk_audit", "filing_pack"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_reconciliation",
      description:
        "Reconcile books, bank inflows, and marketplace settlements for the active entity in a period (counterparties anonymized).",
      parameters: {
        type: "object",
        properties: {
          period: { type: "string" },
        },
        required: ["period"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_retrieval_guide",
      description:
        "Fetch verified step-by-step instructions to export a tax document from a supported software or bank app.",
      parameters: {
        type: "object",
        properties: {
          source: {
            type: "string",
            enum: [
              "misa",
              "kiotviet",
              "sapo",
              "shopee",
              "tiktok_shop",
              "etax_mobile",
              "bank",
              "hr",
            ],
          },
          bank: { type: "string" },
          goal: { type: "string" },
        },
        required: ["source", "goal"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_tax_calendar",
      description:
        "Return filing and payment deadlines for the active entity with weekend/holiday shifts applied.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          hkd_band: {
            type: "string",
            enum: ["exempt_le_1b", "percentage_1b_3b", "profit_gt_3b"],
          },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "load_skill",
      description: "Load the compiled procedural body of one of the 12 Nobi tax skills.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "lookup_legal_provision",
      description:
        "Inspect official article text or document validity status in the pinned ValidityProjection on an explicit date.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["text", "status"] },
          doc: { type: "string" },
          docs: { type: "array", items: { type: "string" } },
          article: { type: "string" },
          clause: { type: "string" },
          point: { type: "string" },
          on: { type: "string" },
          target_tax_year: { type: "integer" },
        },
        required: ["mode", "on"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_declared_fact",
      description:
        "Propose storing a user-declared tax fact (returns pending_confirmation; never mutates until user presses confirm).",
      parameters: {
        type: "object",
        properties: {
          fact: {
            type: "string",
            enum: [
              "tax_registered",
              "return_filed",
              "method_chosen",
              "einvoice_registered",
              "bank_accounts_notified",
              "dependents_registered",
              "resident_status",
              "other_business_activity",
            ],
          },
          value: { type: "string" },
          date: { type: "string" },
        },
        required: ["fact", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_risk_snapshot",
      description:
        "Run the free 4-rule self-declared risk snapshot (R01, R03, R05, R11). Structurally incapable of returning green.",
      parameters: {
        type: "object",
        properties: {
          answers: {
            type: "object",
            properties: {
              business_revenue_ytd_all_activities: { type: "integer" },
              last_return_due_date: { type: "string" },
              last_return_filed: { type: "string" },
              last_return_tax_due: { type: "integer" },
              einvoice_registered: { type: "boolean" },
              income_sources: { type: "integer" },
              crossed_threshold_on: { type: "string" },
              casual_monthly_avg: { type: "integer" },
              claims_medical_or_education: { type: "boolean" },
            },
          },
        },
        required: ["answers"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_legal_corpus",
      description:
        "Search the reviewed official Vietnam tax legal corpus filtered by effective date and tax period.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          period: {
            type: "object",
            properties: {
              tax_year: { type: "integer" },
              on: { type: "string" },
            },
          },
          tiers: { type: "array", items: { type: "integer", enum: [1, 2] } },
          limit: { type: "integer" },
        },
        required: ["query"],
      },
    },
  },
]);

export type ToolResultStatus =
  | "ok"
  | "needs_input"
  | "insufficient_evidence"
  | "uncertain"
  | "not_found"
  | "pending_confirmation"
  | "wrong_entity"
  | "error";

export interface MissingToolItem {
  key: string;
  kind:
    | "document"
    | "period"
    | "source"
    | "declared_fact"
    | "blurry_field"
    | "sibling_entity"
    | "parameter";
  detail: string;
  guide_id?: string;
}

export interface ToolResult<T = unknown> {
  status: ToolResultStatus;
  data?: T;
  missing?: MissingToolItem[];
  as_of: CivilDate;
  version_set: string;
  claims: LedgerClaim[];
  card?: { kind: string; ref: string; payload?: Record<string, unknown> };
  hypothetical?: true;
  trace_id: string;
}

export interface ToolExecutionContext {
  accountId: string;
  entity: TaxEntityRecord;
  asOfDate: CivilDate;
  versionSetId: string;
  repo: NobitaxRepository;
  /** Optional deliverable resolver injected to avoid circular module coupling */
  resolveDeliverableStatus?: (input: {
    accountId: string;
    entityId: string;
    runRef?: string;
  }) => Promise<Record<string, unknown> | null>;
}

function makeBaseResult<T>(
  ctx: ToolExecutionContext,
  status: ToolResultStatus,
  rest: Partial<Omit<ToolResult<T>, "status" | "as_of" | "version_set" | "trace_id">> = {},
): ToolResult<T> {
  return {
    status,
    as_of: ctx.asOfDate,
    version_set: ctx.versionSetId,
    claims: rest.claims ?? [],
    data: rest.data,
    missing: rest.missing,
    card: rest.card,
    hypothetical: rest.hypothetical,
    trace_id: `tr_${randomUUID().slice(0, 12)}`,
  };
}

async function checkDocConsent(ctx: ToolExecutionContext): Promise<boolean> {
  try {
    await requireDocumentConsent(ctx.accountId, () => true, undefined, ctx.repo);
    return true;
  } catch (err) {
    if (err instanceof ConsentRequiredError) return false;
    throw err;
  }
}

export async function executeNobiTool(
  toolName: NobiToolName,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<ToolResult> {
  const projection = getValidityProjection();
  const pinnedProjectionVersion = projection.getActiveVersionSetId();
  const engineScope = {
    taxpayerKey: ctx.entity.taxpayerKey,
    entityId: ctx.entity.id,
    asOfDate: ctx.asOfDate,
    versionSet: ctx.versionSetId,
    hypothetical: args.hypothetical === true ? true : undefined,
  };

  switch (toolName) {
    case "load_skill": {
      const name = String(args.name ?? "");
      const skill = loadCompiledSkill(name);
      if (!skill) {
        return makeBaseResult(ctx, "not_found", {
          data: { message: `Skill "${name}" not found.` },
        });
      }
      return makeBaseResult(ctx, "ok", {
        data: { name: skill.name, title: skill.title, body: skill.body },
      });
    }

    case "search_legal_corpus": {
      const query = String(args.query ?? "").trim();
      const periodObj = (args.period ?? {}) as { tax_year?: number; on?: string };
      const onDate = periodObj.on ?? ctx.asOfDate;
      const taxYear = periodObj.tax_year ?? ctx.entity.taxYear;
      const tiers = Array.isArray(args.tiers)
        ? (args.tiers.filter((t) => t === 1 || t === 2) as (1 | 2)[])
        : ([1, 2] as (1 | 2)[]);
      const limit = typeof args.limit === "number" ? Math.min(8, Math.max(1, args.limit)) : 6;

      const hits = projection.searchCorpus({
        query,
        onDate,
        taxYear,
        tiers,
        limit,
        versionSetId: pinnedProjectionVersion,
      });

      if (hits.length === 0) {
        return makeBaseResult(ctx, "not_found", {
          data: { hits: [] },
        });
      }

      const claims: LedgerClaim[] = [];
      const formattedHits = hits.map((h, i) => {
        const citationId = `${h.actId}:d${h.article}${h.clause ? `:k${h.clause}` : ""}`;
        if (h.authority !== "held") {
          claims.push({
            claimId: `legal_hit_${i + 1}`,
            field: `legal.corpus.${h.actId}.d${h.article}`,
            labelVi: h.title,
            labelEn: h.title,
            role: "rule",
            taxpayerKey: ctx.entity.taxpayerKey,
            entityId: ctx.entity.id,
            period: { taxYear },
            polarity: "neutral",
            operator: "=",
            value: { kind: "text", text: h.excerpt },
            qualifiers:
              h.authority === "historical_only"
                ? ["historical_only"]
                : h.tier === 2
                  ? ["guidance"]
                  : ["final"],
            citation: {
              citationId,
              actId: h.actId,
              article: h.article,
              clause: h.clause,
              historicalOnly: h.authority === "historical_only" ? true : undefined,
            },
            versionSet: ctx.versionSetId,
            required: false,
          });
        }
        return {
          citation_id: citationId,
          act_id: h.actId,
          official_ref: h.officialRef,
          title: h.title,
          article: h.article,
          clause: h.clause,
          excerpt: h.excerpt,
          effective: [h.effectiveFrom, h.effectiveTo] as [string, string | null],
          applies_to_periods: [
            h.appliesToTaxYearFrom !== null ? String(h.appliesToTaxYearFrom) : "",
            h.appliesToTaxYearTo !== null ? String(h.appliesToTaxYearTo) : null,
          ],
          tier: h.tier,
          document_status: h.documentState,
          authority: h.authority,
        };
      });

      return makeBaseResult(ctx, "ok", {
        data: { hits: formattedHits },
        claims,
      });
    }

    case "lookup_legal_provision": {
      const mode = args.mode === "status" ? "status" : "text";
      const onDate = typeof args.on === "string" && args.on ? args.on : ctx.asOfDate;
      const targetTaxYear =
        typeof args.target_tax_year === "number" ? args.target_tax_year : undefined;

      if (mode === "status") {
        const docs = Array.isArray(args.docs)
          ? args.docs.map(String).slice(0, 10)
          : args.doc
            ? [String(args.doc)]
            : [];
        if (docs.length === 0) {
          return makeBaseResult(ctx, "needs_input", {
            missing: [{ key: "docs", kind: "parameter", detail: "Danh sách số hiệu văn bản cần tra hiệu lực." }],
          });
        }
        const results = docs.map((d) =>
          projection.lookupProvision({
            doc: d,
            onDate,
            targetTaxYear,
            versionSetId: pinnedProjectionVersion,
          }),
        );
        const claims: LedgerClaim[] = results.map((v, idx) =>
          buildProvisionStatusClaim(v, idx + 1, ctx, targetTaxYear ?? ctx.entity.taxYear),
        );
        return makeBaseResult(ctx, "ok", {
          data: { mode: "status", results },
          claims,
        });
      }

      const doc = String(args.doc ?? "").trim();
      const article = args.article !== undefined ? String(args.article) : undefined;
      const clause = args.clause !== undefined ? String(args.clause) : undefined;
      const point = args.point !== undefined ? String(args.point) : undefined;

      const verdict = projection.lookupProvision({
        doc,
        article,
        clause,
        point,
        onDate,
        targetTaxYear,
        historicalRoleRequested: targetTaxYear !== undefined && targetTaxYear < 2026,
        versionSetId: pinnedProjectionVersion,
      });

      if (verdict.documentState === "ambiguous") {
        return makeBaseResult(ctx, "needs_input", {
          data: { mode: "text", verdict },
          missing: [
            {
              key: "doc",
              kind: "parameter",
              detail: `Số hiệu "${doc}" trùng nhiều văn bản: ${(verdict.candidates ?? []).join("; ")}`,
            },
          ],
        });
      }
      if (verdict.documentState === "absent" || verdict.articleState === "phantom_article") {
        return makeBaseResult(ctx, "not_found", {
          data: { mode: "text", verdict },
        });
      }

      const snap = projection.getSnapshot(pinnedProjectionVersion);
      const docObj = snap.documents.find((d) => d.actId === verdict.actId);
      const artObj = docObj?.articles.find(
        (a) => a.articleNo.toLowerCase() === (verdict.article ?? "").toLowerCase(),
      );
      const statusClaim = buildProvisionStatusClaim(
        verdict,
        1,
        ctx,
        targetTaxYear ?? ctx.entity.taxYear,
      );

      return makeBaseResult(ctx, verdict.authority === "held" ? "uncertain" : "ok", {
        data: {
          mode: "text",
          verdict,
          text: artObj?.text ?? docObj?.officialTitle ?? "",
          summary: artObj?.summary ?? "",
          effective: [docObj?.effectiveFrom ?? "", docObj?.effectiveTo ?? null],
          amended_by: artObj?.amendedBy ?? [],
          successors: verdict.successors,
        },
        claims: [statusClaim],
      });
    }

    case "calc_salary_pit": {
      if (ctx.entity.entityType === "sme") {
        return makeBaseResult(ctx, "wrong_entity", {
          data: { reason: "SME entity supports law lookup only in v1." },
        });
      }
      const taxYear = Number(args.tax_year ?? ctx.entity.taxYear);
      const res = calcSalaryPit(
        {
          taxYear,
          month: typeof args.month === "number" ? args.month : undefined,
          gross: Number(args.gross),
          region: Number(args.region ?? 1) as 1 | 2 | 3 | 4,
          dependents: Number(args.dependents ?? 0),
          insuranceBase:
            typeof args.insurance_base === "number" ? args.insurance_base : undefined,
          voluntaryPensionMonthly:
            typeof args.voluntary_pension_monthly === "number"
              ? args.voluntary_pension_monthly
              : undefined,
          charityDonation:
            typeof args.charity_donation === "number" ? args.charity_donation : undefined,
        },
        engineScope,
        DEFAULT_RULE_BUNDLE,
      );
      const claims = convertTaxEngineClaimsToLedger({
        claims: res.claims,
        claimPrefix: `sal_${taxYear}`,
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });
      return makeBaseResult(ctx, mapEngineStatus(res.status), {
        data: res.data,
        missing: res.missing.map((m) => ({
          key: m.key,
          kind: m.kind,
          detail: m.detail,
          guide_id: m.guideId,
        })),
        claims,
        card: res.data
          ? {
              kind: "calc_salary_pit",
              ref: `sal_${taxYear}`,
              payload: res.data as unknown as Record<string, unknown>,
            }
          : undefined,
        hypothetical: res.hypothetical,
      });
    }

    case "calc_pit_finalization": {
      if (ctx.entity.entityType === "sme") {
        return makeBaseResult(ctx, "wrong_entity");
      }
      const taxYear = Number(args.tax_year ?? ctx.entity.taxYear);
      const rawSources = Array.isArray(args.sources) ? args.sources : [];
      const rawDeps = Array.isArray(args.dependents) ? args.dependents : [];
      const rawClaims = Array.isArray(args.claims) ? args.claims : [];

      const res = calcAnnualPitFinalization(
        {
          taxYear,
          sources: rawSources.map((s) => {
            const obj = s as Record<string, unknown>;
            return {
              payerRef: String(obj.payer_ref ?? "PAYER_1"),
              kind: (obj.kind as "contract_salary" | "casual" | "foreign") ?? "contract_salary",
              annualIncome: Number(obj.income ?? 0),
              annualInsurance: Number(obj.insurance ?? 0),
              taxWithheld: Number(obj.tax_withheld ?? 0),
              months: Number(obj.months ?? 12),
              hasWithholdingCertificate:
                obj.has_withholding_certificate === undefined
                  ? undefined
                  : Boolean(obj.has_withholding_certificate),
            };
          }),
          dependents: rawDeps.map((d) => {
            const obj = d as Record<string, unknown>;
            return {
              months: Number(obj.months ?? 12),
              monthlyIncome:
                typeof obj.monthly_income === "number" ? obj.monthly_income : undefined,
              registeredByYearEnd:
                obj.registered_by_year_end === undefined
                  ? undefined
                  : Boolean(obj.registered_by_year_end),
            };
          }),
          deductionClaims: rawClaims.map((c) => {
            const obj = c as Record<string, unknown>;
            return {
              kind: (obj.kind as "medical" | "education" | "pension" | "charity") ?? "medical",
              amount: Number(obj.amount ?? 0),
              months: typeof obj.months === "number" ? obj.months : undefined,
            };
          }),
        },
        engineScope,
        DEFAULT_RULE_BUNDLE,
      );

      const claims = convertTaxEngineClaimsToLedger({
        claims: res.claims,
        claimPrefix: `pitfin_${taxYear}`,
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });

      return makeBaseResult(ctx, mapEngineStatus(res.status), {
        data: res.data,
        missing: res.missing.map((m) => ({
          key: m.key,
          kind: m.kind,
          detail: m.detail,
          guide_id: m.guideId,
        })),
        claims,
        card: res.data
          ? {
              kind: "calc_pit_finalization",
              ref: `pitfin_${taxYear}`,
              payload: res.data as unknown as Record<string, unknown>,
            }
          : undefined,
      });
    }

    case "calc_hkd_tax": {
      if (ctx.entity.entityType === "sme") {
        return makeBaseResult(ctx, "wrong_entity");
      }
      const taxYear = Number(args.tax_year ?? ctx.entity.taxYear);
      const mode = args.mode === "compare" ? "compare" : "single";
      const source = args.source === "vault" ? "vault" : "stated";
      const period = (args.period as "Q1" | "Q2" | "Q3" | "Q4" | "year") ?? "year";
      const method =
        args.method === "profit"
          ? "profit"
          : args.method === "percentage"
            ? "percentage"
            : undefined;

      let linesInput: Array<{
        entityId: string;
        lineId: string;
        category: HkdBusinessCategory;
        annualRevenue: number;
        annualExpenses?: number;
        siblingComplete?: boolean;
      }> = [];

      if (source === "vault") {
        const evaluated = await evaluateEntityEvidence(ctx.entity, ctx.repo);
        linesInput = evaluated.personYearHkdLines.map((l, idx) => ({
          entityId: l.entityId,
          lineId: `vault_line_${idx + 1}`,
          category: "distribution",
          annualRevenue: l.revenue,
          siblingComplete: l.complete,
        }));
      } else {
        const rawLines = Array.isArray(args.lines) ? args.lines : [];
        linesInput = rawLines.map((l, idx) => {
          const obj = l as Record<string, unknown>;
          return {
            entityId: ctx.entity.id,
            lineId: `stated_line_${idx + 1}`,
            category: (obj.activity as HkdBusinessCategory) ?? "distribution",
            annualRevenue: Number(obj.revenue ?? 0),
            annualExpenses:
              typeof obj.expenses === "number" ? obj.expenses : undefined,
          };
        });
      }

      const pw = args.platform_withheld as
        | { has_statement?: boolean; vat?: number; pit?: number }
        | undefined;

      const res = calcHkdTax(
        {
          mode,
          taxYear,
          period,
          method,
          source,
          otherBusinessActivityDeclared:
            args.other_business_activity === "none_declared" ||
            args.other_business_activity === "included"
              ? args.other_business_activity
              : undefined,
          resident: typeof args.resident === "boolean" ? args.resident : undefined,
          lines: linesInput,
          platformWithholding: pw
            ? {
                hasStatement: Boolean(pw.has_statement),
                vatWithheld: pw.vat,
                pitWithheld: pw.pit,
              }
            : undefined,
        },
        engineScope,
        DEFAULT_RULE_BUNDLE,
      );

      const claims = convertTaxEngineClaimsToLedger({
        claims: res.claims,
        claimPrefix: `hkd_${taxYear}`,
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });

      return makeBaseResult(ctx, mapEngineStatus(res.status), {
        data: res.data,
        missing: res.missing.map((m) => ({
          key: m.key,
          kind: m.kind,
          detail: m.detail,
          guide_id: m.guideId,
        })),
        claims,
        card: res.data
          ? {
              kind: mode === "compare" ? "hkd_method_compare" : "calc_hkd_tax",
              ref: `hkd_${taxYear}_${mode}`,
              payload: res.data as unknown as Record<string, unknown>,
            }
          : undefined,
        hypothetical: res.hypothetical,
      });
    }

    case "calc_rental_tax": {
      if (ctx.entity.entityType === "sme") {
        return makeBaseResult(ctx, "wrong_entity");
      }
      const taxYear = Number(args.tax_year ?? ctx.entity.taxYear);
      const rawContracts = Array.isArray(args.contracts) ? args.contracts : [];
      const res = calcRentalTax(
        {
          taxYear,
          contracts: rawContracts.map((c, idx) => {
            const obj = c as Record<string, unknown>;
            return {
              contractId: `c_${idx + 1}`,
              annualRent: Number(obj.annual_rent ?? 0),
              months: Number(obj.months ?? 12),
            };
          }),
        },
        engineScope,
        DEFAULT_RULE_BUNDLE,
      );
      const claims = convertTaxEngineClaimsToLedger({
        claims: res.claims,
        claimPrefix: `rent_${taxYear}`,
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });
      return makeBaseResult(ctx, mapEngineStatus(res.status), {
        data: res.data,
        missing: res.missing.map((m) => ({
          key: m.key,
          kind: m.kind,
          detail: m.detail,
        })),
        claims,
        card: res.data
          ? {
              kind: "calc_rental_tax",
              ref: `rent_${taxYear}`,
              payload: res.data as unknown as Record<string, unknown>,
            }
          : undefined,
      });
    }

    case "calc_late_penalty": {
      const taxYear = Number(args.tax_year ?? ctx.entity.taxYear);
      const res = calcPenaltyAndInterest(
        {
          obligation: String(args.obligation ?? "Tờ khai thuế"),
          taxYear,
          dueDate: String(args.due_date ?? ""),
          filedDate: typeof args.filed_date === "string" ? args.filed_date : undefined,
          explicitDaysLate:
            typeof args.explicit_days_late === "number"
              ? args.explicit_days_late
              : undefined,
          taxAmount: typeof args.tax_amount === "number" ? args.tax_amount : undefined,
          paidDate: typeof args.paid_date === "string" ? args.paid_date : undefined,
          hasMitigatingCircumstances:
            args.has_mitigating_circumstances === true,
          selfCorrectedBeforeInspection:
            args.self_corrected_before_inspection === true,
        },
        {
          ...engineScope,
          asOfDate:
            typeof args.as_of === "string" && args.as_of
              ? args.as_of
              : ctx.asOfDate,
        },
        DEFAULT_RULE_BUNDLE,
      );
      const claims = convertTaxEngineClaimsToLedger({
        claims: res.claims,
        claimPrefix: `pen_${taxYear}`,
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });
      return makeBaseResult(ctx, mapEngineStatus(res.status), {
        data: res.data,
        missing: res.missing.map((m) => ({
          key: m.key,
          kind: m.kind,
          detail: m.detail,
        })),
        claims,
        card: res.data
          ? {
              kind: "calc_late_penalty",
              ref: `pen_${taxYear}`,
              payload: res.data as unknown as Record<string, unknown>,
            }
          : undefined,
      });
    }

    case "get_tax_calendar": {
      const res = generateTaxCalendarIcs(
        {
          entityType: ctx.entity.entityType,
          taxYear: ctx.entity.taxYear,
          hkdBand: args.hkd_band as
            | "exempt_le_1b"
            | "percentage_1b_3b"
            | "profit_gt_3b"
            | undefined,
          fromDate: typeof args.from === "string" ? args.from : undefined,
          toDate: typeof args.to === "string" ? args.to : undefined,
          entityDisplayName: ctx.entity.customName,
        },
        engineScope,
        DEFAULT_RULE_BUNDLE,
      );
      const claims = convertTaxEngineClaimsToLedger({
        claims: res.claims,
        claimPrefix: `cal_${ctx.entity.taxYear}`,
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });
      return makeBaseResult(ctx, mapEngineStatus(res.status), {
        data: res.data ? { items: res.data.events } : undefined,
        claims,
        card: res.data
          ? {
              kind: "tax_calendar",
              ref: `cal_${ctx.entity.id}_${ctx.entity.taxYear}`,
              payload: { events: res.data.events },
            }
          : undefined,
      });
    }

    case "get_retrieval_guide": {
      const source = String(args.source ?? "") as RetrievalGuideSource;
      const bank = typeof args.bank === "string" ? args.bank : undefined;
      const guide = getRetrievalGuide(source, ctx.asOfDate, bank);
      if (!guide) {
        return makeBaseResult(ctx, "not_found", {
          data: { message: `Chưa có hướng dẫn đã xác minh cho nguồn "${source}".` },
        });
      }
      return makeBaseResult(ctx, "ok", {
        data: guide,
        card: {
          kind: "retrieval_guide",
          ref: guide.guideId,
          payload: guide as unknown as Record<string, unknown>,
        },
      });
    }

    case "get_evidence_checklist": {
      const hasDocConsent = await checkDocConsent(ctx);
      if (!hasDocConsent) {
        return makeBaseResult(ctx, "needs_input", {
          missing: [
            {
              key: "sensitive_doc_processing",
              kind: "declared_fact",
              detail:
                "Cần xác nhận đồng ý xử lý chứng từ (sensitive_doc_processing) trước khi mở danh mục kiểm tra chứng từ trong kho hồ sơ.",
            },
          ],
          card: { kind: "scoped_document_consent_sheet", ref: "consent_doc" },
        });
      }
      const evaluated = await evaluateEntityEvidence(ctx.entity, ctx.repo);
      return makeBaseResult(ctx, "ok", {
        data: {
          complete: evaluated.gapAnalysis.complete,
          done: evaluated.gapAnalysis.doneCount,
          total: evaluated.gapAnalysis.totalCount,
          checklist_title: evaluated.gapAnalysis.checklistTitle,
          cells: evaluated.gapAnalysis.cells,
          blockers: evaluated.gapAnalysis.blockers,
          evidence_revision: ctx.entity.evidenceRevision,
        },
        card: {
          kind: "evidence_checklist",
          ref: `chk_${ctx.entity.id}_r${ctx.entity.evidenceRevision}`,
          payload: {
            complete: evaluated.gapAnalysis.complete,
            done: evaluated.gapAnalysis.doneCount,
            total: evaluated.gapAnalysis.totalCount,
            cells: evaluated.gapAnalysis.cells,
            blockers: evaluated.gapAnalysis.blockers,
          },
        },
      });
    }

    case "get_reconciliation": {
      const hasDocConsent = await checkDocConsent(ctx);
      if (!hasDocConsent) {
        return makeBaseResult(ctx, "needs_input", {
          missing: [
            {
              key: "sensitive_doc_processing",
              kind: "declared_fact",
              detail:
                "Cần xác nhận đồng ý xử lý chứng từ (sensitive_doc_processing) trước khi đối soát sao kê và sổ sách.",
            },
          ],
          card: { kind: "scoped_document_consent_sheet", ref: "consent_doc" },
        });
      }
      const period = String(args.period ?? `${ctx.entity.taxYear}`);
      const state = getOrCreateEntityIntakeState(ctx.entity);
      const booksTotal = state.ledgerEntries
        .filter((e) => e.sourceKind === "misa_sales" && e.direction === "inflow")
        .reduce((s, e) => s + e.amount, 0);
      const bankTotal = state.ledgerEntries
        .filter(
          (e) =>
            e.sourceKind === "bank_statement" &&
            e.direction === "inflow" &&
            e.counterpartyClass !== "internal_transfer" &&
            e.counterpartyClass !== "loan_or_refund",
        )
        .reduce((s, e) => s + e.amount, 0);
      const platformTotal = state.ledgerEntries
        .filter(
          (e) =>
            (e.sourceKind === "shopee_settlement" ||
              e.sourceKind === "tiktok_settlement") &&
            e.direction === "inflow",
        )
        .reduce((s, e) => s + e.amount, 0);
      const excludedTotal = state.ledgerEntries
        .filter(
          (e) =>
            e.sourceKind === "bank_statement" &&
            e.direction === "inflow" &&
            (e.counterpartyClass === "internal_transfer" ||
              e.counterpartyClass === "loan_or_refund"),
        )
        .reduce((s, e) => s + e.amount, 0);
      const unclassifiedTotal = state.ledgerEntries
        .filter(
          (e) =>
            e.sourceKind === "bank_statement" &&
            e.direction === "inflow" &&
            e.counterpartyClass === "unclassified",
        )
        .reduce((s, e) => s + e.amount, 0);

      if (booksTotal === 0 && bankTotal === 0 && platformTotal === 0) {
        return makeBaseResult(ctx, "insufficient_evidence", {
          missing: [
            {
              key: "reconciliation_sources",
              kind: "document",
              detail:
                "Cần tải tối thiểu sao kê ngân hàng và sổ doanh thu / báo cáo sàn để đối soát.",
              guide_id: "bank",
            },
          ],
        });
      }

      const unbookedInflows = Math.max(0, bankTotal - booksTotal);
      const bookedNotSeen = Math.max(0, booksTotal - bankTotal);
      const platformVsBooks = Math.abs(platformTotal - booksTotal);
      const base = Math.max(booksTotal, bankTotal, 1);
      const material =
        unbookedInflows > Math.max(Math.floor(base * 0.05), 20_000_000) ||
        unclassifiedTotal > 20_000_000;

      const claims: LedgerClaim[] = [
        {
          claimId: "rec_books",
          field: "reconciliation.books_total",
          labelVi: "Tổng doanh thu ghi sổ",
          labelEn: "Total booked revenue",
          role: "result",
          taxpayerKey: ctx.entity.taxpayerKey,
          entityId: ctx.entity.id,
          period: { taxYear: ctx.entity.taxYear, part: period },
          polarity: "neutral",
          operator: "=",
          value: { kind: "money", vnd: booksTotal },
          qualifiers: ["final"],
          versionSet: ctx.versionSetId,
          required: false,
        },
        {
          claimId: "rec_bank",
          field: "reconciliation.bank_inflows",
          labelVi: "Tổng dòng tiền kinh doanh vào ngân hàng",
          labelEn: "Total business bank inflows",
          role: "result",
          taxpayerKey: ctx.entity.taxpayerKey,
          entityId: ctx.entity.id,
          period: { taxYear: ctx.entity.taxYear, part: period },
          polarity: "neutral",
          operator: "=",
          value: { kind: "money", vnd: bankTotal },
          qualifiers: ["final"],
          versionSet: ctx.versionSetId,
          required: false,
        },
        {
          claimId: "rec_unclassified",
          field: "reconciliation.unclassified_inflows",
          labelVi: "Khoản tiền vào chưa phân loại",
          labelEn: "Unclassified bank inflows",
          role: "result",
          taxpayerKey: ctx.entity.taxpayerKey,
          entityId: ctx.entity.id,
          period: { taxYear: ctx.entity.taxYear, part: period },
          polarity: "neutral",
          operator: "=",
          value: { kind: "money", vnd: unclassifiedTotal },
          qualifiers: ["final"],
          versionSet: ctx.versionSetId,
          required: false,
        },
      ];

      return makeBaseResult(ctx, "ok", {
        data: {
          period,
          books_total: booksTotal,
          bank_inflows: bankTotal,
          platform_total: platformTotal,
          unbooked_inflows: unbookedInflows,
          booked_not_seen: bookedNotSeen,
          platform_vs_books: platformVsBooks,
          excluded_total: excludedTotal,
          unclassified_total: unclassifiedTotal,
          material,
        },
        claims,
        card: {
          kind: "reconciliation",
          ref: `rec_${ctx.entity.id}_${period}`,
        },
      });
    }

    case "check_invoice": {
      const hasDocConsent = await checkDocConsent(ctx);
      if (!hasDocConsent) {
        return makeBaseResult(ctx, "needs_input", {
          missing: [
            {
              key: "sensitive_doc_processing",
              kind: "declared_fact",
              detail:
                "Cần xác nhận đồng ý xử lý chứng từ trước khi kiểm tra file hóa đơn điện tử XML.",
            },
          ],
          card: { kind: "scoped_document_consent_sheet", ref: "consent_doc" },
        });
      }
      const docRef = String(args.document_ref ?? "").trim();
      const doc = await resolveDocumentInActiveScope(ctx.entity, docRef, ctx.repo);
      if (!doc) {
        return makeBaseResult(ctx, "not_found", {
          data: { message: "Không tìm thấy hóa đơn trong phạm vi chủ thể hiện tại." },
        });
      }
      const state = getOrCreateEntityIntakeState(ctx.entity);
      const xml = state.invoiceXmlByDocId[doc.id];
      if (!xml) {
        return makeBaseResult(ctx, "error", {
          data: { message: "Chứng từ này không phải file hóa đơn điện tử XML hợp lệ." },
        });
      }
      const report = checkVnEInvoiceXml(xml, {
        expectedTaxYear: ctx.entity.taxYear,
      });
      return makeBaseResult(ctx, "ok", {
        data: {
          valid: report.valid,
          checks: report.checks,
          note: report.note,
        },
        card: {
          kind: "invoice_check",
          ref: doc.id,
          payload: { valid: report.valid, checks: report.checks, note: report.note },
        },
      });
    }

    case "propose_declared_fact": {
      // NEVER mutates state directly — returns pending_confirmation for explicit user button press (§3.1)
      const fact = String(args.fact ?? "").trim();
      const value = String(args.value ?? "").trim();
      const date = typeof args.date === "string" ? args.date : ctx.asOfDate;
      return makeBaseResult(ctx, "pending_confirmation", {
        data: {
          fact,
          value,
          date,
          requires_user_button: true,
          evidence_revision: ctx.entity.evidenceRevision,
        },
        card: {
          kind: "confirm_declared_fact",
          ref: `decl_${fact}_r${ctx.entity.evidenceRevision}`,
          payload: { fact, value, date, evidenceRevision: ctx.entity.evidenceRevision },
        },
      });
    }

    case "run_risk_snapshot": {
      const answers = (args.answers ?? {}) as Record<string, unknown>;
      const snapshot = runRiskSnapshot(
        {
          entityType: ctx.entity.entityType,
          taxYear: ctx.entity.taxYear,
          answers: {
            businessRevenueYtdAllActivities:
              typeof answers.business_revenue_ytd_all_activities === "number"
                ? answers.business_revenue_ytd_all_activities
                : undefined,
            crossedThresholdOn:
              typeof answers.crossed_threshold_on === "string"
                ? answers.crossed_threshold_on
                : undefined,
            einvoiceRegistered:
              typeof answers.einvoice_registered === "boolean"
                ? answers.einvoice_registered
                : undefined,
            lastReturnDueDate:
              typeof answers.last_return_due_date === "string"
                ? answers.last_return_due_date
                : undefined,
            lastReturnFiledDate:
              typeof answers.last_return_filed === "string"
                ? answers.last_return_filed
                : undefined,
            lastReturnTaxDue:
              typeof answers.last_return_tax_due === "number"
                ? answers.last_return_tax_due
                : undefined,
            incomeSourcesCount:
              typeof answers.income_sources === "number"
                ? answers.income_sources
                : undefined,
            casualMonthlyAvg:
              typeof answers.casual_monthly_avg === "number"
                ? answers.casual_monthly_avg
                : undefined,
            claimsMedicalOrEducation:
              typeof answers.claims_medical_or_education === "boolean"
                ? answers.claims_medical_or_education
                : undefined,
          },
        },
        engineScope,
        DEFAULT_RULE_BUNDLE,
      );

      // Save latest snapshot on entity state
      const st = getOrCreateEntityIntakeState(ctx.entity);
      st.latestSnapshot = snapshot;
      saveEntityIntakeState(st);

      const claims = convertTaxEngineClaimsToLedger({
        claims: snapshot.claims,
        claimPrefix: "snap",
        projection,
        onDate: ctx.asOfDate,
        versionSetId: pinnedProjectionVersion,
      });

      return makeBaseResult(ctx, "ok", {
        data: snapshot,
        claims,
        card: {
          kind: "risk_snapshot",
          ref: `snap_${ctx.entity.id}_${ctx.entity.taxYear}`,
          payload: snapshot as unknown as Record<string, unknown>,
        },
      });
    }

    case "get_deliverable_status": {
      const runRef = typeof args.run_ref === "string" ? args.run_ref : undefined;
      const expand = args.expand === "scorecard" ? "scorecard" : undefined;

      if (ctx.resolveDeliverableStatus) {
        const resolved = await ctx.resolveDeliverableStatus({
          accountId: ctx.accountId,
          entityId: ctx.entity.id,
          runRef,
        });
        if (resolved) {
          return makeBaseResult(ctx, "ok", {
            data: resolved,
            card: {
              kind: expand === "scorecard" ? "risk_scorecard" : "deliverable_status",
              ref: String(resolved.runId ?? runRef ?? ctx.entity.id),
              payload: resolved,
            },
          });
        }
      }

      const st = getOrCreateEntityIntakeState(ctx.entity);
      if (expand === "scorecard" && st.latestAudit) {
        return makeBaseResult(ctx, "ok", {
          data: {
            sku: "risk_audit",
            state: "ready",
            scorecard: st.latestAudit.audit,
            evidence_changed_since:
              st.latestAudit.evidenceRevision !== ctx.entity.evidenceRevision,
          },
          card: {
            kind: "risk_scorecard",
            ref: st.latestAudit.runId,
            payload: st.latestAudit.audit as unknown as Record<string, unknown>,
          },
        });
      }

      return makeBaseResult(ctx, "not_found", {
        data: { message: "Chưa có bộ hồ sơ hoặc báo cáo trả phí nào cho chủ thể này." },
      });
    }
  }
}

function mapEngineStatus(
  status: "ok" | "needs_input" | "insufficient_evidence" | "uncertain" | "not_applicable",
): ToolResultStatus {
  if (status === "not_applicable") return "wrong_entity";
  return status;
}

function buildProvisionStatusClaim(
  verdict: ProvisionVerdict,
  index: number,
  ctx: ToolExecutionContext,
  taxYear: number,
): LedgerClaim {
  const statusLabelVi =
    verdict.documentState === "ended"
      ? `Hết hiệu lực${verdict.successors.length > 0 ? ` — đã được thay thế bởi ${verdict.successors.join(", ")}` : ""}`
      : verdict.documentState === "in_force"
        ? "Đang có hiệu lực"
        : verdict.documentState === "pending_promulgation"
          ? "Chưa ban hành văn bản chính thức (chưa áp dụng)"
          : `Trạng thái: ${verdict.documentState}`;

  const canBindCitation =
    verdict.actId !== null && verdict.authority !== "held";

  const safeActSlug = (verdict.actId ?? "unknown").replace(/[^a-z0-9]+/gi, "_");
  return {
    claimId: `legal_status_${safeActSlug}_${index}`,
    field: `legal.validity.${verdict.actId ?? "unknown"}`,
    labelVi: verdict.officialRef ?? verdict.query,
    labelEn: verdict.officialRef ?? verdict.query,
    role: "rule",
    taxpayerKey: ctx.entity.taxpayerKey,
    entityId: ctx.entity.id,
    period: { taxYear },
    polarity: "neutral",
    operator: "=",
    value: { kind: "text", text: statusLabelVi },
    qualifiers:
      verdict.authority === "historical_only"
        ? ["historical_only"]
        : verdict.authority === "held"
          ? ["unconfirmed"]
          : ["final"],
    citation: canBindCitation
      ? {
          citationId: `${verdict.actId}${verdict.article ? `:d${verdict.article}` : ""}`,
          actId: verdict.actId!,
          article: verdict.article ?? undefined,
          clause: verdict.clause ?? undefined,
          point: verdict.point ?? undefined,
          historicalOnly: verdict.authority === "historical_only" ? true : undefined,
        }
      : undefined,
    versionSet: ctx.versionSetId,
    required: false,
  };
}
