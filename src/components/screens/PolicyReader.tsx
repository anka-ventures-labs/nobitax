import Link from "next/link";
import { CHAT_COPY } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { DRAFT_UI, LOCKED_CATALOG, fill } from "../copy/ui-copy";
import { POLICY_PAGES, type PolicyPage } from "../policies";

function Catalog() {
  return (
    <div className="mt-2 grid gap-3">
      {LOCKED_CATALOG.products.map((p) => (
        <div key={p.sku} className="nx-card" style={{ marginTop: 0 }}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <b className="nx-h3">{p.name}</b>
            <span className="tabular-nums" style={{ font: "700 17px/1 var(--font-be-vietnam-pro)", color: "var(--nobitax-navy)" }}>
              {p.price}
            </span>
          </div>
          <p className="nx-cap mt-1">{p.tagline}</p>
          <ul className="mt-2" style={{ listStyle: "disc", paddingLeft: 20 }}>
            {p.bullets.map((b) => (
              <li key={b} style={{ font: "400 15px/23px var(--font-be-vietnam-pro)" }}>
                {b}
              </li>
            ))}
          </ul>
          <p className="nx-cap mt-2" style={{ color: "var(--nobitax-sun-deep)", fontWeight: 600 }}>
            {p.includes}
          </p>
        </div>
      ))}
      <div className="nx-card" style={{ marginTop: 0 }}>
        <p className="nx-cap" style={{ fontWeight: 600, color: "var(--nobitax-ink)" }}>
          {CHAT_COPY.starterAllowanceLabel}
        </p>
        <ul className="mt-2 grid gap-2">
          {LOCKED_CATALOG.packs.map((p) => (
            <li key={p.sku} className="flex flex-wrap items-baseline justify-between gap-2">
              <span style={{ font: "500 15px/22px var(--font-be-vietnam-pro)" }}>
                {p.name}
                {"sub" in p ? <span className="nx-cap block">{p.sub}</span> : null}
                {"firstTimeBadge" in p ? (
                  <span className="nx-cap block">
                    <span className="nx-bdg q" style={{ padding: "2px 7px" }}>
                      {p.firstTimeBadge}
                    </span>{" "}
                    <span className="tabular-nums">{p.firstTimePrice}</span>
                  </span>
                ) : null}
              </span>
              <span className="tabular-nums" style={{ fontWeight: 700, color: "var(--nobitax-navy)" }}>
                {p.price}
              </span>
            </li>
          ))}
        </ul>
        <p className="nx-cap mt-3">{LOCKED_CATALOG.reassurance}</p>
      </div>
    </div>
  );
}

/** Shared editorial reader for the 4 `/chinh-sach` pages (M27: Literata 17/29, 62ch measure). */
export function PolicyReader({ page }: { page: PolicyPage }) {
  return (
    <PageColumn>
      <article className="nx-reader">
        <nav className="nx-cap mb-2" aria-label={DRAFT_UI.policies}>
          <Link href="/chinh-sach">{DRAFT_UI.policies}</Link> ›
        </nav>
        <div className="nx-cap tabular-nums">
          {fill(DRAFT_UI.policyUpdated, { version: page.version })} · {DRAFT_UI.policyOperator}
        </div>
        <h1>{page.title}</h1>
        <div className="nx-banner info" style={{ background: "#f6f2e7" }}>
          <span style={{ fontSize: 14 }}>{DRAFT_UI.policyDraftNote}</span>
        </div>
        {page.sections.map((s) => (
          <section key={s.heading}>
            <h2>{s.heading}</h2>
            {s.paragraphs?.map((p) => (
              <p key={p} className="mt-2">
                {p}
              </p>
            ))}
            {s.bullets ? (
              <ul className="mt-2">
                {s.bullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            ) : null}
            {s.catalog ? <Catalog /> : null}
          </section>
        ))}
        <hr className="my-8" style={{ borderColor: "var(--nobitax-hairline)" }} />
        <ul className="grid gap-1" style={{ listStyle: "none", paddingLeft: 0 }}>
          {POLICY_PAGES.filter((p) => p.slug !== page.slug).map((p) => (
            <li key={p.slug} style={{ font: "500 15px/24px var(--font-be-vietnam-pro)" }}>
              <Link href={`/chinh-sach/${p.slug}`}>{p.title} →</Link>
            </li>
          ))}
        </ul>
      </article>
    </PageColumn>
  );
}

export function PolicyIndex() {
  return (
    <PageColumn>
      <div className="nx-reader">
        <h1>{DRAFT_UI.policyIndexTitle}</h1>
        <p className="nx-cap">{DRAFT_UI.policyOperator}</p>
        <ul className="mt-4 grid gap-2.5" style={{ listStyle: "none", paddingLeft: 0 }}>
          {POLICY_PAGES.map((p) => (
            <li key={p.slug}>
              <Link
                href={`/chinh-sach/${p.slug}`}
                className="nx-card flex items-center justify-between gap-3"
                style={{ textDecoration: "none", marginTop: 0 }}
              >
                <span>
                  <b className="nx-h3 block">{p.title}</b>
                  <span className="nx-cap tabular-nums">{fill(DRAFT_UI.policyUpdated, { version: p.version })}</span>
                </span>
                <span aria-hidden style={{ color: "var(--nobitax-navy)" }}>
                  →
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </PageColumn>
  );
}
