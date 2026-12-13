import Link from "next/link";
import { ATUM_LINK_COPY, CHAT_COPY } from "@/lib/copy/nobi-copy";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-12">
      <section className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-8 shadow-sm">
        <h1 className="font-display text-3xl font-semibold text-[var(--nobitax-navy)]">
          {ATUM_LINK_COPY.bannerTitle}
        </h1>
        <p className="mt-3 text-[var(--nobitax-ink-2)]">
          {ATUM_LINK_COPY.bannerBody}
        </p>
        <p className="mt-4 rounded-xl bg-[var(--nobitax-sun-soft)] p-4 text-sm text-[var(--nobitax-navy-deep)]">
          {CHAT_COPY.welcome.vi}
        </p>
        <nav className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/chat"
            className="rounded-xl bg-[var(--nobitax-sun)] px-5 py-3 font-semibold text-[var(--nobitax-navy-deep)]"
          >
            {ATUM_LINK_COPY.primaryCta}
          </Link>
          <Link
            href="/kho-ho-so"
            className="rounded-xl border border-[var(--nobitax-navy)] px-5 py-3 font-semibold text-[var(--nobitax-navy)]"
          >
            Kho hồ sơ
          </Link>
          <Link
            href="/profile/privacy"
            className="rounded-xl border border-[var(--nobitax-hairline)] px-5 py-3 text-[var(--nobitax-ink-2)]"
          >
            Quyền riêng tư &amp; Dữ liệu
          </Link>
          <Link
            href="/atum/lien-ket"
            className="rounded-xl border border-[var(--nobitax-hairline)] px-5 py-3 text-[var(--nobitax-ink-2)]"
          >
            Liên kết Atum
          </Link>
        </nav>
      </section>
    </main>
  );
}
