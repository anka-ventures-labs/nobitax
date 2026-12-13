import { CONSENT_NOTICE_VERSION, PRIVACY_COPY } from "@/lib/copy/nobi-copy";

export default function PrivacyPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-6 py-10">
      <h1 className="font-display text-2xl font-semibold text-[var(--nobitax-navy)]">
        {PRIVACY_COPY.screenTitle}
      </h1>
      <section className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-6">
        <p className="text-sm font-medium text-[var(--nobitax-navy)]">
          Phiên bản thông báo: {CONSENT_NOTICE_VERSION}
        </p>
        <p className="mt-2 text-sm text-[var(--nobitax-ink-2)]">
          {PRIVACY_COPY.memoryHelper}
        </p>
      </section>
      <section className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-6">
        <h2 className="font-semibold text-[var(--nobitax-navy)]">
          {PRIVACY_COPY.retentionDefaultPill}
        </h2>
        <p className="mt-2 text-sm text-[var(--nobitax-ink-2)]">
          {PRIVACY_COPY.purgeRawButton}
        </p>
      </section>
      <section className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-6">
        <p className="font-semibold text-[var(--nobitax-navy)]">
          {PRIVACY_COPY.exportCta}
        </p>
        <p className="mt-2 text-sm text-[var(--nobitax-risk-text)]">
          {PRIVACY_COPY.erasureCta}
        </p>
      </section>
    </main>
  );
}
