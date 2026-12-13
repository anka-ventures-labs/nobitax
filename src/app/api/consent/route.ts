import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuthenticatedSession } from "@/lib/auth/session";
import {
  getConsentSnapshot,
  getLocalizedNotice,
  recordBaselineConsent,
  recordScopedDocumentConsent,
  recordSingleBaselinePurposeChange,
} from "@/lib/consent/service";
import { CONSENT_COPY, type CopyLocale } from "@/lib/copy/nobi-copy";

const ConsentPostSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("baseline"),
    locale: z.enum(["vi", "en"]).default("vi"),
    surface: z.string().min(1).default("web"),
    coreAccepted: z.boolean(),
    adultAccepted: z.boolean(),
    termsAccepted: z.boolean().default(true),
    memoryOptIn: z.boolean().optional(),
    deadlineAlertsOptIn: z.boolean().optional(),
    actionIdPrefix: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("scoped_document"),
    locale: z.enum(["vi", "en"]).default("vi"),
    surface: z.string().min(1).default("web"),
    action: z.enum(["grant", "withdraw"]),
    actionId: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("purpose_change"),
    locale: z.enum(["vi", "en"]).default("vi"),
    surface: z.string().min(1).default("web"),
    purpose: z.enum(["core", "adult", "memory", "deadline_alerts"]),
    action: z.enum(["grant", "withdraw"]),
    actionId: z.string().min(1).optional(),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const locale: CopyLocale = url.searchParams.get("locale") === "en" ? "en" : "vi";

  const [snapshot, baselineNotice, scopedNotice] = await Promise.all([
    getConsentSnapshot(auth.account.id, { displayLocale: locale }),
    getLocalizedNotice("baseline", locale),
    getLocalizedNotice("scoped_document", locale),
  ]);

  return NextResponse.json({
    ok: true,
    locale,
    snapshot,
    notices: {
      baseline: {
        version: baselineNotice.version,
        digest: baselineNotice.digest,
        copy: CONSENT_COPY[locale],
      },
      scopedDocument: {
        version: scopedNotice.version,
        digest: scopedNotice.digest,
        control: CONSENT_COPY[locale].controls.sensitive_doc_processing,
      },
    },
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuthenticatedSession(request);
  if (!auth) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = ConsentPostSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  try {
    const payload = parsed.data;
    if (payload.kind === "baseline") {
      const outcome = await recordBaselineConsent({
        accountId: auth.account.id,
        locale: payload.locale,
        surface: payload.surface,
        coreAccepted: payload.coreAccepted,
        adultAccepted: payload.adultAccepted,
        termsAccepted: payload.termsAccepted,
        memoryOptIn: payload.memoryOptIn,
        deadlineAlertsOptIn: payload.deadlineAlertsOptIn,
        actionIdPrefix: payload.actionIdPrefix,
      });
      const snapshot = await getConsentSnapshot(auth.account.id, {
        displayLocale: payload.locale,
      });
      return NextResponse.json({
        ok: true,
        kind: "baseline",
        noticeDigest: outcome.notice.digest,
        termsAcceptanceId: outcome.termsAcceptanceId,
        results: outcome.results,
        snapshot,
      });
    }

    if (payload.kind === "scoped_document") {
      const outcome = await recordScopedDocumentConsent({
        accountId: auth.account.id,
        locale: payload.locale,
        surface: payload.surface,
        action: payload.action,
        actionId: payload.actionId,
      });
      const snapshot = await getConsentSnapshot(auth.account.id, {
        displayLocale: payload.locale,
      });
      return NextResponse.json({
        ok: true,
        kind: "scoped_document",
        noticeDigest: outcome.notice.digest,
        result: outcome.result,
        snapshot,
      });
    }

    const result = await recordSingleBaselinePurposeChange({
      accountId: auth.account.id,
      purpose: payload.purpose,
      action: payload.action,
      locale: payload.locale,
      surface: payload.surface,
      actionId: payload.actionId,
    });
    const snapshot = await getConsentSnapshot(auth.account.id, {
      displayLocale: payload.locale,
    });
    return NextResponse.json({
      ok: true,
      kind: "purpose_change",
      result,
      snapshot,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: "consent_record_failed",
        message: error instanceof Error ? error.message : "Failed to record consent",
      },
      { status: 400 },
    );
  }
}
