"use client";

import Link from "next/link";
import { CHAT_COPY, RISK_CATEGORIES } from "@/lib/copy/nobi-copy";
import { PageColumn } from "../AppShell";
import { Icon } from "../Icon";
import { useShell } from "../ShellContext";
import {
  DRAFT_UI,
  LOCKED_NAV,
  LOCKED_ONBOARDING,
  LOCKED_RISK_GREEN_SUB,
  LOCKED_RISK_LEVELS,
  fill,
  type RiskLevel,
} from "../copy/ui-copy";
import { formatDate } from "../format";

type RiskId = (typeof RISK_CATEGORIES)[number]["id"];

/** Frozen result of one scorecard run — the shape the Phase 3 risk API will hand this screen. */
export interface RiskRunView {
  runId: string;
  asOfDate: string;
  overall: Exclude<RiskLevel, "hypothetical">;
  results: Partial<Record<RiskId, { level: RiskLevel; finding?: string }>>;
  unchecked: string[];
}

const DOT: Record<RiskLevel, { bg: string; ring?: string }> = {
  green: { bg: "var(--nobitax-ok-solid)" },
  amber: { bg: "var(--nobitax-warn-solid)" },
  red: { bg: "var(--nobitax-risk-solid)" },
  insufficient: { bg: "transparent", ring: "var(--ctl)" },
  na: { bg: "var(--surf2)", ring: "var(--line)" },
  hypothetical: { bg: "var(--qB)", ring: "var(--qT)" },
};

const BADGE_CLASS: Record<RiskLevel, string> = {
  green: "ok",
  amber: "warn",
  red: "risk",
  insufficient: "ins",
  na: "na",
  hypothetical: "q",
};

const BANNER_CLASS: Record<RiskLevel, string> = {
  green: "ok",
  amber: "warn",
  red: "risk",
  insufficient: "info",
  na: "info",
  hypothetical: "",
};

function Dot({ level }: { level: RiskLevel }) {
  const d = DOT[level];
  return (
    <span
      className="nx-dot"
      aria-hidden
      style={{ background: d.bg, boxShadow: d.ring ? `inset 0 0 0 2px ${d.ring}` : undefined }}
    />
  );
}

/** `/rui-ro` — full 14-category traffic-light scorecard (M15) with honest pre-run state. */
export function RiskScreen({ run = null }: { run?: RiskRunView | null }) {
  const { activeEntity } = useShell();
  const isSme = activeEntity?.entityType === "sme";
  const overall: RiskLevel = isSme ? "na" : (run?.overall ?? "insufficient");
  const nav = LOCKED_NAV[2];

  return (
    <PageColumn>
      <div className="mb-4">
        {activeEntity ? (
          <div className="nx-crumb tabular-nums">
            {activeEntity.customName} · Kỳ {activeEntity.taxYear}
          </div>
        ) : null}
        <h1 className="nx-h1">{DRAFT_UI.riskTitle}</h1>
        <p className="nx-sub">{nav.desc}</p>
        {run ? (
          <p className="nx-cap mt-1 tabular-nums">
            {run.runId} · {formatDate(run.asOfDate)}
          </p>
        ) : null}
      </div>

      <section className={`nx-banner ${BANNER_CLASS[overall]}`} aria-live="polite">
        <Dot level={overall} />
        <div className="min-w-0">
          <div style={{ font: "700 13.5px/20px var(--font-be-vietnam-pro)", letterSpacing: ".02em" }}>
            {LOCKED_RISK_LEVELS[overall].banner}
          </div>
          <p className="mt-1" style={{ fontSize: 14, lineHeight: "21px" }}>
            {isSme
              ? LOCKED_ONBOARDING.typeDescriptions.sme
              : run?.overall === "green"
                ? fill(LOCKED_RISK_GREEN_SUB, { asOfDate: formatDate(run.asOfDate) })
                : run
                  ? CHAT_COPY.snapshotDisclaimer
                  : DRAFT_UI.riskPreRun}
          </p>
        </div>
      </section>

      {!isSme && !run ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <Link href="/chat?starter=starter_risk_check" className="nx-btn nx-btn-p">
            <Icon name="shield-check" />
            {CHAT_COPY.starterChips[0].text}
          </Link>
          <Link href="/tai-lieu" className="nx-btn nx-btn-o">
            <Icon name="upload-simple" />
            {CHAT_COPY.starterChips[1].text}
          </Link>
        </div>
      ) : null}

      {!isSme ? (
        <section className="nx-card mt-4" style={{ borderStyle: "dashed" }} aria-labelledby="unchecked-h">
          <h2 id="unchecked-h" className="nx-h3 flex items-center gap-2">
            <Icon name="info" size="sm" />
            {DRAFT_UI.riskUnchecked}
          </h2>
          <ul className="mt-2 grid gap-1.5" style={{ listStyle: "disc", paddingLeft: 20 }}>
            {(run?.unchecked ?? DRAFT_UI.riskUncheckedItems).map((item) => (
              <li key={item} className="nx-cap" style={{ color: "var(--tx)" }}>
                {item}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="nx-card mt-4" aria-label={nav.desc}>
        <ul>
          {RISK_CATEGORIES.map((cat) => {
            const result = run?.results[cat.id];
            const level: RiskLevel = isSme ? "na" : (result?.level ?? "insufficient");
            return (
              <li key={cat.id} className="nx-risk-row">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <Dot level={level} />
                  <div className="min-w-0">
                    <div style={{ fontWeight: 600, fontSize: 15, lineHeight: "23px" }}>{cat.label}</div>
                    {result?.finding ? <div className="nx-cap">{result.finding}</div> : null}
                    {cat.inFreeSnapshot && !isSme ? (
                      <span className="nx-bdg q mt-1" style={{ padding: "2px 7px", fontSize: 11.5 }}>
                        {DRAFT_UI.riskFreeTag}
                      </span>
                    ) : null}
                  </div>
                </div>
                <span className={`nx-bdg ${BADGE_CLASS[level]}`}>{LOCKED_RISK_LEVELS[level].short}</span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="nx-card mt-4" aria-labelledby="legend-h">
        <h2 id="legend-h" className="nx-h3">
          {DRAFT_UI.riskLegend}
        </h2>
        <ul className="mt-2 grid gap-2.5">
          {(["green", "amber", "red", "insufficient", "na"] as const).map((lvl) => (
            <li key={lvl} className="flex items-start gap-2.5">
              <Dot level={lvl} />
              <div>
                <span className={`nx-bdg ${BADGE_CLASS[lvl]}`}>{LOCKED_RISK_LEVELS[lvl].short}</span>
                <div className="nx-cap mt-0.5">{LOCKED_RISK_LEVELS[lvl].banner}</div>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </PageColumn>
  );
}
