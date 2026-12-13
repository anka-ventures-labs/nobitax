import { ENTITY_COPY } from "@/lib/copy/nobi-copy";

export default function VaultPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-6 py-10">
      <h1 className="font-display text-2xl font-semibold text-[var(--nobitax-navy)]">
        Kho hồ sơ
      </h1>
      <p className="rounded-xl bg-[var(--nobitax-sun-soft)] p-4 text-sm text-[var(--nobitax-navy-deep)]">
        {ENTITY_COPY.selfOnlyScopeNote}
      </p>
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-5">
          <h2 className="font-semibold text-[var(--nobitax-navy)]">
            {ENTITY_COPY.vaultTabReports}
          </h2>
          <p className="mt-2 text-sm text-[var(--nobitax-ink-2)]">
            {ENTITY_COPY.vaultEmptyReports}
          </p>
        </div>
        <div className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-5">
          <h2 className="font-semibold text-[var(--nobitax-navy)]">
            {ENTITY_COPY.vaultTabEntities}
          </h2>
          <p className="mt-2 text-sm text-[var(--nobitax-ink-2)]">
            {ENTITY_COPY.vaultEmptyEntities}
          </p>
        </div>
      </section>
    </main>
  );
}
