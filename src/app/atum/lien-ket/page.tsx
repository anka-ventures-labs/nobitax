import { ATUM_LINK_COPY } from "@/lib/copy/nobi-copy";

export default function AtumLinkPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 px-6 py-12">
      <section className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-8">
        <h1 className="font-display text-2xl font-semibold text-[var(--nobitax-navy)]">
          {ATUM_LINK_COPY.confirmTitle}
        </h1>
        <p className="mt-3 text-sm text-[var(--nobitax-ink-2)]">
          {ATUM_LINK_COPY.confirmBody.replace("{AccountLabel}", "tài khoản hiện tại")}
        </p>
        <div className="mt-6 flex flex-col gap-3">
          <span className="rounded-xl bg-[var(--nobitax-sun)] px-4 py-3 text-center font-semibold text-[var(--nobitax-navy-deep)]">
            {ATUM_LINK_COPY.confirmPrimaryCta}
          </span>
          <span className="rounded-xl border border-[var(--nobitax-navy)] px-4 py-3 text-center font-semibold text-[var(--nobitax-navy)]">
            {ATUM_LINK_COPY.confirmSwitchAccountCta}
          </span>
          <span className="text-center text-sm text-[var(--nobitax-ink-3)]">
            {ATUM_LINK_COPY.confirmCancelCta}
          </span>
        </div>
      </section>
    </main>
  );
}
