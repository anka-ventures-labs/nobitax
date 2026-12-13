import { CHAT_COPY } from "@/lib/copy/nobi-copy";

export default function ChatPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-6 py-10">
      <header className="flex items-center justify-between border-b border-[var(--nobitax-hairline)] pb-4">
        <h1 className="font-display text-2xl font-semibold text-[var(--nobitax-navy)]">
          Nobitax · Nobi
        </h1>
        <span className="rounded-full bg-[var(--nobitax-sun-soft)] px-3 py-1 text-xs font-semibold text-[var(--nobitax-navy-deep)]">
          {CHAT_COPY.starterAllowanceLabel}
        </span>
      </header>
      <section className="rounded-2xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-card)] p-6">
        <p className="text-[var(--nobitax-ink)]">{CHAT_COPY.welcome.vi}</p>
        <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--nobitax-ink-3)]">
          {CHAT_COPY.starterStripLabel}
        </p>
        <ul className="mt-2 grid gap-2 sm:grid-cols-2">
          {CHAT_COPY.starterChips.map((chip) => (
            <li
              key={chip.id}
              className="rounded-xl border border-[var(--nobitax-hairline)] bg-[var(--nobitax-cream)] px-4 py-3 text-sm text-[var(--nobitax-navy)]"
            >
              {chip.text}
            </li>
          ))}
        </ul>
      </section>
      <footer className="text-center text-xs text-[var(--nobitax-ink-3)]">
        {CHAT_COPY.composerFooter}
      </footer>
    </main>
  );
}
