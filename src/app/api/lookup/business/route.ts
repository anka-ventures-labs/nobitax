import { NextResponse } from "next/server";
import { z } from "zod";
import {
  classifySourceAuthority,
  MST_LOOKUP_LOCKED_COPY,
  scrubOutboundQuery,
} from "@nobitax/legal-core";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { getRepository } from "@/lib/db";
import { lookupBusinessTaxId } from "@/lib/nobi/business-lookup";

const LookupRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("lookup_mst"),
    query: z.string().min(1).max(200),
  }),
  z.object({
    action: z.literal("web_search"),
    query: z.string().min(1).max(300),
    candidateUrls: z.array(z.string().url()).optional(),
  }),
]);

/**
 * POST /api/lookup/business
 * - `action: "lookup_mst"`: Flagged deterministic host action `lookup_public_business_tax_id`
 *   (NOT a model tool!). Refuses 12-digit personal CCCD/HKD-MST before any request leaves,
 *   scrubs PII, strips owner IDs, and returns the locked confirmation card.
 * - `action: "web_search"`: PII-scrubbed public legal search with official-gov allowlist & SEO blacklist.
 */
export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  // Allow shorthand `{ query: "..." }` to default to `action: "lookup_mst"`
  const normalizedBody =
    typeof rawBody === "object" &&
    rawBody !== null &&
    !("action" in rawBody)
      ? { action: "lookup_mst", ...(rawBody as Record<string, unknown>) }
      : rawBody;

  const parsed = LookupRequestSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const repo = getRepository();
  const activeVersion = await repo.getActiveVersion();

  if (parsed.data.action === "lookup_mst") {
    const { featureEnabled, result } = await lookupBusinessTaxId(
      parsed.data.query,
      activeVersion.legalDataAsOf,
    );

    if (
      result.status === "refused_personal_id" ||
      result.status === "refused_pii"
    ) {
      return NextResponse.json(
        {
          ok: false,
          status: result.status,
          error: result.status,
          reason: result.reason,
        },
        { status: 422 },
      );
    }

    return NextResponse.json({
      ok: true,
      statusPill: CHAT_COPY.statusPills.publicSearch,
      featureEnabled,
      lockedCopy: MST_LOOKUP_LOCKED_COPY,
      result,
    });
  }

  // `action === "web_search"`: strict egress PII scrub + source authority classification
  const scrub = scrubOutboundQuery(parsed.data.query);
  if (!scrub.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: "pii_blocked_outbound_search",
        detectedPiiTypes: scrub.detectedPiiTypes,
        blockedReasons: scrub.blockedReasons,
        scrubbedPreview: scrub.scrubbedText,
      },
      { status: 422 },
    );
  }

  const urls = parsed.data.candidateUrls ?? [
    "https://vbpl.vn/TW/Pages/vbpq-timkiem.aspx",
    "https://chinhphu.vn/he-thong-van-ban",
    "https://gdt.gov.vn/",
  ];

  const classifiedSources = urls.map((url) => ({
    url,
    ...classifySourceAuthority(url),
  }));

  const acceptedSources = classifiedSources.filter(
    (s) => s.classification !== "seo_legal_blocked",
  );
  const blockedSeoSources = classifiedSources.filter(
    (s) => s.classification === "seo_legal_blocked",
  );

  return NextResponse.json({
    ok: true,
    statusPill: CHAT_COPY.statusPills.publicSearch,
    scrubbedQuery: scrub.scrubbedText,
    acceptedSources,
    blockedSeoSources,
  });
}
